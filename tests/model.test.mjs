import assert from "node:assert/strict";
import test from "node:test";
import { demoCollection } from "../src/demo.mjs";
import { classifyCandidates } from "../src/model.mjs";

const accountId = "self";
const incoming = (id, overrides = {}) => ({
  id: `item-${id}`,
  commentId: `comment-${id}`,
  authorId: `author-${id}`,
  authorName: "A reader",
  body: "A question",
  context: "A post",
  url: "https://example.substack.com/p/post",
  createdAt: "2026-08-01T10:00:00.000Z",
  liked: false,
  relevant: true,
  threadComplete: true,
  replies: [],
  ...overrides,
});

test("classifies only a later direct reply by this account as answered", () => {
  const candidate = incoming("answered", {
    replies: [{ id: "r1", authorId: accountId, parentId: "comment-answered", createdAt: "2026-08-01T10:01:00.000Z" }],
  });
  const [item] = classifyCandidates([candidate], accountId, "2026-08-02T00:00:00.000Z");
  assert.equal(item.status, "answered");
  assert.match(item.evidence, /direct reply/);
});

test("does not treat likes, sibling replies, or earlier direct replies as answers", () => {
  const items = classifyCandidates([
    incoming("liked", { liked: true }),
    incoming("sibling", { replies: [{ id: "r", authorId: accountId, parentId: "other", createdAt: "2026-08-01T10:01:00.000Z" }] }),
    incoming("early", { replies: [{ id: "r", authorId: accountId, parentId: "comment-early", createdAt: "2026-08-01T09:59:00.000Z" }] }),
  ], accountId);
  assert.deepEqual(items.map((item) => item.status), ["needs", "needs", "needs"]);
  assert.equal(items[0].liked, true);
});

test("keeps ambiguous, incomplete, and malformed timing evidence in review", () => {
  const items = classifyCandidates([
    incoming("incomplete", { threadComplete: false }),
    incoming("unknown", { relevant: null }),
    incoming("bad-time", { createdAt: "not-a-date" }),
    incoming("unknown-target", { replies: [{ id: "r", authorId: accountId, parentId: null, createdAt: "2026-08-01T10:01:00.000Z" }] }),
    incoming("unreadable-replies", { replies: null }),
  ], accountId);
  assert.deepEqual(items.map((item) => item.status), ["review", "review", "review", "review", "review"]);
});

test("excludes irrelevant and self candidates and deduplicates by first comment id", () => {
  const first = incoming("duplicate", { body: "First copy" });
  const duplicate = incoming("later-copy", { commentId: first.commentId, body: "Second copy" });
  const items = classifyCandidates([
    incoming("irrelevant", { relevant: false }),
    incoming("self", { authorId: accountId }),
    first,
    duplicate,
  ], accountId);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, first.id);
  assert.equal(items[0].body, "First copy");
});

test("the fictional demo fixture covers every classification edge", () => {
  const collection = demoCollection();
  const items = classifyCandidates(collection.candidates, collection.accountId);
  assert.equal(collection.accountId, "demo");
  assert.deepEqual(items.map((item) => item.status), ["needs", "needs", "needs", "needs", "review", "answered"]);
  assert.equal(items[1].liked, true);
});
