import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, ArrowSquareOut, ArrowsClockwise, CaretDown, CaretUp, Check, CheckCircle,
  ChatCircleText, Eye, EyeSlash, GearSix, Heart, UserCircle, WarningCircle, X,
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
const absoluteDate = (value?: string | null) => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", year: new Date(value).getFullYear() === new Date().getFullYear() ? undefined : "numeric", hour: "2-digit", minute: "2-digit" })
  : "";
const profileUrl = (handle?: string | null) => handle ? `https://substack.com/@${encodeURIComponent(handle.replace(/^@/, ""))}` : null;
const previewCopy = (text: string, maxSentences: number, maxCharacters: number) => {
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  let preview = sentences.slice(0, maxSentences).join(" ");
  if (preview.length > maxCharacters) preview = `${preview.slice(0, maxCharacters).replace(/\s+\S*$/, "")}…`;
  const truncated = preview.length < text.length;
  return { preview: truncated && !preview.endsWith("…") ? `${preview}…` : preview, truncated };
};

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
    if (selectedId === null && !window.matchMedia("(max-width: 820px)").matches) setSelectedId(items[0]?.id ?? null);
  }, [items, selectedId]);

  const selected = items.find((item) => item.id === selectedId) ?? null;
  const changeState = async (item: InboxItem, state: ManualState) => {
    if (!data) return;
    setError("");
    try {
      const { item: updated } = await setItemState(data.account.id, item.id, state);
      setData({ ...data, items: data.items.map((entry) => entry.id === updated.id ? updated : entry) });
    } catch (stateError) { setError(stateError instanceof Error ? stateError.message : "The item could not be updated."); }
  };

  const selectLane = (nextLane: Lane) => {
    setLane(nextLane);
    if (window.matchMedia("(max-width: 820px)").matches) setSelectedId(null);
  };

  return (
    <div className="inbox-app">
      <header className="inbox-topbar">
        <div className="inbox-brand"><ChatCircleText size={20} weight="bold" aria-hidden="true" /><span>Replies</span></div>
        <div className="inbox-top-actions">
          <div className="top-sync" aria-live="polite">
            {busy ? <span className="syncing-copy"><ArrowsClockwise size={14} className="inbox-spinning" />Checking for new replies</span> : data?.meta.lastSync ? <span title={new Date(data.meta.lastSync).toLocaleString()}>Updated {relativeTime(data.meta.lastSync)}</span> : null}
            <button className="inbox-icon-button compact" onClick={() => void refresh()} disabled={busy} aria-label="Refresh replies" title="Refresh replies"><ArrowsClockwise size={16} aria-hidden="true" /></button>
          </div>
          {data && !demo ? <button className="inbox-account-button" onClick={() => setSettingsOpen(true)} aria-label={`Connection settings for ${data.account.name}`} title="Connection settings"><PersonAvatar src={data.account.avatar} name={data.account.name} /><span><strong>{data.account.name}</strong>{data.account.handle && <small>@{data.account.handle.replace(/^@/, "")}</small>}</span><GearSix size={17} aria-hidden="true" /></button> : data ? <span className="inbox-account-name">{data.account.name}</span> : null}
        </div>
      </header>

      <main className={`inbox-workspace ${selected ? "has-selection" : ""}`}>
        <section className={`inbox-queue ${selected ? "inbox-mobile-hidden" : ""}`} aria-label="Reply queue">
          <div className="queue-head"><nav className="inbox-lanes" aria-label="Queue views">
            {(["inbox", "review", "done"] as Lane[]).map((entry) => (
              <button key={entry} className={lane === entry ? "active" : ""} onClick={() => selectLane(entry)}>{entry === "inbox" ? "Inbox" : entry === "review" ? "Needs review" : "Done"}</button>
            ))}
          </nav></div>

          {error && <div className="inbox-error" role="alert"><WarningCircle size={17} aria-hidden="true" /><span>{error}</span><button onClick={() => { setError(""); void refresh(); }}>Try again</button></div>}

          <div className="inbox-list">
            {busy && data && items.length > 0 && <LoadingRow label="Loading new replies" />}
            {busy && !data && Array.from({ length: 5 }, (_, index) => <LoadingRow key={index} label={index === 0 ? "Loading replies" : undefined} />)}
            {!busy && items.length === 0 && <EmptyState lane={lane} />}
            {items.map((item) => <QueueRow key={item.id} item={item} active={item.id === selectedId} onSelect={() => setSelectedId(item.id)} onState={(state) => void changeState(item, state)} />)}
          </div>
          {data?.meta.coverage && !data.meta.coverage.complete && <details className="inbox-coverage"><summary>Coverage note</summary><p>{data.meta.coverage.message}</p></details>}
        </section>

        <section className={`inbox-detail ${!selected ? "inbox-mobile-hidden" : ""}`} aria-label="Reply detail">
          {selected && data ? <ReplyDetail item={selected} account={data.account} onBack={() => setSelectedId(null)} onState={(state) => void changeState(selected, state)} /> : <div className="inbox-detail-empty"><ChatCircleText size={30} aria-hidden="true" /><p>Select a reply to read it.</p></div>}
        </section>
      </main>

      {settingsOpen && <CookieDialog account={data?.account} initialDays={windowDays} current={savedCookie()} error={error} busy={busy} onClose={data ? () => setSettingsOpen(false) : undefined} onSave={async (cookie) => { await connect(cookie, true); }} onClear={() => { clearCookie(); setData(null); setError(""); }} />}
    </div>
  );
}

