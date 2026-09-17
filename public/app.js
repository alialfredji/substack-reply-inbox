const app = document.querySelector("#app");

const state = {
  authenticated: null,
  status: null,
  items: [],
  lane: "needs",
  selectedId: null,
  busy: null,
  error: "",
  notice: "",
  pairing: null,
};

let sessionGeneration = 0;

function isCurrent(generation) {
  return generation === sessionGeneration;
}

class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function el(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  if (options.type) node.type = options.type;
  if (options.href) node.href = options.href;
  if (options.target) node.target = options.target;
  if (options.rel) node.rel = options.rel;
  if (options.id) node.id = options.id;
  if (options.name) node.name = options.name;
  if (options.value !== undefined) node.value = options.value;
  if (options.disabled !== undefined) node.disabled = options.disabled;
  if (options.hidden !== undefined) node.hidden = options.hidden;
  if (options.onClick) node.addEventListener("click", options.onClick);
  if (options.attrs) {
    for (const [name, value] of Object.entries(options.attrs)) {
      node.setAttribute(name, String(value));
    }
  }
  const list = Array.isArray(children) ? children : [children];
  node.append(...list.filter(Boolean));
  return node;
}

function button(text, options = {}) {
  return el("button", { ...options, type: "button", text });
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
    ...options,
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // The status below still gives the user an actionable error.
  }
  if (!response.ok) {
    const detail = payload?.error;
    throw new ApiError(detail?.message || `Request failed (${response.status})`, response.status, detail?.code);
  }
  return payload;
}

async function streamSync(onEvent) {
  const response = await fetch("/api/sync", {
    method: "POST",
    body: "{}",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
  });
  if (!response.ok) {
    let payload = null;
    try { payload = await response.json(); } catch { /* Status is still actionable. */ }
    throw new ApiError(payload?.error?.message || `Refresh failed (${response.status})`, response.status, payload?.error?.code);
  }
  if (!response.body) throw new ApiError("Refresh stream was unavailable.", 502, "STREAM_UNAVAILABLE");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let complete = null;
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    if (buffer.length > 10_000_000) throw new ApiError("Refresh response was too large.", 502, "STREAM_TOO_LARGE");
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line) continue;
      let event;
      try { event = JSON.parse(line); } catch { throw new ApiError("Refresh response could not be read.", 502, "STREAM_INVALID"); }
      if (event.type === "error") throw new ApiError(event.error?.message || "Refresh failed.", 502, event.error?.code);
      if (event.type === "complete") complete = event;
      onEvent(event);
    }
    if (done) break;
  }
  if (!complete) throw new ApiError("Refresh ended before completion.", 502, "STREAM_INCOMPLETE");
  return complete;
}

function showAuthError(error, generation) {
  if (error?.status === 401) {
    if (!isCurrent(generation)) return true;
    const sessionExpired = state.authenticated === true;
    sessionGeneration += 1;
    state.authenticated = false;
    state.status = null;
    state.pairing = null;
    state.items = [];
    state.busy = null;
    state.error = sessionExpired ? "Your app session expired. Enter the app passphrase again." : "";
    render();
    return true;
  }
  return false;
}

async function loadApp() {
  const generation = sessionGeneration;
  state.error = "";
  try {
    const status = await api("/api/status");
    if (!isCurrent(generation)) return;
    const inbox = await api("/api/inbox");
    if (!isCurrent(generation)) return;
    state.authenticated = true;
    state.status = status;
    state.items = Array.isArray(inbox?.items) ? inbox.items : [];
    chooseSelection();
  } catch (error) {
    if (!isCurrent(generation)) return;
    if (!showAuthError(error, generation)) {
      state.authenticated = true;
      state.error = error.message || "The inbox could not be loaded.";
    }
  }
  if (isCurrent(generation)) render();
}

function laneFor(item) {
  if (item.status === "answered" || item.manualState === "resolved") return "handled";
  return item.status === "review" ? "review" : "needs";
}

function itemsInLane(lane) {
  return state.items.filter((item) => laneFor(item) === lane);
}

function chooseSelection() {
  const visible = itemsInLane(state.lane);
  if (!visible.some((item) => item.id === state.selectedId)) {
    state.selectedId = visible[0]?.id ?? null;
  }
}

function selectedItem() {
  return state.items.find((item) => item.id === state.selectedId) ?? null;
}

