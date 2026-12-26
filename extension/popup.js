import { appendQuoteToNotes, isHttpUrl, parseTags, sanitizeIconUri } from "./helpers.js";

const ext = globalThis.browser ?? globalThis.chrome;
const DEFAULT_PORT = 47821;

const els = {
  popupHeading: document.getElementById("popup-heading"),
  savedBadge: document.getElementById("saved-badge"),
  btnSettings: document.getElementById("btn-settings"),
  loadingPanel: document.getElementById("loading-panel"),
  settingsPanel: document.getElementById("settings-panel"),
  inputToken: document.getElementById("input-token"),
  inputPort: document.getElementById("input-port"),
  btnSaveSettings: document.getElementById("btn-save-settings"),
  statePanel: document.getElementById("state-panel"),
  stateMessage: document.getElementById("state-message"),
  btnRetry: document.getElementById("btn-retry"),
  btnStateSettings: document.getElementById("btn-state-settings"),
  saveForm: document.getElementById("save-form"),
  tabIcon: document.getElementById("tab-icon"),
  tabMono: document.getElementById("tab-mono"),
  inputTitle: document.getElementById("input-title"),
  inputUrl: document.getElementById("input-url"),
  inputFolder: document.getElementById("input-folder"),
  inputTags: document.getElementById("input-tags"),
  inputNotes: document.getElementById("input-notes"),
  btnInsertQuote: document.getElementById("btn-insert-quote"),
  tagSuggestions: document.getElementById("tag-suggestions"),
  formStatus: document.getElementById("form-status"),
  btnRemove: document.getElementById("btn-remove"),
  btnSave: document.getElementById("btn-save"),
  btnSaveLabel: document.getElementById("btn-save-label"),
  saveKbd: document.getElementById("save-kbd"),
  btnWindowToggle: document.getElementById("btn-window-toggle"),
  windowCount: document.getElementById("window-count"),
  windowPanel: document.getElementById("window-panel"),
  inputWindowFolder: document.getElementById("input-window-folder"),
  inputWindowTags: document.getElementById("input-window-tags"),
  windowStatus: document.getElementById("window-status"),
  btnWindowCancel: document.getElementById("btn-window-cancel"),
  btnWindowSave: document.getElementById("btn-window-save"),
};

let currentConfig = { token: "", port: DEFAULT_PORT };
let activeIconUri = null;
let activeTabId = null;
let activeTabUrl = "";
let activeSelection = "";
let editingBookmark = null;
let removeConfirmTimer = null;
let confirmingRemove = false;

function showOnly(panel) {
  els.loadingPanel.classList.toggle("hidden", panel !== "loading");
  els.settingsPanel.classList.toggle("hidden", panel !== "settings");
  els.statePanel.classList.toggle("hidden", panel !== "state");
  els.saveForm.classList.toggle("hidden", panel !== "form");
}

function setFormStatus(text, ok = false) {
  els.formStatus.textContent = text;
  els.formStatus.classList.toggle("ok", ok);
  els.formStatus.classList.remove("hidden");
}

function setWindowStatus(text, ok = false) {
  els.windowStatus.textContent = text;
  els.windowStatus.classList.toggle("ok", ok);
  els.windowStatus.classList.remove("hidden");
}

function resetRemoveConfirm() {
  clearTimeout(removeConfirmTimer);
  confirmingRemove = false;
  els.btnRemove.textContent = "Remove";
  els.btnRemove.classList.remove("confirming");
}

function setEditMode(bookmark) {
  editingBookmark = bookmark;
  resetRemoveConfirm();
  if (bookmark) {
    els.popupHeading.textContent = "EDIT BOOKMARK";
    els.savedBadge.classList.remove("hidden");
    els.btnRemove.classList.remove("hidden");
    els.btnSaveLabel.textContent = "Update bookmark";
    els.inputTitle.value = bookmark.title || "";
    els.inputUrl.value = bookmark.url || activeTabUrl;
    els.inputFolder.value = bookmark.folderId != null ? String(bookmark.folderId) : "";
    els.inputTags.value = Array.isArray(bookmark.tags) ? bookmark.tags.join(", ") : "";
    els.inputNotes.value = bookmark.notes || "";
  } else {
    els.popupHeading.textContent = "SAVE BOOKMARK";
    els.savedBadge.classList.add("hidden");
    els.btnRemove.classList.add("hidden");
    els.btnSaveLabel.textContent = "Save bookmark";
    els.inputNotes.value = "";
  }
  syncActiveTagChips();
}