function QueueRow({ item, active, onSelect, onState }: { item: InboxItem; active: boolean; onSelect: () => void; onState: (state: ManualState) => void }) {
  const done = item.manualState === "resolved" || item.status === "answered";
  const context = item.sourceBody || item.sourceTitle || item.context;
  return <article className={`inbox-row ${active ? "selected" : ""}`}>
    <button className="row-main" onClick={onSelect} aria-label={`Read reply from ${item.authorName}`}>
      <PersonAvatar src={item.authorAvatar} name={item.authorName} />
      <span className="inbox-row-copy">
        <span className="inbox-row-heading"><strong>{item.authorName}</strong><time dateTime={item.createdAt} title={absoluteDate(item.createdAt)}>{relativeTime(item.createdAt)}</time></span>
        <span className="inbox-row-body">{item.body}</span>
        <span className="inbox-row-context"><b>Comment on</b> {context}</span>
        <span className="inbox-row-status">
          {item.liked && <span><Heart size={13} weight="fill" />Liked</span>}
          {item.status === "answered" && <span><ChatCircleText size={13} weight="fill" />Replied</span>}
          {item.status === "review" && <span><WarningCircle size={13} />Review</span>}
        </span>
      </span>
    </button>
    <div className="row-actions">
      {item.url ? <a href={item.url} target="_blank" rel="noreferrer" aria-label={`Open comment from ${item.authorName}`} title="Open comment"><ArrowSquareOut size={15} /></a> : <button disabled aria-label="Comment link unavailable" title="Comment link unavailable"><ArrowSquareOut size={15} /></button>}
      {item.status === "answered" && item.manualState === "open" ? <span className="row-replied" title="You replied"><ChatCircleText size={15} weight="fill" /></span> : <button onClick={() => onState(done ? "open" : "resolved")} aria-label={done ? `Move ${item.authorName} back to inbox` : `Mark ${item.authorName} done`} title={done ? "Move back" : "Mark done"}>{done ? <ArrowsClockwise size={15} /> : <Check size={15} weight="bold" />}</button>}
    </div>
  </article>;
}

