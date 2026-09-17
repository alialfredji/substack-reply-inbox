import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { SubstackCollector } from "./src/collector.mjs";
import { demoCollection } from "./src/demo.mjs";
import { classifyCandidates } from "./src/model.mjs";
import { InboxStore } from "./src/store.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8781);
const DEMO = process.argv.includes("--demo");
const DATA_DIR = resolve(process.env.DATA_DIR || join(ROOT, ".data"));
const DIST = join(ROOT, "dist");
const PUBLIC_ORIGIN = process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN).origin : null;
const SESSION_SECRET = process.env.SESSION_SECRET || randomBytes(32).toString("hex");
const MAX_BODY = 40_000;
const INITIAL_DAYS = 7;
const SESSION_COOKIE = "substack_reply_session";
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

function normalizeCookie(input: unknown) {
  if (typeof input !== "string") throw new HttpError(400, "COOKIE_REQUIRED", "Enter your Substack session cookie.");
  const value = input.trim();
  if (!value || value.length > 32_000 || /[\r\n\0]/.test(value)) throw new HttpError(400, "COOKIE_INVALID", "The cookie is empty or invalid.");
  if (!value.includes("=")) {
    if (!/^[\x21-\x3A\x3C-\x7E]+$/.test(value)) throw new HttpError(400, "COOKIE_INVALID", "The session value contains unsupported characters.");
    return `substack.sid=${value}`;
  }
  if (!/(?:^|;\s*)substack\.sid=/.test(value)) throw new HttpError(400, "COOKIE_INVALID", "Paste the substack.sid value or a cookie header containing it.");
  return value;
}

function collectorFor(cookie: string) {
  return new (SubstackCollector as any)({
    profileDir: join(DATA_DIR, "unused-cookie-profile"),
    transport: async (path: string, { timeout = 15_000 } = {}) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const response = await fetch(`https://substack.com${path}`, {
          method: "GET", redirect: "manual", signal: controller.signal,
          headers: { Accept: "application/json", Cookie: cookie, Referer: "https://substack.com/activity", "User-Agent": "SubstackReplyInbox/0.3" },
        });
        const text = await response.text();
        if (text.length > 8_000_000) return { status: 502, data: null };
        let data = null;
        try { data = JSON.parse(text); } catch { /* Login and challenge pages are not JSON. */ }
        return { status: response.status, data };
      } finally { clearTimeout(timer); }
    },
  });
}

function safeUrl(value: unknown) {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" && !url.username && !url.password && (url.hostname === "substack.com" || url.hostname.endsWith(".substack.com")) ? url.href : null;
  } catch { return null; }
}

function safeAvatarUrl(value: unknown) {
  try {
    const url = new URL(String(value));
    const allowed = url.hostname === "substack.com" || url.hostname.endsWith(".substack.com") || url.hostname === "substackcdn.com" || url.hostname.endsWith(".substackcdn.com");
    return url.protocol === "https:" && !url.username && !url.password && allowed ? url.href : null;
  } catch { return null; }
}

function safeItem(item: Record<string, unknown>) {
  return { ...item, url: safeUrl(item.url), sourceUrl: safeUrl(item.sourceUrl), authorAvatar: safeAvatarUrl(item.authorAvatar) };
}

async function body(req: IncomingMessage) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk.toString("utf8");
    if (Buffer.byteLength(raw) > MAX_BODY) throw new HttpError(413, "BODY_TOO_LARGE", "The request is too large.");
  }
  try {
    const parsed = JSON.parse(raw || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch { throw new HttpError(400, "INVALID_JSON", "Send a valid JSON object."); }
}

function send(res: ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}) {
  const text = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store", ...headers });
  res.end(text);
}

function tokenFor(accountId: string) {
  const payload = Buffer.from(JSON.stringify({ accountId, expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000 })).toString("base64url");
  const signature = createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function accountFromToken(token: string | undefined) {
  if (!token) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return null;
  const expected = createHmac("sha256", SESSION_SECRET).update(payload).digest();
  let received: Buffer;
  try { received = Buffer.from(signature, "base64url"); } catch { return null; }
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof parsed.accountId === "string" && Number(parsed.expiresAt) > Date.now() ? parsed.accountId : null;
  } catch { return null; }
}

