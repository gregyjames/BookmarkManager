const ext = globalThis.browser ?? globalThis.chrome;
const DEFAULT_PORT = 47821;

async function getConfig() {
  const stored = await ext.storage.local.get({ token: "", port: DEFAULT_PORT });
  return {
    token: stored.token || "",
    port: Number(stored.port) || DEFAULT_PORT,
  };
}

async function bridgeFetch(path) {
  const config = await getConfig();
  if (!config.token) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const resp = await fetch(`http://127.0.0.1:${config.port}${path}`, {
      headers: {
        "X-Bookmarks-Token": config.token,
      },
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function setBadge(tabId, saved) {
  if (typeof tabId !== "number") return;
  try {
    if (saved) {
      await ext.action.setBadgeText({ tabId, text: "✓" });
      await ext.action.setBadgeBackgroundColor({ tabId, color: "#1b7f4b" });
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

async function updateBadgeForTab(tabId, url) {
  if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) {
    await setBadge(tabId, false);
    return;
  }
  const data = await bridgeFetch(`/bookmarks/lookup?url=${encodeURIComponent(url)}`);
  await setBadge(tabId, Boolean(data?.bookmark));
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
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
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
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
