# Substack Activity / Replies API

This documents the authenticated, internal API used by the **Activity → Replies** screen at <https://substack.com/activity>. It is based on browser network traffic captured on 2026-09-16. This is not an official or stable API.

The local React tool built from this investigation is documented in [reply-inbox-implementation.md](reply-inbox-implementation.md). That document maps this upstream contract to the tool's small local API, cookie handling, persistence, and incremental-sync rules.

## Minimal contract

```text
GET https://substack.com/api/v1/activity-feed-web
    ?filter=replies-and-mentions
    [&after=<ISO-8601 timestamp>]
Cookie: substack.sid=<authenticated session value>
```

The first request omits `after`. To load older data, calculate the next `after` from the oldest `activityItems[].created_at` in the current response, minus 1 millisecond.

Observed browser sequence:

```text
/api/v1/activity-feed-web?filter=replies-and-mentions
/api/v1/activity-feed-web?filter=replies-and-mentions&after=2026-09-16T13%3A39%3A13.678Z
/api/v1/activity-feed-web?filter=replies-and-mentions&after=2026-09-16T04%3A45%3A51.164Z
/api/v1/activity-feed-web?filter=replies-and-mentions&after=2026-09-15T20%3A41%3A00.118Z
/api/v1/activity-feed-web?filter=replies-and-mentions&after=2026-09-10T17%3A59%3A49.143Z
```

The last request crossed the rolling seven-day boundary: its response contained items from 6 days ago through 8 days ago. In this capture, five requests total—the initial page plus four paginated pages—were enough. That page count is data-dependent and must not be hardcoded.

## Authentication

The captured request was a same-origin authenticated `GET`. It sent:

- a `Cookie` header containing the logged-in browser session;
- `Accept: */*`;
- `Referer: https://substack.com/activity`;
- normal browser fetch and user-agent headers.

No CSRF header, request body, API key, or bearer token was present. The authenticated session cookie was named `substack.sid` in this capture and was `HttpOnly` and `Secure`.

For a standalone client, start with:

```text
Cookie: substack.sid=...
Accept: application/json
Referer: https://substack.com/activity
```

`substack.sid` is the likely minimal authentication material, but cookie-minimization was not replay-tested outside the browser. If Substack rejects the minimal form, replay the domain cookie header exported from the same logged-in session. Never commit, log, or pass the cookie as a command-line argument. Put it in an environment variable or secret store.

Example setup:

```bash
read -rs SUBSTACK_COOKIE
export SUBSTACK_COOKIE
```

The value may be either `substack.sid=...` or the complete semicolon-separated `Cookie` header. A session can expire or be revoked; treat `401`, `403`, or an HTML login response as “refresh the browser cookie,” not as an empty result.

## Response shape

The response is a denormalized page. The first captured page had these important collections:

```text
activityItems[]                    notification/event records
comments[]                         note comments and replies referenced by events
posts[]                            post records referenced by post replies
users[]                            user records
pubs[]                             publication records
feedItemComments[]                 feed rendering records
itemKeyToSubscriptionContext{}     viewer-relative subscription context
more                               whether older pages may exist
filter                             "replies-and-mentions"
```

Other collections can be empty or present depending on the event types, including `mentions`, `communityComments`, `communityPosts`, `liveStreams`, `subscriptionNotes`, and `pledgeNotes`.

The normalized relationship is:

```text
activityItems[i].id = "note_reply:<incoming-comment-id>"
                     or "post_reply:<incoming-comment-id>"
                                │
                                └── comments[].id = <incoming-comment-id>
                                      ├── user_id        author of the incoming reply
                                      ├── date           content timestamp
                                      ├── reaction       viewer's reaction, if any
                                      ├── reaction_count total reactions from everyone
                                      ├── children_count number of direct/descendant replies
                                      └── ancestor_path  dot-separated parent chain

activityItems[i].target_comment_id ──► comments[].id for the parent/root comment
activityItems[i].user_id              current/recipient user, not the actor
```

