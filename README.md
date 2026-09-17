# Substack reply inbox

A small local queue for replies and mentions on your Substack posts and notes. It fetches one week on first use, then requests only new activity past the saved high-water mark. You can mark conversations done, and that state persists in a local SQLite database.

## Run it

Node 24 or newer is required.

```sh
cd /Users/alialfredji/dev/vibe-code/substack-reply-inbox
npm install
npm run dev
```

Open [http://127.0.0.1:8780](http://127.0.0.1:8780). The interface explains how to copy the `substack.sid` value from Chrome DevTools. The cookie is saved only in that browser's `localStorage`, sent only to the local Node process for Substack reads, never logged, and never persisted by the server.

For fictional data without a cookie:

```sh
npm run demo
```

Then open [http://127.0.0.1:8781](http://127.0.0.1:8781).

## What it does

- Reads the authenticated Substack identity, replies-and-mentions activity, comment detail, and reply branches.
- Classifies a direct later reply by your account as answered. Likes and sibling replies do not count as answers.
- Keeps uncertain or incomplete thread evidence in Review rather than guessing.
- Shows the commenter, incoming text, related post or note context, and links back to Substack.
- Stores queue items, sync cursor, and Done state in `.data/react-live.sqlite`.
- Automatically syncs once when the app opens and supports manual refresh.

The initial sync is bounded to seven days, ten activity pages, and 100 candidate comments. Later syncs stop after crossing the previous safe activity cursor with a five-minute overlap. The cursor advances to the newest observed activity only when the activity window completed; partial scans preserve the earlier cursor so unseen events are not skipped.

## Development checks

```sh
npm test
npm run check
```

The reverse-engineered API notes are in [docs/substack-activity-api.md](docs/substack-activity-api.md). The previous extension-based prototype remains available with `npm run legacy`, but it is not required for the primary application.
