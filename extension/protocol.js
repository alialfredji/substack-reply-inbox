export const DEFAULT_PORT = 8780;
export const MAX_TIMEOUT_MS = 15_000;

export class ProtocolError extends Error {
  constructor(code) {
    super(code);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

const invalid = () => { throw new ProtocolError('INVALID_REQUEST'); };

export function validatePort(value) {
  const port = typeof value === 'string' && value !== '' ? Number(value) : value;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) invalid();
  return port;
}

export function validateToken(value) {
  if (typeof value !== 'string') invalid();
  const token = value.trim();
  if (!token || token.length > 1_024 || /[\u0000-\u001f\u007f]/.test(token)) invalid();
  return token;
}

export function validateSubstackPath(path) {
  if (typeof path !== 'string' || path.length > 2_048 || !path.startsWith('/') || path.startsWith('//')) invalid();
  if (/[#\\\u0000-\u001f\u007f]/.test(path)) invalid();

  let url;
  try { url = new URL(path, 'https://substack.com'); }
  catch { invalid(); }
  if (url.origin !== 'https://substack.com' || path !== `${url.pathname}${url.search}`) invalid();

  if (path === '/api/v1/user/profile/self') return path;
  if (/^\/api\/v1\/reader\/comment\/[1-9]\d{0,29}(?:\/replies)?$/.test(path)) return path;
  if (url.pathname !== '/api/v1/activity-feed-web') invalid();

  const entries = [...url.searchParams.entries()];
  const filterEntries = entries.filter(([key]) => key === 'filter');
  const afterEntries = entries.filter(([key]) => key === 'after');
  if (entries.length !== filterEntries.length + afterEntries.length || filterEntries.length !== 1 || afterEntries.length > 1) invalid();
  if (filterEntries[0][1] !== 'replies-and-mentions') invalid();

  const query = new URLSearchParams({ filter: 'replies-and-mentions' });
  if (afterEntries.length) {
    const after = afterEntries[0][1];
    if (!after || after.length > 40 || !Number.isFinite(Date.parse(after)) || new Date(after).toISOString() !== after) invalid();
    query.set('after', after);
  }
  const canonical = `${url.pathname}?${query}`;
  if (path !== canonical) invalid();
  return canonical;
}

export function validateRequest(command) {
  if (!command || typeof command !== 'object' || Array.isArray(command)) invalid();
  if (Object.keys(command).some(key => !['type', 'id', 'path', 'timeout'].includes(key))) invalid();
  if (command.type !== 'request') invalid();
  if (!(typeof command.id === 'string' && command.id.length >= 1 && command.id.length <= 128 && /^[A-Za-z0-9_-]+$/.test(command.id))) invalid();
  if (!Number.isInteger(command.timeout) || command.timeout < 1 || command.timeout > MAX_TIMEOUT_MS) invalid();
  return { id: command.id, path: validateSubstackPath(command.path), timeout: command.timeout };
}