Do not use `target_comment_id` as the incoming reply id. Parse the numeric suffix of `activityItems[].id`, then join it to `comments[].id`.

In this capture, the current Substack user id was `86433889`.

## Pagination

The endpoint returns `more`, but not an explicit `nextCursor`. The web client derives the next cursor from the oldest event timestamp.

Exact cursor calculation:

```js
function nextAfter(activityItems) {
  if (!activityItems.length) return null;
  const oldestMs = Math.min(
    ...activityItems.map((item) => Date.parse(item.created_at)),
  );
  return new Date(oldestMs - 1).toISOString();
}
```

Subtracting 1 ms reproduces the browser requests and avoids requesting the boundary event again. Still deduplicate because this is an internal feed and ranked or concurrent data can overlap.

Stop when any of these becomes true:

1. The oldest fetched `created_at` is at or before the desired cutoff. Fetch the entire page that crosses the cutoff, then filter locally.
2. `more === false`.
3. `activityItems` is empty.
4. The computed `after` repeats or fails to move backward. Treat this as a pagination fault, not success.
5. A configured safety bound such as `maxPages` is reached.

For a rolling last week:

```js
const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
```

This means “the last 168 hours.” If the product means “since the start of the previous calendar week,” calculate that boundary explicitly in the user's timezone and convert it to UTC before comparing.

## Minimal Node.js client

Node 24+ has the required `fetch` implementation.

```js
const BASE = "https://substack.com/api/v1/activity-feed-web";

async function fetchRepliesPage({ cookie, after }) {
  const url = new URL(BASE);
  url.searchParams.set("filter", "replies-and-mentions");
  if (after) url.searchParams.set("after", after);

  const response = await fetch(url, {
    method: "GET",
    headers: {
      accept: "application/json",
      cookie,
      referer: "https://substack.com/activity",
    },
  });

  const contentType = response.headers.get("content-type") || "";
  if (!response.ok || !contentType.includes("application/json")) {
    const preview = (await response.text()).slice(0, 200);
    throw new Error(
      `Substack ${response.status}; expected JSON. ` +
        `The session may have expired. Body: ${preview}`,
    );
  }

  return response.json();
}

function eventTime(item) {
  const ms = Date.parse(item.created_at);
  if (!Number.isFinite(ms)) throw new Error(`Bad created_at: ${item.created_at}`);
  return ms;
}

function cursorFor(page) {
  if (!page.activityItems?.length) return null;
  return new Date(Math.min(...page.activityItems.map(eventTime)) - 1).toISOString();
}

async function collectRepliesSince({ cookie, cutoff, maxPages = 50 }) {
  const cutoffMs = cutoff.getTime();
  const pages = [];
  const seenCursors = new Set();
  let after;
  let reachedCutoff = false;
  let exhausted = false;

  for (let n = 0; n < maxPages; n += 1) {
    const page = await fetchRepliesPage({ cookie, after });
    pages.push(page);

    const items = page.activityItems || [];
    if (!items.length) {
      exhausted = true;
      break;
    }

    const oldestMs = Math.min(...items.map(eventTime));
    reachedCutoff = oldestMs <= cutoffMs;
    exhausted = page.more === false;
    if (reachedCutoff || exhausted) break;

    const next = cursorFor(page);
    if (!next || seenCursors.has(next) || (after && next >= after)) {
      throw new Error(`Pagination did not move backward: ${next}`);
    }
    seenCursors.add(next);
    after = next;

    // Optional: add a small delay here for polite bulk collection.
  }

  const merged = mergePages(pages);
  merged.activityItems = merged.activityItems.filter(
    (item) => eventTime(item) >= cutoffMs,
  );

  const allTimes = pages
    .flatMap((page) => page.activityItems || [])
    .map(eventTime);

  return {
    data: merged,
    coverage: {
      pagesFetched: pages.length,
      fetchedActivityItems: allTimes.length,
      uniqueActivityItems: merged.activityItems.length,
      newestFetchedAt: allTimes.length
        ? new Date(Math.max(...allTimes)).toISOString()
        : null,
      oldestFetchedAt: allTimes.length
        ? new Date(Math.min(...allTimes)).toISOString()
        : null,
      cutoff: cutoff.toISOString(),
      reachedCutoff,
      exhausted,
      completeForRequestedWindow: reachedCutoff || exhausted,
    },
  };
}
```

