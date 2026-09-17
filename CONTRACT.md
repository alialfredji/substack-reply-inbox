# Reply inbox implementation contract

## Current revision: incremental progressive refresh

After a successful baseline, the server passes the account's safe activity cursor to `collect({since,onCandidate})`. The collector scans newest-first and stops when the feed crosses `since - 5 minutes`; candidates without reliable activity timestamps make coverage partial. `lastSync` records the latest attempt for display, while `cursorAt` advances only when the activity scan reaches its boundary. A capped or unmappable scan retains the previous cursor so later refreshes cannot skip unseen activity. Initial refresh still scans the bounded 14-day window. Detail and reply requests run with concurrency 2, including both reads for one candidate in parallel.

When the UI requests `Accept: application/x-ndjson`, `POST /api/sync` emits `{type:'item',item,progressCount}` as each candidate is classified, then `{type:'complete',items,lastSync,coverage,connection,incremental}`. Transient items are not committed until final owner identity verification and atomic `applySync`; streamed errors restore the client's pre-refresh view. JSON response remains supported for compatibility.

Local Resolve/Undo never changes the active lane. The changed item leaves that lane and selection advances to the next visible item. Side-panel UI and direct reply/send are documented future work only.

## Current revision: existing Chrome by default

`REPLY_INBOX_COLLECTOR=chrome` is now the live default. `src/chrome-bridge.mjs` attaches a loopback-only paired WebSocket at `/extension-bridge`; `extension/` executes a strict allowlist of same-origin reads inside an existing signed-in Substack tab. No cookie copying or separate Chrome process. `POST /api/extension/pair` requires app login, valid Origin, localhost Host and no proxy headers; returns `{token,port}`. The web UI exposes Pair Chrome extension and Check connection. Unpair rotates the bridge token without signing Chrome out. `authMethod` is `chrome-extension` for this path; `canLaunchBrowser=false`. Phone Refresh uses the same host connection. Keep host/Chrome/Substack tab available. Heartbeats are transport-only.

The original dedicated Playwright implementation below remains an explicit optional `REPLY_INBOX_COLLECTOR=browser` path. Shared source reads/classifier/store interfaces are unchanged; a successful sync also returns `connection` to refresh the displayed account identity.


Single-owner app: same responsive browser UI on phone and desktop, backed by one Node.js service and SQLite database. Manual refresh only. Check app login + Substack connection on opening; never silently collect activity on page load. Replies open the original Substack thread. No posting, likes, AI, or background schedules in V1.

## Ownership

- Orchestrator: package.json, server.mjs, application authentication, integration, setup/testing docs, HTML delivery report, final review.
- Collector agent: src/collector.mjs and collector tests; docs/auth-research.md. Own dedicated Playwright Chromium profile, read-only Substack adapter, sanitized failures. Research real endpoint shapes before mapping.
- Data agent: src/model.mjs, src/store.mjs, src/demo.mjs and their tests. Conservative classification and SQLite persistence.
- UI agent: public/index.html, public/app.js, public/styles.css only. Responsive accessible app, same behavior on desktop and phone.

## Runtime

ES modules, Node >=24 (node:sqlite DatabaseSync), playwright dependency. Native node:http server. No framework/build step. Bind 127.0.0.1, default port 8780. No project inside old report. Data in .data/ ignored by git. No credentials copied from everyday Chrome. Demo and live records isolated.

## API JSON envelope