function ReplyDetail({ item, account, onBack, onState }: { item: InboxItem; account: AppData["account"]; onBack: () => void; onState: (state: ManualState) => void }) {
  const [postExpanded, setPostExpanded] = useState(false);
  const [commentExpanded, setCommentExpanded] = useState(false);
  useEffect(() => { setPostExpanded(false); setCommentExpanded(false); }, [item.id]);
  const sourceCopy = item.sourceBody || item.context || item.sourceTitle || "Open the source post to read it.";
  const postPreview = previewCopy(sourceCopy, 3, 280);
  const commentPreview = previewCopy(item.body, 4, 220);
  const postUrl = item.sourceUrl || item.url;
  const commenterProfile = profileUrl(item.authorHandle);
  const accountProfile = profileUrl(account.handle);
  const resolved = item.manualState === "resolved";
  const automaticallyDone = item.status === "answered" && !resolved;
  const sourceTitle = item.sourceTitle && !["Your note or comment", "Substack conversation"].includes(item.sourceTitle) ? item.sourceTitle : "";

  return <div className="inbox-detail-content">
    <div className="inbox-detail-toolbar">
      <button className="inbox-back" onClick={onBack}><ArrowLeft size={17} />Back</button>
      {automaticallyDone ? <span className="inbox-replied-state"><ChatCircleText size={16} weight="fill" />Replied</span> : <button className={`done-button ${resolved ? "is-done" : ""}`} onClick={() => onState(resolved ? "open" : "resolved")}>{resolved ? <><ArrowsClockwise size={17} />Move back</> : <><Check size={17} weight="bold" />Mark done</>}</button>}
    </div>

    <div className="thread-stack">
      <article className="thread-card post-card">
        <header className="card-header">
          <ProfileIdentity href={accountProfile} image={account.avatar} name={account.name} handle={account.handle} date={item.sourceCreatedAt} />
        </header>
        {postUrl ? <a className="card-copy post-copy" href={postUrl} target="_blank" rel="noreferrer">{sourceTitle && <h1 className="inbox-post-title">{sourceTitle}</h1>}<p>{postExpanded ? sourceCopy : postPreview.preview}</p></a> : <div className="card-copy post-copy">{sourceTitle && <h1 className="inbox-post-title">{sourceTitle}</h1>}<p>{postExpanded ? sourceCopy : postPreview.preview}</p></div>}
        <footer className="card-footer post-footer">
          {postPreview.truncated && <ExpandButton expanded={postExpanded} onClick={() => setPostExpanded(!postExpanded)} />}
          <div className="card-actions">
            {accountProfile && <a href={accountProfile} target="_blank" rel="noreferrer" aria-label={`Open ${account.name} profile`}><UserCircle size={15} /><span>Profile</span></a>}
            {postUrl && <a href={postUrl} target="_blank" rel="noreferrer" aria-label="Open full post"><ArrowSquareOut size={15} /><span>Open post</span></a>}
          </div>
        </footer>
      </article>

      <div className="thread-join"><span>Comment</span></div>

      <article className="thread-card comment-card">
        <header className="card-header"><ProfileIdentity href={commenterProfile} image={item.authorAvatar} name={item.authorName} handle={item.authorHandle} date={item.createdAt} /></header>
        {item.url ? <a className="card-copy comment-copy" href={item.url} target="_blank" rel="noreferrer"><p>{commentExpanded ? item.body : commentPreview.preview}</p></a> : <div className="card-copy comment-copy"><p>{commentExpanded ? item.body : commentPreview.preview}</p></div>}
        {commentPreview.truncated && <div className="inbox-comment-expander"><ExpandButton expanded={commentExpanded} onClick={() => setCommentExpanded(!commentExpanded)} /></div>}
        <footer className="comment-footer">
          <div className="inbox-signals">
            {item.liked && <span><Heart size={15} weight="fill" />Liked by you</span>}
            {item.status === "answered" && <span><ChatCircleText size={15} weight="fill" />You replied</span>}
            {item.status === "review" && <span><WarningCircle size={15} />Needs review</span>}
          </div>
          <div className="comment-actions">
            {commenterProfile && <a href={commenterProfile} target="_blank" rel="noreferrer" aria-label={`Open ${item.authorName} profile`}><UserCircle size={15} /><span>Profile</span></a>}
            {item.url && <a href={item.url} target="_blank" rel="noreferrer" aria-label="Open full comment"><ArrowSquareOut size={15} /><span>Open comment</span></a>}
            {automaticallyDone ? <span className="card-replied"><ChatCircleText size={15} weight="fill" /><span>Replied</span></span> : <button className="card-done" onClick={() => onState(resolved ? "open" : "resolved")} aria-label={resolved ? "Move comment back to inbox" : "Mark comment done"}>{resolved ? <><ArrowsClockwise size={15} /><span>Move back</span></> : <><Check size={15} weight="bold" /><span>Mark done</span></>}</button>}
          </div>
        </footer>
      </article>
    </div>
  </div>;
}

