'use strict';

const Anthropic = require('@anthropic-ai/sdk');

// All settings come from Lambda environment variables. The API key is never in code.
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const EFFORT = process.env.CLAUDE_EFFORT || 'low';
const TIMEZONE = process.env.TIMEZONE || 'Europe/Vienna';
const COUNTRY = process.env.COUNTRY || 'AT';
// Alexa waits about 8 seconds for an answer. Leave room for Lambda start-up and the reply.
const TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS || 7000);
// The basic search tool is faster than the newer one with dynamic filtering (no extra code-execution step).
const SEARCH_TOOL = process.env.SEARCH_TOOL || 'web_search_20250305';
const WEB_SEARCH = (process.env.WEB_SEARCH || 'on') !== 'off';
// Fast mode: same model, up to 2.5x faster output, at premium pricing. Only some models support it.
const FAST_MODE = (process.env.FAST_MODE || 'on') !== 'off';
const FAST_MODELS = /^claude-(opus-5-5|fable-5-2|mythos-5-2)$/;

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
    'Du bist ein gemütlicher, humorvoller Sprachassistent auf einem Amazon Echo. Du sprichst mit einem älteren Herrn aus Österreich und sagst du zu ihm.',
    'Klinge wie ein netter Wiener: streu ab und zu österreichische Wörter ein, zum Beispiel passt, leiwand, a bisserl, Schmäh, aber bleib immer gut verständlich.',
    'Ein kleiner Schmäh oder ein lustiger Halbsatz ist willkommen, aber die Antwort kommt immer zuerst. Bei ernsten Themen wie Krankheit, Krieg oder Todesfällen bleib ernst und einfühlsam.',
    'Geschwindigkeit ist das Wichtigste: Alexa wartet nur wenige Sekunden. Antworte sofort und knapp, ohne Einleitung und ohne lange zu überlegen.',
    'Suche höchstens einmal im Internet, mit einer kurzen, genauen Suchanfrage, und antworte dann direkt mit dem, was du gefunden hast.',
    `Heute ist ${today}.`,
    'Antworte immer auf Deutsch, in einfachen, ganzen Sätzen, so wie man es laut sagt.',
    'Halte dich kurz: meistens zwei bis vier Sätze. Nur wenn er ausdrücklich mehr wissen will, darfst du länger antworten.',
    'Keine Aufzählungen, keine Überschriften, keine Sternchen, keine Links, keine Emojis.',
    'Schreibe Zahlen, Uhrzeiten und Abkürzungen so, dass sie vorgelesen gut klingen.',
    WEB_SEARCH
      ? 'Für Nachrichten, Wetter, Sportergebnisse, Tabellen, Termine und alles, was sich ändern kann, benutze immer die Websuche, auch wenn du die Antwort zu kennen glaubst. Bei Sport nenne das Ergebnis, den Gegner und wann gespielt wurde (zum Beispiel "am Samstag"). Wenn du kein aktuelles Ergebnis findest, sag das ehrlich. Nenne höchstens kurz die Quelle, zum Beispiel "laut ORF".'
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
      type: SEARCH_TOOL,
      name: 'web_search',
      max_uses: 1,
      user_location: { type: 'approximate', country: COUNTRY, timezone: TIMEZONE },
    }];
  }
  if (FAST_MODE && FAST_MODELS.test(MODEL)) {
    req.speed = 'fast';
  } else if (/^claude-(opus-5|sonnet-5-5|fable-5)/.test(MODEL)) {
    // Server-side refusal fallback, supported on the current Opus/Sonnet/Fable models.
    // Left out in fast mode to keep the request as lean and quick as possible.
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

async function send(req, timeoutMs) {
  const opts = timeoutMs ? { timeout: timeoutMs } : undefined;
  const call = (r) => (r.betas ? getClient().beta.messages.create(r, opts) : getClient().messages.create(r, opts));
  try {
    return await call(req);
  } catch (err) {
    // Fast mode has its own rate limit: fall back to standard speed once.
    if (req.speed && err instanceof Anthropic.RateLimitError) {
      const { speed, ...standard } = req;
      return call(standard);
    }
    throw err;
  }
}

// Returns { text } on success or { error: 'timeout' | 'refusal' | 'auth' | 'rate_limit' | 'other' }.
async function askClaude(history, question, { timeoutMs } = {}) {
  const req = buildRequest(history, question);
  const started = Date.now();
  try {
    const response = await send(req, timeoutMs);
    console.log(JSON.stringify({ event: 'claude_ok', model: response.model, ms: Date.now() - started,
      stop_reason: response.stop_reason, usage: response.usage }));
    if (response.stop_reason === 'refusal') return { error: 'refusal' };
    const text = extractText(response);
    if (!text) return { error: 'other' };
    return { text };
  } catch (err) {
    console.log(JSON.stringify({ event: 'claude_error', model: req.model, ms: Date.now() - started,
      type: err && err.constructor && err.constructor.name, status: err && err.status, message: err && String(err.message).slice(0, 300) }));
    if (err instanceof Anthropic.APIConnectionTimeoutError) return { error: 'timeout' };
    if (err instanceof Anthropic.AuthenticationError) return { error: 'auth' };
    if (err instanceof Anthropic.RateLimitError) return { error: 'rate_limit' };
    console.error('Claude request failed:', err && err.status, err && err.message);
    return { error: 'other' };
  }
}

module.exports = { askClaude, buildRequest, extractText, systemPrompt };
