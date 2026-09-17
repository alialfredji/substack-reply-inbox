import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProtocolError, validateRequest, validateSubstackPath } from '../extension/protocol.js';
import { substackFetch } from '../extension/substack-fetch.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const validRequest = path => ({ type: 'request', id: 'request_1', path, timeout: 15_000 });
const rejects = value => assert.throws(value, error => error instanceof ProtocolError && error.code === 'INVALID_REQUEST');

test('manifest grants only the requested Chrome and Substack permissions', async () => {
  const manifest = JSON.parse(await readFile(join(ROOT, 'extension/manifest.json'), 'utf8'));
  assert.deepEqual(manifest.permissions, ['scripting', 'storage', 'alarms']);
  assert.deepEqual(manifest.host_permissions, ['https://substack.com/*']);
  assert.equal(manifest.minimum_chrome_version, '120');
  assert.equal(JSON.stringify(manifest).includes('cookies'), false);
});

test('request validator accepts only canonical read endpoints', () => {
  const after = '2026-09-06T08:10:11.000Z';
  for (const path of [
    '/api/v1/user/profile/self',
    '/api/v1/activity-feed-web?filter=replies-and-mentions',
    `/api/v1/activity-feed-web?filter=replies-and-mentions&after=${encodeURIComponent(after)}`,
    '/api/v1/reader/comment/123',
    '/api/v1/reader/comment/123/replies',
  ]) {
    assert.equal(validateSubstackPath(path), path);
    assert.deepEqual(validateRequest(validRequest(path)), { id: 'request_1', path, timeout: 15_000 });
  }
});

test('request validator rejects other hosts, mutations, traversal, fragments, and query drift', () => {
  for (const path of [
    'https://substack.com/api/v1/user/profile/self',
    '//example.com/api/v1/user/profile/self',
    '/api/v1/user/profile/self#secret',
    '/api/v1/reader/comment/../profile/self',
    '/api/v1/reader/comment/%2e%2e/profile/self',
    '/api/v1/reader/comment/0123',
    '/api/v1/reader/comment/123?extra=true',
    '/api/v1/reader/comment/123/like',
    '/api/v1/activity-feed-web',
    '/api/v1/activity-feed-web?filter=all',
    '/api/v1/activity-feed-web?filter=replies-and-mentions&filter=replies-and-mentions',
    '/api/v1/activity-feed-web?after=2026-09-06T08%3A10%3A11.000Z&filter=replies-and-mentions',
    '/api/v1/activity-feed-web?filter=replies-and-mentions&after=yesterday',
  ]) rejects(() => validateSubstackPath(path));
  rejects(() => validateRequest({ ...validRequest('/api/v1/user/profile/self'), timeout: 15_001 }));
  rejects(() => validateRequest({ ...validRequest('/api/v1/user/profile/self'), method: 'POST' }));
});

test('injected fetch refuses a tab that navigated away before execution', async () => {
  const originalLocation = globalThis.location;
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.location = { origin: 'https://example.com' };
  globalThis.fetch = async () => { called = true; };
  try {
    assert.deepEqual(await substackFetch('/api/v1/user/profile/self', 100), { ok: false, error: 'WRONG_ORIGIN' });
    assert.equal(called, false);
  } finally {
    globalThis.location = originalLocation;
    globalThis.fetch = originalFetch;
  }
});

test('injected fetch returns status and parsed JSON without exposing response headers', async () => {
  const originalLocation = globalThis.location;
  const originalFetch = globalThis.fetch;
  globalThis.location = { origin: 'https://substack.com' };
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'include');
    assert.equal(options.redirect, 'error');
    return new Response(JSON.stringify({ id: 42 }), { status: 200, headers: { 'x-secret': 'hidden' } });
  };
  try {
    assert.deepEqual(await substackFetch('/api/v1/user/profile/self', 100), { ok: true, status: 200, data: { id: 42 } });
  } finally {
    globalThis.location = originalLocation;
    globalThis.fetch = originalFetch;
  }
});

test('injected fetch rejects a declared response over eight megabytes', async () => {
  const originalLocation = globalThis.location;
  const originalFetch = globalThis.fetch;
  globalThis.location = { origin: 'https://substack.com' };
  globalThis.fetch = async () => new Response('{}', { headers: { 'content-length': '8000001' } });
  try {
    assert.deepEqual(await substackFetch('/api/v1/user/profile/self', 100), { ok: false, error: 'RESPONSE_TOO_LARGE' });
  } finally {
    globalThis.location = originalLocation;
    globalThis.fetch = originalFetch;
  }
});

test('injected fetch stops an oversized streamed response and enforces its abort timeout', async () => {
  const originalLocation = globalThis.location;
  const originalFetch = globalThis.fetch;
  globalThis.location = { origin: 'https://substack.com' };
  try {
    globalThis.fetch = async () => new Response(new Uint8Array(8_000_001));
    assert.deepEqual(await substackFetch('/api/v1/user/profile/self', 100), { ok: false, error: 'RESPONSE_TOO_LARGE' });

    globalThis.fetch = async (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('timed out', 'AbortError')), { once: true });
    });
    assert.deepEqual(await substackFetch('/api/v1/user/profile/self', 1), { ok: false, error: 'FETCH_TIMEOUT' });
  } finally {
    globalThis.location = originalLocation;
    globalThis.fetch = originalFetch;
  }
});