function cookieValue(req: IncomingMessage, name: string) {
  for (const cookie of String(req.headers.cookie || "").split(";")) {
    const [key, ...parts] = cookie.trim().split("=");
    if (key === name) return parts.join("=");
  }
  return undefined;
}

function sessionCookie(accountId: string) {
  return `${SESSION_COOKIE}=${tokenFor(accountId)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${PUBLIC_ORIGIN?.startsWith("https://") ? "; Secure" : ""}`;
}

function requireSession(req: IncomingMessage) {
  const accountId = accountFromToken(cookieValue(req, SESSION_COOKIE));
  if (!accountId) throw new HttpError(401, "SESSION_REQUIRED", "Reconnect your Substack account to continue.");
  return accountId;
}

const limits = new Map<string, { count: number; resetAt: number }>();
function checkLimit(req: IncomingMessage, bucket: string, maximum: number, windowMs: number) {
  const forwarded = String(req.headers["cf-connecting-ip"] || "").trim();
  const address = forwarded || req.socket.remoteAddress || "unknown";
  const key = `${bucket}:${address}`;
  const now = Date.now();
  if (limits.size > 10_000) {
    for (const [candidate, value] of limits) if (value.resetAt <= now) limits.delete(candidate);
  }
  const current = limits.get(key);
  if (!current || current.resetAt <= now) return limits.set(key, { count: 1, resetAt: now + windowMs });
  current.count += 1;
  if (current.count > maximum) throw new HttpError(429, "RATE_LIMITED", "Too many requests. Wait a few minutes and try again.");
}

