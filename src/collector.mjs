import { mkdir, readdir, readFile, writeFile, rm, lstat, chmod } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const ORIGIN = 'https://substack.com';
const MARKER = '.reply-inbox-owned-profile';
const SELF = '/api/v1/user/profile/self';
const WAIT_MS = 800;
const MAX_RUN_MS = 240_000;
const INCREMENTAL_OVERLAP_MS = 5 * 60_000;
const THREAD_CONCURRENCY = 2;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const id = value => /^(?:[1-9]\d*)$/.test(String(value ?? '')) ? String(value) : null;
const date = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const array = value => Array.isArray(value) ? value : [];
const plainText = value => {
  if (typeof value === 'string') return value.replace(/<[^>]*>/g, '').slice(0, 20_000);
  if (value && typeof value === 'object') return (typeof value.text === 'string' ? value.text : array(value.content).map(plainText).join(' ')).slice(0, 20_000);
  return '';
};

export class CollectorError extends Error {
  constructor(code, message) { super(message); this.name = 'CollectorError'; this.code = code; }
}
const failure = (code, message) => new CollectorError(code, message);
function safeError(error) {
  return error instanceof CollectorError ? error : failure('UPSTREAM_UNAVAILABLE', 'Substack could not be read. Check the host browser connection and try again.');
}
function parentId(comment) {
  if (id(comment.parent_id)) return id(comment.parent_id);
  const path = typeof comment.ancestor_path === 'string' ? comment.ancestor_path.split(/[.,/]/).filter(Boolean) : [];
  return id(path.at(-1));
}
function replyRecord(comment) {
  if (!id(comment?.id) || !id(comment.user_id ?? comment.user?.id)) return null;
  return { id: id(comment.id), authorId: id(comment.user_id ?? comment.user?.id), parentId: parentId(comment), createdAt: date(comment.date ?? comment.created_at) ?? '' };
}
function sourceUrl(comment, feedItem) {
  for (const value of [comment?.url, comment?.canonical_url, feedItem?.post?.canonical_url]) {
    try {
      const u = new URL(value);
      if (u.protocol === 'https:' && (u.hostname === 'substack.com' || u.hostname.endsWith('.substack.com')) && !u.username && !u.password) {
        if (feedItem?.post?.canonical_url === value) u.hash = `comment-${comment.id}`;
        return u.href;
      }
    } catch { /* Missing or untrusted URL. */ }
  }
  const handle = comment?.handle ?? comment?.user?.handle;
  if (comment?.type === 'feed' && id(comment.id) && typeof handle === 'string' && /^[a-zA-Z0-9_]{1,100}$/.test(handle)) {
    return `${ORIGIN}/@${handle}/note/c-${id(comment.id)}`;
  }
  return null;
}

// Activity is a joined response; never treat a missing activityItems array as an empty inbox.
export function normalizeActivity(payload, accountId) {
  if (!Array.isArray(payload?.activityItems)) throw failure('SOURCE_CHANGED', 'Substack activity format changed; the previous inbox has been kept.');
  const comments = new Map(array(payload.comments).filter(c => id(c?.id)).map(c => [id(c.id), c]));
  const feed = new Map(array(payload.feedItemComments).filter(f => id(f?.comment?.id)).map(f => [id(f.comment.id), f]));
  const candidates = [];
  let unmapped = 0;
  for (const activity of payload.activityItems) {
    const commentId = id(activity.comment_id ?? activity.community_comment_id);
    // Likes/follows sometimes leak into an upstream filter; they are not reply candidates.
    if (/like|reaction|follow|subscribe|restack/i.test(String(activity.type))) continue;
    if (!commentId) { unmapped++; continue; }
    const f = feed.get(commentId);
    const c = comments.get(commentId) ?? f?.comment;
    if (!c) { unmapped++; continue; }
    const authorId = id(c.user_id ?? c.user?.id);
    if (authorId === accountId) continue;
    const parents = array(f?.parentComments);
    const directParent = parents.find(p => id(p.id) === parentId(c));
    const ownSource = directParent && id(directParent.user_id ?? directParent.user?.id) === accountId
      ? directParent
      : parents.find(p => id(p.user_id ?? p.user?.id) === accountId);
    const parentIsSelf = Boolean(directParent && id(directParent.user_id ?? directParent.user?.id) === accountId);
    const post = f?.post;
    const childrenCount = Number.isInteger(c.children_count) && c.children_count >= 0 ? c.children_count : null;
    // Being an activity recipient does not distinguish a direct reply from "also replied".
    const relevant = parentIsSelf ? true : null;
    const threadComplete = relevant === true && childrenCount === 0;
    candidates.push({
      id: `comment:${commentId}`, commentId, authorId: authorId ?? '',
      authorName: plainText(c.user?.name ?? c.name) || 'Substack reader',
      authorHandle: plainText(c.user?.handle ?? c.handle) || null,
      authorAvatar: typeof c.user?.photo_url === 'string' ? c.user.photo_url : null,
      body: plainText(c.body ?? c.body_json ?? c.bodyJson) || 'Open the original comment to read its content.',
      context: plainText(post?.title ?? f?.context?.title) || 'Substack conversation',
      url: sourceUrl(c, f), createdAt: date(c.date ?? c.created_at ?? activity.created_at) ?? '',
      sourceTitle: plainText(post?.title ?? post?.subtitle) || (ownSource ? 'Your note or comment' : 'Substack conversation'),
      sourceBody: plainText(post?.truncated_body_text ?? post?.body_json ?? post?.body_html ?? ownSource?.body ?? ownSource?.body_json),
      sourceUrl: sourceUrl(ownSource ?? c, f),
      sourceCreatedAt: date(post?.post_date ?? post?.published_at ?? post?.date ?? post?.created_at ?? ownSource?.date ?? ownSource?.created_at),
      activityAt: date(activity.created_at ?? activity.updated_at),
      liked: Boolean(c.reaction), relevant, childrenCount, threadComplete, replies: [],
      unavailableReason: threadComplete ? undefined : authorId ? 'Reply branch has not been verified.' : 'Comment author identity is missing.',
    });
  }
  return { candidates, unmapped };
}

