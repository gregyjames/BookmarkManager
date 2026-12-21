const DEFAULT_PORT = 47821;

const els = {
  btnSettings: document.getElementById("btn-settings"),
  settingsPanel: document.getElementById("settings-panel"),
  inputToken: document.getElementById("input-token"),
  inputPort: document.getElementById("input-port"),
  btnSaveSettings: document.getElementById("btn-save-settings"),
  statePanel: document.getElementById("state-panel"),
  stateMessage: document.getElementById("state-message"),
  btnRetry: document.getElementById("btn-retry"),
  saveForm: document.getElementById("save-form"),
  tabIcon: document.getElementById("tab-icon"),
  tabMono: document.getElementById("tab-mono"),
  inputTitle: document.getElementById("input-title"),
  inputUrl: document.getElementById("input-url"),
  inputFolder: document.getElementById("input-folder"),
  inputTags: document.getElementById("input-tags"),
  tagSuggestions: document.getElementById("tag-suggestions"),
  formStatus: document.getElementById("form-status"),
  btnSave: document.getElementById("btn-save"),
};

let currentConfig = { token: "", port: DEFAULT_PORT };
let activeIconUri = null;

function showOnly(panel) {
  els.settingsPanel.classList.toggle("hidden", panel !== "settings");
  els.statePanel.classList.toggle("hidden", panel !== "state");
  els.saveForm.classList.toggle("hidden", panel !== "form");
}

function setFormStatus(text, ok = false) {
  els.formStatus.textContent = text;
  els.formStatus.classList.toggle("ok", ok);
  els.formStatus.classList.remove("hidden");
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

function renderTagSuggestions(tags) {
  els.tagSuggestions.innerHTML = "";
  for (const t of tags.slice(0, 12)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tag-chip";
    btn.textContent = `#${t.name}`;
    btn.addEventListener("click", () => {
      const existing = els.inputTags.value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (!existing.some((x) => x.toLowerCase() === t.name.toLowerCase())) {
        existing.push(t.name);
        els.inputTags.value = existing.join(", ");
      }
      els.inputTags.focus();
    });
    els.tagSuggestions.appendChild(btn);
  }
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

async function loadTabInfo() {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab) return;
  els.inputTitle.value = tab.title || "";
  els.inputUrl.value = tab.url || "";
  const rawIcon = tab.favIconUrl || "";
  activeIconUri =
    rawIcon.startsWith("http://") ||
    rawIcon.startsWith("https://") ||
    rawIcon.startsWith("data:image/")
      ? rawIcon
      : null;

  let ch = "•";
  try {
    ch = (new URL(tab.url).hostname.replace(/^www\./, "")[0] || "•").toUpperCase();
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
    els.stateMessage.textContent =
      "Cannot reach Bookmarks Manager. Make sure the desktop app is running.";
    showOnly("state");
    return;
  }

  if (statusResp.status === 401) {
    els.stateMessage.textContent =
      "Invalid extension token. Click 'Extension token' in the desktop app and paste it in Settings (⚙).";
    showOnly("state");
    return;
  }

  const status = await statusResp.json();
  if (status.locked) {
    els.stateMessage.textContent = `Database "${status.name}" is locked. Unlock it in Bookmarks Manager first.`;
    showOnly("state");
    return;
  }

  const metaResp = await apiFetch("/meta");
  const meta = await metaResp.json();
  buildFolderOptions(meta.folders || []);
  renderTagSuggestions(meta.tags || []);
  await loadTabInfo();
  els.formStatus.classList.add("hidden");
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
  await browser.storage.local.set(currentConfig);
  await connectAndLoad();
});

els.btnRetry.addEventListener("click", connectAndLoad);

els.saveForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const tags = els.inputTags.value
    .split(",")
    .map((s) => s.trim().replace(/^#/, ""))
    .filter(Boolean);
  const folderId = els.inputFolder.value ? Number(els.inputFolder.value) : null;

  els.btnSave.disabled = true;
  try {
    const resp = await apiFetch("/bookmarks", {
      method: "POST",
      body: JSON.stringify({
        title: els.inputTitle.value.trim(),
        url: els.inputUrl.value.trim(),
        folderId,
        iconUri: activeIconUri,
        thumbnailUri: null,
        tags,
      }),
    });

    if (resp.status === 201) {
      setFormStatus("Saved!", true);
      setTimeout(() => window.close(), 700);
    } else if (resp.status === 409) {
      setFormStatus("Already saved in Bookmarks.");
    } else {
      const data = await resp.json().catch(() => ({}));
      setFormStatus(data.error || "Could not save bookmark.");
    }
  } catch {
    setFormStatus("Connection lost. Is Bookmarks Manager running?");
  } finally {
    els.btnSave.disabled = false;
  }
});

(async () => {
  const stored = await browser.storage.local.get({ token: "", port: DEFAULT_PORT });
  currentConfig = { token: stored.token || "", port: stored.port || DEFAULT_PORT };
  await connectAndLoad();
})();
