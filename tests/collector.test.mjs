import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SubstackCollector, normalizeActivity, normalizeThread } from '../src/collector.mjs';

const now = Date.parse('2026-09-06T10:00:00Z');
const incoming = { id: 20, user_id: 2, user: { name: 'Reader' }, body: 'A question?', date: '2026-09-05T10:00:00Z', ancestor_path: '10', children_count: 0 };
const page = (extra = {}) => ({ activityItems: [{ id: 100, user_id: 1, type: 'comment_reply', comment_id: 20, created_at: incoming.date, updated_at: incoming.date }], comments: [incoming], feedItemComments: [], ...extra });
const fixture = (overrides = {}) => {
  const calls = [];
  const transport = async path => {
    calls.push(path);
    if (overrides[path]) return typeof overrides[path] === 'function' ? overrides[path]() : overrides[path];
    if (path === '/api/v1/user/profile/self') return { status: 200, data: { id: 1, name: 'Owner' } };
    if (path.includes('after=')) return { status: 200, data: page({ activityItems: [] }) };
    if (path.startsWith('/api/v1/activity-feed-web?')) return { status: 200, data: page() };
    if (path.endsWith('/replies')) return { status: 200, data: { rootComment: incoming, commentBranches: [] } };
    return { status: 200, data: { item: { comment: incoming, parentComments: [{ id: 10, user_id: 1 }] } } };
  };
  return { calls, collector: new SubstackCollector({ profileDir: join(tmpdir(), 'unused-fixture-profile'), transport, wait: async () => {}, now: () => now }) };
};