function PersonAvatar({ src, name, large = false }: { src?: string | null; name: string; large?: boolean }) {
  return <span className={`inbox-avatar ${large ? "large" : ""}`}>{src ? <img src={src} alt={`${name} profile`} /> : <span aria-hidden="true">{initials(name)}</span>}</span>;
}

function ProfileIdentity({ href, image, name, handle, date }: { href: string | null; image?: string | null; name: string; handle?: string | null; date?: string | null }) {
  const content = <><PersonAvatar src={image} name={name} large /><span><strong>{name}</strong>{handle && <span>@{handle.replace(/^@/, "")}</span>}{date && <time dateTime={date}>{absoluteDate(date)}</time>}</span></>;
  return href ? <a className="author-profile" href={href} target="_blank" rel="noreferrer" aria-label={`${name} profile`}>{content}</a> : <div className="author-profile">{content}</div>;
}

function ExpandButton({ expanded, onClick }: { expanded: boolean; onClick: () => void }) {
  return <button className="read-more" onClick={onClick}>{expanded ? <><CaretUp size={14} />Show less</> : <><CaretDown size={14} />Read more</>}</button>;
}

function LoadingRow({ label }: { label?: string }) {
  return <div className="loading-tail" role={label ? "status" : undefined} aria-label={label}><span /><span /><span /></div>;
}

function EmptyState({ lane }: { lane: Lane }) {
  const copy = lane === "inbox" ? ["Inbox clear", "No open replies need an answer."] : lane === "review" ? ["Nothing to review", "Every thread has enough evidence."] : ["No completed items", "Items you finish will collect here."];
  return <div className="inbox-empty"><CheckCircle size={28} aria-hidden="true" /><h2>{copy[0]}</h2><p>{copy[1]}</p></div>;
}

function CookieDialog({ account, initialDays, current, error, busy, onClose, onSave, onClear }: { account?: AppData["account"]; initialDays: number; current: string; error: string; busy: boolean; onClose?: () => void; onSave: (value: string) => Promise<void>; onClear: () => void }) {
  const [value, setValue] = useState(current);
  const [visible, setVisible] = useState(false);
  return <div className="dialog-backdrop" role="presentation">
    <section className="dialog" role="dialog" aria-modal="true" aria-labelledby="cookie-title">
      <div className="dialog-header"><div><div className="section-label">Account connection</div><h2 id="cookie-title">{account ? "Substack connection" : "Connect your Substack account"}</h2></div>{onClose && <button className="inbox-icon-button" onClick={onClose} aria-label="Close"><X size={18} aria-hidden="true" /></button>}</div>
      {account && <div className="connection-account"><PersonAvatar src={account.avatar} name={account.name} /><span><strong>{account.name}</strong>{account.handle && <small>@{account.handle.replace(/^@/, "")}</small>}</span><em><i />Connected</em></div>}
      <p>Your Substack session stays in this browser’s local storage. It is sent over encrypted HTTPS only when checking replies and is never stored by this server.</p>
      <ol>
        <li>Open <a href="https://substack.com/activity" target="_blank" rel="noreferrer">Substack activity</a> in Chrome while signed in.</li>
        <li>Open DevTools, then Application, Storage, Cookies, and <strong>https://substack.com</strong>.</li>
        <li>Copy the value for <strong>substack.sid</strong> and paste it below.</li>
      </ol>
      <label htmlFor="cookie">substack.sid</label>
      <div className="secret-input"><input id="cookie" autoComplete="off" spellCheck="false" type={visible ? "text" : "password"} value={value} onChange={(event) => setValue(event.target.value)} placeholder="Paste the cookie value" /><button onClick={() => setVisible(!visible)} aria-label={visible ? "Hide cookie" : "Show cookie"}>{visible ? <EyeSlash size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}</button></div>
      <p className="helper">The first sync reads up to the last {initialDays} days. Later syncs stop after crossing the saved activity cursor.</p>
      {error && <div className="inline-error" role="alert"><WarningCircle size={17} aria-hidden="true" />{error}</div>}
      <div className="dialog-actions">{current && <button className="quiet-button" onClick={() => { onClear(); setValue(""); }}>Disconnect</button>}<button className="primary-button" disabled={busy || !value.trim()} onClick={() => void onSave(value)}>{busy ? "Checking account" : account ? "Update and sync" : "Connect and sync"}</button></div>
    </section>
  </div>;
}
