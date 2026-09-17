import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync, lstatSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { CollectorError } from './collector.mjs';

const fail = (code, message) => new CollectorError(code, message);
const offline = () => fail('BRIDGE_OFFLINE', 'Connect the Reply Inbox extension in Chrome on this computer.');
const hash = value => createHash('sha256').update(value).digest();
const ERRORS = {
  NO_SUBSTACK_TAB: 'Open a signed-in substack.com tab in the paired Chrome profile.',
  TIMEOUT: 'The Chrome read timed out. Check the Substack tab and try again.',
  UPSTREAM_UNAVAILABLE: 'Substack could not be read through Chrome. Check the Substack tab and try again.',
  ACCESS_BLOCKED: 'Substack denied this read. Check the Substack tab in Chrome.',
};

// The bridge independently restricts the collector to known, read-only endpoints.
export function allowedReadPath(path) {
  if (typeof path !== 'string' || path.length > 2048) return false;
  if (/^\/api\/v1\/(?:user\/profile\/self|reader\/comment\/[1-9]\d*(?:\/replies)?)$/.test(path)) return true;
  if (!path.startsWith('/api/v1/activity-feed-web?') || /[#\\\s]/.test(path)) return false;
  const query = new URLSearchParams(path.slice(path.indexOf('?') + 1));
  if (query.getAll('filter').length !== 1 || query.get('filter') !== 'replies-and-mentions') return false;
  if ([...query.keys()].some(key => key !== 'filter' && key !== 'after') || query.getAll('after').length > 1) return false;
  return !query.has('after') || /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(query.get('after')) && Number.isFinite(Date.parse(query.get('after')));
}

export class ChromeBridge {
  constructor({ tokenFile }) {
    if (!tokenFile) throw new Error('A pairing token file is required.');
    this.tokenFile = resolve(tokenFile);
    mkdirSync(dirname(this.tokenFile), { recursive: true, mode: 0o700 });
    try {
      const stat = lstatSync(this.tokenFile);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Pairing token must be a regular file.');
      this.token = readFileSync(this.tokenFile, 'utf8').trim();
      if (!/^[a-f0-9]{64}$/.test(this.token)) throw new Error('Pairing token is invalid.');
      chmodSync(this.tokenFile, 0o600);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this._saveToken();
    }
    this.socket = null;
    this.sockets = new Set();
    this.pending = new Map();
    this.closed = false;
  }

  _saveToken() {
    const token = randomBytes(32).toString('hex');
    const temp = `${this.tokenFile}.${randomBytes(8).toString('hex')}.tmp`;
    writeFileSync(temp, `${token}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temp, this.tokenFile);
    this.token = token;
  }

  attach(server, { port }) {
    if (this.server || this.closed) throw new Error('Bridge cannot be attached twice or after closing.');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('A valid local port is required.');
    this.port = port;
    this.server = server;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 8_000_000, perMessageDeflate: false });
    this.upgrade = (req, socket, head) => {
      const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      const localHost = [`127.0.0.1:${this.port}`, `localhost:${this.port}`].includes(req.headers.host);
      const forwarded = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'cf-connecting-ip'].some(key => Object.hasOwn(req.headers, key));
      const origin = /^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin ?? '');
      if (this.closed || req.url !== '/extension-bridge' || !loopback || !localHost || forwarded || !origin || this.sockets.size >= 5) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      this.wss.handleUpgrade(req, socket, head, ws => this._connection(ws));
    };
    server.on('upgrade', this.upgrade);
    this.heartbeat = setInterval(() => {
      if (this.socket && Date.now() - this.lastSeen > 65_000) this._drop(offline());
    }, 10_000);
    this.heartbeat.unref();
    return this;
  }

  get connected() { return this.socket?.readyState === WebSocket.OPEN; }
  getPairing() { return { token: this.token, port: this.port }; }

  _connection(ws) {
    this.sockets.add(ws);
    let authenticated = false;
    const authTimer = setTimeout(() => ws.terminate(), 3000);
    authTimer.unref();
    ws.on('error', () => { /* Close handles cleanup; never forward raw transport errors. */ });
    ws.on('close', () => {
      clearTimeout(authTimer);
      this.sockets.delete(ws);
      if (this.socket === ws) this._drop(offline());
    });
    ws.on('message', (bytes, binary) => {
      let message;
      try { if (binary) throw new Error(); message = JSON.parse(bytes.toString()); }
      catch { ws.terminate(); return; }
      if (!message || typeof message !== 'object' || Array.isArray(message)) { ws.terminate(); return; }
      if (!authenticated) {
        if (message.type !== 'auth' || typeof message.token !== 'string' || message.token.length > 256 || !timingSafeEqual(hash(message.token), hash(this.token)) || this.connected) {
          ws.close(1008, 'Pairing rejected'); return;
        }
        clearTimeout(authTimer);
        authenticated = true;
        this.socket = ws;
        this.lastSeen = Date.now();
        ws.send(JSON.stringify({ type: 'ready' }));
        return;
      }
      this.lastSeen = Date.now();
      if (message.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (message.type !== 'response' || typeof message.id !== 'string') { ws.terminate(); return; }
      const pending = this.pending.get(message.id);
      if (!pending) return; // A late reply after a bounded timeout is harmless.
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (Object.hasOwn(message, 'error')) {
        const code = typeof message.error === 'string' && Object.hasOwn(ERRORS, message.error) ? message.error : 'UPSTREAM_UNAVAILABLE';
        pending.reject(fail(code, ERRORS[code]));
      } else if (!message.result || typeof message.result !== 'object' || Array.isArray(message.result) || !Number.isInteger(message.result.status) || message.result.status < 100 || message.result.status > 599 || !Object.hasOwn(message.result, 'data') || (message.result.data !== null && typeof message.result.data !== 'object')) {
        pending.reject(fail('UPSTREAM_UNAVAILABLE', ERRORS.UPSTREAM_UNAVAILABLE));
      } else pending.resolve({ status: message.result.status, data: message.result.data });
    });
  }

  async request(path, { timeout = 15_000 } = {}) {
    if (!allowedReadPath(path)) throw fail('INVALID_REQUEST', 'Unsupported Substack read.');
    if (!this.connected) throw offline();
    if (this.pending.size >= 5) throw fail('BUSY', 'Wait for the current Chrome reads to finish.');
    const bounded = Number.isFinite(timeout) ? Math.max(1, Math.min(30_000, Math.floor(timeout))) : 15_000;
    const id = randomBytes(16).toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(fail('TIMEOUT', ERRORS.TIMEOUT));
      }, bounded);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ type: 'request', id, path, timeout: bounded }), error => {
        if (error && this.pending.has(id)) this._drop(offline());
      });
    });
  }

  _drop(error) {
    const socket = this.socket;
    this.socket = null;
    for (const { reject, timer } of this.pending.values()) { clearTimeout(timer); reject(error); }
    this.pending.clear();
    if (socket) socket.terminate();
  }

  rotate() {
    this._drop(offline());
    for (const socket of this.sockets) socket.terminate();
    this._saveToken();
    return this.getPairing();
  }
  disconnect() { return this.rotate(); }
  close() {
    this.closed = true;
    clearInterval(this.heartbeat);
    if (this.server) this.server.off('upgrade', this.upgrade);
    this._drop(offline());
    for (const socket of this.sockets) socket.terminate();
    this.wss?.close();
  }
}
