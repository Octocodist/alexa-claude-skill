'use strict';

const Alexa = require('ask-sdk-core');
const { askClaude } = require('./claude');
const { toSpeech, limitLength } = require('./speech');
const pending = require('./pending');

const MAX_TURNS = 6; // question/answer pairs kept for follow-up questions within one session
// Alexa waits about 8 seconds. Past this point the answer is finished in the background instead.
const FAST_TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS || 6300);
const BACKGROUND_TIMEOUT_MS = Number(process.env.BACKGROUND_TIMEOUT_MS || 25000);
const SECOND_FILLER_AFTER_MS = 3500;
const WEITER_WAIT_MS = 6000;

const pick = (list) => list[Math.floor(Math.random() * list.length)];

const TEXT = {
  hello: [
    'Servus! Was willst du wissen?',
    'Servus! Schön, dass du da bist. Was darf es sein?',
    'Servus! Frag mich, was du willst, Nachrichten, Sport oder einfach so.',
  ],
  bye: ['Pfiat di! Bis bald.', 'Pfiat di, und lass es dir gut gehen!', 'Pfiat di! War mir eine Freude.'],
  reprompt: ['Willst du noch was wissen?', 'Noch eine Frage?', 'Sonst noch was?'],
  filler1: [
    'Moment, ich schau schnell nach.',
    'Augenblick, ich frag grad im Internet nach.',
    'Gute Frage. Ich schau nach.',
    'Momenterl, ich such das für dich.',
  ],
  filler2: [
    'Gleich hab ich es.',
    'Eins, zwei, drei, fast fertig.',
    'Noch ein kleines bisserl Geduld.',
    'Ich bin schon fast da.',
  ],
  slow: [
    'Das dauert heute ein bisserl länger. Sag einfach "weiter", dann erzähl ich es dir.',
    'Da muss ich noch genauer nachschauen. Sag gleich "weiter", dann hab ich es.',
  ],
  stillSlow: ['Noch einen Moment, ich bin fast fertig. Sag nochmal "weiter".'],
  nothingPending: ['Was willst du wissen?'],
  notUnderstood: ['Das hab ich leider nicht verstanden. Was willst du wissen?'],
  help: [
    'Frag mich einfach, was du wissen willst. Zum Beispiel: Wie hat Rapid gespielt? Oder: Was gibt es Neues? Wenn ich länger brauche, sag "weiter". Und wenn du fertig bist, sag Stopp.',
  ],
  fallback: ['Das hab ich leider nicht verstanden. Frag mich bitte nochmal, zum Beispiel: Frage, wer hat gestern gespielt?'],
  error: {
    timeout: 'Das hat leider zu lange gedauert. Frag mich bitte nochmal.',
    refusal: 'Dazu kann ich leider nichts sagen. Frag mich gern was anderes.',
    auth: 'Ich komm grad nicht ins Internet. Sag bitte dem Felix Bescheid, dass der Schlüssel nicht passt.',
    rate_limit: 'Ich bin grad ein bisserl überlastet. Probier es bitte in einer Minute nochmal.',
    other: 'Da ist leider was schiefgegangen. Probier es bitte nochmal.',
  },
};

// Words that mean "go on with the answer you were looking up".
const WEITER_WORDS = /^(weiter|und|und jetzt|ja|ja bitte|na und|hast du es|hast dus|was ist jetzt|erzähl|sag schon)$/i;

async function sendProgressive(handlerInput, text) {
  try {
    const requestId = handlerInput.requestEnvelope.request.requestId;
    const directiveClient = handlerInput.serviceClientFactory.getDirectiveServiceClient();
    await directiveClient.enqueue({
      header: { requestId },
      directive: { type: 'VoicePlayer.Speak', speech: text },
    });
  } catch (err) {
    // Not fatal: the answer still comes, only without the filler.
    console.warn('Progressive response failed:', err && err.message);
  }
}

function sessionId(handlerInput) {
  const s = handlerInput.requestEnvelope.session;
  return (s && s.sessionId) || handlerInput.requestEnvelope.request.requestId;
}

