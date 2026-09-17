import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, ArrowSquareOut, ArrowsClockwise, Check, CheckCircle,
  ChatCircleText, Eye, EyeSlash, GearSix, Heart, WarningCircle, X,
} from "@phosphor-icons/react";
import { getConfig, openSession, setItemState, syncInbox } from "./api";
import { clearCookie, saveCookie, savedCookie } from "./storage";
import type { AppData, InboxItem, ManualState } from "./types";

type Lane = "inbox" | "review" | "done";

const relativeTime = (value: string) => {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "Unknown time";
  const seconds = Math.round((timestamp - Date.now()) / 1000);
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (Math.abs(seconds) < 60) return formatter.format(seconds, "second");
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return formatter.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return formatter.format(hours, "hour");
  return formatter.format(Math.round(hours / 24), "day");
};

const initials = (name: string) => name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();

export function App() {
  const [data, setData] = useState<AppData | null>(null);
  const [lane, setLane] = useState<Lane>("inbox");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [demo, setDemo] = useState(false);
  const [windowDays, setWindowDays] = useState(7);
  const started = useRef(false);

  const connect = async (cookie: string, remember = false) => {
    setBusy(true);
    setError("");
    try {
      const session = await openSession(cookie);
      setData(session);
      if (remember && !demo) saveCookie(cookie);
      setSettingsOpen(false);
      try {
        const refreshed = await syncInbox(cookie, session.account.id);
        setData(refreshed);
      } catch (syncError) {
        setError(syncError instanceof Error ? syncError.message : "Refresh failed.");
      }
    } catch (sessionError) {
      setError(sessionError instanceof Error ? sessionError.message : "Connection failed.");
      setSettingsOpen(true);
      throw sessionError;
    } finally { setBusy(false); }
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const config = await getConfig();
        setDemo(config.demo);
        setWindowDays(config.initialWindowDays);
        const cookie = config.demo ? "demo" : savedCookie();
        if (!cookie) {
          setSettingsOpen(true);
          setBusy(false);
          return;
        }
        await connect(cookie);
      } catch (loadError) {
        setError(loadError instanceof Error ? loadError.message : "The app could not start.");
        setBusy(false);
      }
    })();
  }, []);

  const refresh = async () => {
    const cookie = demo ? "demo" : savedCookie();
    if (!cookie) return setSettingsOpen(true);
    setBusy(true);
    setError("");
    try { setData(await syncInbox(cookie, data?.account.id || "")); }
    catch (refreshError) { setError(refreshError instanceof Error ? refreshError.message : "Refresh failed."); }
    finally { setBusy(false); }
  };

  const items = useMemo(() => data?.items.filter((item) => {
    if (lane === "inbox") return item.manualState === "open" && item.status === "needs";
    if (lane === "review") return item.manualState === "open" && item.status === "review";
    return item.manualState === "resolved" || item.status === "answered";
  }) ?? [], [data, lane]);

  useEffect(() => {
    const selectedStillVisible = selectedId !== null && items.some((item) => item.id === selectedId);
    if (selectedId !== null && !selectedStillVisible) setSelectedId(items[0]?.id ?? null);
    if (selectedId === null && !window.matchMedia("(max-width: 720px)").matches) setSelectedId(items[0]?.id ?? null);
  }, [items, selectedId]);

  const selected = items.find((item) => item.id === selectedId) ?? null;
  const counts = {
    inbox: data?.items.filter((item) => item.manualState === "open" && item.status === "needs").length ?? 0,
    review: data?.items.filter((item) => item.manualState === "open" && item.status === "review").length ?? 0,
    done: data?.items.filter((item) => item.manualState === "resolved" || item.status === "answered").length ?? 0,
  };

  const changeState = async (item: InboxItem, state: ManualState) => {
    if (!data) return;
    setError("");
    try {
      const { item: updated } = await setItemState(data.account.id, item.id, state);
      setData({ ...data, items: data.items.map((entry) => entry.id === updated.id ? updated : entry) });
    } catch (stateError) { setError(stateError instanceof Error ? stateError.message : "The item could not be updated."); }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><ChatCircleText size={21} weight="bold" aria-hidden="true" /><span>Reply queue</span></div>
        <div className="topbar-actions">
          {data && <span className="account-name">{data.account.name}</span>}
          <button className="icon-button" onClick={() => void refresh()} disabled={busy} aria-label="Refresh replies" title="Refresh replies"><ArrowsClockwise size={19} className={busy ? "spinning" : ""} aria-hidden="true" /></button>
          {!demo && <button className="icon-button" onClick={() => setSettingsOpen(true)} aria-label="Cookie settings" title="Cookie settings"><GearSix size={19} aria-hidden="true" /></button>}
        </div>
      </header>

      <main className={`workspace ${selected ? "has-selection" : ""}`}>
        <section className={`queue-panel ${selected ? "mobile-hidden" : ""}`} aria-label="Reply queue">
          <nav className="lanes" aria-label="Queue views">
            {(["inbox", "review", "done"] as Lane[]).map((entry) => (
              <button key={entry} className={lane === entry ? "active" : ""} onClick={() => setLane(entry)}>
                <span>{entry === "inbox" ? "Inbox" : entry === "review" ? "Review" : "Done"}</span><span className="count">{counts[entry]}</span>
              </button>
            ))}
          </nav>

          {error && <div className="error-banner" role="alert"><WarningCircle size={18} aria-hidden="true" /><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss error"><X size={16} aria-hidden="true" /></button></div>}
          <div className="queue-meta">
            <span>{busy ? "Checking for new activity" : `${items.length} ${items.length === 1 ? "conversation" : "conversations"}`}</span>
            {data?.meta.lastSync && <time dateTime={data.meta.lastSync} title={new Date(data.meta.lastSync).toLocaleString()}>Updated {relativeTime(data.meta.lastSync)}</time>}
          </div>

          <div className="queue-list">
            {busy && !data && Array.from({ length: 5 }, (_, index) => <div className="skeleton-row" key={index}><span /><div><i /><i /></div></div>)}
            {!busy && items.length === 0 && <EmptyState lane={lane} />}
            {items.map((item) => <QueueRow key={item.id} item={item} active={item.id === selectedId} onClick={() => setSelectedId(item.id)} />)}
          </div>
          {data?.meta.coverage && !data.meta.coverage.complete && <details className="coverage"><summary>Coverage note</summary><p>{data.meta.coverage.message}</p></details>}
        </section>

        <section className={`detail-panel ${!selected ? "mobile-hidden" : ""}`} aria-label="Conversation detail">
          {selected ? <ReplyDetail item={selected} onBack={() => setSelectedId(null)} onState={(state) => void changeState(selected, state)} /> : <div className="detail-empty"><ChatCircleText size={30} aria-hidden="true" /><p>Select a conversation to read it.</p></div>}
        </section>
      </main>

      {settingsOpen && <CookieDialog initialDays={windowDays} current={savedCookie()} error={error} busy={busy} onClose={data ? () => setSettingsOpen(false) : undefined} onSave={async (cookie) => { await connect(cookie, true); }} onClear={() => { clearCookie(); setData(null); setError(""); }} />}
    </div>
  );
}

