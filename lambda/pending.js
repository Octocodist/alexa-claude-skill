'use strict';

// Slow answers ("weiter" mode).
// When Claude can't answer within Alexa's ~8 seconds, the skill hands the question to a
// background run of this same Lambda (async invoke). That run writes the answer to DynamoDB,
// and the next "weiter" picks it up.

const TABLE = process.env.ANSWER_TABLE || 'opa-antworten';
const TTL_SECONDS = 15 * 60;

let ddb;
let lambda;
let cmds;

// The AWS SDK v3 ships with the Lambda Node.js runtime, so it is not bundled in the zip.
function aws() {
  if (!cmds) {
    const dynamo = require('@aws-sdk/client-dynamodb');
    const lam = require('@aws-sdk/client-lambda');
    ddb = new dynamo.DynamoDBClient({});
    lambda = new lam.LambdaClient({});
    cmds = { ...dynamo, InvokeCommand: lam.InvokeCommand };
  }
  return { ddb, lambda, cmds };
}

// For tests: replace the store with an in-memory fake.
let override;
function useStore(store) {
  override = store;
}

async function startBackground({ sessionId, question, history }) {
  if (override) return override.startBackground({ sessionId, question, history });
  const { ddb: db, lambda: lam, cmds: c } = aws();
  const ttl = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  await db.send(new c.PutItemCommand({
    TableName: TABLE,
    Item: { pk: { S: sessionId }, status: { S: 'pending' }, question: { S: question }, ttl: { N: String(ttl) } },
  }));
  await lam.send(new c.InvokeCommand({
    FunctionName: process.env.AWS_LAMBDA_FUNCTION_NAME,
    InvocationType: 'Event',
    Payload: Buffer.from(JSON.stringify({ opaWorker: true, sessionId, question, history })),
  }));
}

async function saveResult(sessionId, question, result) {
  if (override) return override.saveResult(sessionId, question, result);
  const { ddb: db, cmds: c } = aws();
  const ttl = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  const item = {
    pk: { S: sessionId },
    status: { S: result.text ? 'done' : 'error' },
    question: { S: question },
    ttl: { N: String(ttl) },
  };
  if (result.text) item.text = { S: result.text };
  if (result.error) item.error = { S: result.error };
  await db.send(new c.PutItemCommand({ TableName: TABLE, Item: item }));
}

// Returns null, or { status: 'pending' | 'done' | 'error', question, text?, error? }.
async function getPending(sessionId) {
  if (override) return override.getPending(sessionId);
  const { ddb: db, cmds: c } = aws();
  const out = await db.send(new c.GetItemCommand({ TableName: TABLE, Key: { pk: { S: sessionId } }, ConsistentRead: true }));
  if (!out.Item) return null;
  const it = out.Item;
  return {
    status: it.status && it.status.S,
    question: it.question && it.question.S,
    text: it.text && it.text.S,
    error: it.error && it.error.S,
  };
}

async function clearPending(sessionId) {
  if (override) return override.clearPending(sessionId);
  const { ddb: db, cmds: c } = aws();
  await db.send(new c.DeleteItemCommand({ TableName: TABLE, Key: { pk: { S: sessionId } } }));
}

// Waits up to waitMs for a pending answer to finish.
async function waitForResult(sessionId, waitMs) {
  const until = Date.now() + waitMs;
  let item = await getPending(sessionId);
  while (item && item.status === 'pending' && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 400));
    item = await getPending(sessionId);
  }
  return item;
}

module.exports = { startBackground, saveResult, getPending, clearPending, waitForResult, useStore };
