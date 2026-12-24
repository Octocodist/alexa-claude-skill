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

function fakeStore() {
  const items = {};
  return {
    items,
    started: [],
    async startBackground(job) { this.started.push(job); items[job.sessionId] = { status: 'pending', question: job.question }; },
    async saveResult(id, question, r) { items[id] = { status: r.text ? 'done' : 'error', question, text: r.text, error: r.error }; },
    async getPending(id) { return items[id] || null; },
    async clearPending(id) { delete items[id]; },
  };
}

function loadHandler(fakeAsk, store = fakeStore()) {
  const claudePath = path.join(__dirname, '..', 'claude.js');
  require.cache[require.resolve(claudePath)] = { exports: { askClaude: fakeAsk } };
  delete require.cache[require.resolve('../index')];
  require('../pending').useStore(store);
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

test('timeout hands off to the background and "weiter" picks the answer up', async () => {
  const store = fakeStore();
  const handler = loadHandler(async () => ({ error: 'timeout' }), store);
  const res = await invoke(handler, envelope({ type: 'IntentRequest', intent: { name: 'NachrichtenIntent', slots: {} } }));
  assert.match(res.response.outputSpeech.ssml, /weiter/);
  assert.strictEqual(store.started.length, 1);
  assert.strictEqual(store.started[0].sessionId, 's');

  // The background run finishes...
  await store.saveResult('s', store.started[0].question, { text: 'Rapid hat 2:0 gewonnen.' });
  // ...and "weiter" reads it out and remembers it.
  const res2 = await invoke(handler, envelope({ type: 'IntentRequest', intent: { name: 'WeiterIntent', slots: {} } }));
  assert.match(res2.response.outputSpeech.ssml, /Rapid hat 2:0 gewonnen/);
  assert.strictEqual(res2.sessionAttributes.history.length, 2);
  assert.strictEqual(store.items.s, undefined);
});

test('"weiter" said as a free question also continues a pending answer', async () => {
  const store = fakeStore();
  await store.saveResult('s', 'frage', { text: 'Fertig.' });
  const handler = loadHandler(async () => { throw new Error('should not ask Claude'); }, store);
  const res = await invoke(handler, envelope({ type: 'IntentRequest', intent: { name: 'FrageIntent', slots: { frage: { name: 'frage', value: 'weiter' } } } }));
  assert.match(res.response.outputSpeech.ssml, /Fertig\./);
});

test('stop says Pfiat di', async () => {
  const handler = loadHandler(async () => ({ text: 'x' }));
  const res = await invoke(handler, envelope({ type: 'IntentRequest', intent: { name: 'AMAZON.StopIntent', slots: {} } }));
  assert.match(res.response.outputSpeech.ssml, /Pfiat di/);
  assert.strictEqual(res.response.shouldEndSession, true);
});

test('worker event saves the answer', async () => {
  const store = fakeStore();
  const handler = loadHandler(async (h, q) => ({ text: `Antwort auf ${q}` }), store);
  const out = await handler({ opaWorker: true, sessionId: 'abc', question: 'wie hat rapid gespielt', history: [] }, {});
  assert.deepStrictEqual(out, { ok: true });
  assert.strictEqual(store.items.abc.text, 'Antwort auf wie hat rapid gespielt');
});

test('launch greets in German', async () => {
  const handler = loadHandler(async () => ({ text: 'x' }));
  const res = await invoke(handler, envelope({ type: 'LaunchRequest' }));
  assert.match(res.response.outputSpeech.ssml, /Servus/);
});
