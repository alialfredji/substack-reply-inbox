# Substack connection: existing Chrome is now the default

## Update: reuse the signed-in Chrome session

The default live collector now uses `extension/` plus `src/chrome-bridge.mjs`. Load the extension once in current desktop Chrome, pair it from the authenticated localhost app, and keep a Substack tab open. Fixed same-origin GETs reuse that tab's normal Substack session. No separate Chromium launch, cookie export or second login while the existing session is valid. Phone Refresh uses the same host bridge; Chrome and the host must stay awake.

Pairing uses a 32-byte random local token. The WebSocket accepts only loopback, a Chrome extension origin and that token; public proxy requests are rejected. Disconnect/unpair rotates the bridge token and leaves Chrome's Substack login intact. The extension has scripting/storage/alarms permissions and Substack host access, without cookies permission. Heartbeats only maintain transport, not background collection. Chrome 120+ is required for the 30-second reconnect alarm.

Chrome's [default-profile remote-debugging protection](https://developer.chrome.com/blog/remote-debugging-port) is why this version uses an extension instead of pointing Playwright at everyday Chrome. [Extension request rules](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests), [WebSocket service workers](https://developer.chrome.com/docs/extensions/how-to/web-platform/websockets) and [alarms](https://developer.chrome.com/docs/extensions/reference/api/alarms) provide the primary implementation basis.

Protocol and fixture checks are automated; installation into the owner's actual Chrome and an authenticated live sync remain owner acceptance steps. The following initial research describes the previous dedicated-browser path, now optional with `REPLY_INBOX_COLLECTOR=browser`. API-shape evidence and conservative coverage limits still apply.

## Previous dedicated-browser implementation

Reviewed 6 September 2026. One service supplies the same inbox to phone and desktop. Refresh is manual. Opening the app checks connection status through the self endpoint; it does not collect the inbox.

## Phone login finding

**The inbox works on a phone; the initial Substack connection requires the host computer.** Signing into Substack in phone Safari or Chrome does not authorize a different website or its backend to read that session. Browsers separate origins and cookie stores. No supported Substack notification OAuth flow was found in the reviewed official materials. A “Sign in with Substack” redirect cannot honestly be implemented by inventing a callback.

The app has its own access passphrase. “Connect Substack” opens a separate Chromium window on the computer running the service. The owner signs in there manually, returns to the inbox, checks the connection, then presses Refresh. The phone later uses the same protected service and saved inbox. Reply links open Substack on the device being used; that device may separately need to sign in.

| Approach | Works now? | Requirement / trade-off |
|---|---|---|
| Shared web UI + dedicated host browser | Implemented adapter | Host stays awake; first sign-in and expired-session recovery happen there. No extension. |
| Phone Substack login automatically grants backend access | No supported route verified | Would require an official delegated-auth API; a popup alone cannot share the session. |
| Desktop extension uploads normalized records | Possible future fallback | Desktop Chrome extension and connected desktop needed to sync; phone still displays the web inbox. |
| Remote browser login from phone | Not implemented | Requires a secured remote desktop/browser streaming service and careful credential isolation; much larger scope. |

## Reads and evidence

| Read | Purpose | Evidence / implementation limit |
|---|---|---|
| `GET /api/v1/user/profile/self` | Verify signed-in numeric account ID | Independent source implementation/reference; strict shape check. Never infer identity from a public author byline. |
| `GET /api/v1/activity-feed-web?filter=replies-and-mentions` | Candidate events | HTTP 200 observed in earlier Chrome research; installed WriteStack 1.5.16 source uses `activityItems`, `comments`, `feedItemComments`. |
| Same with `after=<oldest updated_at>` | Bounded older pages | WriteStack source-backed timestamp pagination. Four pages / fourteen days by default. |
| `GET /api/v1/reader/comment/{id}` | Incoming comment and ancestors | Public Note HTTP 200 verified in this build: `item.comment` / `item.parentComments`; detail comment includes `children_count`. |
| `GET /api/v1/reader/comment/{id}/replies` | Reply tree | Public Note and leaf-reply HTTP 200 verified: `rootComment` / `commentBranches[].comment` / `descendantComments`. Root omits count, so fullness reconciles detail `children_count`, with no `moreBranches`, `nextCursor`, or hidden branches. |

These notification/thread routes are **unofficial internal endpoints**. A supported official public-data API exists; its published terms do not establish access to private notifications. No credentials are exposed through the app API. There are no POSTs to Substack, likes, reply automation, cookie export, or periodic collection.

The adapter runs same-origin GETs inside its own persistent Playwright Chromium profile, never everyday Chrome. That directory is mode 0700 and has an app ownership marker; disconnect closes the browser and removes only that owned profile. A 401 requires login, 403 stops the affected read without challenge bypass, and 429 aborts the sync without immediate retry. Refreshes are bounded to 90 seconds, 4 pages and 60 candidates by default. Previous saved records survive a failed sync. Account identity is rechecked at the end to reject mid-sync account switches.

## Coverage and validation limits

Activity discovery covers the returned replies-and-mentions window. It is not an all-time archive. Missing comment joins, unknown event types, missing authors, gated/partial trees, unsupported article comments and continuation tokens remain visible as partial coverage / Review, rather than a false “all answered.” Being the notification recipient does not prove a reply is directed to you: V1 marks relevance as proven only when the immediate parent is your own comment or Note. Other comments and mentions stay Review. Likes do not prove an answer. A verified own direct reply can prove an answer even if the rest of the branch is incomplete. Records outside the latest bounded scan remain saved with their older evidence; a recent global sync time does not prove every older record was rechecked. Missing canonical source URLs are omitted instead of guessing a route.

Fixture tests exercise the response mapper, identity checks, no-activity status check, pagination limit, counts, ancestor paths, rate limiting, account switching and profile deletion safety. Public Notes 87323384 and leaf reply 87345459 were read anonymously to verify the real thread response shape; no private account data was needed. A source `type: feed` and validated author handle permit the observed `/@handle/note/c-id` link form; other records require a supplied canonical URL. **The dedicated profile has not been signed into the owner's real account by an agent.** Authenticated endpoint behavior and account-specific coverage still require the owner's setup/validation pass. Some article comments may fail the reader route and remain Review; a publication-specific adapter is not included in V1.

## Sources

- [Substack Developer API terms](https://substack.com/api-tos): official public-data scope.
- [Substack Developer API help page](https://support.substack.com/hc/en-us/articles/45099095296916-Substack-Developer-API): discovered; access redirected during review, so its full contents were not used as evidence.
- [Playwright persistent browser contexts](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-persistent-context) and [authentication state guidance](https://playwright.dev/docs/auth).
- [MDN same-origin policy](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy): browser separation and cross-origin reads.
- [postcli client implementation](https://github.com/postcli/substack/blob/main/src/lib/substack.ts): comment/branch field names (third-party source evidence).
- [Public Note used to verify response shape](https://substack.com/@escapethecubicle/note/c-87323384): publicly shared source; only structural fields were inspected.
- [Account endpoint reference](https://github.com/AnthonyDavidAdams/substack-api-reference/blob/main/ENDPOINTS.md): self endpoint shape (third-party reference, not an official stability promise).
- Installed WriteStack 1.5.16 extension `assets/background.js`: activity mapping and timestamp paging inspected locally; proprietary source is not copied into this project.