function formatDate(value) {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "Unknown";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function formatRelative(value) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "Unknown date";
  const elapsed = Date.now() - date.valueOf();
  const minutes = Math.round(elapsed / 60_000);
  if (Math.abs(minutes) < 60) return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 48) return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-hours, "hour");
  const days = Math.round(hours / 24);
  return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-days, "day");
}

function safeSubstackUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:"
      || url.username
      || url.password
      || (host !== "substack.com" && !host.endsWith(".substack.com"))
    ) return null;
    return url.href;
  } catch {
    return null;
  }
}

function setMessage(kind, message) {
  state.error = kind === "error" ? message : "";
  state.notice = kind === "notice" ? message : "";
}

async function login(event) {
  event.preventDefault();
  const generation = sessionGeneration;
  const form = event.currentTarget;
  const password = new FormData(form).get("password");
  state.busy = "login";
  state.error = "";
  render();
  try {
    await api("/api/login", { method: "POST", body: JSON.stringify({ password }) });
    if (!isCurrent(generation)) return;
    sessionGeneration += 1;
    state.authenticated = true;
    state.busy = null;
    await loadApp();
  } catch (error) {
    if (!isCurrent(generation)) return;
    state.authenticated = false;
    state.error = error.message || "The passphrase was not accepted.";
    render();
  } finally {
    if (isCurrent(generation)) {
      state.busy = null;
      render();
    }
  }
}

async function logout() {
  const generation = ++sessionGeneration;
  state.busy = "logout";
  render();
  try {
    await api("/api/logout", { method: "POST", body: "{}" });
  } catch {
    // Clear the local screen even if the server already discarded the session.
  }
  if (!isCurrent(generation)) return;
  state.authenticated = false;
  state.pairing = null;
  state.status = null;
  state.items = [];
  state.busy = null;
  state.notice = "";
  state.error = "";
  render();
}

async function connect() {
  const generation = sessionGeneration;
  state.busy = "connect";
  setMessage("notice", "");
  render();
  try {
    const result = await api("/api/connect", { method: "POST", body: "{}" });
    if (!isCurrent(generation)) return;
    state.notice = result?.message || "The Substack sign-in browser was opened on this host.";
    const status = await api("/api/status");
    if (!isCurrent(generation)) return;
    state.status = status;
  } catch (error) {
    if (!isCurrent(generation)) return;
    if (!showAuthError(error, generation)) state.error = error.message || "Could not open the Substack connection.";
  } finally {
    if (isCurrent(generation)) {
      state.busy = null;
      render();
    }
  }
}

async function checkConnection() {
  if (state.busy) return;
  const generation = sessionGeneration;
  state.busy = "check";
  state.pairing = null;
  render();
  await loadApp();
  if (isCurrent(generation)) { state.busy = null; render(); }
}

async function pairChrome() {
  const generation = sessionGeneration;
  state.busy = "pair";
  setMessage("notice", "");
  render();
  try {
    const pairing = await api("/api/extension/pair", {method:"POST",body:"{}"});
    if (!isCurrent(generation)) return;
    state.pairing = pairing;
  } catch(error) {
    if (!isCurrent(generation)) return;
    if (!showAuthError(error,generation)) state.error = error.message;
  } finally {
    if (isCurrent(generation)) { state.busy=null;render(); }
  }
}

async function disconnect() {
  const generation = sessionGeneration;
  state.busy = "disconnect";
  setMessage("notice", "");
  render();
  try {
    const result = await api("/api/disconnect", { method: "POST", body: "{}" });
    if (!isCurrent(generation)) return;
    const status = await api("/api/status");
    if (!isCurrent(generation)) return;
    state.status = status;
    state.items = [];
    state.pairing = null;
    state.selectedId = null;
    state.notice = result?.message || "The dedicated Substack session was cleared.";
  } catch (error) {
    if (!isCurrent(generation)) return;
    if (!showAuthError(error, generation)) state.error = error.message || "Could not disconnect Substack.";
  } finally {
    if (isCurrent(generation)) {
      state.busy = null;
      render();
    }
  }
}