Merge the normalized collections by stable key:

```js
function mergePages(pages) {
  const dedupe = (rows, key) => [
    ...new Map(rows.map((row) => [key(row), row])).values(),
  ];

  const flat = (name) => pages.flatMap((page) => page[name] || []);

  return {
    activityItems: dedupe(flat("activityItems"), (x) => x.id),
    comments: dedupe(flat("comments"), (x) => x.id),
    posts: dedupe(flat("posts"), (x) => x.id),
    users: dedupe(flat("users"), (x) => x.id),
    pubs: dedupe(flat("pubs"), (x) => x.id),
    feedItemComments: dedupe(
      flat("feedItemComments"),
      (x) => x.entity_key || x.id,
    ),
    itemKeyToSubscriptionContext: Object.assign(
      {},
      ...pages.map((page) => page.itemKeyToSubscriptionContext || {}),
    ),
  };
}

const cookie = process.env.SUBSTACK_COOKIE;
if (!cookie) throw new Error("SUBSTACK_COOKIE is required");

const result = await collectRepliesSince({
  cookie,
  cutoff: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
});

console.log(JSON.stringify(result.coverage, null, 2));
```

Do not print `result` indiscriminately in production; the payload contains user and content data. Save only the fields needed by the application.

## Build an inbox of incoming replies

```js
function incomingReplies(data, myUserId) {
  const commentsById = new Map(data.comments.map((c) => [c.id, c]));

  return data.activityItems
    .filter((a) => a.type === "note_reply" || a.type === "post_reply")
    .map((activity) => {
      const incomingCommentId = Number(activity.id.split(":").at(-1));
      const comment = commentsById.get(incomingCommentId);
      if (!comment) return null;

      return {
        activityId: activity.id,
        kind: activity.type,
        receivedAt: activity.created_at,
        incomingCommentId,
        authorUserId: comment.user_id,
        authorHandle: comment.user?.handle || comment.handle || null,
        body: comment.body,
        likedByMe: comment.reaction != null,
        reaction: comment.reaction,
        reactionCount: comment.reaction_count,
        childrenCount: comment.children_count,
        replyState: replyStateFromLoadedData({
          comment,
          allComments: data.comments,
          myUserId,
        }),
      };
    })
    .filter(Boolean);
}

function replyStateFromLoadedData({ comment, allComments, myUserId }) {
  const id = String(comment.id);
  const loadedDescendants = allComments.filter((candidate) =>
    String(candidate.ancestor_path || "").split(".").includes(id),
  );

  if (loadedDescendants.some((candidate) => candidate.user_id === myUserId)) {
    return "yes";
  }
  if (comment.children_count === 0) return "no";
  return "unknown";
}
```

### Like status

For the incoming comment—not its parent:

```js
likedByMe = comment.reaction != null;
```

`reaction_count` is the total from all users. It does not by itself mean the current user liked the comment. In the captured first page, all 12 incoming comments had `reaction: "❤"`, so all 12 had been liked by the logged-in viewer.

### Reply status

Use a tri-state result:

```text
no       children_count === 0
yes      a loaded descendant has user_id === myUserId
unknown  children_count > 0, but the page payload does not include every child
```

The activity response is intentionally incomplete for thread children. In the first captured page, 4 incoming comments had `children_count === 0`; those are definitively unanswered. The other 8 had positive counts but their full children were not present, so the activity JSON alone could not safely attribute the replies.

One ambiguous item was checked through its canonical thread URL:

```text
https://substack.com/@fruitfulexpansions/note/c-338725313
```

