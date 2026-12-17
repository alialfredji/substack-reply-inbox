# How sync works

- Reads the authenticated Substack identity, replies-and-mentions activity, comment detail, and reply branches.
- Classifies a direct later reply by your account as answered. Likes and sibling replies do not count as answers.
- Keeps uncertain or incomplete thread evidence in Review rather than guessing.
- Shows the commenter, incoming text, related post or note context, and links back to Substack.
- Stores queue items, sync cursor, and Done state in `.data/react-live.sqlite`.
- Automatically syncs once when the app opens and supports manual refresh.

The initial sync is bounded to seven days, ten activity pages, and 100 candidate comments. Later syncs stop after crossing the previous safe activity cursor with a five-minute overlap. The cursor advances to the newest observed activity only when the activity window completed; partial scans preserve the earlier cursor so unseen events are not skipped.