async function refreshInbox() {
  const generation = sessionGeneration;
  const previousItems = state.items.map((item) => ({ ...item }));
  state.busy = "sync";
  setMessage("notice", "Checking for new activity… Your current inbox stays available.");
  render();
  try {
    const result = await streamSync((event) => {
      if (!isCurrent(generation) || event.type !== "item" || !event.item) return;
      const index = state.items.findIndex((item) => item.id === event.item.id && item.accountId === event.item.accountId);
      if (index === -1) state.items.unshift(event.item);
      else state.items[index] = event.item;
      chooseSelection();
      state.notice = `Checked ${event.progressCount} conversation${event.progressCount === 1 ? "" : "s"}… New results are already visible.`;
      render();
    });
    if (!isCurrent(generation)) return;
    state.items = Array.isArray(result?.items) ? result.items : state.items;
    state.status = {
      ...state.status,
      connection: result?.connection ?? state.status?.connection,
      lastSync: result?.lastSync ?? state.status?.lastSync ?? null,
      coverage: result?.coverage ?? state.status?.coverage ?? null,
      syncing: false,
    };
    chooseSelection();
    state.notice = result.incremental
      ? "Up to date. Only new activity since the previous refresh was checked."
      : "Initial refresh complete. Later refreshes will check only new activity.";
  } catch (error) {
    if (!isCurrent(generation)) return;
    state.items = previousItems;
    chooseSelection();
    if (!showAuthError(error, generation)) {
      state.error = `${error.message || "Refresh failed."} Your previous inbox is still shown.`;
    }
  } finally {
    if (isCurrent(generation)) {
      state.busy = null;
      render();
    }
  }
}

async function changeItemState(item, nextState) {
  const generation = sessionGeneration;
  const currentLane = state.lane;
  const before = itemsInLane(currentLane);
  const currentIndex = Math.max(0, before.findIndex((candidate) => candidate.id === item.id));
  state.busy = `item:${item.id}`;
  setMessage("notice", "");
  render();
  try {
    const result = await api(`/api/items/${encodeURIComponent(item.id)}/state`, {
      method: "POST",
      body: JSON.stringify({ state: nextState, accountId: item.accountId }),
    });
    if (!isCurrent(generation)) return;
    const index = state.items.findIndex((candidate) => candidate.id === item.id);
    if (index !== -1 && result?.item) {
      state.items[index] = result.item;
      const remaining = itemsInLane(currentLane);
      state.lane = currentLane;
      state.selectedId = remaining[Math.min(currentIndex, Math.max(0, remaining.length - 1))]?.id ?? null;
    }
    state.notice = nextState === "resolved"
      ? "Resolved locally. Nothing was posted to Substack."
      : "Local resolution undone.";
    chooseSelection();
  } catch (error) {
    if (!isCurrent(generation)) return;
    if (!showAuthError(error, generation)) state.error = error.message || "Could not update this item.";
  } finally {
    if (isCurrent(generation)) {
      state.busy = null;
      render();
    }
  }
}

function renderLogin() {
  const password = el("input", {
    id: "password",
    name: "password",
    type: "password",
    attrs: { autocomplete: "current-password", required: "", autofocus: "" },
  });
  const form = el("form", { className: "login-card" }, [
    el("div", { className: "eyebrow", text: "Private app" }),
    el("h1", { text: "Reply inbox" }),
    el("p", {
      className: "login-copy",
      text: "Enter the passphrase for this app. This is separate from your Substack password.",
    }),
    el("label", { text: "App passphrase", attrs: { for: "password" } }),
    password,
    state.error ? el("p", { className: "form-error", text: state.error, attrs: { role: "alert" } }) : null,
    el("button", {
      className: "primary wide",
      type: "submit",
      text: state.busy === "login" ? "Signing in…" : "Sign in",
      disabled: state.busy === "login",
    }),
    el("p", { className: "fine-print", text: "Signing in only unlocks this inbox. Substack connects separately after login." }),
  ]);
  form.addEventListener("submit", login);
  app.replaceChildren(el("section", { className: "login-screen", attrs: { "aria-labelledby": "login-title" } }, [form]));
  form.querySelector("h1").id = "login-title";
}

function statusTone(connectionState) {
  if (connectionState === "connected") return "good";
  if (connectionState === "error") return "bad";
  if (connectionState === "checking") return "pending";
  return "muted";
}