That rendered a child reply authored by the current user (`user_id = 86433889`, child comment id `338769060`). This confirms that positive `children_count` can represent a reply by the current user, but the child may be absent from the activity JSON.

For a conservative “things I definitely still need to answer” queue, select only `replyState === "no"`. This has low false-positive risk but may omit ambiguous threads.

For exact reply attribution, add a second phase for `replyState === "unknown"`:

1. Open or fetch the canonical thread page `https://substack.com/@<incoming-author-handle>/note/c-<incoming-comment-id>`.
2. Enumerate child reply cards rendered under the incoming comment.
3. Mark `yes` if any child author id equals `myUserId`; otherwise mark `no` after the thread is fully loaded.

The public single-note JSON route `GET /api/v1/reader/comment/<comment-id>` was also checked. It returns the selected comment and `parentComments`, but not its child replies, so it is insufficient for exact reply attribution by itself.

## Coverage and progress reporting

Persist these metrics per run:

```json
{
  "pagesFetched": 5,
  "fetchedActivityItems": 0,
  "uniqueActivityItems": 0,
  "newestFetchedAt": "...",
  "oldestFetchedAt": "...",
  "cutoff": "...",
  "reachedCutoff": true,
  "exhausted": false,
  "completeForRequestedWindow": true
}
```

The numeric zeros are placeholders for the collector to fill. The important distinction is:

- `reachedCutoff: true` means the requested time window is covered.
- `exhausted: true` means the upstream feed itself ended.
- A run can cover the last week while `more` remains `true`; that is normal.
- `oldestFetchedAt` tells exactly how far back the run went.
- `pagesFetched` and unique ids make retries and overlap visible.

Store the last successful run metadata separately from the current run. Do not resume a future “last seven days” sync only from the old `after` cursor: start from the newest page again, because new activity arrives at the front. Dedupe by `activityItems[].id` in storage.

## Recommended MVP

1. Read `SUBSTACK_COOKIE` from a secret environment variable.
2. Fetch `filter=replies-and-mentions` from newest to oldest.
3. Continue with the derived `after` cursor until the rolling seven-day cutoff is crossed.
4. Deduplicate and join `activityItems` to `comments` using the id suffix.
5. Build a queue with `likedByMe` and tri-state `replyState`.
6. Initially show `replyState === "no"` as definitely actionable and `unknown` in a separate “verify thread” bucket.
7. Add canonical-thread inspection only if exact attribution is worth the extra requests/rendering cost.

Keep concurrency low, add a small delay between pages, cap `maxPages`, and handle `429` with `Retry-After` plus bounded backoff. Internal endpoints can change without notice, so record request/response schema tests and fail loudly when required fields disappear.

## Evidence status

| Claim | Status |
|---|---|
| Endpoint and `filter=replies-and-mentions` | Verified in Chrome Network |
| `after` ISO timestamp pagination | Verified across four pagination requests |
| Cursor is oldest event time minus 1 ms | Verified from the observed request sequence |
| `more` is present and can remain `true` | Verified in captured responses |
| Cookie-authenticated GET; no CSRF header/body | Verified in request headers |
| Session cookie name `substack.sid` | Verified in this session |
| `substack.sid` alone is sufficient outside a browser | Likely, not omission-tested |
| `reaction` is viewer-relative like status | Verified against rendered Like state |
| `children_count === 0` means no reply exists | Verified by field semantics and rendered counts |
| Positive `children_count` identifies the reply author | False; child inspection is required |
| Canonical thread page exposes child author identity | Verified on one ambiguous item |

## Captured artifacts

- Raw first-page JSON: [`substack-replies.json`](./substack-replies.json)
- Interactive JSON map: `/Users/alialfredji/.codex/visualizations/2026/09/16/01a0ac13-abbf-7bd1-a6ff-e3f638175770/substack-replies-map.html`

The raw JSON contains personal activity data. Keep it out of source control unless that is intentional. It does not contain the request cookie captured in DevTools.
