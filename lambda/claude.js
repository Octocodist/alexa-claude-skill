'use strict';

const Anthropic = require('@anthropic-ai/sdk');

// All settings come from Lambda environment variables. The API key is never in code.
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const EFFORT = process.env.CLAUDE_EFFORT || 'low';
const TIMEZONE = process.env.TIMEZONE || 'Europe/Zurich';
const COUNTRY = process.env.COUNTRY || 'CH';
// Alexa waits about 8 seconds for an answer. Leave room for Lambda start-up and the reply.
const TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS || 6500);
const WEB_SEARCH = (process.env.WEB_SEARCH || 'on') !== 'off';

let client;
function getClient() {
  if (!client) {
    // Reads ANTHROPIC_API_KEY from the environment. No retries: there is no time for them.
    client = new Anthropic({ maxRetries: 0, timeout: TIMEOUT_MS });
  }
  return client;
}

function systemPrompt(now = new Date()) {
  const today = now.toLocaleDateString('de-DE', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: TIMEZONE,
  });
  return [
    'Du bist ein freundlicher Sprachassistent auf einem Amazon Echo. Du sprichst mit einem älteren Herrn.',
    `Heute ist ${today}.`,
    'Antworte immer auf Deutsch, in einfachen, ganzen Sätzen, so wie man es laut sagt.',
    'Halte dich kurz: meistens zwei bis vier Sätze. Nur wenn er ausdrücklich mehr wissen will, darfst du länger antworten.',
    'Keine Aufzählungen, keine Überschriften, keine Sternchen, keine Links, keine Emojis.',
    'Schreibe Zahlen, Uhrzeiten und Abkürzungen so, dass sie vorgelesen gut klingen.',
    WEB_SEARCH
      ? 'Für Nachrichten, Wetter, Sportergebnisse, Tabellen, Termine und alles, was sich ändern kann, benutze immer die Websuche, auch wenn du die Antwort zu kennen glaubst. Bei Sport nenne das Ergebnis, den Gegner und wann gespielt wurde (zum Beispiel "am Samstag"). Wenn du kein aktuelles Ergebnis findest, sag das ehrlich. Nenne höchstens kurz die Quelle, zum Beispiel "laut SRF".'
      : 'Du hast keinen Internetzugang. Sag ehrlich, wenn du etwas Aktuelles nicht weisst.',
    'Wenn du etwas nicht sicher weisst, sag das ehrlich, statt zu raten.',
    'Bei Fragen zu Gesundheit, Medikamenten oder Geld gib eine kurze, vorsichtige Auskunft und empfiehl, mit dem Arzt, der Apotheke oder der Familie zu sprechen.',
  ].join('\n');
}

function buildRequest(history, question) {
  const req = {
    model: MODEL,
    max_tokens: 2048,
    system: systemPrompt(),
    output_config: { effort: EFFORT },
    messages: [...history, { role: 'user', content: question }],
  };
  if (WEB_SEARCH) {
    req.tools = [{
      type: 'web_search_20260318',
      name: 'web_search',
      max_uses: 2,
      user_location: { type: 'approximate', country: COUNTRY, timezone: TIMEZONE },
    }];
  }
  // Server-side refusal fallback, supported on the current Opus/Sonnet/Fable models.
  if (/^claude-(opus-5|sonnet-5-5|fable-5)/.test(MODEL)) {
    req.betas = ['server-side-fallback-2026-07-01'];
    req.fallbacks = 'default';
  }
  return req;
}

function extractText(response) {
  return (response.content || [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
}

// Returns { text } on success or { error: 'timeout' | 'refusal' | 'auth' | 'rate_limit' | 'other' }.
async function askClaude(history, question) {
  const req = buildRequest(history, question);
  try {
    const response = req.betas
      ? await getClient().beta.messages.create(req)
      : await getClient().messages.create(req);
    if (response.stop_reason === 'refusal') return { error: 'refusal' };
    const text = extractText(response);
    if (!text) return { error: 'other' };
    return { text };
  } catch (err) {
    if (err instanceof Anthropic.APIConnectionTimeoutError) return { error: 'timeout' };
    if (err instanceof Anthropic.AuthenticationError) return { error: 'auth' };
    if (err instanceof Anthropic.RateLimitError) return { error: 'rate_limit' };
    console.error('Claude request failed:', err && err.status, err && err.message);
    return { error: 'other' };
  }
}

module.exports = { askClaude, buildRequest, extractText, systemPrompt };
