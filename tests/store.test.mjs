import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { InboxStore } from "../src/store.mjs";

const item = (id, accountId, overrides = {}) => ({
  id,
  commentId: `comment-${id}`,
  authorName: "Reader",
  body: `Body ${id}`,
  context: "Post context",
  url: "https://example.substack.com/p/post",
  createdAt: "2026-08-01T10:00:00.000Z",
  liked: false,
  status: "needs",
  evidence: "No direct reply was found.",
  manualState: "open",
  accountId,
  ...overrides,
});

function temporaryStore(t) {
  const directory = mkdtempSync(join(tmpdir(), "reply-inbox-"));
  const path = join(directory, "inbox.sqlite");
  const store = new InboxStore(path);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { store, path };
}

test("partitions accounts and returns newest items first", (t) => {
  const { store } = temporaryStore(t);
  store.applySync("a", [item("old", "a"), item("new", "a", { createdAt: "2026-08-02T10:00:00.000Z" })], {
    lastSync: "2026-08-03T10:00:00.000Z", coverage: { complete: true, message: "Complete" },
  });
  store.applySync("b", [item("only-b", "b")], { lastSync: "2026-08-03T11:00:00.000Z", coverage: null });
  assert.deepEqual(store.list("a").map((row) => row.id), ["new", "old"]);
  assert.deepEqual(store.list("b").map((row) => row.id), ["only-b"]);
  assert.deepEqual(store.meta("a"), {
    lastSync: "2026-08-03T10:00:00.000Z", coverage: { complete: true, message: "Complete" },
    cursorAt: "2026-08-03T10:00:00.000Z",
  });
});

test("keeps a separate activity cursor when a refresh does not reach its boundary", (t) => {
  const { store } = temporaryStore(t);
  store.applySync("a", [item("one", "a")], { lastSync: "attempt-one", coverage: null, cursorAt: "safe-cursor" });
  store.applySync("a", [item("two", "a")], { lastSync: "attempt-two", coverage: null, cursorAt: "safe-cursor" });
  assert.deepEqual(store.meta("a"), { lastSync: "attempt-two", coverage: null, cursorAt: "safe-cursor" });
});

test("adds the activity cursor to databases created by the earlier schema", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "reply-inbox-migration-"));
  const path = join(directory, "inbox.sqlite");
  const legacy = new DatabaseSync(path);
  legacy.exec("CREATE TABLE inbox_meta (account_id TEXT PRIMARY KEY, last_sync TEXT, coverage_json TEXT)");
  legacy.close();
  const store = new InboxStore(path);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  assert.deepEqual(store.meta("a"), { lastSync: null, coverage: null, cursorAt: null });
  assert.ok(store.db.prepare("PRAGMA table_info(inbox_meta)").all().some((column) => column.name === "cursor_at"));
});

test("sync preserves manual resolution, post dates, persists after restart, and keeps unseen records", (t) => {
  const { store, path } = temporaryStore(t);
  store.applySync("a", [item("one", "a", { sourceCreatedAt: "2026-07-30T08:00:00.000Z" }), item("two", "a")], { lastSync: "first", coverage: { complete: false, message: "Partial" } });
  assert.equal(store.setState("a", "one", "resolved").manualState, "resolved");
  store.applySync("a", [item("one", "a", { body: "Updated source body", sourceCreatedAt: "2026-07-30T08:00:00.000Z" })], { lastSync: "second", coverage: { complete: true, message: "Complete" } });
  assert.equal(store.list("a").find((row) => row.id === "one").manualState, "resolved");
  assert.equal(store.list("a").find((row) => row.id === "two").body, "Body two");
  store.close();
  const restarted = new InboxStore(path);
  t.after(() => restarted.close());
  assert.equal(restarted.list("a").find((row) => row.id === "one").body, "Updated source body");
  assert.equal(restarted.list("a").find((row) => row.id === "one").sourceCreatedAt, "2026-07-30T08:00:00.000Z");
  assert.equal(restarted.meta("a").lastSync, "second");
});

test("applySync rolls back item and metadata changes when an item is invalid", (t) => {
  const { store } = temporaryStore(t);
  store.applySync("a", [item("stable", "a")], { lastSync: "before", coverage: { complete: true, message: "Before" } });
  assert.throws(() => store.applySync("a", [
    item("stable", "a", { body: "Should roll back" }),
    item("bad", "a", { id: null }),
  ], { lastSync: "after", coverage: { complete: false, message: "After" } }), /item.id/);
  assert.equal(store.list("a")[0].body, "Body stable");
  assert.equal(store.meta("a").lastSync, "before");
});
