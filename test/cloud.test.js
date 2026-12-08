import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import createCloud from '../src/core/MideaCloud.ts';

const originalFetch = globalThis.fetch;
let calls;

function stubFetch(...responses) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    return typeof next === 'function' ? next() : next;
  };
}

beforeEach(() => {
  calls = [];
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('proxied cloud posts a JSON body and returns data', async () => {
  stubFetch(Response.json({ code: '0', data: { ok: 1 } }));
  const cloud = createCloud('user', 'pass', 'Midea SmartHome (MSmartHome)');

  assert.deepEqual(await cloud.apiRequest('/x', { a: 1 }), { ok: 1 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.equal(calls[0].init.body, JSON.stringify({ a: 1 }));
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test('simple cloud posts a form body and returns result', async () => {
  stubFetch(Response.json({ errorCode: '0', result: { ok: 2 } }));
  const cloud = createCloud('user', 'pass', 'NetHome Plus');

  assert.deepEqual(await cloud.apiRequest('/x', { a: '1' }), { ok: 2 });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].init.body instanceof URLSearchParams);
  assert.equal(calls[0].init.body.get('a'), '1');
  assert.ok(calls[0].init.body.get('sign'));
});

test('retries an HTTP error 3 times, then rejects with the status', async () => {
  stubFetch(() => new Response('boom', { status: 500, statusText: 'Internal Server Error' }));
  const cloud = createCloud('user', 'pass', 'Midea SmartHome (MSmartHome)');

  await assert.rejects(cloud.apiRequest('/x', {}), /HTTP 500 Internal Server Error/);
  assert.equal(calls.length, 3);
});

test('retries an API error code 3 times, then rejects', async () => {
  stubFetch(() => Response.json({ errorCode: '1', msg: 'nope' }));
  const cloud = createCloud('user', 'pass', 'NetHome Plus');

  await assert.rejects(cloud.apiRequest('/x', {}), /Error response from API/);
  assert.equal(calls.length, 3);
});

test('retries a non-JSON body, then succeeds', async () => {
  stubFetch(new Response('not json'), Response.json({ code: 0, data: 'ok' }));
  const cloud = createCloud('user', 'pass', 'Midea SmartHome (MSmartHome)');

  assert.equal(await cloud.apiRequest('/x', {}), 'ok');
  assert.equal(calls.length, 2);
});

test('getProtocolLua downloads and decrypts the hex-encoded file', async () => {
  const cloud = createCloud('user', 'pass', 'Midea SmartHome (MSmartHome)');
  const encrypted = cloud.security.encryptAESAppKey(Buffer.from('return 42', 'utf8')).toString('hex');
  stubFetch(Response.json({ code: '0', data: { url: 'https://example.invalid/lua' } }), new Response(encrypted));

  assert.equal(await cloud.getProtocolLua(0xac, 'serial'), 'return 42');
  assert.equal(calls[1].url, 'https://example.invalid/lua');
});