function defaultWindowFolderName() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `Window — ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function buildFolderOptions(folders) {
  const byParent = new Map();
  for (const f of folders) {
    const key = f.parentId ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(f);
  }
  els.inputFolder.innerHTML = "";
  const unfiled = document.createElement("option");
  unfiled.value = "";
  unfiled.textContent = "Unfiled";
  els.inputFolder.appendChild(unfiled);

  function walk(parentId, parts) {
    const kids = byParent.get(parentId);
    if (!kids) return;
    for (const f of kids) {
      const next = [...parts, f.name];
      const opt = document.createElement("option");
      opt.value = String(f.id);
      opt.textContent = next.join(" / ");
      els.inputFolder.appendChild(opt);
      walk(f.id, next);
    }
  }
  walk(null, []);
}

function syncActiveTagChips() {
  const active = new Set(parseTags(els.inputTags.value).map((x) => x.toLowerCase()));
  for (const btn of els.tagSuggestions.querySelectorAll(".tag-chip")) {
    const name = btn.dataset.tag || "";
    btn.classList.toggle("active", active.has(name.toLowerCase()));
  }
}

function renderTagSuggestions(tags) {
  els.tagSuggestions.innerHTML = "";
  for (const t of tags.slice(0, 12)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tag-chip";
    btn.dataset.tag = t.name;
    btn.textContent = `#${t.name}`;
    btn.addEventListener("click", () => {
      const existing = parseTags(els.inputTags.value);
      const idx = existing.findIndex((x) => x.toLowerCase() === t.name.toLowerCase());
      if (idx >= 0) {
        existing.splice(idx, 1);
      } else {
        existing.push(t.name);
      }
      els.inputTags.value = existing.join(", ");
      syncActiveTagChips();
      els.inputTags.focus();
    });
    els.tagSuggestions.appendChild(btn);
  }
  syncActiveTagChips();
}

async function apiFetch(path, options = {}) {
  const url = `http://127.0.0.1:${currentConfig.port}${path}`;
  return fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Bookmarks-Token": currentConfig.token,
      ...(options.headers || {}),
    },
  });
}

function notifyBadgeRefresh(url) {
  if (typeof activeTabId !== "number") return;
  try {
    ext.runtime.sendMessage({ type: "refresh-badge", tabId: activeTabId, url });
  } catch {
    // Background worker may be inactive.
  }
}

async function loadTabInfo() {
  const tabs = await ext.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab) return;
  activeTabId = tab.id ?? null;
  activeTabUrl = tab.url || "";
  els.inputTitle.value = tab.title || "";
  els.inputUrl.value = activeTabUrl;
  activeIconUri = sanitizeIconUri(tab.favIconUrl || "");

  let ch = "•";
  try {
    ch = (new URL(activeTabUrl).hostname.replace(/^www\./, "")[0] || "•").toUpperCase();
  } catch {
    ch = (tab.title?.[0] || "•").toUpperCase();
  }
  els.tabMono.textContent = ch;

  if (activeIconUri) {
    els.tabIcon.src = activeIconUri;
    els.tabIcon.classList.remove("hidden");
    els.tabMono.classList.add("hidden");
    els.tabIcon.onerror = () => {
      els.tabIcon.classList.add("hidden");
      els.tabMono.classList.remove("hidden");
    };
  } else {
    els.tabIcon.classList.add("hidden");
    els.tabMono.classList.remove("hidden");
  }
}

async function loadTabSelection() {
  activeSelection = "";
  els.btnInsertQuote.classList.add("hidden");
  els.btnInsertQuote.title = "";
  if (typeof activeTabId !== "number" || !isHttpUrl(activeTabUrl)) return;
  if (!ext.scripting?.executeScript) return;
  try {
    const results = await ext.scripting.executeScript({
      target: { tabId: activeTabId },
      func: () => globalThis.getSelection?.()?.toString() ?? "",
    });
    const text = (results?.[0]?.result ?? "").trim();
    if (text) {
      activeSelection = text;
      const preview = text.replace(/\s+/g, " ").slice(0, 80);
      els.btnInsertQuote.textContent = "+ Quote selection";
      els.btnInsertQuote.title = text.length > 80 ? `${preview}…` : preview;
      els.btnInsertQuote.classList.remove("hidden");
    }
  } catch {
    // Restricted browser pages do not allow script injection.
  }
}

