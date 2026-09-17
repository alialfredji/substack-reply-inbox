# A small Substack reply inbox is feasible

Research date: 6 September 2026, Europe/Stockholm. Scope: your open Substack Activity page, WriteStack Activity Center, installed WriteStack extension 1.5.16, and public documentation/source code.

**WriteStack uses Substack’s internal activity API through a Chrome extension, then adds its own synchronization and dismissal state. We can build a small version. An HTML interface is straightforward; authenticated collection and reliable reply detection are the substantive work.**

## What I verified

| Finding | Evidence | Confidence |
|---|---|---|
| Substack has a native Replies filter | Your Activity page exposes All, Replies, Restacks | Live UI |
| The activity feed is JSON, not something we must reconstruct from screenshots | Chrome Network showed `/api/v1/activity-feed-web?filter=all` returning HTTP 200 | Live network |
| Replies has a server-side filter | Selecting Replies produced `/api/v1/activity-feed-web?filter=replies-and-mentions`, also HTTP 200 | Live network |
| WriteStack calls that same API family | Its installed `assets/background.js` constructs `activity-feed-web` URLs with `filter` and `after` | Installed source |
| WriteStack has its own backend synchronization | Its extension gets a fetch plan from WriteStack and posts normalized activity batches back | Installed source; server internals not inspected |
| Dismissal is separate from deleting a Substack comment | WriteStack’s own support guide explicitly describes it as clearing only the WriteStack feed | Vendor documentation |
| An empty WriteStack inbox does not establish that every comment received a reply | Your inbox showed “caught up”; settings automatically dismiss liked comments | Live UI |

The page visits and native filter selection may affect Substack’s normal viewed/unread bookkeeping. No comments, likes, dismissals, messages, or account settings were intentionally changed. No user session credentials were extracted or placed in the deliverables.

## How WriteStack does it

The installed extension declares a background service worker, `storage`, `alarms`, and `cookies` permissions, plus host access for Substack and WriteStack. It also allows the WriteStack website to communicate with the extension. This explains how a separate web dashboard can work with your signed-in Substack session.

The activity synchronization code does the following:

1. Requests `GET https://www.writestack.io/api/v1/extension/user/activity-feed` to obtain a fetch plan containing `lastFetchedDate` and `filter` or `filters`.
2. Fetches `https://substack.com/api/v1/activity-feed-web`, passing the selected filter.
3. Pages backward using `after`, derived from the oldest activity item’s `updated_at`, until it reaches the requested cutoff or receives no older items. The inspected loop pauses approximately 0.5–1.5 seconds between pages.
4. Normalizes the returned activity, comment, author, post, and context records.
5. Sends batches to `POST https://www.writestack.io/api/v1/extension/user/activity-feed/save`.

This is direct code evidence of the intended synchronization path, not a captured end-to-end WriteStack sync transaction. It establishes that the product is more than a display-only HTML page. Its exact backend database schema and server-side classification rules remain unknown.

```mermaid
flowchart LR
    A[WriteStack dashboard] --> B[Chrome extension]
    C[WriteStack backend: filters and cutoff] --> B
    B --> D[Substack activity API using browser session]
    D --> E[Activity, comments, authors, context]
    E --> B
    B --> F[WriteStack backend: saved activity]
    F --> A
```

The extension contains reply and reaction operations too. In particular, its reply code uses `POST /api/v1/comment/feed` with a `parent_id` and structured `bodyJson`. I inspected this code without executing a reply.