export function normalizeThread(payload, candidate, detailComment = null) {
  if (!payload?.rootComment || id(payload.rootComment.id) !== candidate.commentId || !Array.isArray(payload.commentBranches)) {
    return { replies: [], threadComplete: false, unavailableReason: 'Reply response is missing its expected root or branches.' };
  }
  const all = payload.commentBranches.flatMap(branch => [branch.comment, ...array(branch.descendantComments)]).filter(Boolean);
  const replies = [...new Map(all.map(replyRecord).filter(Boolean).map(r => [r.id, r])).values()];
  const count = detailComment && id(detailComment.id) === candidate.commentId ? detailComment.children_count : payload.rootComment.children_count;
  const explicitContinuation = payload.nextCursor || payload.next_cursor || Number(payload.moreBranches) > 0 || array(payload.automodHiddenBranches).length > 0 || payload.has_more === true || payload.more === true || payload.commentBranches.some(b => b.nextCursor || b.has_more === true || b.more === true);
  // children_count is required to independently reconcile the returned tree. Unknown counts stay Review.
  const validCount = Number.isInteger(count) && count >= 0;
  const validBranches = payload.commentBranches.every(branch => id(branch?.comment?.id) && Array.isArray(branch.descendantComments));
  const validHidden = payload.automodHiddenBranches === undefined || Array.isArray(payload.automodHiddenBranches);
  const threadComplete = !explicitContinuation && validCount && validBranches && validHidden && count === replies.length && all.length === replies.length;
  return { replies, threadComplete, unavailableReason: threadComplete ? undefined : 'The available reply tree could not be proven complete.' };
}