async function lookupCurrentTab() {
  if (!isHttpUrl(activeTabUrl)) {
    setEditMode(null);
    return;
  }
  try {
    const resp = await apiFetch(`/bookmarks/lookup?url=${encodeURIComponent(activeTabUrl)}`);
    if (!resp.ok) {
      setEditMode(null);
      return;
    }
    const data = await resp.json();
    setEditMode(data.bookmark || null);
  } catch {
    setEditMode(null);
  }
}

async function refreshWindowTabCount() {
  const tabs = await ext.tabs.query({ currentWindow: true });
  const saveable = tabs.filter((t) => isHttpUrl(t.url));
  els.windowCount.textContent = String(saveable.length);
}

async function connectAndLoad() {
  if (!currentConfig.token) {
    els.inputToken.value = "";
    els.inputPort.value = String(currentConfig.port);
    showOnly("settings");
    return;
  }

  let statusResp;
  try {
    statusResp = await apiFetch("/status");
  } catch {
    els.stateMessage.textContent = "Cannot reach Evermark. Make sure the desktop app is running.";
    showOnly("state");
    return;
  }

  if (statusResp.status === 401) {
    els.stateMessage.textContent =
      "Invalid extension token. Copy a fresh token from Evermark and paste it in Settings.";
    els.btnStateSettings.classList.remove("hidden");
    showOnly("state");
    return;
  }

  els.btnStateSettings.classList.add("hidden");
  const status = await statusResp.json();
  if (status.locked) {
    els.stateMessage.textContent = `Database "${status.name}" is locked. Unlock it in Evermark first.`;
    showOnly("state");
    return;
  }

  const metaResp = await apiFetch("/meta");
  const meta = await metaResp.json();
  buildFolderOptions(meta.folders || []);
  renderTagSuggestions(meta.tags || []);
  await loadTabInfo();
  await loadTabSelection();
  await lookupCurrentTab();
  await refreshWindowTabCount();
  els.formStatus.classList.add("hidden");
  els.windowPanel.classList.add("hidden");
  els.btnWindowToggle.setAttribute("aria-expanded", "false");
  els.windowStatus.classList.add("hidden");
  showOnly("form");
  els.inputTitle.focus();
}

els.btnSettings.addEventListener("click", () => {
  const showing = !els.settingsPanel.classList.contains("hidden");
  if (showing) {
    connectAndLoad();
  } else {
    els.inputToken.value = currentConfig.token;
    els.inputPort.value = String(currentConfig.port);
    showOnly("settings");
  }
});

els.btnSaveSettings.addEventListener("click", async () => {
  currentConfig = {
    token: els.inputToken.value.trim(),
    port: Number(els.inputPort.value) || DEFAULT_PORT,
  };
  await ext.storage.local.set(currentConfig);
  await connectAndLoad();
});

els.btnRetry.addEventListener("click", connectAndLoad);

els.btnStateSettings.addEventListener("click", () => {
  els.inputToken.value = currentConfig.token;
  els.inputPort.value = String(currentConfig.port);
  showOnly("settings");
});

els.inputTags.addEventListener("input", syncActiveTagChips);

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    if (!els.saveForm.classList.contains("hidden") && !els.btnSave.disabled) {
      e.preventDefault();
      els.saveForm.requestSubmit();
    }
  } else if (e.key === "Escape" && !els.windowPanel.classList.contains("hidden")) {
    e.preventDefault();
    els.windowPanel.classList.add("hidden");
    els.btnWindowToggle.setAttribute("aria-expanded", "false");
  }
});

els.btnRemove.addEventListener("click", async () => {
  if (!editingBookmark) return;
  if (!confirmingRemove) {
    confirmingRemove = true;
    els.btnRemove.textContent = "Confirm remove?";
    els.btnRemove.classList.add("confirming");
    clearTimeout(removeConfirmTimer);
    removeConfirmTimer = setTimeout(resetRemoveConfirm, 3000);
    return;
  }

  resetRemoveConfirm();
  els.btnRemove.disabled = true;
  try {
    const resp = await apiFetch(`/bookmarks/${editingBookmark.id}`, {
      method: "DELETE",
    });
    if (resp.ok) {
      setEditMode(null);
      setFormStatus("Moved to Trash.", true);
      notifyBadgeRefresh(activeTabUrl);
    } else {
      const data = await resp.json().catch(() => ({}));
      setFormStatus(data.error || "Could not remove bookmark.");
    }
  } catch {
    setFormStatus("Connection lost. Is Evermark running?");
  } finally {
    els.btnRemove.disabled = false;
  }
});

