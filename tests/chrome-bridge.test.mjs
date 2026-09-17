import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import http from 'node:http';
import { WebSocket } from 'ws';
import { ChromeBridge } from '../src/chrome-bridge.mjs';

const SELF = '/api/v1/user/profile/self';
const ORIGIN = `chrome-extension://${'a'.repeat(32)}`;
async function harness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'reply-inbox-bridge-'));
  const tokenFile = join(dir, 'pairing-token');
  const server = http.createServer((req, res) => res.end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const bridge = new ChromeBridge({ tokenFile });
  bridge.attach(server, { port });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    bridge.close();
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  const connect = async (headers = {}) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/extension-bridge`, { origin: headers.Origin ?? ORIGIN, headers });
    socket.on('error', () => {});
    sockets.push(socket);
    await once(socket, 'open');
    return socket;
  };
  const pair = async () => {
    const socket = await connect();
    const ready = next(socket);
    socket.send(JSON.stringify({ type: 'auth', token: bridge.getPairing().token }));
    assert.deepEqual(await ready, { type: 'ready' });
    return socket;
  };
  return { bridge, connect, pair, tokenFile, port };
}
async function next(socket) { const [bytes] = await once(socket, 'message'); return JSON.parse(bytes.toString()); }

test('pairing token is private and persistent; invalid authentication cannot connect', async t => {
  const h = await harness(t);
  const { token, port } = h.bridge.getPairing();
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(port, h.port);
  assert.equal(statSync(h.tokenFile).mode & 0o777, 0o600);
  const restarted = new ChromeBridge({ tokenFile: h.tokenFile });
  assert.equal(restarted.getPairing().token, token);
  restarted.close();
  const socket = await h.connect();
  const closed = once(socket, 'close');
  socket.send(JSON.stringify({ type: 'auth', token: 'wrong' }));
  assert.equal((await closed)[0], 1008);
  assert.equal(h.bridge.connected, false);
  await assert.rejects(h.bridge.request(SELF), { code: 'BRIDGE_OFFLINE' });
});

test('only direct local extension origins may upgrade, with no proxy headers', async t => {
  const h = await harness(t);
  for (const headers of [
    { Origin: 'https://substack.com' }, { Origin: 'null' }, { Origin: 'chrome-extension://invalid' },
    { Host: 'inbox.example' }, { Host: `127.0.0.1:${h.port + 1}` },
    { 'X-Forwarded-For': '127.0.0.1' }, { 'X-Forwarded-Host': `localhost:${h.port}` },
    { 'X-Forwarded-Proto': 'http' }, { 'CF-Connecting-IP': '127.0.0.1' }, { Forwarded: 'for=127.0.0.1' },
  ]) await assert.rejects(h.connect(headers), /403/);
  assert.equal(h.bridge.connected, false);
  const socket = await h.pair();
  assert.equal(h.bridge.connected, true);
  const pong = next(socket);
  socket.send(JSON.stringify({ type: 'ping' }));
  assert.deepEqual(await pong, { type: 'pong' });
});

test('roundtrip accepts collector reads and rejects arbitrary URLs, write endpoints and extra queries', async t => {
  const h = await harness(t);
  const socket = await h.pair();
  for (const path of [SELF, '/api/v1/reader/comment/12', '/api/v1/reader/comment/12/replies', '/api/v1/activity-feed-web?filter=replies-and-mentions&after=2026-09-05T00%3A00%3A00.000Z']) {
    const command = next(socket);
    const result = h.bridge.request(path, { timeout: 900 });
    const message = await command;
    assert.equal(message.type, 'request');
    assert.equal(message.path, path);
    assert.equal(message.timeout, 900);
    socket.send(JSON.stringify({ type: 'response', id: message.id, result: { status: 200, data: { id: 12, name: 'Fixture' } } }));
    assert.deepEqual(await result, { status: 200, data: { id: 12, name: 'Fixture' } });
  }
  for (const path of ['https://substack.com' + SELF, '//evil.example', '/api/v1/comment/12/reaction', SELF + '?x=1', '/api/v1/reader/comment/12/../13', '/api/v1/activity-feed-web?filter=all', '/api/v1/activity-feed-web?filter=replies-and-mentions&url=https://evil.example', '/api/v1/activity-feed-web?filter=replies-and-mentions&filter=all', '/api/v1/activity-feed-web?filter=replies-and-mentions&after=bad', '/api/v1/activity-feed-web?filter=replies-and-mentions#bad']) {
    await assert.rejects(h.bridge.request(path), { code: 'INVALID_REQUEST' });
  }
});

test('extension failures are sanitized and malformed envelopes cannot become source data', async t => {
  const h = await harness(t);
  const socket = await h.pair();
  for (const [response, code] of [
    [{ error: 'NO_SUBSTACK_TAB' }, 'NO_SUBSTACK_TAB'],
    [{ error: 'secret cookie or URL must not leak' }, 'UPSTREAM_UNAVAILABLE'],
    [{ result: { status: '200', data: {} } }, 'UPSTREAM_UNAVAILABLE'],
    [{ result: { status: 200 } }, 'UPSTREAM_UNAVAILABLE'],
    [{ result: { status: 200, data: 'secret raw HTML' } }, 'UPSTREAM_UNAVAILABLE'],
  ]) {
    const command = next(socket);
    const result = h.bridge.request(SELF);
    const rejection = assert.rejects(result, error => error.code === code && !/secret/.test(error.message));
    socket.send(JSON.stringify({ type: 'response', id: (await command).id, ...response }));
    await rejection;
  }
});

test('a second Chrome profile cannot replace an authenticated connection', async t => {
  const h = await harness(t);
  const original = await h.pair();
  const other = await h.connect();
  const closed = once(other, 'close');
  other.send(JSON.stringify({ type: 'auth', token: h.bridge.getPairing().token }));
  assert.equal((await closed)[0], 1008);
  assert.equal(h.bridge.connected, true);
  const pong = next(original);
  original.send(JSON.stringify({ type: 'ping' }));
  assert.deepEqual(await pong, { type: 'pong' });
});

test('timeouts, disconnects and connection limits release pending requests', async t => {
  const h = await harness(t);
  const socket = await h.pair();
  await assert.rejects(h.bridge.request(SELF, { timeout: 20 }), { code: 'TIMEOUT' });
  const pending = Array.from({ length: 5 }, () => h.bridge.request(SELF));
  const rejected = pending.map(promise => assert.rejects(promise, { code: 'BRIDGE_OFFLINE' }));
  await assert.rejects(h.bridge.request(SELF), { code: 'BUSY' });
  socket.close();
  await Promise.all(rejected);
  assert.equal(h.bridge.connected, false);
  assert.equal(h.bridge.pending.size, 0);
});

test('rotation closes sessions, rejects pending reads and revokes the persisted token', async t => {
  const h = await harness(t);
  const socket = await h.pair();
  const old = h.bridge.getPairing().token;
  const closed = once(socket, 'close');
  const pending = assert.rejects(h.bridge.request(SELF), { code: 'BRIDGE_OFFLINE' });
  const rotated = h.bridge.disconnect();
  await pending;
  await closed;
  assert.notEqual(rotated.token, old);
  assert.equal(readFileSync(h.tokenFile, 'utf8').trim(), rotated.token);
  assert.equal(statSync(h.tokenFile).mode & 0o777, 0o600);
  const other = await h.connect();
  const rejected = once(other, 'close');
  other.send(JSON.stringify({ type: 'auth', token: old }));
  assert.equal((await rejected)[0], 1008);
  await h.pair();
});

test('unauthenticated sockets expire without holding a browser connection', async t => {
  const h = await harness(t);
  const socket = await h.connect();
  const serverClosed = once([...h.bridge.sockets][0], 'close');
  await once(socket, 'close');
  await serverClosed;
  assert.equal(h.bridge.connected, false);
  assert.equal(h.bridge.sockets.size, 0);
});
