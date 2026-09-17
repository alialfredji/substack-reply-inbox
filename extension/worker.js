import { DEFAULT_PORT, ProtocolError, validatePort, validateRequest, validateToken } from './protocol.js';
import { substackFetch } from './substack-fetch.js';

const RECONNECT_ALARM = 'reply-inbox-reconnect';
const KEEPALIVE_MS = 20_000;

let socket = null;
let socketReady = false;
let keepaliveTimer = null;
let connectionState = 'disconnected';
let generation = 0;
let initialization = null;

function stopKeepalive() {
  if (keepaliveTimer !== null) clearInterval(keepaliveTimer);
  keepaliveTimer = null;
}

function closeSocket() {
  generation += 1;
  stopKeepalive();
  socketReady = false;
  const current = socket;
  socket = null;
  if (current && current.readyState < WebSocket.CLOSING) current.close(1000, 'Disconnected');
}

async function storedPairing() {
  const value = await chrome.storage.local.get(['pairingToken', 'port']);
  try {
    if (!value.pairingToken) return null;
    return { token: validateToken(value.pairingToken), port: validatePort(value.port ?? DEFAULT_PORT) };
  } catch {
    await chrome.storage.local.remove('pairingToken');
    return null;
  }
}

async function scheduleReconnect() {
  if (await storedPairing()) {
    await chrome.alarms.create(RECONNECT_ALARM, { delayInMinutes: 0.5 });
  }
}

function send(current, message) {
  if (current === socket && current.readyState === WebSocket.OPEN) current.send(JSON.stringify(message));
}

async function executeRequest(command) {
  let request;
  try { request = validateRequest(command); }
  catch (error) {
    const id = typeof command?.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(command.id) ? command.id : '';
    return { type: 'response', id, error: error instanceof ProtocolError ? error.code : 'INVALID_REQUEST' };
  }

  let tabs;
  try { tabs = await chrome.tabs.query({ url: 'https://substack.com/*' }); }
  catch { return { type: 'response', id: request.id, error: 'TAB_UNAVAILABLE' }; }
  const tab = tabs.find(candidate => Number.isInteger(candidate.id));
  if (!tab) return { type: 'response', id: request.id, error: 'NO_SUBSTACK_TAB' };

  try {
    const injected = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'ISOLATED',
      func: substackFetch,
      args: [request.path, request.timeout],
    });
    const result = injected?.[0]?.result;
    if (!result || typeof result !== 'object') return { type: 'response', id: request.id, error: 'SCRIPT_FAILED' };
    if (result.ok !== true) {
      const codes = {WRONG_ORIGIN:'NO_SUBSTACK_TAB',FETCH_TIMEOUT:'TIMEOUT'};
      return { type: 'response', id: request.id, error: codes[result.error] || 'UPSTREAM_UNAVAILABLE' };
    }
    if (!Number.isInteger(result.status) || result.status < 100 || result.status > 599) return { type: 'response', id: request.id, error: 'SCRIPT_FAILED' };
    return { type: 'response', id: request.id, result: { status: result.status, data: result.data ?? null } };
  } catch {
    return { type: 'response', id: request.id, error: 'SCRIPT_FAILED' };
  }
}

async function connect() {
  if (socket && socket.readyState <= WebSocket.OPEN) return;
  const pairing = await storedPairing();
  if (!pairing) {
    connectionState = 'unpaired';
    return;
  }

  await chrome.alarms.clear(RECONNECT_ALARM);
  const currentGeneration = ++generation;
  connectionState = 'connecting';
  const current = new WebSocket(`ws://127.0.0.1:${pairing.port}/extension-bridge`);
  socket = current;

  current.addEventListener('open', () => {
    if (current !== socket || currentGeneration !== generation) return;
    send(current, { type: 'auth', token: pairing.token });
  });
  current.addEventListener('message', event => {
    if (current !== socket || currentGeneration !== generation || typeof event.data !== 'string') return;
    let message;
    try { message = JSON.parse(event.data); }
    catch { return; }
    if (!socketReady) {
      if (!message || message.type !== 'ready') return;
      socketReady = true;
      connectionState = 'connected';
      stopKeepalive();
      keepaliveTimer = setInterval(() => send(current, { type: 'ping' }), KEEPALIVE_MS);
      return;
    }
    if (message?.type === 'request') {
      void executeRequest(message).then(response => send(current, response));
    }
  });
  current.addEventListener('close', () => {
    if (current !== socket || currentGeneration !== generation) return;
    socket = null;
    socketReady = false;
    stopKeepalive();
    connectionState = 'disconnected';
    void scheduleReconnect();
  });
  current.addEventListener('error', () => {
    if (current === socket && current.readyState < WebSocket.CLOSING) current.close();
  });
}

async function initialize() {
  if (!initialization) initialization = (async () => {
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    await connect();
  })().finally(() => { initialization = null; });
  return initialization;
}

async function pair(token, port) {
  const pairingToken = validateToken(token);
  const validatedPort = validatePort(port);
  closeSocket();
  await chrome.alarms.clear(RECONNECT_ALARM);
  await chrome.storage.local.set({ pairingToken, port: validatedPort });
  connectionState = 'disconnected';
  await connect();
}

async function unpair() {
  closeSocket();
  await chrome.alarms.clear(RECONNECT_ALARM);
  await chrome.storage.local.remove('pairingToken');
  connectionState = 'unpaired';
}

async function state() {
  const pairing = await storedPairing();
  return { paired: Boolean(pairing), port: pairing?.port ?? DEFAULT_PORT, connection: pairing ? connectionState : 'unpaired' };
}

async function openSubstack() {
  const tabs = await chrome.tabs.query({ url: 'https://substack.com/*' });
  const existing = tabs.find(tab => Number.isInteger(tab.id));
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    if (Number.isInteger(existing.windowId)) await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url: 'https://substack.com/activity' });
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === RECONNECT_ALARM) void connect();
});

chrome.runtime.onInstalled.addListener(() => { void initialize(); });
chrome.runtime.onStartup.addListener(() => { void initialize(); });
chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  void (async () => {
    try {
      if (message?.type === 'state') return { ok: true, ...(await state()) };
      if (message?.type === 'pair') {
        await pair(message.token, message.port);
        return { ok: true, ...(await state()) };
      }
      if (message?.type === 'unpair') {
        await unpair();
        return { ok: true, ...(await state()) };
      }
      if (message?.type === 'openSubstack') {
        await openSubstack();
        return { ok: true };
      }
      return { ok: false, error: 'INVALID_MESSAGE' };
    } catch (error) {
      return { ok: false, error: error instanceof ProtocolError ? error.code : 'OPERATION_FAILED' };
    }
  })().then(respond);
  return true;
});

void initialize();