els.saveForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = els.inputTitle.value.trim();
  const url = els.inputUrl.value.trim();
  const tags = parseTags(els.inputTags.value);
  const notes = els.inputNotes.value.trim();
  const folderId = els.inputFolder.value ? Number(els.inputFolder.value) : null;

  els.btnSave.disabled = true;
  try {
    if (editingBookmark) {
      const resp = await apiFetch(`/bookmarks/${editingBookmark.id}`, {
        method: "PUT",
        body: JSON.stringify({
          title,
          url,
          folderId,
          tags,
          notes,
        }),
      });
      if (resp.ok) {
        setFormStatus("Updated!", true);
        notifyBadgeRefresh(url);
        setTimeout(() => window.close(), 700);
      } else if (resp.status === 409) {
        setFormStatus("Another bookmark already uses that URL.");
      } else {
        const data = await resp.json().catch(() => ({}));
        setFormStatus(data.error || "Could not update bookmark.");
      }
    } else {
      const resp = await apiFetch("/bookmarks", {
        method: "POST",
        body: JSON.stringify({
          title,
          url,
          folderId,
          iconUri: activeIconUri,
          thumbnailUri: null,
          tags,
          notes,
        }),
      });

      if (resp.status === 201) {
        setFormStatus("Saved!", true);
        notifyBadgeRefresh(url);
        setTimeout(() => window.close(), 700);
      } else if (resp.status === 409) {
        setFormStatus("Already saved in Evermark.");
        await lookupCurrentTab();
      } else {
        const data = await resp.json().catch(() => ({}));
        setFormStatus(data.error || "Could not save bookmark.");
      }
    }
  } catch {
    setFormStatus("Connection lost. Is Evermark running?");
  } finally {
    els.btnSave.disabled = false;
  }
});

els.btnInsertQuote.addEventListener("click", () => {
  if (!activeSelection) return;
  els.inputNotes.value = appendQuoteToNotes(els.inputNotes.value, activeSelection);
  activeSelection = "";
  els.btnInsertQuote.classList.add("hidden");
  els.btnInsertQuote.title = "";
  els.inputNotes.focus();
  const end = els.inputNotes.value.length;
  els.inputNotes.setSelectionRange(end, end);
});

els.btnWindowToggle.addEventListener("click", () => {
  const willOpen = els.windowPanel.classList.contains("hidden");
  els.windowPanel.classList.toggle("hidden", !willOpen);
  els.btnWindowToggle.setAttribute("aria-expanded", String(willOpen));
  if (willOpen) {
    els.inputWindowFolder.value = defaultWindowFolderName();
    els.windowStatus.classList.add("hidden");
    els.inputWindowFolder.focus();
  }
});

els.btnWindowCancel.addEventListener("click", () => {
  els.windowPanel.classList.add("hidden");
  els.btnWindowToggle.setAttribute("aria-expanded", "false");
});

els.btnWindowSave.addEventListener("click", async () => {
  const folderName = els.inputWindowFolder.value.trim() || defaultWindowFolderName();
  const tags = parseTags(els.inputWindowTags.value);
  const tabs = await ext.tabs.query({ currentWindow: true });
  const items = tabs
    .filter((t) => isHttpUrl(t.url))
    .map((t) => ({
      title: t.title || "",
      url: t.url,
      iconUri: sanitizeIconUri(t.favIconUrl || ""),
    }));

  if (items.length === 0) {
    setWindowStatus("No http(s) tabs in this window.");
    return;
  }

  els.btnWindowSave.disabled = true;
  try {
    const resp = await apiFetch("/bookmarks/batch", {
      method: "POST",
      body: JSON.stringify({ folderName, tags, items }),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok) {
      const name = data.folderName || folderName;
      const skipped = data.skippedExisting ? ` (${data.skippedExisting} already saved)` : "";
      setWindowStatus(`Saved ${data.saved} tabs${skipped} in "${name}".`, true);
      notifyBadgeRefresh(activeTabUrl);
      await lookupCurrentTab();
    } else {
      setWindowStatus(data.error || "Could not save window tabs.");
    }
  } catch {
    setWindowStatus("Connection lost. Is Evermark running?");
  } finally {
    els.btnWindowSave.disabled = false;
  }
});

(async () => {
  const isMac = /mac/i.test(navigator.platform || navigator.userAgent || "");
  els.saveKbd.textContent = isMac ? "⌘↵" : "Ctrl↵";
  const stored = await ext.storage.local.get({ token: "", port: DEFAULT_PORT });
  currentConfig = { token: stored.token || "", port: stored.port || DEFAULT_PORT };
  await connectAndLoad();
})();