Success: plain object below. Failure: {error:{code,message}} with suitable status. All /api/* require app session except /api/login and /api/health. Same-origin mutation checks; HttpOnly session cookie; timing-safe access passphrase auth. /api/login POST {password}; /api/logout POST {}. Cookies not returned in JSON. Token configured REPLY_INBOX_PASSWORD; startup local setup if absent, orchestrator decides.

- GET /api/status -> {mode:'demo'|'live',connection:{state:'connected'|'disconnected'|'checking'|'error',displayName?,message?},lastSync:null|ISO,coverage:null|{complete:boolean,message:string},syncing:boolean,authMethod:'host-browser',canLaunchBrowser:boolean}
- GET /api/inbox -> {items:InboxItem[]}; all lanes available to UI.
- POST /api/sync {} -> {items, lastSync, coverage}; synchronous bounded job; 409 if syncing; failure preserves prior items.
- POST /api/connect {} -> {message}; opens Substack login in dedicated Chromium ON HOST. Phone UI explains where login happens; no promise of phone OAuth. No activity collection.
- POST /api/disconnect {} -> {message}; clears dedicated Substack profile/session; live inbox hidden until same account reconnects.
- POST /api/items/:id/state {state:'resolved'|'open',accountId:string} -> {item}; local resolution only, supports undo. IDs encodeURIComponent. accountId is the selected item's owner; stale account actions rejected with 409.

InboxItem: {id:string,commentId:string,authorName:string,body:string,context:string,url:string|null,createdAt:string,liked:boolean,status:'needs'|'review'|'answered',evidence:string,manualState:'open'|'resolved',accountId:string}. Effective Handled if answered or resolved. Include source unread only if useful; never use unread/likes as answered evidence.

## Module interfaces

collector.mjs exports class SubstackCollector:
constructor({profileDir, headless=false}); status() -> connection (also accountId:string when connected; no secret); connect() -> {message}; disconnect() -> void; close() -> void; collect({days=14,maxPages=4,maxComments=60}={}) -> {accountId:string,displayName:string,candidates:Candidate[],coverage:{complete:boolean,message:string}}. Identity from verified signed-in self endpoint. If status identity unverified, disconnected; never guess it. Launch dedicated profile, no system Chrome automation. Collect only on explicit request. Timeout bounded.

Candidate: {id:string,commentId:string,authorId:string,authorName:string,body:string,context:string,url:string|null,createdAt:string,liked:boolean,relevant:true|false|null,threadComplete:boolean,replies:Array<{id:string,authorId:string,parentId:string|null,createdAt:string}>,unavailableReason?:string}. Direct replies are sufficient to prove answered. No-reply claim only when relevance true AND threadComplete; ambiguous source/partial thread => review. Comments by self excluded. Source-shape uncertainty => review or collection failure, never fake emptiness. Raw credentials/responses never exposed to frontend or logs.

model.mjs exports classifyCandidates(candidates,accountId,checkedAt=ISO) -> InboxItem[]. Excludes irrelevant/self; dedupe stable comment ID. Own direct reply parentId equals candidate.commentId, createdAt >= incoming => answered even if remaining thread incomplete. Own sibling reply is not an answer. Otherwise needs only if threadComplete/relevant; review for ambiguity/incomplete. Liked unchanged.

store.mjs exports class InboxStore: constructor(dbPath); list(accountId) -> items; applySync(accountId,items,{lastSync,coverage}) -> atomic upsert with manual state preserved and metadata; meta(accountId)->{lastSync:null|ISO,coverage:null|object}; setState(accountId,id,state) -> item|null; close(). Do not delete unseen older records on truncated scan; transaction rollback on failure. Account partitioning always. Return latest items in createdAt DESC order.

demo.mjs exports demoCollection() -> same shape as collect, static fictional candidates incl unanswered/liked/sibling reply/new followup/incomplete/answered, accountId='demo'. Demo is explicit REPLY_INBOX_MODE=demo. UI prominent sample badge. No real Substack reads in demo. Mutations persist locally in demo DB, no external sends.

## UI requirements

Login screen with app passphrase. On load GET status then inbox. Auth errors -> app login. Connection state distinguished from app access. Manual Refresh button; disabled while busy/disconnected. Connect Substack button explains host browser requirement. No automatic refresh intervals or load-time sync. Display scan coverage and last sync; failures retain queue. Filters Needs reply/Review/Handled with counts; search optional; details include evidence + source link and local Resolve/Undo. Same UI/actions on mobile and desktop. Prevent XSS with textContent. No fake posting. Source links only verified https Substack hosts. Hide source action if null. Empty state honest about connectivity and partial coverage. Link /report.html and /setup.html to orchestrator-created concise docs.
