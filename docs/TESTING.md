# Acceptance checklist

## 1. Automated checks

Use Node >=24. Run `npm test`, then `npm run check`. Tests use fictional fixtures and temporary databases, not your Substack account. They cover classification, preservation after failure, account separation, persistence, pagination bounds, source schema failures, app login and cross-origin protections. Passing fixtures validates those cases; it does not establish compatibility with every live Substack response.

## 2. Demo: no account required

1. `npm run demo`; open the app and log in with the passphrase from setup.
2. Before Refresh: no imported records, no successful refresh timestamp. Reload the page: still no activity collection.
3. Press Refresh: see fictional comments, with Needs reply, Review and Handled lanes. The sample badge must be visible.
4. Open a liked-but-unanswered comment: it remains pending. Open the sibling-reply example: also pending. The incomplete thread belongs in Review. The own-direct-reply example belongs in Handled.
5. Resolve a pending comment. It moves to Handled. Undo returns it. Resolve again, refresh, restart server and log in: the resolution survives.
6. At 390px phone width and 1440px desktop width, use the same lanes, details and buttons. No clipped controls or horizontal page scroll. Keyboard Tab and Enter operate controls.
7. Open both devices against one running instance. Resolve on one, reload/check connection on the other: shared state is consistent. Neither device silently syncs Substack.

## 2a. Incremental refresh and Resolve flow

1. Run the first Refresh and record the timestamp. The coverage message describes the initial bounded scan.
2. Refresh again without new activity. It should report an incremental check using the previous watermark and finish without walking the full history.
3. With a delayed fixture or real new activity, each checked item should appear while Refresh is still running. Existing items remain visible. If the refresh then fails, the prior saved view returns.
4. Resolve the selected Needs reply item. The Needs reply lane stays selected, the item moves to Handled, and the next pending item is selected. Repeat at the end of the list: the lane stays selected with an honest empty state.
5. Undo from Handled follows the same rule: Handled remains selected and the next handled item is selected.

## 3. Existing Chrome authentication

Use the latest setup in README/public/setup.html. Default live mode now requires the bundled extension in current Chrome, not a separate Chromium sign-in. Load unpacked `extension/`, pair from localhost, keep a signed-in Substack tab open, then Check connection and Refresh. Verify that the account is the one already signed into Chrome. Unpair should stop app access while Chrome stays signed in. Refresh from the phone should work only while the host/Chrome/extension/tab are available. Closing the Substack tab should produce a clear connection error, not an empty 'all handled' result.

The older isolated-browser checks below apply only if you explicitly set `REPLY_INBOX_COLLECTOR=browser`.

### Optional separate browser

1. Stop demo and run `npm start`. Live starts disconnected and does not show fictional records.
2. Press Connect Substack on desktop. Sign in directly on the real Substack page in the dedicated Chromium window; never enter Substack credentials into Reply inbox.
3. Return to Reply inbox and check connection. Your Substack identity should appear. If not, leave the host browser open and inspect whether Substack requires login or a challenge. No bypass is implemented.
4. Open the same app from your phone through the authenticated HTTPS route. Enter the app passphrase. Connection state must match; no extension is required on either device.
5. A sign-in only in phone Safari is not sufficient. Test this expectation when the dedicated collector is disconnected.

## 4. Live data validation — required before daily use

Press Refresh once. Compare records against `https://substack.com/activity` with Replies selected. Use existing examples if available; do not post test replies unless you deliberately choose to.

| Case | Expected |
|---|---|
| Direct incoming comment, complete thread, no own direct reply | Needs reply |
| You liked it but never replied | Still Needs reply |
| Someone else replied | Still Needs reply if tree is complete |
| You replied in a sibling branch | Does not clear this incoming comment |
| You replied directly after the incoming comment | Handled / answered |
| New incoming follow-up after your answer | Separate candidate; not suppressed by old resolution |
| Incomplete, ambiguous, unsupported or inaccessible thread | Review / visible partial coverage |
| Read notification without a reply | Still eligible |
| Pure like/follow/restack | Not a reply candidate |

For every incorrect result, record the source URL, expected lane, actual lane and displayed evidence. Do not share session cookies or raw authenticated responses. A personal judgment such as a thank-you needing no reply is handled with Resolve; the app cannot infer that preference.

## 5. Failure and isolation checks

- Stop the internet connection briefly and Refresh: show an error, keep previous records and last successful refresh. Reconnect before retrying.
- Disconnect Substack: live records become hidden. The app-owned session is removed. Reconnecting the same account restores its records; another account must see a separate inbox.
- Rapidly press Refresh or refresh from two devices: the API allows one collection at a time.
- A capped scan must say partial. An empty partial scan must not imply that every comment has been handled.
- Stop Node: phone route cannot collect or read data. Restart: SQLite state survives, app login is required again.

## Release gate

Accept the UI after the demo checks. Accept live collection only after host sign-in, a successful real refresh, and the live cases above match visible Substack threads. Phone-only Substack authentication and automatic background sync are outside this version.
