export async function substackFetch(path, timeout) {
  const origin = 'https://substack.com';
  const maxBytes = 8_000_000;
  if (location.origin !== origin) return { ok: false, error: 'WRONG_ORIGIN' };

  let requestUrl;
  try { requestUrl = new URL(path, origin); }
  catch { return { ok: false, error: 'INVALID_REQUEST' }; }
  if (requestUrl.origin !== origin) return { ok: false, error: 'INVALID_REQUEST' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(requestUrl.href, {
      method: 'GET',
      credentials: 'include',
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, error: 'RESPONSE_TOO_LARGE' };
    }

    const reader = response.body?.getReader();
    let text = '';
    if (reader) {
      const decoder = new TextDecoder();
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, error: 'RESPONSE_TOO_LARGE' };
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    }

    let data = null;
    if (text) {
      try { data = JSON.parse(text); }
      catch { data = null; }
    }
    return { ok: true, status: response.status, data };
  } catch (error) {
    return { ok: false, error: error?.name === 'AbortError' ? 'FETCH_TIMEOUT' : 'FETCH_FAILED' };
  } finally {
    clearTimeout(timer);
  }
}
