import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const projectRoot = new URL("..", import.meta.url).pathname;

async function availablePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function harness(t) {
  const port = await availablePort();
  const dataDir = mkdtempSync(join(tmpdir(), "hosted-reply-inbox-"));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "server.ts", "--demo"], {
    cwd: projectRoot,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, PUBLIC_ORIGIN: "https://substack-reply.alfredji.com", SESSION_SECRET: "test-session-secret-that-is-long-enough" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("hosted server did not start")), 10_000);
    child.once("error", reject);
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("Reply inbox:")) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on("data", (chunk) => { if (String(chunk).trim()) reject(new Error(String(chunk))); });
  });
  t.after(async () => {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
    rmSync(dataDir, { recursive: true, force: true });
  });

  let session = "";
  const request = async (path, { method = "GET", body, headers = {}, authenticated = true } = {}) => fetch(`${base}${path}`, {
    method,
    headers: {
      ...(method === "POST" ? { "Content-Type": "application/json", Origin: base } : {}),
      ...(authenticated && session ? { Cookie: session } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const connect = async () => {
    const response = await request("/api/session", { method: "POST", body: { cookie: "demo" } });
    session = response.headers.get("set-cookie")?.split(";")[0] || "";
    return response;
  };
  return { base, request, connect };
}

test("hosted server isolates account state behind a signed secure session", async (t) => {
  const h = await harness(t);
  assert.equal((await h.request("/api/health")).status, 200);
  assert.equal((await h.request("/api/sync", { method: "POST", body: { accountId: "demo", cookie: "demo" } })).status, 401);

  const connected = await h.connect();
  assert.equal(connected.status, 200);
  assert.match(connected.headers.get("set-cookie"), /HttpOnly/);
  assert.match(connected.headers.get("set-cookie"), /SameSite=Strict/);
  assert.match(connected.headers.get("set-cookie"), /Secure/);

  assert.equal((await h.request("/api/sync", { method: "POST", body: { accountId: "other", cookie: "demo" } })).status, 409);
  assert.equal((await h.request("/api/sync", { method: "POST", body: { accountId: "demo", cookie: "demo" } })).status, 200);
  assert.equal((await h.request("/api/sync", { method: "POST", body: { accountId: "demo", cookie: "demo" }, headers: { Cookie: "substack_reply_session=tampered" } })).status, 401);
});

test("hosted server rejects hostile origins, unknown hosts, and private file probes", async (t) => {
  const h = await harness(t);
  assert.equal((await h.request("/api/session", { method: "POST", body: {}, headers: { Origin: "https://evil.example" } })).status, 403);
  const unknownHostStatus = await new Promise((resolve, reject) => {
    const request = http.get(`${h.base}/api/health`, { headers: { Host: "evil.example" } }, (response) => { response.resume(); response.on("end", () => resolve(response.statusCode)); });
    request.on("error", reject);
  });
  assert.equal(unknownHostStatus, 421);
  assert.equal((await h.request("/.env")).status, 404);
});
