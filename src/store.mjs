import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class InboxStore {
  constructor(dbPath) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS inbox_items (
        account_id TEXT NOT NULL,
        id TEXT NOT NULL,
        comment_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        author_handle TEXT,
        author_avatar TEXT,
        body TEXT NOT NULL,
        context TEXT NOT NULL,
        url TEXT,
        source_title TEXT NOT NULL DEFAULT '',
        source_body TEXT NOT NULL DEFAULT '',
        source_url TEXT,
        source_created_at TEXT,
        created_at TEXT NOT NULL,
        liked INTEGER NOT NULL,
        status TEXT NOT NULL,
        evidence TEXT NOT NULL,
        manual_state TEXT NOT NULL CHECK (manual_state IN ('open', 'resolved')),
        PRIMARY KEY (account_id, id)
      );
      CREATE TABLE IF NOT EXISTS inbox_meta (
        account_id TEXT PRIMARY KEY,
        last_sync TEXT,
        coverage_json TEXT,
        cursor_at TEXT
      );
    `);
    const metaColumns = this.db.prepare("PRAGMA table_info(inbox_meta)").all();
    if (!metaColumns.some((column) => column.name === "cursor_at")) {
      this.db.exec("ALTER TABLE inbox_meta ADD COLUMN cursor_at TEXT");
    }
    const itemColumns = this.db.prepare("PRAGMA table_info(inbox_items)").all();
    const migrations = [
      ["author_handle", "ALTER TABLE inbox_items ADD COLUMN author_handle TEXT"],
      ["author_avatar", "ALTER TABLE inbox_items ADD COLUMN author_avatar TEXT"],
      ["source_title", "ALTER TABLE inbox_items ADD COLUMN source_title TEXT NOT NULL DEFAULT ''"],
      ["source_body", "ALTER TABLE inbox_items ADD COLUMN source_body TEXT NOT NULL DEFAULT ''"],
      ["source_url", "ALTER TABLE inbox_items ADD COLUMN source_url TEXT"],
      ["source_created_at", "ALTER TABLE inbox_items ADD COLUMN source_created_at TEXT"],
    ];
    for (const [name, statement] of migrations) {
      if (!itemColumns.some((column) => column.name === name)) this.db.exec(statement);
    }
  }

  list(accountId) {
    return this.db.prepare(`
      SELECT id, comment_id, author_name, author_handle, author_avatar, body, context, url,
             source_title, source_body, source_url, source_created_at, created_at, liked,
             status, evidence, manual_state, account_id
      FROM inbox_items
      WHERE account_id = ?
      ORDER BY created_at DESC, id DESC
    `).all(accountId).map(rowToItem);
  }

  applySync(accountId, items, { lastSync, coverage, cursorAt = lastSync }) {
    if (!Array.isArray(items)) throw new TypeError("items must be an array");

    const upsert = this.db.prepare(`
      INSERT INTO inbox_items (
        account_id, id, comment_id, author_name, author_handle, author_avatar, body, context, url,
        source_title, source_body, source_url, source_created_at, created_at, liked, status, evidence, manual_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, id) DO UPDATE SET
        comment_id = excluded.comment_id,
        author_name = excluded.author_name,
        author_handle = excluded.author_handle,
        author_avatar = excluded.author_avatar,
        body = excluded.body,
        context = excluded.context,
        url = excluded.url,
        source_title = excluded.source_title,
        source_body = excluded.source_body,
        source_url = excluded.source_url,
        source_created_at = excluded.source_created_at,
        created_at = excluded.created_at,
        liked = excluded.liked,
        status = excluded.status,
        evidence = excluded.evidence
    `);
    const updateMeta = this.db.prepare(`
      INSERT INTO inbox_meta (account_id, last_sync, coverage_json, cursor_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(account_id) DO UPDATE SET
        last_sync = excluded.last_sync,
        coverage_json = excluded.coverage_json,
        cursor_at = excluded.cursor_at
    `);

    let began = false;
    try {
      this.db.exec("BEGIN IMMEDIATE");
      began = true;
      for (const item of items) {
        assertItem(item, accountId);
        upsert.run(
          accountId,
          item.id,
          item.commentId,
          item.authorName,
          item.authorHandle ?? null,
          item.authorAvatar ?? null,
          item.body,
          item.context,
          item.url,
          item.sourceTitle ?? item.context,
          item.sourceBody ?? "",
          item.sourceUrl ?? null,
          item.sourceCreatedAt ?? null,
          item.createdAt,
          item.liked ? 1 : 0,
          item.status,
          item.evidence,
          item.manualState === "resolved" ? "resolved" : "open",
        );
      }
      updateMeta.run(accountId, lastSync ?? null, coverage == null ? null : JSON.stringify(coverage), cursorAt ?? null);
      this.db.exec("COMMIT");
      began = false;
    } catch (error) {
      if (began) this.db.exec("ROLLBACK");
      throw error;
    }

    return this.list(accountId);
  }

  meta(accountId) {
    const row = this.db.prepare(`
      SELECT last_sync, coverage_json, cursor_at FROM inbox_meta WHERE account_id = ?
    `).get(accountId);
    if (!row) return { lastSync: null, coverage: null, cursorAt: null };
    return {
      lastSync: row.last_sync,
      coverage: row.coverage_json ? JSON.parse(row.coverage_json) : null,
      cursorAt: row.cursor_at,
    };
  }

  setState(accountId, id, state) {
    if (state !== "open" && state !== "resolved") throw new TypeError("state must be open or resolved");
    const result = this.db.prepare(`
      UPDATE inbox_items SET manual_state = ? WHERE account_id = ? AND id = ?
    `).run(state, accountId, id);
    if (result.changes === 0) return null;
    const row = this.db.prepare(`
      SELECT id, comment_id, author_name, author_handle, author_avatar, body, context, url,
             source_title, source_body, source_url, created_at, liked,
             status, evidence, manual_state, account_id
      FROM inbox_items WHERE account_id = ? AND id = ?
    `).get(accountId, id);
    return rowToItem(row);
  }

  close() {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}

function assertItem(item, accountId) {
  if (!item || typeof item !== "object") throw new TypeError("item must be an object");
  if (item.accountId !== accountId) throw new TypeError("item belongs to a different account");
  for (const key of ["id", "commentId", "authorName", "body", "context", "createdAt", "status", "evidence"]) {
    if (typeof item[key] !== "string") throw new TypeError(`item.${key} must be a string`);
  }
  if (item.url !== null && typeof item.url !== "string") throw new TypeError("item.url must be a string or null");
  for (const key of ["authorHandle", "authorAvatar", "sourceTitle", "sourceBody", "sourceUrl", "sourceCreatedAt"]) {
    if (item[key] !== undefined && item[key] !== null && typeof item[key] !== "string") throw new TypeError(`item.${key} must be a string, null, or omitted`);
  }
  if (typeof item.liked !== "boolean") throw new TypeError("item.liked must be a boolean");
  if (item.status !== "needs" && item.status !== "review" && item.status !== "answered") {
    throw new TypeError("item.status is invalid");
  }
}

function rowToItem(row) {
  return {
    id: row.id,
    commentId: row.comment_id,
    authorName: row.author_name,
    authorHandle: row.author_handle,
    authorAvatar: row.author_avatar,
    body: row.body,
    context: row.context,
    url: row.url,
    sourceTitle: row.source_title,
    sourceBody: row.source_body,
    sourceUrl: row.source_url,
    sourceCreatedAt: row.source_created_at,
    createdAt: row.created_at,
    liked: row.liked === 1,
    status: row.status,
    evidence: row.evidence,
    manualState: row.manual_state,
    accountId: row.account_id,
  };
}