function renderConnection() {
  const status = state.status;
  const connection = status.connection;
  const demo = status.mode === "demo";
  const connected = connection.state === "connected";
  const checking = connection.state === "checking";
  const chrome = status.authMethod === "chrome-extension";
  const local = ["127.0.0.1","localhost"].includes(location.hostname);
  const label = demo
    ? "Sample inbox ready"
    : connected
    ? `Connected${connection.displayName ? ` as ${connection.displayName}` : ""}`
    : checking ? "Checking Substack connection" : connection.state === "error" ? "Connection needs attention" : "Substack disconnected";
  const copy = demo
    ? "Refresh loads fictional comments into the demo. No Substack session is connected."
    : connection.message || (connected
    ? "Ready for a manual refresh. Nothing is collected in the background."
    : chrome ? "Pair the extension in your current Chrome. It uses your existing Substack login."
    : "Connect opens a dedicated Substack sign-in browser on the computer running this app.");
  const actions = [];
  if (connected && !demo) {
    actions.push(button(chrome ? "Unpair Chrome" : "Disconnect", {
      className: "text-button danger-text",
      onClick: disconnect,
      disabled: Boolean(state.busy),
    }));
  } else if (!demo && chrome) {
    actions.push(button(state.busy === "pair" ? "Preparing pairing…" : "Pair Chrome extension", {
      className:"secondary",onClick:pairChrome,disabled:Boolean(state.busy)||checking||!local,
    }));
  } else if (!demo) {
    actions.push(button(state.busy === "connect" ? "Opening host browser…" : "Connect Substack", {
      className: "secondary",
      onClick: connect,
      disabled: Boolean(state.busy) || checking || !status.canLaunchBrowser,
    }));
  }
  if (!demo) actions.push(button(state.busy === "check" ? "Checking…" : "Check connection", {className:"secondary",onClick:checkConnection,disabled:Boolean(state.busy)}));
  return el("section", { className: "connection-card", attrs: { "aria-label": "Substack connection" } }, [
    el("div", { className: `status-dot ${statusTone(connection.state)}`, attrs: { "aria-hidden": "true" } }),
    el("div", { className: "connection-copy" }, [
      el("strong", { text: label }),
      el("p", { text: copy }),
      !demo && chrome
        ? el("p", {className:"host-note",text:local ? "Keep Chrome, a Substack tab and this app running. Phone and desktop Refresh use this same connection." : "Pair once using localhost on the host computer. Then Refresh works here while that computer and Chrome stay awake."})
        : !demo && !connected && !status.canLaunchBrowser
        ? el("p", { className: "host-note", text: "Open this app on its host computer to start Substack sign-in. Phone sign-in is not available." })
        : null,
      state.pairing && !demo && chrome ? el("div",{className:"pairing-panel"},[
        el("p",{text:"1. In Chrome Extensions, enable Developer mode → Load unpacked → select this project’s extension folder."}),
        el("p",{text:`2. Open the extension popup. Set port ${state.pairing.port} and paste this pairing key.`}),
        el("input",{type:"password",value:state.pairing.token,attrs:{readonly:true,"aria-label":"Chrome pairing key",autocomplete:"off"}}),
        button("Copy pairing key",{className:"secondary",onClick:async()=>{try{await navigator.clipboard.writeText(state.pairing.token);state.notice="Pairing key copied. Paste it only in the Reply inbox extension.";}catch{state.error="Clipboard unavailable. Select and copy the pairing key manually.";}render();}}),
        el("p",{text:"3. Click Connect in the popup, keep a Substack tab open, then Check connection here. This key never contains your Substack cookies."}),
      ]) : null,
    ]),
    el("div", { className: "connection-actions" }, actions),
  ]);
}

function renderMetadata() {
  const coverage = state.status.coverage;
  const coverageLabel = coverage
    ? `${coverage.complete ? "Complete scan" : "Partial scan"}${coverage.message ? ` · ${coverage.message}` : ""}`
    : "No scan coverage yet";
  return el("div", { className: "metadata", attrs: { "aria-label": "Inbox scan details" } }, [
    el("span", { text: `Last refresh: ${formatDate(state.status.lastSync)}` }),
    el("span", { className: coverage?.complete === false ? "coverage-warning" : "", text: coverageLabel }),
  ]);
}