function QueueRow({ item, active, onClick }: { item: InboxItem; active: boolean; onClick: () => void }) {
  return <button className={`queue-row ${active ? "selected" : ""}`} onClick={onClick}>
    <Avatar item={item} />
    <span className="row-copy">
      <span className="row-heading"><strong>{item.authorName}</strong><time dateTime={item.createdAt} title={item.createdAt ? new Date(item.createdAt).toLocaleString() : ""}>{relativeTime(item.createdAt)}</time></span>
      <span className="row-body">{item.body}</span>
      <span className="row-context">{item.liked && <Heart size={14} weight="fill" aria-label="You liked this comment" />}<span>{item.sourceTitle || item.context}</span></span>
    </span>
  </button>;
}

function ReplyDetail({ item, onBack, onState }: { item: InboxItem; onBack: () => void; onState: (state: ManualState) => void }) {
  const done = item.manualState === "resolved" || item.status === "answered";
  return <div className="detail-content">
    <div className="detail-toolbar">
      <button className="back-button" onClick={onBack}><ArrowLeft size={18} aria-hidden="true" />Back</button>
      {item.url && <a className="text-link" href={item.url} target="_blank" rel="noreferrer">Open thread<ArrowSquareOut size={16} aria-hidden="true" /></a>}
    </div>
    <article className="incoming">
      <header><Avatar item={item} large /><div><h1>{item.authorName}</h1>{item.authorHandle && <p>@{item.authorHandle}</p>}</div><time dateTime={item.createdAt}>{item.createdAt ? new Date(item.createdAt).toLocaleString() : "Unknown time"}</time></header>
      <p className="comment-body">{item.body}</p>
      <div className="signals">
        {item.liked && <span><Heart size={16} weight="fill" aria-hidden="true" />Liked by you</span>}
        {item.status === "answered" && <span><CheckCircle size={16} weight="fill" aria-hidden="true" />Reply found</span>}
        {item.status === "review" && <span><WarningCircle size={16} aria-hidden="true" />Needs review</span>}
      </div>
    </article>
    <article className="source-card">
      <div className="section-label">In response to</div>
      <h2>{item.sourceTitle || item.context}</h2>
      {item.sourceBody ? <p>{item.sourceBody}</p> : <p className="muted">The source text was not included in this activity response.</p>}
      {(item.url || item.sourceUrl) && <a className="text-link" href={item.url || item.sourceUrl || undefined} target="_blank" rel="noreferrer">Open source<ArrowSquareOut size={16} aria-hidden="true" /></a>}
    </article>
    <details className="evidence"><summary>Why this is here</summary><p>{item.evidence}</p></details>
    <div className="detail-action">
      {item.status === "answered" && item.manualState === "open" ? <div className="already-done"><CheckCircle size={20} weight="fill" aria-hidden="true" /><span>Substack shows that you replied.</span></div> :
        <button className={done ? "secondary-button" : "primary-button"} onClick={() => onState(done ? "open" : "resolved")}>
          {done ? <><ArrowsClockwise size={18} aria-hidden="true" />Move back</> : <><Check size={18} weight="bold" aria-hidden="true" />Mark done</>}
        </button>}
    </div>
  </div>;
}

