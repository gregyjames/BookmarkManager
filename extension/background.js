import { appendQuoteToNotes, escapeXml, isHttpUrl, sanitizeIconUri } from "./helpers.js";

const ext = globalThis.browser ?? globalThis.chrome;
const DEFAULT_PORT = 47821;

async function getConfig() {
  const stored = await ext.storage.local.get({ token: "", port: DEFAULT_PORT });
  return {
    token: stored.token || "",
    port: Number(stored.port) || DEFAULT_PORT,
  };
}

async function bridgeRequest(path, options = {}) {
  const config = await getConfig();
  if (!config.token) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const resp = await fetch(`http://127.0.0.1:${config.port}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        "X-Bookmarks-Token": config.token,
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });
    const data = await resp.json().catch(() => null);
    return { ok: resp.ok, status: resp.status, data };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function bridgeFetch(path) {
  const res = await bridgeRequest(path);
  return res?.ok ? res.data : null;
}

async function setBadge(tabId, saved) {
  if (typeof tabId !== "number") return;
  try {
    if (saved) {
      await ext.action.setBadgeText({ tabId, text: "✓" });
      await ext.action.setBadgeBackgroundColor({ tabId, color: "#2e5a38" });
      if (ext.action.setBadgeTextColor) {
        await ext.action.setBadgeTextColor({ tabId, color: "#ffffff" });
      }
    } else {
      await ext.action.setBadgeText({ tabId, text: "" });
    }
  } catch {
    // Tab may have closed before badge update finished.
  }
}

async function flashBadge(tabId, text, color, restoreSaved) {
  if (typeof tabId !== "number") return;
  try {
    await ext.action.setBadgeText({ tabId, text });
    await ext.action.setBadgeBackgroundColor({ tabId, color });
    if (ext.action.setBadgeTextColor) {
      await ext.action.setBadgeTextColor({ tabId, color: "#ffffff" });
    }
    setTimeout(() => {
      setBadge(tabId, restoreSaved);
    }, 1500);
  } catch {
    // Tab may have closed before badge update finished.
  }
}

const CONTEXT_MENU_QUOTE_ID = "evermark-quote-selection";

function ensureContextMenus() {
  if (!ext.contextMenus) return;
  ext.contextMenus.removeAll(() => {
    void ext.runtime.lastError;
    ext.contextMenus.create(
      {
        id: CONTEXT_MENU_QUOTE_ID,
        title: "Add quote to Evermark",
        contexts: ["selection"],
        documentUrlPatterns: ["http://*/*", "https://*/*"],
      },
      () => {
        void ext.runtime.lastError;
      },
    );
  });
}

async function getExactSelection(tabId, fallbackText) {
  if (typeof tabId === "number" && ext.scripting?.executeScript) {
    try {
      const results = await ext.scripting.executeScript({
        target: { tabId },
        func: () => globalThis.getSelection?.()?.toString() ?? "",
      });
      const text = results?.[0]?.result;
      if (typeof text === "string" && text.trim().length > 0) {
        return text;
      }
    } catch {
      // Restricted pages or tabs without scripting access fall back to selectionText.
    }
  }
  return fallbackText || "";
}

if (ext.runtime.onInstalled) {
  ext.runtime.onInstalled.addListener(ensureContextMenus);
}
if (ext.runtime.onStartup) {
  ext.runtime.onStartup.addListener(ensureContextMenus);
}

if (ext.contextMenus) {
  ext.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId !== CONTEXT_MENU_QUOTE_ID) return;
    const url = tab?.url || info.pageUrl || "";
    const selection = (await getExactSelection(tab?.id, info.selectionText)).trim();
    if (!selection || !isHttpUrl(url)) return;

    const lookup = await bridgeRequest(`/bookmarks/lookup?url=${encodeURIComponent(url)}`);
    if (!lookup?.ok) {
      await flashBadge(tab?.id, "!", "#b8372e", false);
      return;
    }

    const bm = lookup.data?.bookmark;
    if (bm) {
      const notes = appendQuoteToNotes(bm.notes || "", selection);
      const res = await bridgeRequest(`/bookmarks/${bm.id}`, {
        method: "PUT",
        body: JSON.stringify({
          title: bm.title || tab?.title || "",
          url: bm.url || url,
          folderId: bm.folderId ?? null,
          tags: Array.isArray(bm.tags) ? bm.tags : [],
          notes,
        }),
      });
      if (res?.ok) {
        await flashBadge(tab?.id, "+1", "#2e5a38", true);
      } else {
        await flashBadge(tab?.id, "!", "#b8372e", true);
      }
    } else {
      const notes = appendQuoteToNotes("", selection);
      const res = await bridgeRequest("/bookmarks", {
        method: "POST",
        body: JSON.stringify({
          title: tab?.title || "",
          url,
          folderId: null,
          iconUri: sanitizeIconUri(tab?.favIconUrl || ""),
          thumbnailUri: null,
          tags: [],
          notes,
        }),
      });
      if (res?.ok) {
        await flashBadge(tab?.id, "+1", "#2e5a38", true);
      } else {
        await flashBadge(tab?.id, "!", "#b8372e", false);
      }
    }
  });
}

async function updateBadgeForTab(tabId, url) {
  if (!isHttpUrl(url)) {
    await setBadge(tabId, false);
    return;
  }
  const data = await bridgeFetch(`/bookmarks/lookup?url=${encodeURIComponent(url)}`);
  await setBadge(tabId, Boolean(data?.bookmark));
}

ext.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await ext.tabs.get(tabId);
    await updateBadgeForTab(tabId, tab.url);
  } catch {
    // Ignore closed tabs.
  }
});

ext.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === "complete") {
    await updateBadgeForTab(tabId, changeInfo.url || tab.url);
  }
});

ext.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === ext.windows.WINDOW_ID_NONE) return;
  try {
    const [tab] = await ext.tabs.query({ active: true, windowId });
    if (tab) await updateBadgeForTab(tab.id, tab.url);
  } catch {
    // Ignore window lookup errors.
  }
});

ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "refresh-badge" && typeof message.tabId === "number") {
    (async () => {
      let url = message.url;
      if (!url) {
        try {
          const tab = await ext.tabs.get(message.tabId);
          url = tab.url;
        } catch {
          return;
        }
      }
      await updateBadgeForTab(message.tabId, url);
    })().finally(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

if (ext.omnibox) {
  ext.omnibox.setDefaultSuggestion({
    description: "Search Evermark…",
  });

  ext.omnibox.onInputChanged.addListener(async (text, suggest) => {
    const query = (text || "").trim();
    const data = await bridgeFetch(`/bookmarks?q=${encodeURIComponent(query)}&limit=8`);
    const bookmarks = data?.bookmarks || [];
    const results = bookmarks.map((bm) => {
      const label = bm.title || bm.domain || bm.url;
      return {
        content: bm.url,
        description: `${escapeXml(label)} — ${escapeXml(bm.url)}`,
      };
    });
    suggest(results);
  });

  ext.omnibox.onInputEntered.addListener(async (text, disposition) => {
    const trimmed = (text || "").trim();
    let targetUrl = "";
    if (isHttpUrl(trimmed)) {
      targetUrl = trimmed;
    } else if (trimmed) {
      const data = await bridgeFetch(`/bookmarks?q=${encodeURIComponent(trimmed)}&limit=1`);
      targetUrl = data?.bookmarks?.[0]?.url || "";
    }
    if (!targetUrl) return;
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
      targetUrl = parsed.href;
    } catch {
      return;
    }

    if (disposition === "currentTab") {
      await ext.tabs.update({ url: targetUrl });
    } else if (disposition === "newBackgroundTab") {
      await ext.tabs.create({ url: targetUrl, active: false });
    } else {
      await ext.tabs.create({ url: targetUrl, active: true });
    }
  });
}