export class SubstackCollector {
  constructor({ profileDir, headless = false, transport = null, wait = sleep, now = () => Date.now() }) {
    if (!profileDir) throw new Error('A dedicated profileDir is required.');
    this.profileDir = resolve(profileDir);
    if (/[/\\](?:Google[/\\]Chrome|Chromium|Microsoft Edge)[/\\](?:User Data|Default|Profile \d+)|[/\\]Google[/\\]Chrome(?:[/\\]|$)/i.test(this.profileDir)) {
      throw new Error('Use a dedicated application profile, never an everyday browser profile.');
    }
    this.headless = headless; this.transport = transport; this.wait = wait; this.now = now;
    this.context = null; this.launching = null; this.busy = false;
  }
  async _ownedProfile(create = false) {
    try {
      const stat = await lstat(this.profileDir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw failure('PROFILE_UNSAFE', 'The dedicated browser profile must be a regular directory.');
      const entries = await readdir(this.profileDir);
      if (entries.length && !entries.includes(MARKER)) throw failure('PROFILE_UNSAFE', 'The profile directory is not owned by this app. Choose a new empty directory.');
      if (entries.includes(MARKER) && await readFile(join(this.profileDir, MARKER), 'utf8') !== 'reply-inbox-v1\n') throw failure('PROFILE_UNSAFE', 'The browser profile ownership marker is invalid.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!create) return false;
      await mkdir(this.profileDir, { recursive: true, mode: 0o700 });
    }
    if (create) {
      await chmod(this.profileDir, 0o700);
      await writeFile(join(this.profileDir, MARKER), 'reply-inbox-v1\n', { mode: 0o600 });
    }
    return true;
  }
  async _context() {
    if (this.context) return this.context;
    if (!this.launching) this.launching = (async () => {
      await this._ownedProfile(true);
      try {
        const { chromium } = await import('playwright');
        const context = await chromium.launchPersistentContext(this.profileDir, { headless: this.headless, timeout: 20_000, viewport: { width: 1100, height: 800 } });
        this.context = context;
        context.on('close', () => { if (this.context === context) this.context = null; });
        return context;
      } catch { throw failure('BROWSER_UNAVAILABLE', 'The dedicated Chromium browser could not start. Run npx playwright install chromium and check that this app is the only process using its profile.'); }
    })().finally(() => { this.launching = null; });
    return this.launching;
  }
  async _get(path, timeout = 15_000) {
    // No arbitrary URL fetching, mutation methods, or credential exposure through this adapter.
    if (!/^\/api\/v1\/(?:user\/profile\/self|activity-feed-web(?:\?.*)?|reader\/comment\/\d+(?:\/replies)?)$/.test(path)) throw failure('INVALID_REQUEST', 'Unsupported Substack read.');
    let response;
    try {
      if (this.transport) response = await this.transport(path, { timeout });
      else {
        const context = await this._context();
        let page = context.pages().find(p => p.url().startsWith(`${ORIGIN}/`));
        if (!page) {
          page = await context.newPage();
          await page.goto(`${ORIGIN}${SELF}`, { waitUntil: 'domcontentloaded', timeout });
        }
        response = await page.evaluate(async ({ url, timeout }) => {
          const abort = new AbortController();
          const timer = setTimeout(() => abort.abort(), timeout);
          try {
            const res = await fetch(url, { method: 'GET', credentials: 'include', redirect: 'error', signal: abort.signal, headers: { Accept: 'application/json' } });
            const text = await res.text();
            if (text.length > 8_000_000) return { status: 502, data: null };
            let data = null; try { data = JSON.parse(text); } catch { /* Login/challenge HTML is not JSON. */ }
            return { status: res.status, data };
          } finally { clearTimeout(timer); }
        }, { url: `${ORIGIN}${path}`, timeout });
      }
    } catch (error) { throw safeError(error); }
    if (response.status === 401) throw failure('AUTH_REQUIRED', 'Sign into Substack in the dedicated browser on the host computer.');
    if (response.status === 403) throw failure('ACCESS_BLOCKED', 'Substack denied this read or showed a browser challenge. Check the dedicated browser; no challenge bypass is attempted.');
    if (response.status === 429) throw failure('RATE_LIMITED', 'Substack rate limited the request. Wait before refreshing again.');
    if (response.status !== 200 || !response.data || typeof response.data !== 'object') throw failure('UPSTREAM_UNAVAILABLE', 'Substack returned an unavailable or unexpected response. The previous inbox has been kept.');
    return response.data;
  }
  async _identity(timeout) {
    const data = await this._get(SELF, timeout);
    if (!id(data.id) || !(typeof data.name === 'string' || typeof data.handle === 'string')) throw failure('AUTH_REQUIRED', 'Substack identity could not be verified. Sign in again in the host browser.');
    const identity = { accountId: id(data.id), displayName: plainText(data.name ?? data.handle) || 'Substack account' };
    const handle = plainText(data.handle);
    const avatar = typeof data.photo_url === 'string' ? data.photo_url : typeof data.photoUrl === 'string' ? data.photoUrl : null;
    return { ...identity, ...(handle ? { handle } : {}), ...(avatar ? { avatar } : {}) };
  }
  async status() {
    try {
      if (!this.transport && !this.context && !await this._ownedProfile(false)) return { state: 'disconnected', message: 'Connect Substack using the dedicated browser on the host computer.' };
      return { state: 'connected', ...await this._identity() };
    }
    catch (error) { const safe = safeError(error); return { state: safe.code === 'AUTH_REQUIRED' ? 'disconnected' : 'error', message: safe.message }; }
  }
  async connect() {
    if (this.busy) throw failure('BUSY', 'Wait for the current refresh to finish.');
    if (this.headless) throw failure('HOST_LOGIN_REQUIRED', 'Start the app with a visible browser on the host computer to sign into Substack.');
    const context = await this._context();
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(`${ORIGIN}/sign-in`, { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => { throw failure('LOGIN_UNAVAILABLE', 'The Substack sign-in page did not open. Check the host browser and retry.'); });
    await page.bringToFront();
    return { message: 'A dedicated Chromium window is open on the host computer. Sign into Substack there, then return here and check the connection. This does not sign in your phone browser.' };
  }
  async disconnect() {
    if (this.busy) throw failure('BUSY', 'Wait for the current refresh to finish.');
    await this.close();
    if (await this._ownedProfile(false)) await rm(this.profileDir, { recursive: true, force: true });
  }
  async close() {
    if (this.launching) await this.launching.catch(() => {});
    const context = this.context; this.context = null;
    if (context) await context.close().catch(() => {});
  }
  async collect({ days = 14, maxPages = 4, maxComments = 60, since = null, onCandidate = null } = {}) {
    if (this.busy) throw failure('BUSY', 'A refresh is already running.');
    if (![days, maxPages, maxComments].every(Number.isInteger) || days < 1 || days > 90 || maxPages < 1 || maxPages > 10 || maxComments < 1 || maxComments > 100) throw failure('INVALID_LIMITS', 'Collection limits are outside their supported range.');
    if (since !== null && (!date(since) || Date.parse(since) > this.now())) throw failure('INVALID_LIMITS', 'Incremental refresh watermark is invalid.');
    if (onCandidate !== null && typeof onCandidate !== 'function') throw failure('INVALID_LIMITS', 'Progress callback is invalid.');
    this.busy = true;
    const deadline = this.now() + MAX_RUN_MS;
    // Space request starts globally. Without a shared gate, the two thread
    // workers and each detail/replies pair wake together and create bursts.
    let requestGate = Promise.resolve();
    const pace = () => {
      const turn = requestGate.then(() => this.wait(WAIT_MS));
      requestGate = turn.catch(() => {});
      return turn;
    };
    const get = async path => {
      if (this.now() >= deadline) throw failure('TIMEOUT', 'Refresh reached its time limit. The previous inbox has been kept.');
      await pace();
      if (this.now() >= deadline) throw failure('TIMEOUT', 'Refresh reached its time limit. The previous inbox has been kept.');
      return this._get(path, Math.max(1, Math.min(15_000, deadline - this.now())));
    };
    try {
      await pace();
      const identity = await this._identity();
      const incremental = since !== null;
      const cutoff = incremental ? Date.parse(since) - INCREMENTAL_OVERLAP_MS : this.now() - days * 86_400_000;
      const candidates = new Map();
      const cursors = new Set();
      let after = null, exhausted = false, unmapped = 0, hitLimit = false, latestActivityAt = null;
      for (let pageNo = 0; pageNo < maxPages; pageNo++) {
        const query = new URLSearchParams({ filter: 'replies-and-mentions' });
        if (after) query.set('after', after);
        const payload = await get(`/api/v1/activity-feed-web?${query}`);
        const result = normalizeActivity(payload, identity.accountId);
        unmapped += result.unmapped;
        for (const activity of payload.activityItems) {
          const stamp = date(activity.created_at ?? activity.updated_at);
          if (stamp && (!latestActivityAt || Date.parse(stamp) > Date.parse(latestActivityAt))) latestActivityAt = stamp;
        }
        for (const candidate of result.candidates) {
          const candidateTime = candidate.activityAt ? Date.parse(candidate.activityAt) : Number.NaN;
          if (incremental && !Number.isFinite(candidateTime)) { unmapped++; continue; }
          if ((incremental && candidateTime < cutoff) || (!incremental && candidate.createdAt && Date.parse(candidate.createdAt) < cutoff)) continue;
          if (candidates.size >= maxComments && !candidates.has(candidate.commentId)) { hitLimit = true; continue; }
          candidates.set(candidate.commentId, candidate);
        }
        if (!payload.activityItems.length) { exhausted = true; break; }
        if (payload.more === false) { exhausted = true; break; }
        const stamps = payload.activityItems.map(a => date(a.created_at ?? a.updated_at)).filter(Boolean).sort();
        if (stamps.length !== payload.activityItems.length) { unmapped++; break; }
        after = new Date(Date.parse(stamps[0]) - 1).toISOString();
        if (Date.parse(after) <= cutoff) { exhausted = true; break; }
        if (cursors.has(after) || hitLimit) break;
        cursors.add(after);
      }
      let incomplete = 0;
      let enrichmentRateLimited = false;
      const queue = [...candidates.values()];
      let cursor = 0;
      const reconcile = async candidate => {
        if (enrichmentRateLimited) {
          candidate.threadComplete = false;
          candidate.unavailableReason = 'Substack paused additional thread checks. Retry later to complete this review.';
          incomplete++;
          if (onCandidate) await onCandidate(candidate, identity);
          return;
        }
        try {
          let actual = { id: candidate.commentId, children_count: candidate.childrenCount };
          if (candidate.relevant !== true || candidate.childrenCount === null) {
            const commentPayload = await get(`/api/v1/reader/comment/${candidate.commentId}`);
            if (id(commentPayload.item?.comment?.id) !== candidate.commentId) throw failure('SOURCE_CHANGED', 'The incoming comment could not be verified.');
            actual = commentPayload.item.comment;
            if (id(actual.user_id ?? actual.user?.id) !== candidate.authorId) throw failure('SOURCE_CHANGED', 'The incoming comment author could not be verified.');
            const parents = array(commentPayload.item.parentComments);
            candidate.url = sourceUrl(actual, commentPayload.item) ?? candidate.url;
            if (parents.some(p => id(p.id) === parentId(actual) && id(p.user_id ?? p.user?.id) === identity.accountId)) candidate.relevant = true;
            candidate.childrenCount = Number.isInteger(actual.children_count) && actual.children_count >= 0 ? actual.children_count : null;
          }
          if (candidate.childrenCount === 0) {
            candidate.threadComplete = true;
            candidate.replies = [];
            candidate.unavailableReason = undefined;
          } else if (candidate.childrenCount !== null) {
            const repliesPayload = await get(`/api/v1/reader/comment/${candidate.commentId}/replies`);
            Object.assign(candidate, normalizeThread(repliesPayload, candidate, actual));
          } else {
            candidate.threadComplete = false;
            candidate.unavailableReason = 'The reply count is unavailable, so the thread cannot be proven complete.';
          }
        } catch (error) {
          if (['AUTH_REQUIRED', 'TIMEOUT', 'BROWSER_UNAVAILABLE'].includes(error.code)) throw error;
          candidate.threadComplete = false;
          if (error.code === 'RATE_LIMITED') {
            enrichmentRateLimited = true;
            candidate.unavailableReason = 'Substack paused additional thread checks. The activity was saved; retry later to finish verification.';
          } else candidate.unavailableReason = safeError(error).message;
        }
        if (!candidate.threadComplete || candidate.relevant !== true) incomplete++;
        if (onCandidate) await onCandidate(candidate, identity);
      };
      const worker = async () => {
        while (cursor < queue.length) {
          const candidate = queue[cursor++];
          await reconcile(candidate);
        }
      };
      await Promise.all(Array.from({ length: Math.min(THREAD_CONCURRENCY, queue.length) }, worker));
      // Prevent mixing data if the owner switches accounts in the open host browser mid-refresh.
      if (this.now() >= deadline) throw failure('TIMEOUT', 'Refresh reached its time limit. The previous inbox has been kept.');
      if (!enrichmentRateLimited) {
        await pace();
        const finalIdentity = await this._identity(Math.min(15_000, deadline - this.now()));
        if (finalIdentity.accountId !== identity.accountId) throw failure('ACCOUNT_CHANGED', 'Substack account changed during refresh. Refresh again after confirming the connected account.');
      }
      // Thread verification and activity pagination are separate guarantees.
      // A paused thread check must not make the next launch download the same
      // complete activity window again; uncertain items already remain Review.
      const activityComplete = exhausted && !hitLimit && unmapped === 0;
      const complete = activityComplete && incomplete === 0 && !enrichmentRateLimited;
      const reasons = [!exhausted || hitLimit ? 'scan limit reached' : '', unmapped ? `${unmapped} activity events could not be mapped` : '', enrichmentRateLimited ? 'Substack paused thread verification' : '', incomplete ? `${incomplete} conversations need review` : ''].filter(Boolean);
      const scope = incremental ? `New activity since the previous refresh, with a five-minute overlap` : `Replies and mentions from the last ${days} days`;
      return { ...identity, candidates: queue, incremental, activityComplete, verificationPaused: enrichmentRateLimited, latestActivityAt, coverage: { complete, message: `${scope}. ${complete ? 'The returned activity window and reply trees reconciled.' : `Partial coverage: ${reasons.join('; ')}.`} Saved older items were retained.` } };
    } catch (error) { throw safeError(error); }
    finally { this.busy = false; }
  }
}
