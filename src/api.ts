import type { AppData, InboxItem, ManualState } from "./types";

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, body === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.message || "The request failed.");
  return payload;
}

export const getConfig = () => request<{ demo: boolean; initialWindowDays: number }>("/api/config");
export const openSession = (cookie: string) => request<AppData>("/api/session", { cookie });
export const syncInbox = (cookie: string, accountId: string) => request<AppData>("/api/sync", { cookie, accountId });
export const setItemState = (accountId: string, id: string, state: ManualState) => request<{ item: InboxItem }>(`/api/items/${encodeURIComponent(id)}/state`, { accountId, state });
