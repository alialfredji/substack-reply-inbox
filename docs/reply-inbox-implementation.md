# Reply inbox implementation

This is the minimal programmatic contract used by the local React application. The upstream Substack endpoints are internal and may change. The full observed response shape and pagination research are in [substack-activity-api.md](substack-activity-api.md).

## Runtime shape

```text
React browser UI
  | cookie in browser localStorage
  | POST to loopback only
  v
local Node server
  | Cookie header exists only for the request
  | authenticated read-only GET
  v
Substack internal API

local Node server -> .data/react-live.sqlite
                    items, cursor, Done state
```

The server binds to `127.0.0.1`. It does not log or persist the cookie. The browser stores it under `substack-reply-inbox.cookie.v1` in `localStorage`. The UI accepts either the raw `substack.sid` value or a cookie header containing `substack.sid=...`.

## Upstream calls

All reads use these headers:

```http
Accept: application/json
Cookie: substack.sid=<session value>
Referer: https://substack.com/activity
```

The exact read sequence is:

1. `GET /api/v1/user/profile/self` to verify the signed-in account.
2. `GET /api/v1/activity-feed-web?filter=replies-and-mentions` for the newest activity page.
3. Repeat the activity read with `&after=<encoded ISO timestamp>` for older pages.
4. For each candidate comment, read both `GET /api/v1/reader/comment/<comment-id>` and `GET /api/v1/reader/comment/<comment-id>/replies`.
5. Read `GET /api/v1/user/profile/self` again before accepting the run, which prevents mixed data if the browser account changed mid-sync.

Only those four route shapes are accepted by the collector. There are no Substack mutation calls.

## Pagination and stopping

For each activity page:

```ts
const oldest = Math.min(...page.activityItems.map(item => Date.parse(item.created_at)));
const nextAfter = new Date(oldest - 1).toISOString();
```

The first successful sync has no saved cursor and uses these bounds:

- rolling cutoff: seven days before the run;
- maximum activity pages: 10;
- maximum candidate comments: 100;
- maximum total run time: 90 seconds.

Pagination stops when any of these is true:

- the oldest page timestamp crosses the requested cutoff;
- the activity page is empty;
- a repeated cursor is detected;
- a page or candidate limit is reached;
- the run reaches its time limit.

The tool records `latestActivityAt`, the newest valid `activityItems[].created_at` observed in the run. On a later sync it uses the previously saved `cursorAt` as the boundary, with a five-minute overlap. The overlap protects timestamp ties and slightly late activity. A run that completes the activity window replaces `cursorAt` with `latestActivityAt`. A capped page, unmappable activity event, timeout, or activity-feed failure keeps the previous cursor, so an unseen range is never silently skipped.

Activity pagination and per-thread verification are separate guarantees. If Substack pauses later thread checks after the complete activity window was fetched, the items are still saved, uncertain ones remain in Review, and the activity cursor advances. This prevents the next launch from downloading the same week again while never claiming that an unverified thread is answered.

Saved inbox rows are upserted and unseen older rows remain. The `manual_state` column is not overwritten by later syncs, so Done survives refreshes and restarts.

## Classification

An activity becomes an inbox item only when its incoming author is not the current account. The tool then checks the returned reply tree:

- `answered`: a direct child reply by the current account exists after the incoming comment;
- `needs`: the incoming comment targets the current account, the thread was proven complete, and no direct later reply exists;
- `review`: relevance, timestamps, or reply-tree completeness cannot be proven.

A like is displayed but never counted as an answer. A reply by the current account to a sibling or another comment is not counted as an answer. Items classified as `answered` appear in Done automatically. Any Needs or Review item can be manually marked Done.

## Local API

The React app calls only the local server:

```text
GET  /api/config
POST /api/session             { cookie }
POST /api/sync                { cookie, accountId }
POST /api/items/:id/state     { accountId, state: "open" | "resolved" }
```

`POST /api/session` validates the cookie through the self-profile read and returns saved items without collecting activity. The UI then calls `POST /api/sync` once per page load. Manual Refresh calls the same sync route. The response shape is:

Request starts inside a sync are spaced by 800 milliseconds across all workers. The activity reader still reconciles two conversations concurrently, but detail and replies requests cannot wake in a simultaneous burst. A sync may run for up to four minutes when a busy seven-day window requires many thread checks.

```ts
{
  account: { id: string; name: string };
  items: InboxItem[];
  meta: {
    lastSync: string | null;
    cursorAt: string | null;
    coverage: { complete: boolean; message: string } | null;
  };
}
```

## Failure behavior

- `401` or non-JSON login HTML means the cookie expired and must be copied again.
- `403` can mean the cookie is invalid or Substack presented a challenge.
- `429` stops immediately and does not retry in a tight loop.
- Unexpected response shapes make coverage partial or fail the run; they are never interpreted as an empty inbox.
- A failed sync does not modify saved items or advance the cursor.

Never commit a real cookie, place it in source, print it, or pass it on a command line. The committed repository contains no authenticated session value.
