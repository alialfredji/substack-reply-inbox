# Substack reply inbox

A small local inbox for replies and mentions on your Substack posts and notes.

- For Substack writers who want to answer every reply without digging through notifications.
- Shows which replies still need an answer and lets you mark them done.
- Runs on your own machine. Data stays in a local SQLite file.

![Connect screen](artifacts/ui-redesign/live-connection-desktop.png)

## Quick start

Needs Node 24 or newer.

```sh
git clone https://github.com/alialfredji/substack-reply-inbox.git
cd substack-reply-inbox
npm install
npm run dev
```

Open [http://127.0.0.1:8780](http://127.0.0.1:8780).
The app shows how to copy your `substack.sid` cookie from Chrome DevTools.

To try it with made-up data and no cookie:

```sh
npm run demo
```

Then open [http://127.0.0.1:8781](http://127.0.0.1:8781).

## Usage

- The app syncs once when it opens. Use refresh to sync again.
- Replies you already answered are marked as answered. Likes do not count.
- Unclear threads go to Needs review instead of a guess.
- Mark a conversation done and it stays done.
- Each item links back to the reply on Substack.

## How it works

The first sync reads up to the last 7 days.
Later syncs only fetch activity newer than the last saved point.
The cookie is kept in your browser's local storage.
It is sent to the app only for Substack reads, never logged and never saved on the server.

## Development

```sh
npm test
npm run check
```

The older browser extension prototype still runs with `npm run legacy`. You don't need it.

## Docs

- [How sync works](docs/sync.md)
- [Substack activity API notes](docs/substack-activity-api.md)
- [Deployment with Docker Compose](docs/deployment.md)
- [Testing](docs/TESTING.md)
