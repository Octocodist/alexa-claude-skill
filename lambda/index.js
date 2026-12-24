'use strict';

const Alexa = require('ask-sdk-core');
const { askClaude } = require('./claude');
const { toSpeech, limitLength } = require('./speech');

const MAX_TURNS = 6; // question/answer pairs kept for follow-up questions within one session
const REPROMPT = 'Möchtest du noch etwas wissen?';

const ERROR_TEXT = {
  timeout: 'Das hat leider zu lange gedauert. Frag mich bitte noch einmal, vielleicht etwas kürzer.',
  refusal: 'Dazu kann ich leider nichts sagen. Frag mich gerne etwas anderes.',
  auth: 'Ich komme gerade nicht ins Internet. Bitte sag Felix Bescheid, dass der Schlüssel nicht stimmt.',
  rate_limit: 'Ich bin gerade etwas überlastet. Versuch es bitte in einer Minute noch einmal.',
  other: 'Da ist leider etwas schiefgegangen. Versuch es bitte noch einmal.',
};

async function sendProgressive(handlerInput, text) {
  try {
    const requestId = handlerInput.requestEnvelope.request.requestId;
    const directiveClient = handlerInput.serviceClientFactory.getDirectiveServiceClient();
    await directiveClient.enqueue({
      header: { requestId },
      directive: { type: 'VoicePlayer.Speak', speech: text },
    });
  } catch (err) {
    // Not fatal: the answer still comes, only without the "one moment" message.
    console.warn('Progressive response failed:', err && err.message);
  }
}

async function answer(handlerInput, question) {
  const attrs = handlerInput.attributesManager.getSessionAttributes();
  const history = Array.isArray(attrs.history) ? attrs.history : [];

  // Say "one moment" while Claude works, but don't wait for it longer than necessary.
  const progressive = sendProgressive(handlerInput, 'Moment, ich schaue nach.');
  // debugTimeoutMs only exists in hand-made Lambda test events (Alexa never sends it).
  const debugTimeoutMs = Number(handlerInput.requestEnvelope.request.debugTimeoutMs) || undefined;
  const result = await askClaude(history, question, { timeoutMs: debugTimeoutMs });
  await progressive;

  if (result.error) {
    return handlerInput.responseBuilder
      .speak(ERROR_TEXT[result.error] || ERROR_TEXT.other)
      .reprompt(REPROMPT)
      .getResponse();
  }

  history.push({ role: 'user', content: question }, { role: 'assistant', content: result.text });
  attrs.history = history.slice(-MAX_TURNS * 2);
  handlerInput.attributesManager.setSessionAttributes(attrs);

  return handlerInput.responseBuilder
    .speak(limitLength(toSpeech(result.text)))
    .reprompt(REPROMPT)
    .getResponse();
}

const LaunchRequestHandler = {
  canHandle(handlerInput) {
    return Alexa.getRequestType(handlerInput.requestEnvelope) === 'LaunchRequest';
  },
  handle(handlerInput) {
    return handlerInput.responseBuilder
      .speak('Hallo! Was möchtest du wissen? Du kannst mich alles fragen, auch nach den Nachrichten oder dem Wetter.')
      .reprompt('Was möchtest du wissen?')
      .getResponse();
  },
};

const FrageIntentHandler = {
  canHandle(handlerInput) {
    return Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest'
      && Alexa.getIntentName(handlerInput.requestEnvelope) === 'FrageIntent';
  },
  async handle(handlerInput) {
    const question = (Alexa.getSlotValue(handlerInput.requestEnvelope, 'frage') || '').trim();
    if (!question) {
      return handlerInput.responseBuilder
        .speak('Das habe ich nicht verstanden. Was möchtest du wissen?')
        .reprompt('Was möchtest du wissen?')
        .getResponse();
    }
    return answer(handlerInput, question);
  },
};

const NachrichtenIntentHandler = {
  canHandle(handlerInput) {
    return Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest'
      && Alexa.getIntentName(handlerInput.requestEnvelope) === 'NachrichtenIntent';
  },
  handle(handlerInput) {
    return answer(handlerInput, 'Was sind die wichtigsten Nachrichten von heute? Bitte nur die drei wichtigsten, kurz.');
  },
};

const HelpIntentHandler = {
  canHandle(handlerInput) {
    return Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest'
      && Alexa.getIntentName(handlerInput.requestEnvelope) === 'AMAZON.HelpIntent';
  },
  handle(handlerInput) {
    return handlerInput.responseBuilder
      .speak('Du kannst mir einfach eine Frage stellen, zum Beispiel: Wie wird das Wetter morgen? Oder: Was gibt es Neues? Wenn du fertig bist, sag Stopp.')
      .reprompt('Was möchtest du wissen?')
      .getResponse();
  },
};

const StopIntentHandler = {
  canHandle(handlerInput) {
    if (Alexa.getRequestType(handlerInput.requestEnvelope) !== 'IntentRequest') return false;
    const name = Alexa.getIntentName(handlerInput.requestEnvelope);
    return name === 'AMAZON.StopIntent' || name === 'AMAZON.CancelIntent' || name === 'AMAZON.NoIntent';
  },
  handle(handlerInput) {
    return handlerInput.responseBuilder.speak('Gerne. Bis bald!').withShouldEndSession(true).getResponse();
  },
};

// Anything Alexa could not match: ask again instead of ending the session.
const FallbackIntentHandler = {
  canHandle(handlerInput) {
    return Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest'
      && Alexa.getIntentName(handlerInput.requestEnvelope) === 'AMAZON.FallbackIntent';
  },
  handle(handlerInput) {
    return handlerInput.responseBuilder
      .speak('Das habe ich leider nicht verstanden. Stell deine Frage bitte noch einmal, zum Beispiel: Frage, wer hat gestern gespielt?')
      .reprompt('Was möchtest du wissen?')
      .getResponse();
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
    return handlerInput.responseBuilder
      .speak(ERROR_TEXT.other)
      .reprompt(REPROMPT)
      .getResponse();
  },
};

const builder = Alexa.SkillBuilders.custom()
  .addRequestHandlers(
    LaunchRequestHandler,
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

// Node.js 24+ on Lambda only supports async handlers (no callback), so invoke the skill directly.
const skill = builder.create();
exports.handler = async (event, context) => skill.invoke(event, context);
