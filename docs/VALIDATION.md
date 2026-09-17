# Validation record — latest Chrome update

- **55 automated tests passed, 0 failed**, including incremental cursor, migration and streaming tests, eight real WebSocket bridge tests, seven extension protocol/fetch tests, and server-to-simulated-extension integration. Syntax checks include the server, web UI, worker and popup.
- The first refresh remains a bounded baseline. Later refreshes stop at the safe activity cursor with a five-minute overlap. A capped scan retains that cursor instead of skipping unseen work. Detail/reply reads run two conversations at a time; classified items stream before the atomic final save.
- Chrome UI verified that Resolve leaves Needs reply selected, removes the resolved item, and selects the next pending item.
- Chrome 120+ is the declared minimum (30-second reconnect alarms). The extension reuses an existing Substack tab; a Playwright browser is not launched by the default collector.
- UI checked in current Chrome: default live mode shows Pair Chrome extension and Check connection, manual Refresh stays disabled until verified, and local pairing displays the correct port with a masked key. No real extension permissions were granted or owner session copied during these checks.
- Owner still needs to Load unpacked, pair, and validate a real authenticated sync. A simulated extension response validates transport and API integration, not the installed Chrome extension against the owner's account.
- Local pairing/proxy rejection, token rotation, strict read allowlists and unchanged inbox behavior passed regression checks. Unpairing is designed to leave Chrome's Substack login intact.

## Initial build record (historical)
# Validation record — 6 September 2026

## Completed

- Installed locked Playwright 1.63.0 and its Chromium build. Tested on Node 25.8.2; project requires Node >=24. A separate agent also checked the demo interface on Node 24.
- `npm test`: **34 passed, 0 failed**. Includes 20 collector cases, 5 classification/fixture cases, 3 store cases, and 6 server integration cases.
- `npm run check`: server and frontend syntax passed.
- Chrome UI: app login, manual refresh, Needs/Review/Handled counts, comment selection, Resolve → Handled and Undo → Needs. The demo returned 4 Needs reply, 1 Review and 1 Handled before manual changes.
- Responsive inspection using narrow phone and desktop viewport overrides (390×844 and 1440×960 requested). Narrow layout had no horizontal overflow; selecting a comment scrolled its detail/actions into view. Desktop uses list and detail side by side. No browser console errors observed during this flow.
- Dedicated public Substack thread endpoints returned HTTP 200 during collector research. Their actual shape corrected reply-tree completeness parsing. This was anonymous public data, not the owner's authenticated collection.
- Independent server review found and fixed account-switching races. Inbox reads are hidden during identity revalidation, and Resolve/Undo carry the rendered record's expected owner ID. Frontend session-generation guards prevent stale responses repainting a signed-out/new session.
- Demo data has no invented outbound source links. In live mode, only validated HTTPS Substack URLs are clickable; missing links stay unavailable.

## What the tests establish

Classification distinguishes direct own replies from likes, siblings, earlier replies, unknown targeting and incomplete evidence. SQLite sync is atomic, retains local resolutions and unseen records, partitions accounts and persists across reopening. Server tests verify app authentication, hostile Origin/Host rejection, protected files, manual-only activity collection, failure preservation, concurrent-sync rejection, secure public cookies, login throttling, stale-owner rejection and identity-check isolation. Adapter tests cover source-shape failures, pagination caps, rate limits, account switches, profile ownership and error sanitization.

## Still requires the owner

- Sign into Substack in the new dedicated Chromium profile on the host computer.
- Run an authenticated activity refresh and compare every lane to real Substack threads, especially article/gated content and aggregated notification types.
- Test actual phone Safari over the protected HTTPS route. Chrome responsive inspection is not a claim of testing physical Safari hardware.
- Evaluate whether a thank-you or other unanswered candidate personally deserves a reply; use local Resolve where it does not.

No Substack comments, messages, likes or posts were created. No everyday Chrome session was copied into the app. Phone-only Substack authentication, direct reply posting and background schedules are not implemented.

## Review ownership

The orchestrator implemented the HTTP server, app authentication, integration tests, setup and report. Astra handled authenticated-collector research and implementation; Sol (high effort) handled the frontend; Terra (high effort) handled classification/storage and an independent server audit. The orchestrator reviewed integration, fixed findings, ran the combined checks and inspected both layouts.
