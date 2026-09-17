/**
 * Turn collector candidates into the small, deliberately conservative inbox
 * model consumed by the API and UI.
 */
export function classifyCandidates(candidates, accountId, checkedAt = new Date().toISOString()) {
  if (!Array.isArray(candidates)) return [];

  const seenCommentIds = new Set();
  const items = [];

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;

    const commentId = stringOrNull(candidate.commentId);
    if (!commentId || candidate.relevant === false || candidate.authorId === accountId) continue;
    if (seenCommentIds.has(commentId)) continue;
    seenCommentIds.add(commentId);

    const incomingAt = timestamp(candidate.createdAt);
    const replies = Array.isArray(candidate.replies) ? candidate.replies : null;
    const replyEvidenceUncertain = !replies || replies.some((reply) => {
      if (!reply || typeof reply !== "object") return true;
      if (reply.authorId !== accountId) return false;
      if (!stringOrNull(reply.parentId)) return true;
      return reply.parentId === commentId && timestamp(reply.createdAt) === null;
    });
    const directOwnReply = replies?.some((reply) => (
      reply &&
      reply.authorId === accountId &&
      reply.parentId === commentId &&
      timestamp(reply.createdAt) !== null &&
      incomingAt !== null &&
      timestamp(reply.createdAt) >= incomingAt
    ));

    let status;
    let evidence;
    if (directOwnReply) {
      status = "answered";
      evidence = "A direct reply from this account appears after the incoming comment.";
    } else if (candidate.relevant === true && candidate.threadComplete === true && incomingAt !== null && !replyEvidenceUncertain) {
      status = "needs";
      evidence = `No direct reply was found in a complete thread scan as of ${checkedAt}.`;
    } else {
      status = "review";
      evidence = reviewEvidence(candidate);
    }

    items.push({
      id: stringOrNull(candidate.id) || commentId,
      commentId,
      authorName: stringOrNull(candidate.authorName) || "Unknown author",
      authorHandle: stringOrNull(candidate.authorHandle),
      authorAvatar: stringOrNull(candidate.authorAvatar),
      body: stringOrNull(candidate.body) || "",
      context: stringOrNull(candidate.context) || "",
      url: stringOrNull(candidate.url),
      sourceTitle: stringOrNull(candidate.sourceTitle) || stringOrNull(candidate.context) || "Substack conversation",
      sourceBody: stringOrNull(candidate.sourceBody) || "",
      sourceUrl: stringOrNull(candidate.sourceUrl),
      sourceCreatedAt: stringOrNull(candidate.sourceCreatedAt),
      createdAt: stringOrNull(candidate.createdAt) || "",
      liked: candidate.liked === true,
      status,
      evidence,
      manualState: "open",
      accountId,
    });
  }

  return items;
}

function reviewEvidence(candidate) {
  if (candidate.unavailableReason) return `Review required: ${candidate.unavailableReason}`;
  if (candidate.relevant !== true) return "Review required because the comment’s relevance is uncertain.";
  if (candidate.threadComplete !== true) return "Review required because the thread is incomplete.";
  if (timestamp(candidate.createdAt) === null) return "Review required because the incoming timestamp is unavailable.";
  return "Review required because the thread targeting evidence is incomplete.";
}

function stringOrNull(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function timestamp(value) {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}