function renderLanes() {
  const lanes = [
    ["needs", "Needs reply"],
    ["review", "Review"],
    ["handled", "Handled"],
  ];
  return el("div", { className: "lanes", attrs: { role: "tablist", "aria-label": "Inbox lanes" } }, lanes.map(([id, label]) => {
    const count = itemsInLane(id).length;
    return button(`${label} ${count}`, {
      className: state.lane === id ? "active" : "",
      onClick: () => {
        state.lane = id;
        chooseSelection();
        render();
      },
      attrs: { id: `lane-${id}`, role: "tab", "aria-selected": state.lane === id, "aria-controls": "inbox-panel" },
    });
  }));
}

function initials(name) {
  return String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase() || "?";
}

function itemSummary(item) {
  const selected = item.id === state.selectedId;
  const itemButton = button("", {
    className: `inbox-item${selected ? " selected" : ""}`,
    onClick: () => {
      state.selectedId = item.id;
      render();
      requestAnimationFrame(() => document.querySelector(".detail")?.scrollIntoView({ block: "nearest" }));
    },
    attrs: { "aria-current": selected, "aria-label": `View message from ${item.authorName}` },
  });
  const top = el("span", { className: "item-top" }, [
    el("span", { className: "avatar", text: initials(item.authorName), attrs: { "aria-hidden": "true" } }),
    el("span", { className: "item-author", text: item.authorName || "Unknown author" }),
    el("time", { className: "item-time", text: formatRelative(item.createdAt), attrs: { datetime: item.createdAt } }),
  ]);
  const flags = [];
  if (item.liked) flags.push(el("span", { className: "tag", text: "Liked" }));
  if (item.status === "review" && item.manualState === "open") flags.push(el("span", { className: "tag warning", text: "Verify" }));
  if (item.manualState === "resolved") flags.push(el("span", { className: "tag resolved", text: "Local resolve" }));
  itemButton.append(top, el("span", { className: "item-body", text: item.body || "No comment text available." }));
  if (flags.length) itemButton.append(el("span", { className: "item-tags" }, flags));
  return itemButton;
}

function emptyMessage() {
  const status = state.status;
  if (status.connection.state !== "connected" && status.mode === "live") {
    return "Connect Substack to view the live inbox. No activity is collected until you choose Refresh.";
  }
  if (!status.lastSync) return "No saved scan yet. Choose Refresh when you are ready to collect activity.";
  if (status.coverage?.complete === false) return "Nothing is in this lane from the partial scan. Some activity may not have been checked.";
  if (state.lane === "handled") return "No answered or locally resolved items yet.";
  if (state.lane === "review") return "No items currently need manual review.";
  return "Nothing currently needs a reply in the completed scan.";
}

function renderDetail(item) {
  if (!item) {
    return el("aside", { className: "detail empty-detail" }, [
      el("p", { text: "Select an inbox item to see its context and evidence." }),
    ]);
  }
  const sourceUrl = safeSubstackUrl(item.url);
  const effectiveLane = laneFor(item);
  const statusText = effectiveLane === "handled"
    ? item.status === "answered" ? "Answered on Substack" : "Resolved locally"
    : effectiveLane === "review" ? "Needs review" : "Needs reply";
  const actions = [];
  if (sourceUrl) {
    actions.push(el("a", {
      className: "primary action-link",
      text: "Open on Substack ↗",
      href: sourceUrl,
      target: "_blank",
      rel: "noopener noreferrer",
    }));
  }
  if (item.manualState === "resolved") {
    actions.push(button(state.busy === `item:${item.id}` ? "Undoing…" : "Undo local resolve", {
      className: "secondary",
      onClick: () => changeItemState(item, "open"),
      disabled: Boolean(state.busy),
    }));
  } else if (item.status !== "answered") {
    actions.push(button(state.busy === `item:${item.id}` ? "Resolving…" : "Resolve locally", {
      className: "secondary",
      onClick: () => changeItemState(item, "resolved"),
      disabled: Boolean(state.busy),
    }));
  }
  return el("aside", { className: "detail", attrs: { "aria-label": `Details for ${item.authorName}` } }, [
    el("div", { className: "detail-heading" }, [
      el("span", { className: `state-label ${effectiveLane}`, text: statusText }),
      el("time", { text: formatDate(item.createdAt), attrs: { datetime: item.createdAt } }),
    ]),
    el("h2", { text: item.authorName || "Unknown author" }),
    el("section", { className: "message-card", attrs: { "aria-label": "Incoming comment" } }, [
      el("p", { text: item.body || "No comment text available." }),
    ]),
    el("section", { className: "detail-section" }, [
      el("h3", { text: "Context" }),
      el("p", { text: item.context || "No context was available for this item." }),
    ]),
    el("section", { className: "detail-section evidence" }, [
      el("h3", { text: "Why it is here" }),
      el("p", { text: item.evidence || "No evidence detail was provided." }),
    ]),
    item.manualState === "resolved"
      ? el("p", { className: "local-note", text: "This was cleared only in your inbox. It does not mean a reply was posted." })
      : null,
    !sourceUrl && item.url
      ? el("p", { className: "source-warning", text: "The source link was hidden because it was not a verified HTTPS Substack address." })
      : null,
    el("div", { className: "detail-actions" }, actions),
  ]);
}