test('status only verifies identity and never collects activity', async () => {
  const { collector, calls } = fixture();
  assert.deepEqual(await collector.status(), { state: 'connected', accountId: '1', displayName: 'Owner' });
  assert.deepEqual(calls, ['/api/v1/user/profile/self']);
});
test('an anonymous or malformed self response is never a verified connection', async () => {
  for (const data of [{}, { id: 0, name: 'Visitor' }, { id: 1 }]) {
    const { collector } = fixture({ '/api/v1/user/profile/self': { status: 200, data } });
    assert.equal((await collector.status()).state, 'disconnected');
    await assert.rejects(collector.collect(), { code: 'AUTH_REQUIRED' });
  }
});
test('joined activity maps incoming comments, preserves likes, and drops self and reaction events', () => {
  const p = page();
  p.comments[0] = { ...incoming, reaction: '❤' };
  p.activityItems.push({ ...p.activityItems[0], type: 'comment_like' });
  assert.equal(normalizeActivity(p, '1').candidates.length, 1);
  assert.equal(normalizeActivity(p, '1').candidates[0].liked, true);
  assert.equal(normalizeActivity(p, '2').candidates.length, 0);
});
test('joined activity carries the commenter and source note context needed by the UI', () => {
  const p = page();
  p.comments[0] = { ...incoming, user: { name: 'Reader', handle: 'reader', photo_url: 'https://substackcdn.com/avatar.jpg' } };
  p.feedItemComments = [{ comment: p.comments[0], parentComments: [{ id: 10, user_id: 1, body: 'The note I originally wrote.' }] }];
  const [candidate] = normalizeActivity(p, '1').candidates;
  assert.equal(candidate.authorHandle, 'reader');
  assert.equal(candidate.authorAvatar, 'https://substackcdn.com/avatar.jpg');
  assert.equal(candidate.sourceTitle, 'Your note or comment');
  assert.equal(candidate.sourceBody, 'The note I originally wrote.');
});
test('unfamiliar response shape is not silently interpreted as empty', () => {
  assert.throws(() => normalizeActivity({ items: [] }, '1'), { code: 'SOURCE_CHANGED' });
  assert.equal(normalizeActivity(page({ comments: [] }), '1').unmapped, 1);
});
test('unknown event relevance remains ambiguous', () => {
  const p = page(); p.activityItems[0].type = 'new_unknown_event';
  assert.equal(normalizeActivity(p, '1').candidates[0].relevant, null);
});
test('notification recipient and reply wording alone do not prove directed relevance', () => {
  const result = normalizeActivity(page(), '1');
  assert.equal(result.candidates[0].relevant, null);
  assert.equal(result.candidates[0].url, null);
});
test('complete empty reply tree requires matching root and explicit zero count', () => {
  const candidate = { commentId: '20' };
  assert.equal(normalizeThread({ rootComment: incoming, commentBranches: [] }, candidate).threadComplete, true);
  for (const root of [{ ...incoming, children_count: undefined }, { ...incoming, id: 99 }, { ...incoming, children_count: 2 }]) {
    assert.equal(normalizeThread({ rootComment: root, commentBranches: [] }, candidate).threadComplete, false);
  }
});
test('live-observed reply shape uses detail count because rootComment omits it', () => {
  const candidate = { commentId: '87345459' };
  const detail = { id: 87345459, children_count: 0 };
  const response = { rootComment: { id: 87345459 }, commentBranches: [], moreBranches: 0, nextCursor: null, automodHiddenBranches: [] };
  assert.equal(normalizeThread(response, candidate, detail).threadComplete, true);
  response.moreBranches = 1;
  assert.equal(normalizeThread(response, candidate, detail).threadComplete, false);
  response.moreBranches = 0;
  response.automodHiddenBranches = [{}];
  assert.equal(normalizeThread(response, candidate, detail).threadComplete, false);
});
test('malformed branches never establish an empty complete thread', () => {
  const response = { rootComment: incoming, commentBranches: [{}] };
  assert.equal(normalizeThread(response, { commentId: '20' }).threadComplete, false);
});
test('validated feed author handles produce the observed Substack Note URL form', () => {
  const p = page({ comments: [{ ...incoming, type: 'feed', handle: 'reader' }] });
  assert.equal(normalizeActivity(p, '1').candidates[0].url, 'https://substack.com/@reader/note/c-20');
  p.comments[0].handle = 'bad/path';
  assert.equal(normalizeActivity(p, '1').candidates[0].url, null);
});
test('direct and sibling replies preserve actual parent identity, continuation prevents complete claim', () => {
  const payload = { rootComment: { ...incoming, children_count: 2 }, commentBranches: [{ comment: { id: 21, user_id: 1, parent_id: 20, date: incoming.date }, descendantComments: [{ id: 22, user_id: 1, ancestor_path: '10.20.21', date: incoming.date }] }] };
  const result = normalizeThread(payload, { commentId: '20' });
  assert.equal(result.threadComplete, true);
  assert.deepEqual(result.replies.map(r => r.parentId), ['20', '21']);
  payload.nextCursor = 'more';
  assert.equal(normalizeThread(payload, { commentId: '20' }).threadComplete, false);
});
test('manual collection paginates with encoded timestamp and verifies identity before and after', async () => {
  const { collector, calls } = fixture();
  const result = await collector.collect();
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].threadComplete, true);
  assert.equal(result.coverage.complete, true);
  assert.equal(result.activityComplete, true);
  assert.equal(result.latestActivityAt, '2026-09-05T10:00:00.000Z');
  assert.ok(calls.some(path => path.includes('after=2026-09-05T09%3A59%3A59.999Z')));
  assert.equal(calls.filter(p => p.endsWith('/profile/self')).length, 2);
});
test('collection globally sequences request pacing across concurrent thread workers', async () => {
  let activeWaits = 0;
  let maximumWaits = 0;
  const { collector } = fixture();
  collector.wait = async () => {
    activeWaits++;
    maximumWaits = Math.max(maximumWaits, activeWaits);
    await new Promise(resolve => queueMicrotask(resolve));
    activeWaits--;
  };
  await collector.collect();
  assert.equal(maximumWaits, 1);
});
test('a known direct reply with zero children needs no per-comment network reads', async () => {
  const direct = page({
    more: false,
    feedItemComments: [{ comment: incoming, parentComments: [{ id: 10, user_id: 1, body: 'Owner note' }] }],
  });
  const { collector, calls } = fixture({ '/api/v1/activity-feed-web?filter=replies-and-mentions': { status: 200, data: direct } });
  const result = await collector.collect();
  assert.equal(result.candidates[0].threadComplete, true);
  assert.equal(calls.some(path => path.startsWith('/api/v1/reader/comment/')), false);
});
test('incremental collection stops at the previous watermark overlap and reports candidates as checked', async () => {
  const checked = [];
  const { collector, calls } = fixture();
  const result = await collector.collect({ since: '2026-09-05T10:06:00.000Z', onCandidate: candidate => checked.push(candidate.commentId) });
  assert.equal(result.incremental, true);
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(checked, []);
  assert.equal(calls.some(path => path.includes('after=')), false);
  assert.match(result.coverage.message, /previous refresh/);

  const newer = page();
  newer.activityItems[0].updated_at = '2026-09-05T10:10:00.000Z';
  const second = fixture({ '/api/v1/activity-feed-web?filter=replies-and-mentions': {status:200,data:newer} });
  const seen=[];
  const next=await second.collector.collect({since:'2026-09-05T10:05:00.000Z',onCandidate:c=>seen.push(c.commentId)});
  assert.deepEqual(seen,['20']);
  assert.equal(next.candidates.length,1);
});
test('bounded pagination retains candidate and reports partial coverage', async () => {
  const { collector } = fixture();
  const result = await collector.collect({ maxPages: 1 });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.coverage.complete, false);
  assert.equal(result.activityComplete, false);
  assert.match(result.coverage.message, /scan limit reached/);
});
test('gated article or unavailable reply branch remains reviewable', async () => {
  const { collector } = fixture({
    '/api/v1/reader/comment/20': { status: 200, data: { item: { comment: { ...incoming, children_count: 1 }, parentComments: [{ id: 10, user_id: 1 }] } } },
    '/api/v1/reader/comment/20/replies': { status: 403, data: {} },
  });
  const result = await collector.collect();
  assert.equal(result.candidates[0].threadComplete, false);
  assert.equal(result.coverage.complete, false);
  assert.match(result.candidates[0].unavailableReason, /denied/);
});
test('rate limits during enrichment preserve activity and its completed window', async () => {
  const { collector, calls } = fixture({
    '/api/v1/reader/comment/20': { status: 200, data: { item: { comment: { ...incoming, children_count: 1 }, parentComments: [{ id: 10, user_id: 1 }] } } },
    '/api/v1/reader/comment/20/replies': { status: 429, data: {} },
  });
  const result = await collector.collect();
  assert.equal(calls.filter(p => p.endsWith('/replies')).length, 1);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].threadComplete, false);
  assert.equal(result.activityComplete, true);
  assert.equal(result.verificationPaused, true);
  assert.match(result.coverage.message, /paused thread verification/);
  assert.equal(collector.busy, false);
});
test('a rate limit before activity is available still aborts without inventing an empty inbox', async () => {
  const { collector } = fixture({ '/api/v1/activity-feed-web?filter=replies-and-mentions': { status: 429, data: {} } });
  await assert.rejects(collector.collect(), { code: 'RATE_LIMITED' });
});
test('account change aborts the entire result', async () => {
  let count = 0;
  const { collector } = fixture({ '/api/v1/user/profile/self': () => ({ status: 200, data: { id: ++count, name: 'Account' } }) });
  await assert.rejects(collector.collect(), { code: 'ACCOUNT_CHANGED' });
});
test('transport errors are sanitized and never echo secrets', async () => {
  const collector = new SubstackCollector({ profileDir: '/tmp/fixture', transport: async () => { throw new Error('cookie=session-secret'); } });
  const status = await collector.status();
  assert.equal(status.state, 'error');
  assert.doesNotMatch(status.message, /secret|cookie/);
});
test('new profile status is disconnected without importing or launching Playwright', async () => {
  const root = await mkdtemp(join(tmpdir(), 'reply-collector-'));
  try {
    const collector = new SubstackCollector({ profileDir: join(root, 'new-profile') });
    assert.equal((await collector.status()).state, 'disconnected');
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true }); }
});
test('disconnect never deletes an unowned nonempty profile directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'reply-collector-'));
  try {
    await writeFile(join(root, 'keep.txt'), 'do not delete');
    const collector = new SubstackCollector({ profileDir: root });
    await assert.rejects(collector.disconnect(), { code: 'PROFILE_UNSAFE' });
    assert.equal(await readFile(join(root, 'keep.txt'), 'utf8'), 'do not delete');
  } finally { await rm(root, { recursive: true }); }
});
test('everyday Chrome profile paths are rejected', () => {
  assert.throws(() => new SubstackCollector({ profileDir: '/Users/example/Library/Application Support/Google/Chrome/Default' }), /dedicated/);
});
