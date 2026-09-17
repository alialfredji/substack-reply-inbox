const COOKIE_KEY = "substack-reply-inbox.cookie.v1";

export const savedCookie = () => localStorage.getItem(COOKIE_KEY) || "";
export const saveCookie = (value: string) => localStorage.setItem(COOKIE_KEY, value.trim());
export const clearCookie = () => localStorage.removeItem(COOKIE_KEY);