function renderInbox() {
  const visible = itemsInLane(state.lane);
  return el("section", {
    className: "inbox-shell",
    id: "inbox-panel",
    attrs: { role: "tabpanel", "aria-labelledby": `lane-${state.lane}` },
  }, [
    el("div", { className: "item-list", attrs: { "aria-label": `${state.lane} items` } }, visible.length
      ? visible.map(itemSummary)
      : [el("div", { className: "empty-state" }, [
        el("div", { className: "empty-mark", text: "✓", attrs: { "aria-hidden": "true" } }),
        el("h2", { text: "Lane is clear" }),
        el("p", { text: emptyMessage() }),
      ])]),
    renderDetail(selectedItem()),
  ]);
}

function renderApp() {
  const status = state.status;
  if (!status) {
    app.replaceChildren(el("section", { className: "fatal-card" }, [
      el("h1", { text: "Reply inbox" }),
      el("p", { text: state.error || "The app status is unavailable." }),
      button("Try again", { className: "primary", onClick: loadApp }),
    ]));
    return;
  }
  const connected = status.connection.state === "connected";
  const syncing = state.busy === "sync" || status.syncing;
  const header = el("header", { className: "app-header" }, [
    el("div", {}, [
      el("div", { className: "title-row" }, [
        el("h1", { text: "Reply inbox" }),
        status.mode === "demo" ? el("span", { className: "demo-badge", text: "Sample data" }) : null,
      ]),
      el("p", { text: "Comments that may still need you." }),
    ]),
    el("nav", { attrs: { "aria-label": "App links" } }, [
      el("a", { text: "Report", href: "/report.html" }),
      el("a", { text: "Setup", href: "/setup.html" }),
      button(state.busy === "logout" ? "Signing out…" : "Sign out", {
        className: "text-button",
        onClick: logout,
        disabled: Boolean(state.busy),
      }),
    ]),
  ]);
  const messages = [];
  if (status.mode === "demo") {
    messages.push(el("div", { className: "demo-notice" }, [
      el("strong", { text: "Demo mode" }),
      el("span", { text: " These are fictional comments. No Substack account is read and no reply is posted." }),
    ]));
  }
  if (state.error) messages.push(el("div", { className: "alert error", text: state.error, attrs: { role: "alert" } }));
  if (state.notice) messages.push(el("div", { className: "alert success", text: state.notice, attrs: { role: "status" } }));
  const toolbar = el("section", { className: "toolbar", attrs: { "aria-label": "Inbox controls" } }, [
    renderMetadata(),
    button(syncing ? "Refreshing…" : "Refresh", {
      className: "primary refresh-button",
      onClick: refreshInbox,
      disabled: Boolean(state.busy) || syncing || (!connected && status.mode === "live"),
      attrs: { "aria-describedby": "refresh-help" },
    }),
    el("span", { id: "refresh-help", className: "sr-only", text: "Manually collect the latest Substack activity" }),
  ]);
  app.replaceChildren(el("div", { className: "page" }, [
    header,
    ...messages,
    renderConnection(),
    toolbar,
    renderLanes(),
    renderInbox(),
    el("footer", {}, [
      el("span", { text: "Refresh runs only when you ask. Resolve changes this inbox only." }),
      el("span", { text: "Replies are written on Substack." }),
    ]),
  ]));
}

function render() {
  if (state.authenticated === false) renderLogin();
  else if (state.authenticated === true) renderApp();
}

loadApp();