function getHistory(handlerInput) {
  const attrs = handlerInput.attributesManager.getSessionAttributes();
  return Array.isArray(attrs.history) ? attrs.history : [];
}

function rememberTurn(handlerInput, question, text) {
  const attrs = handlerInput.attributesManager.getSessionAttributes();
  const history = Array.isArray(attrs.history) ? attrs.history : [];
  history.push({ role: 'user', content: question }, { role: 'assistant', content: text });
  attrs.history = history.slice(-MAX_TURNS * 2);
  handlerInput.attributesManager.setSessionAttributes(attrs);
}

function speakAnswer(handlerInput, text) {
  return handlerInput.responseBuilder
    .speak(limitLength(toSpeech(text)))
    .reprompt(pick(TEXT.reprompt))
    .getResponse();
}

function speakError(handlerInput, error) {
  return handlerInput.responseBuilder
    .speak(TEXT.error[error] || TEXT.error.other)
    .reprompt(pick(TEXT.reprompt))
    .getResponse();
}

async function answer(handlerInput, question) {
  const history = getHistory(handlerInput);
  const debugTimeoutMs = Number(handlerInput.requestEnvelope.request.debugTimeoutMs) || undefined;

  // Filler #1 right away, filler #2 if Claude is still busy after a few seconds.
  const fillers = [sendProgressive(handlerInput, pick(TEXT.filler1))];
  const timer = setTimeout(() => fillers.push(sendProgressive(handlerInput, pick(TEXT.filler2))), SECOND_FILLER_AFTER_MS);

  const result = await askClaude(history, question, { timeoutMs: debugTimeoutMs || FAST_TIMEOUT_MS });
  clearTimeout(timer);
  await Promise.all(fillers);

  if (result.text) {
    rememberTurn(handlerInput, question, result.text);
    return speakAnswer(handlerInput, result.text);
  }

  if (result.error === 'timeout') {
    try {
      await pending.startBackground({ sessionId: sessionId(handlerInput), question, history });
      return handlerInput.responseBuilder
        .speak(pick(TEXT.slow))
        .reprompt('Sag einfach "weiter".')
        .getResponse();
    } catch (err) {
      console.error('Background start failed:', err && err.message);
    }
  }
  return speakError(handlerInput, result.error);
}

async function continuePending(handlerInput) {
  const id = sessionId(handlerInput);
  const item = await pending.waitForResult(id, WEITER_WAIT_MS);
  if (!item) {
    return handlerInput.responseBuilder.speak(pick(TEXT.nothingPending)).reprompt(pick(TEXT.reprompt)).getResponse();
  }
  if (item.status === 'pending') {
    return handlerInput.responseBuilder.speak(pick(TEXT.stillSlow)).reprompt('Sag einfach "weiter".').getResponse();
  }
  await pending.clearPending(id);
  if (item.status === 'done' && item.text) {
    rememberTurn(handlerInput, item.question, item.text);
    return speakAnswer(handlerInput, item.text);
  }
  return speakError(handlerInput, item.error);
}

async function hasPending(handlerInput) {
  try {
    return !!(await pending.getPending(sessionId(handlerInput)));
  } catch (err) {
    console.warn('Pending lookup failed:', err && err.message);
    return false;
  }
}

const isIntent = (handlerInput, ...names) => Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest'
  && names.includes(Alexa.getIntentName(handlerInput.requestEnvelope));

const LaunchRequestHandler = {
  canHandle(handlerInput) {
    return Alexa.getRequestType(handlerInput.requestEnvelope) === 'LaunchRequest';
  },
  handle(handlerInput) {
    return handlerInput.responseBuilder.speak(pick(TEXT.hello)).reprompt('Was willst du wissen?').getResponse();
  },
};

const WeiterIntentHandler = {
  canHandle(handlerInput) {
    return isIntent(handlerInput, 'WeiterIntent');
  },
  handle(handlerInput) {
    return continuePending(handlerInput);
  },
};