WriteStack’s public [extension listing](https://chromewebstore.google.com/detail/writestack-substack-notes/emdlbnkhjpfcooclfbodmhkhkohcjaoa) corroborates the browser-session model. Its [Activity Center guide](https://guides.writestack.io/how-tos#activity-center) describes replies, likes, dismissals, and a synchronization delay.

### Your current WriteStack settings

| Setting | Observed value |
|---|---|
| Time window | Last 2 weeks; slider supports 1–6 weeks |
| Auto-dismiss liked comments | On |
| Auto-like on reply | On |
| Auto-dismiss on reply | On |
| Author-specific rules | None configured |

This creates a useful shortcut: **liked can mean handled**. It is not equivalent to **you wrote a reply**. A comment can disappear because you liked it, manually dismissed it, replied within the configured workflow, or it fell outside the time window. The settings explain possible reasons for the empty queue; they do not establish the reason for every individual missing item.

## Is there a public API?

There are three distinct things here:

| Surface | Can it solve this? | What we know |
|---|---|---|
| Official developer API | No documented reply-inbox capability found | Substack publishes [Developer API Terms](https://substack.com/api-tos), updated January 2026, describing public creator/publication information. I found no official private-notification endpoint or supported OAuth scope for this task. |
| Publicly readable, unofficial endpoints | Partially | Can retrieve public posts, comments and profiles, but do not by themselves provide your personal notification inbox or complete viewer-specific state. |
| Authenticated internal web API | Yes, for candidate collection | The actual activity page and WriteStack extension use this surface. It relies on a logged-in session and may change without a compatibility guarantee. |

So “Substack has no API” is too broad. The relevant answer is: **there is a working internal notifications endpoint, but I did not find a supported public API contract for this workflow.** The public API terms do not establish authorization or support for private activity endpoints.

Your existing `substack-api` skill/CLI already supports public publication comments through `/publications/{subdomain}/posts/{postId}/comments`. I checked its route catalog: it does not currently expose an activity/notification route. Those are wrapper routes, not literal Substack URLs. We could add an authenticated adapter, or leave the public wrapper as it is and use an extension for this inbox.

## Endpoints we would use

Unless a publication host is specified, these paths are on `https://substack.com`.

| Purpose | Request | Verification level |
|---|---|---|
| Candidate inbox | `GET /api/v1/activity-feed-web?filter=replies-and-mentions` | HTTP 200 observed in your Chrome session |
| Broader event discovery | `GET /api/v1/activity-feed-web?filter=all` | HTTP 200 observed |
| Older candidates | Same endpoint with `&after=<encoded timestamp>` | WriteStack source; pagination not walked end-to-end during this research |
| Comment and ancestors | `GET /api/v1/reader/comment/{commentId}` | Present in client source; installed WriteStack also references this endpoint family |
| Reply branches | `GET /api/v1/reader/comment/{commentId}/replies` | Present in public client source; not live-tested in your session |
| Article comments | `GET https://{publication}.substack.com/api/v1/post/{postId}/comments` | Public client/reference and your wrapper support; separate coverage test needed |
| Unread badge | `GET /api/v1/activity/unread` | Observed in Chrome; this is unread state, not unanswered state |
| Send a reply, optional later | `POST /api/v1/comment/feed` | Installed WriteStack source; not executed |

The [postcli implementation](https://github.com/postcli/substack/blob/main/src/lib/substack.ts) provides the comment and reply-branch reads. It describes `item.comment`, `item.parentComments`, `rootComment`, and `commentBranches` with `descendantComments`. The [independent endpoint reference](https://github.com/AnthonyDavidAdams/substack-api-reference/blob/main/ENDPOINTS.md) corroborates article comment and unread-counter endpoints. These are implementation sources, not Substack’s official API documentation.

WriteStack’s mapper expects `activityItems`, `comments`, `feedItemComments`, and associated post/user data. Relevant fields include activity IDs, `item_key`, `type`, `comment_id`, timestamps, sender IDs, comment `user_id`, `ancestor_path`, `reaction`, `children_count`, and context fields `parentComments`, `canReply`, and `isMuted`. These fields help join a notification to a conversation. They are not proof that all descendant replies have been loaded.

## How to extract only comments awaiting your reply

**Use the activity feed to find candidates, then inspect the relevant conversation branch.** Neither `isNew`, the unread counter, a like, nor a positive reply count tells us whether you answered a specific person.

Recommended default definition:

> An incoming comment on my content, a direct reply to my comment, or an explicit mention; with no verified subsequent reply from me in that conversation branch; and not manually resolved or snoozed.

Implement the decision in this order:

1. Fetch a bounded window of replies and mentions, including items you already read. Upsert by stable source identity, and deduplicate notifications referring to the same comment.
2. Join each event to the incoming comment and its ancestors. Exclude your own comments, pure likes, subscription events, and bare restacks. Keep quote restacks and mentions in a separate optional lane if they contain text worth answering.
3. Check relevance: a comment on your Note/article, a reply whose parent is your comment, or a verified mention of you. Substack also shows “also replied” activity; participating in a thread is not sufficient evidence that every new comment is directed at you.
4. Read the relevant reply branch. A later reply by your numeric user ID directly to that incoming comment is strong evidence of an answer. A reply from you in a sibling branch is not. Deeper descendants require checking the path and conversation context.
5. Assign one of three statuses: **Needs reply**, **Answered**, or **Needs review**. Use Needs review when access fails, thread pagination is incomplete, the event cannot be resolved, or conversation targeting is ambiguous. Absence from a partial response is not proof of no reply.
6. Keep manual **Resolved** and **Snoozed** states separately. Reopen a conversation for a new incoming comment after your last reply; do not permanently suppress a whole thread ID.

Treat “Liked counts as handled” as an opt-in policy, default **off**. That is the main behavioral difference I recommend for your stated goal. No AI is required for candidate filtering, identity matching, or state tracking. AI could later help prioritize relevance, but should not silently decide a conversation is answered.

### Accuracy and completeness

“Only comments I need to reply to” contains a personal judgment: a thank-you or emoji may need no answer. Reliable data lets the app identify **unanswered candidates**; you decide whether to resolve them without replying.

A two-week activity scan is also not an all-time inventory. Show the scan window, last successful sync, and any incomplete fetch state. Because notification items may aggregate events or change timestamps, use overlapping scans and deduplication. Stop at a finite page cap, a repeated cursor, an empty page, or the window cutoff; label a capped result incomplete. Validate timestamp-tie behavior before claiming complete pagination.

If you want all comments on your own publication, add an independent scan of article comment threads and your own Notes, then merge by comment ID. This covers a different question from “everything that notified me.” Muted or non-notifying activity cannot be assumed to appear in the notification feed. [Substack’s notification guide](https://support.substack.com/hc/en-us/articles/14739792289172-What-notifications-do-I-get-about-Substack-Notes) confirms replies to Notes/comments and mentions as notification categories.

## What we should build first

**Recommendation: a local Chrome extension with an HTML inbox and manual Sync.** Keep normalized activity and personal queue state on the device. Start with “Open on Substack” to answer there, followed by synchronization to verify the reply.

| Approach | Best use | Tradeoff |
|---|---|---|
| Native Substack Replies tab | Use immediately | No dedicated unanswered/resolved queue verified |
| HTML inbox inside an extension | Small personal daily tool | Needs extension permissions, session handling, and internal-API maintenance |
| Local app plus authenticated collector | Integrate with other local workflows | More session and process management |
| Standalone HTML with imported JSON | Fastest UI experiment | Manual import; cannot independently refresh private notifications |
| Notification email ingestion | Fallback candidate source | Depends on email settings; misses context and cannot prove replies were completed |

A random HTML file cannot simply read your signed-in Substack activity with `fetch()`. Normal pages are constrained by origin and credential policies. An extension service worker with appropriate host permissions can make cross-origin requests, subject to actual authentication and cookie behavior. [Chrome’s network-request documentation](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests) explains this distinction. A specific session strategy still needs a working read-only spike; do not assume host permission alone guarantees authentication.

The first implementation can stay small: a manifest, background collector, HTML/CSS/JS inbox, a normalization/classification module, and local storage. Store account identity with the queue so switching Substack accounts cannot mix results. Render comment bodies as text or sanitized rich text. Do not put session cookies into HTML, logs, or a public server.

Suggested local records: source activity ID/key, comment ID, parent/root IDs when verified, author ID, source URL, timestamps, body, event kind, reply capability, classification plus evidence, last check time, and manual resolved/snoozed state. An explicit sync failure must retain the previous queue rather than replace it with a misleading empty state.

### A concrete build sequence

1. **Read-only collection spike.** Fetch the same replies/mentions request from an extension and show a small set of real candidates. Verify against the native Replies tab, validate authentication expiry, and test bounded pagination.
2. **Thread reconciliation.** Test a direct unanswered comment, your direct reply, someone else’s reply, your reply in a sibling branch, a new follow-up, and an inaccessible/incomplete thread. Verify each status against the actual conversation.
3. **Local inbox.** Add source links, Needs reply/Needs review/Resolved views, manual dismissal with undo, and visible sync coverage. A liked-but-unanswered fixture must remain visible by default.
4. **Optional direct reply.** Only after reads are reliable, validate the write payload and reply capability. Require a deliberate Send action, verify the returned comment, and handle ambiguous network failures without duplicating a reply.

The visual sketch accompanying this report uses fictional sample conversations. It demonstrates selection, filtering, manual resolution, undo, and the liked-as-handled policy. It is not a live extraction or a count of your outstanding replies.

Browser verification: the sample queue started at 4 needing reply, 1 needing review, and 2 handled. Enabling liked-as-handled changed the counts to 3/1/3. Resolving one item changed them to 2/1/4; Undo restored 3/1/3. The layout was visually inspected in Chrome, then reset to its initial state. This validates the sketch, not the proposed live collector.

## Remaining unknowns

- WriteStack’s precise server-side suppression rules and whether replies made outside WriteStack are reconciled independently of likes.
- Live response details and completeness/pagination behavior for comment reply branches in your account.
- Coverage of article comments, private/gated threads, quote restacks, and mentions across all activity variants.
- An official supported notification API contract: none found in the sources checked.

These do not prevent a prototype. They are the acceptance checks that separate a convenient filtered feed from a trustworthy reply inbox.

## Reproducible local evidence

- [Installed extension manifest](</Users/alialfredji/Library/Application Support/Google/Chrome/Default/Extensions/emdlbnkhjpfcooclfbodmhkhkohcjaoa/1.5.16_0/manifest.json>) — version, permissions, service worker, website bridge.
- [Installed activity implementation](</Users/alialfredji/Library/Application Support/Google/Chrome/Default/Extensions/emdlbnkhjpfcooclfbodmhkhkohcjaoa/1.5.16_0/assets/background.js>) — search `activity-feed-web`, `lastFetchedDate`, `activity-feed/save`, `feedItemComments`, `extractNextCursor`.
- [Installed request utilities](</Users/alialfredji/Library/Application Support/Google/Chrome/Default/Extensions/emdlbnkhjpfcooclfbodmhkhkohcjaoa/1.5.16_0/assets/scheduleUtils.7b497ea1.js>) — WriteStack host and request wrappers. These are minified files; no credential values are needed to understand the mechanism.
- Live [Substack Activity](https://substack.com/activity) and [WriteStack Activity Center](https://www.writestack.io/activity-center). Browser observations are point-in-time; a sanitized HAR was not saved.

Installed extension files can move when Chrome updates the extension. Public store version metadata differed from the installed version during this inspection; the technical findings above use the installed 1.5.16 source.