function Avatar({ item, large = false }: { item: InboxItem; large?: boolean }) {
  return <span className={`avatar ${large ? "large" : ""}`}>{item.authorAvatar ? <img src={item.authorAvatar} alt="" /> : initials(item.authorName)}</span>;
}

function EmptyState({ lane }: { lane: Lane }) {
  const copy = lane === "inbox" ? ["Inbox clear", "No open replies need an answer."] : lane === "review" ? ["Nothing to review", "Every thread has enough evidence."] : ["No completed items", "Items you finish will collect here."];
  return <div className="empty-state"><CheckCircle size={28} aria-hidden="true" /><h2>{copy[0]}</h2><p>{copy[1]}</p></div>;
}

function CookieDialog({ initialDays, current, error, busy, onClose, onSave, onClear }: { initialDays: number; current: string; error: string; busy: boolean; onClose?: () => void; onSave: (value: string) => Promise<void>; onClear: () => void }) {
  const [value, setValue] = useState(current);
  const [visible, setVisible] = useState(false);
  return <div className="dialog-backdrop" role="presentation">
    <section className="dialog" role="dialog" aria-modal="true" aria-labelledby="cookie-title">
      <header><div><div className="section-label">Local connection</div><h2 id="cookie-title">Connect Substack</h2></div>{onClose && <button className="icon-button" onClick={onClose} aria-label="Close"><X size={18} aria-hidden="true" /></button>}</header>
      <p>Your session stays in this browser’s local storage. It is sent to this local app only when checking Substack and is never written to disk by the server.</p>
      <ol>
        <li>Open <a href="https://substack.com/activity" target="_blank" rel="noreferrer">Substack activity</a> in Chrome while signed in.</li>
        <li>Open DevTools, then Application, Storage, Cookies, and <strong>https://substack.com</strong>.</li>
        <li>Copy the value for <strong>substack.sid</strong> and paste it below.</li>
      </ol>
      <label htmlFor="cookie">substack.sid</label>
      <div className="secret-input"><input id="cookie" autoComplete="off" spellCheck="false" type={visible ? "text" : "password"} value={value} onChange={(event) => setValue(event.target.value)} placeholder="Paste the cookie value" /><button onClick={() => setVisible(!visible)} aria-label={visible ? "Hide cookie" : "Show cookie"}>{visible ? <EyeSlash size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}</button></div>
      <p className="helper">The first sync reads up to the last {initialDays} days. Later syncs stop after crossing the saved activity cursor.</p>
      {error && <div className="inline-error" role="alert"><WarningCircle size={17} aria-hidden="true" />{error}</div>}
      <div className="dialog-actions">{current && <button className="quiet-button" onClick={() => { onClear(); setValue(""); }}>Forget cookie</button>}<button className="primary-button" disabled={busy || !value.trim()} onClick={() => void onSave(value)}>{busy ? "Checking" : "Save and sync"}</button></div>
    </section>
  </div>;
}