// "Ja" only means "weiter" while an answer is pending.
const YesIntentHandler = {
  canHandle(handlerInput) {
    return isIntent(handlerInput, 'AMAZON.YesIntent');
  },
  async handle(handlerInput) {
    if (await hasPending(handlerInput)) return continuePending(handlerInput);
    return handlerInput.responseBuilder.speak(pick(TEXT.nothingPending)).reprompt(pick(TEXT.reprompt)).getResponse();
  },
};

const FrageIntentHandler = {
  canHandle(handlerInput) {
    return isIntent(handlerInput, 'FrageIntent');
  },
  async handle(handlerInput) {
    const question = (Alexa.getSlotValue(handlerInput.requestEnvelope, 'frage') || '').trim();
    if (!question) {
      return handlerInput.responseBuilder.speak(pick(TEXT.notUnderstood)).reprompt('Was willst du wissen?').getResponse();
    }
    if (WEITER_WORDS.test(question) && await hasPending(handlerInput)) {
      return continuePending(handlerInput);
    }
    return answer(handlerInput, question);
  },
};

const NachrichtenIntentHandler = {
  canHandle(handlerInput) {
    return isIntent(handlerInput, 'NachrichtenIntent');
  },
  handle(handlerInput) {
    return answer(handlerInput, 'Was sind die wichtigsten Nachrichten von heute? Bitte nur die drei wichtigsten, kurz.');
  },
};

const HelpIntentHandler = {
  canHandle(handlerInput) {
    return isIntent(handlerInput, 'AMAZON.HelpIntent');
  },
  handle(handlerInput) {
    return handlerInput.responseBuilder.speak(pick(TEXT.help)).reprompt('Was willst du wissen?').getResponse();
  },
};

const StopIntentHandler = {
  canHandle(handlerInput) {
    return isIntent(handlerInput, 'AMAZON.StopIntent', 'AMAZON.CancelIntent', 'AMAZON.NoIntent');
  },
  handle(handlerInput) {
    return handlerInput.responseBuilder.speak(pick(TEXT.bye)).withShouldEndSession(true).getResponse();
  },
};

// Anything Alexa could not match: ask again instead of ending the session.
const FallbackIntentHandler = {
  canHandle(handlerInput) {
    return isIntent(handlerInput, 'AMAZON.FallbackIntent');
  },
  handle(handlerInput) {
    return handlerInput.responseBuilder.speak(pick(TEXT.fallback)).reprompt('Was willst du wissen?').getResponse();
  },
};

const SessionEndedRequestHandler = {
  canHandle(handlerInput) {
    return Alexa.getRequestType(handlerInput.requestEnvelope) === 'SessionEndedRequest';
  },
  handle(handlerInput) {
    return handlerInput.responseBuilder.getResponse();
  },
};

const ErrorHandler = {
  canHandle() {
    return true;
  },
  handle(handlerInput, error) {
    console.error('Unhandled error:', error && error.stack);
    return speakError(handlerInput, 'other');
  },
};

const builder = Alexa.SkillBuilders.custom()
  .addRequestHandlers(
    LaunchRequestHandler,
    WeiterIntentHandler,
    YesIntentHandler,
    NachrichtenIntentHandler,
    FrageIntentHandler,
    HelpIntentHandler,
    StopIntentHandler,
    FallbackIntentHandler,
    SessionEndedRequestHandler,
  )
  .addErrorHandlers(ErrorHandler)
  .withApiClient(new Alexa.DefaultApiClient());

// Only answer requests from this skill when SKILL_ID is set in Lambda.
if (process.env.SKILL_ID) builder.withSkillId(process.env.SKILL_ID);

const skill = builder.create();

// Background run for slow answers: started by this same function, not by Alexa.
async function runWorker(event) {
  const result = await askClaude(event.history || [], event.question, { timeoutMs: BACKGROUND_TIMEOUT_MS });
  await pending.saveResult(event.sessionId, event.question, result);
  return { ok: !!result.text };
}

// Node.js 24+ on Lambda only supports async handlers (no callback), so invoke the skill directly.
exports.handler = async (event, context) => {
  if (event && event.opaWorker) return runWorker(event);
  return skill.invoke(event, context);
};
