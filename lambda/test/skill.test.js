'use strict';
for (const k of ['FAST_MODE', 'SEARCH_TOOL', 'CLAUDE_MODEL', 'CLAUDE_EFFORT', 'CLAUDE_TIMEOUT_MS', 'WEB_SEARCH', 'TIMEZONE', 'COUNTRY']) delete process.env[k];
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { toSpeech, limitLength } = require('../speech');
const { buildRequest, extractText } = require('../claude');

test('toSpeech strips markdown, urls and escapes ssml', () => {
  const out = toSpeech('# Titel\n- **Punkt** eins\n[SRF](https://srf.ch) sagt <ja> & nein https://x.y/z');
  assert.strictEqual(out, 'Titel Punkt eins SRF sagt &lt;ja&gt; &amp; nein');
});

test('limitLength cuts at sentence end', () => {
  assert.strictEqual(limitLength('Eins. Zwei. Drei.', 12), 'Eins. Zwei.');
});

test('buildRequest uses web search, effort and history', () => {
  const req = buildRequest([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }], 'Frage?');
  assert.strictEqual(req.model, 'claude-opus-5-5');
  assert.strictEqual(req.output_config.effort, 'low');
  assert.strictEqual(req.tools[0].type, 'web_search_20250305');
  assert.strictEqual(req.messages.length, 3);
  assert.strictEqual(req.speed, 'fast');
  assert.strictEqual(req.tools[0].max_uses, 1);
  assert.ok(!('thinking' in req));
});

test('extractText joins text blocks only', () => {
  assert.strictEqual(extractText({ content: [
    { type: 'server_tool_use' }, { type: 'text', text: 'Hallo ' }, { type: 'web_search_tool_result' }, { type: 'text', text: 'Welt' },
  ] }), 'Hallo Welt');
});

function envelope(request, attributes = {}) {
  return {
    version: '1.0',
    session: { new: false, sessionId: 's', application: { applicationId: 'app' }, attributes, user: { userId: 'u' } },
    context: { System: { application: { applicationId: 'app' }, user: { userId: 'u' }, apiEndpoint: 'https://api.eu.amazonalexa.com', apiAccessToken: 't' } },
    request: { requestId: 'r1', locale: 'de-DE', timestamp: new Date().toISOString(), ...request },
  };
}

function loadHandler(fakeAsk) {
  const claudePath = path.join(__dirname, '..', 'claude.js');
  require.cache[require.resolve(claudePath)] = { exports: { askClaude: fakeAsk } };
  delete require.cache[require.resolve('../index')];
  return require('../index').handler;
}

function invoke(handler, env) {
  assert.strictEqual(handler.length, 2, 'handler must be async (event, context), no callback');
  return handler(env, {});
}

test('FrageIntent answers and keeps history', async () => {
  const calls = [];
  const handler = loadHandler(async (history, q) => { calls.push([history.length, q]); return { text: '**Bern** ist die Hauptstadt.' }; });
  const res = await invoke(handler, envelope({ type: 'IntentRequest', intent: { name: 'FrageIntent', slots: { frage: { name: 'frage', value: 'was ist die hauptstadt der schweiz' } } } }));
  assert.match(res.response.outputSpeech.ssml, /Bern ist die Hauptstadt\./);
  assert.strictEqual(res.response.shouldEndSession, false);
  assert.strictEqual(res.sessionAttributes.history.length, 2);
  assert.deepStrictEqual(calls, [[0, 'was ist die hauptstadt der schweiz']]);
});

test('timeout gives a friendly message', async () => {
  const handler = loadHandler(async () => ({ error: 'timeout' }));
  const res = await invoke(handler, envelope({ type: 'IntentRequest', intent: { name: 'NachrichtenIntent', slots: {} } }));
  assert.match(res.response.outputSpeech.ssml, /zu lange gedauert/);
});

test('launch greets in German', async () => {
  const handler = loadHandler(async () => ({ text: 'x' }));
  const res = await invoke(handler, envelope({ type: 'LaunchRequest' }));
  assert.match(res.response.outputSpeech.ssml, /Was möchtest du wissen/);
});
