/** Static, fictional data used only when REPLY_INBOX_MODE=demo. */
export function demoCollection() {
  return {
    accountId: "demo",
    displayName: "Demo account",
    handle: "demoaccount",
    avatar: null,
    latestActivityAt: "2026-09-16T15:20:00.000Z",
    coverage: {
      complete: false,
      message: "Fictional two-week scan: one conversation has incomplete reply evidence.",
    },
    candidates: [
      candidate("need-1", "comment-need-1", "Rina Vale", "Could you share the checklist?", {
        createdAt: "2026-08-28T09:00:00.000Z",
      }),
      candidate("liked-1", "comment-liked-1", "Omar Field", "This explanation helped a lot.", {
        createdAt: "2026-08-29T09:00:00.000Z",
        liked: true,
      }),
      candidate("sibling-1", "comment-sibling-1", "Mia Chen", "What did you use for the prototype?", {
        createdAt: "2026-08-30T09:00:00.000Z",
        replies: [reply("reply-sibling", "demo", "another-comment", "2026-08-30T10:00:00.000Z")],
      }),
      candidate("followup-1", "comment-followup-1", "Theo Moss", "One more question: where is the template?", {
        createdAt: "2026-08-31T09:00:00.000Z",
        replies: [reply("reply-to-previous-comment", "demo", "previous-comment", "2026-08-30T16:00:00.000Z")],
      }),
      candidate("incomplete-1", "comment-incomplete-1", "Jules Park", "Can you expand on the second point?", {
        createdAt: "2026-09-01T09:00:00.000Z",
        threadComplete: false,
      }),
      candidate("answered-1", "comment-answered-1", "Nora Bell", "Was the migration reversible?", {
        createdAt: "2026-09-02T09:00:00.000Z",
        replies: [reply("reply-direct", "demo", "comment-answered-1", "2026-09-02T10:00:00.000Z")],
      }),
      candidate("irrelevant-1", "comment-irrelevant-1", "Site notice", "A fictional moderation notice.", {
        relevant: false,
      }),
      candidate("self-1", "comment-self-1", "Demo account", "A fictional comment written by this account.", {
        authorId: "demo",
      }),
    ],
  };
}

function candidate(id, commentId, authorName, body, overrides = {}) {
  return {
    id,
    commentId,
    authorId: `author-${id}`,
    authorName,
    authorHandle: authorName.toLowerCase().replace(/[^a-z]+/g, "").slice(0, 18),
    authorAvatar: null,
    body,
    context: "Fictional post: Building a calmer reply workflow",
    url: null,
    sourceTitle: "Building a calmer reply workflow",
    sourceBody: "A practical note about keeping a small, deliberate queue for conversations that deserve a thoughtful response.",
    sourceUrl: null,
    sourceCreatedAt: "2026-08-26T14:00:00.000Z",
    createdAt: "2026-08-28T09:00:00.000Z",
    liked: false,
    relevant: true,
    threadComplete: true,
    replies: [],
    ...overrides,
  };
}

function reply(id, authorId, parentId, createdAt) {
  return { id, authorId, parentId, createdAt };
}