const mime = new Map([
  [".html", "text/html; charset=utf-8"], [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"], [".svg", "image/svg+xml"], [".ico", "image/x-icon"],
]);

async function main() {
  if (PUBLIC_ORIGIN && process.env.SESSION_SECRET === undefined) throw new Error("SESSION_SECRET is required when PUBLIC_ORIGIN is configured.");
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET must contain at least 32 characters.");
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  const store = new InboxStore(join(DATA_DIR, DEMO ? "react-demo.sqlite" : "react-live.sqlite"));
  const localOrigins = [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`, "http://127.0.0.1:8780", "http://localhost:8780"];
  const allowedOrigins = new Set([...localOrigins, ...(PUBLIC_ORIGIN ? [PUBLIC_ORIGIN] : [])]);
  const allowedHosts = new Set(localOrigins.map((origin) => new URL(origin).host));
  if (PUBLIC_ORIGIN) allowedHosts.add(new URL(PUBLIC_ORIGIN).host);

  const server = http.createServer(async (req, res) => {
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (PUBLIC_ORIGIN?.startsWith("https://")) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    try {
      if (!allowedHosts.has(req.headers.host || "")) throw new HttpError(421, "HOST_REJECTED", "This hostname is not configured for the app.");
      const origin = req.headers.origin;
      if (req.method === "POST" && (!origin || !allowedOrigins.has(origin))) throw new HttpError(403, "ORIGIN_REJECTED", "This request did not come from the app.");
      const url = new URL(req.url || "/", `http://${req.headers.host}`);

      if (req.method === "GET" && url.pathname === "/api/health") return send(res, 200, { status: "ok", mode: DEMO ? "demo" : "live" });
      if (req.method === "GET" && url.pathname === "/api/config") return send(res, 200, { demo: DEMO, initialWindowDays: INITIAL_DAYS });

      if (req.method === "POST" && url.pathname === "/api/session") {
        checkLimit(req, "session", 20, 15 * 60_000);
        const input = await body(req);
        if (DEMO) {
          const sample = demoCollection();
          return send(res, 200, { account: { id: sample.accountId, name: sample.displayName, handle: sample.handle, avatar: safeAvatarUrl(sample.avatar) }, items: store.list(sample.accountId).map(safeItem), meta: store.meta(sample.accountId) }, { "Set-Cookie": sessionCookie(sample.accountId) });
        }
        const collector = collectorFor(normalizeCookie(input.cookie));
        const status: any = await collector.status();
        if (status.state !== "connected" || !status.accountId) throw new HttpError(401, "AUTH_REQUIRED", status.message || "Substack did not accept this cookie.");
        return send(res, 200, { account: { id: status.accountId, name: status.displayName, handle: status.handle ?? null, avatar: safeAvatarUrl(status.avatar) }, items: store.list(status.accountId).map(safeItem), meta: store.meta(status.accountId) }, { "Set-Cookie": sessionCookie(status.accountId) });
      }

      if (req.method === "POST" && url.pathname === "/api/sync") {
        checkLimit(req, "sync", 30, 15 * 60_000);
        const input = await body(req);
        const sessionAccountId = requireSession(req);
        if (input.accountId !== sessionAccountId) throw new HttpError(409, "ACCOUNT_CHANGED", "Reconnect before syncing a different Substack account.");
        const collection: any = DEMO ? demoCollection() : await (async () => {
          const collector = collectorFor(normalizeCookie(input.cookie));
          const previous = store.meta(sessionAccountId);
          const result = await collector.collect({ days: INITIAL_DAYS, maxPages: 10, maxComments: 100, since: previous.cursorAt ? String(previous.cursorAt) : null });
          if (result.accountId !== sessionAccountId) throw new HttpError(409, "ACCOUNT_CHANGED", "The connected Substack account changed. Reconnect before syncing.");
          return result;
        })();
        const checkedAt = new Date().toISOString();
        const previous = store.meta(sessionAccountId);
        const items = classifyCandidates(collection.candidates, sessionAccountId, checkedAt);
        const cursorAt = collection.activityComplete === false ? previous.cursorAt : collection.latestActivityAt || previous.cursorAt || checkedAt;
        const saved = store.applySync(sessionAccountId, items, { lastSync: checkedAt, coverage: collection.coverage, cursorAt });
        return send(res, 200, { account: { id: sessionAccountId, name: collection.displayName, handle: collection.handle ?? null, avatar: safeAvatarUrl(collection.avatar) }, items: saved.map(safeItem), meta: store.meta(sessionAccountId) });
      }

      const stateMatch = req.method === "POST" && url.pathname.match(/^\/api\/items\/([^/]+)\/state$/);
      if (stateMatch) {
        const input = await body(req);
        const sessionAccountId = requireSession(req);
        if (input.accountId !== sessionAccountId) throw new HttpError(409, "ACCOUNT_CHANGED", "Reconnect before changing another Substack account.");
        if (!["open", "resolved"].includes(String(input.state))) throw new HttpError(400, "STATE_INVALID", "Choose open or resolved.");
        let itemId: string;
        try { itemId = decodeURIComponent(stateMatch[1]); } catch { throw new HttpError(400, "ID_INVALID", "The item ID is invalid."); }
        const item = store.setState(sessionAccountId, itemId, input.state);
        if (!item) throw new HttpError(404, "NOT_FOUND", "The reply was not found.");
        return send(res, 200, { item: safeItem(item) });
      }

      if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
        const requested = url.pathname === "/" ? "index.html" : normalize(url.pathname).replace(/^[/\\]+/, "");
        const candidate = resolve(DIST, requested);
        const insideDist = candidate === DIST || candidate.startsWith(`${DIST}${sep}`);
        if (!insideDist || (!existsSync(candidate) && (requested.startsWith(".") || Boolean(extname(requested))))) throw new HttpError(404, "NOT_FOUND", "Not found.");
        const file = existsSync(candidate) ? candidate : join(DIST, "index.html");
        const content = readFileSync(file);
        res.writeHead(200, { "Content-Type": mime.get(extname(file)) || "application/octet-stream", "Cache-Control": file.endsWith("index.html") ? "no-store" : "public, max-age=3600" });
        return res.end(content);
      }
      throw new HttpError(404, "NOT_FOUND", "Not found.");
    } catch (error) {
      const known = error instanceof HttpError;
      const code = known ? error.code : String((error as { code?: string })?.code || "SYNC_FAILED");
      const message = known ? error.message : code === "AUTH_REQUIRED" ? "Substack did not accept this cookie. Copy a fresh substack.sid value and try again." : code === "RATE_LIMITED" ? "Substack asked us to slow down. Wait a moment and retry." : "The request could not finish. Your saved inbox is unchanged.";
      send(res, known ? error.status : code === "AUTH_REQUIRED" ? 401 : 502, { error: { code, message } });
    }
  });

  server.listen(PORT, "0.0.0.0", () => console.log(`Reply inbox: http://0.0.0.0:${PORT} (${DEMO ? "demo" : "live"})`));
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => server.close(() => { store.close(); process.exit(0); }));
}

main().catch((error) => { console.error(error instanceof Error ? error.message : "The app could not start."); process.exitCode = 1; });
