const invoke = window.__TAURI__.core.invoke;

const state = {
  totalCount: 0,
  untaggedCount: 0,
  folders: [],
  expandedFolders: new Set(),
  tags: [],
  bookmarks: [],
  filter: {
    collection: { type: "all" },
    query: "",
    tags: [],
    domain: null,
  },
  selectedIndex: 0,
  inspectorMode: "closed", // "closed" | "edit" | "create"
  iconPopoverOpen: false,
  deleteConfirmTimer: null,
  confirmingDeleteId: null,
  draft: {
    title: "",
    url: "",
    folderId: null,
    iconUri: null,
    tags: [],
  },
  statusTimer: null,
};

const els = {
  countAll: document.getElementById("count-all"),
  countUntagged: document.getElementById("count-untagged"),
  countRecent: document.getElementById("count-recent"),
  folderList: document.getElementById("folder-list"),
  tagList: document.getElementById("tag-list"),
  searchInput: document.getElementById("search-input"),
  btnInspect: document.getElementById("btn-inspect"),
  btnNew: document.getElementById("btn-new"),
  btnImport: document.getElementById("btn-import"),
  lensBar: document.getElementById("lens-bar"),
  lensChips: document.getElementById("lens-chips"),
  btnClearFilters: document.getElementById("btn-clear-filters"),
  listContainer: document.getElementById("list-container"),
  inspector: document.getElementById("inspector"),
  inspectorHeading: document.getElementById("inspector-heading"),
  btnCloseInspector: document.getElementById("btn-close-inspector"),
  iconSwatch: document.getElementById("icon-swatch"),
  iconSwatchImg: document.getElementById("icon-swatch-img"),
  iconSwatchMono: document.getElementById("icon-swatch-mono"),
  iconPopover: document.getElementById("icon-popover"),
  iconUrlInput: document.getElementById("icon-url-input"),
  btnIconApply: document.getElementById("btn-icon-apply"),
  btnIconFetch: document.getElementById("btn-icon-fetch"),
  btnIconFile: document.getElementById("btn-icon-file"),
  btnIconReset: document.getElementById("btn-icon-reset"),
  inspTitle: document.getElementById("insp-title"),
  inspDomain: document.getElementById("insp-domain"),
  inspUrl: document.getElementById("insp-url"),
  inspUrlError: document.getElementById("insp-url-error"),
  inspFolder: document.getElementById("insp-folder"),
  inspTags: document.getElementById("insp-tags"),
  inspTagInput: document.getElementById("insp-tag-input"),
  tagSuggestions: document.getElementById("tag-suggestions"),
  inspTimestamps: document.getElementById("insp-timestamps"),
  inspEditActions: document.getElementById("insp-edit-actions"),
  inspCreateActions: document.getElementById("insp-create-actions"),
  btnDelete: document.getElementById("btn-delete"),
  btnCopy: document.getElementById("btn-copy"),
  btnOpen: document.getElementById("btn-open"),
  btnCancelCreate: document.getElementById("btn-cancel-create"),
  btnSaveCreate: document.getElementById("btn-save-create"),
  statusBar: document.getElementById("status-bar"),
  dropOverlay: document.getElementById("drop-overlay"),
};

function setStatus(message) {
  els.statusBar.textContent = message;
  els.statusBar.classList.remove("hidden");
  clearTimeout(state.statusTimer);
  state.statusTimer = setTimeout(() => {
    els.statusBar.classList.add("hidden");
  }, 4000);
}

function selectedBookmark() {
  return state.bookmarks[state.selectedIndex] ?? null;
}

function clampSelection() {
  if (state.bookmarks.length === 0) {
    state.selectedIndex = -1;
  } else if (state.selectedIndex < 0) {
    state.selectedIndex = 0;
  } else if (state.selectedIndex >= state.bookmarks.length) {
    state.selectedIndex = state.bookmarks.length - 1;
  }
}

function domainFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function monogramChar(domain, title) {
  const ch = (domain || title || "•")[0];
  return ch.toUpperCase();
}

function formatDate(micros) {
  if (!micros) return null;
  return new Date(micros / 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function resetDeleteConfirm() {
  clearTimeout(state.deleteConfirmTimer);
  state.confirmingDeleteId = null;
  els.btnDelete.textContent = "Delete";
  els.btnDelete.classList.remove("confirming");
}

async function loadOverview() {
  const data = await invoke("get_overview");
  state.totalCount = data.totalCount;
  state.untaggedCount = data.untaggedCount;
  state.folders = data.folders;
  state.tags = data.tags;

  if (state.expandedFolders.size === 0) {
    for (const f of state.folders) {
      if (f.parentId == null) state.expandedFolders.add(f.id);
    }
  }
}

async function refreshBookmarks() {
  state.bookmarks = await invoke("query_bookmarks", { filter: state.filter });
  clampSelection();
  renderMain();
}

async function reloadAll() {
  await loadOverview();
  await refreshBookmarks();
  renderSidebar();
}

function flattenFolders() {
  const byParent = new Map();
  for (const f of state.folders) {
    const key = f.parentId ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(f);
  }
  const out = [];
  function walk(parentId, depth, pathParts) {
    const kids = byParent.get(parentId);
    if (!kids) return;
    for (const f of kids) {
      const hasChildren = byParent.has(f.id);
      const expanded = state.expandedFolders.has(f.id);
      const parts = [...pathParts, f.name];
      out.push({ ...f, depth, hasChildren, expanded, fullPath: parts.join(" / ") });
      if (hasChildren && expanded) walk(f.id, depth + 1, parts);
    }
  }
  walk(null, 0, []);
  return out;
}

function allFolderPaths() {
  const byParent = new Map();
  for (const f of state.folders) {
    const key = f.parentId ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(f);
  }
  const out = [];
  function walk(parentId, pathParts) {
    const kids = byParent.get(parentId);
    if (!kids) return;
    for (const f of kids) {
      const parts = [...pathParts, f.name];
      out.push({ id: f.id, path: parts.join(" / ") });
      walk(f.id, parts);
    }
  }
  walk(null, []);
  return out;
}

function renderSidebar() {
  els.countAll.textContent = String(state.totalCount);
  els.countUntagged.textContent = String(state.untaggedCount);
  els.countRecent.textContent = String(Math.min(state.totalCount, 100));

  document.querySelectorAll("[data-collection]").forEach((btn) => {
    btn.classList.toggle("active", state.filter.collection.type === btn.dataset.collection);
  });

  els.folderList.innerHTML = "";
  for (const f of flattenFolders()) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "nav-row";
    if (state.filter.collection.type === "folder" && state.filter.collection.value === f.id) {
      btn.classList.add("active");
    }
    btn.style.paddingLeft = `${8 + f.depth * 12}px`;

    const left = document.createElement("span");
    left.className = "nav-left";

    const chev = document.createElement("span");
    chev.className = "chev-btn";
    chev.textContent = f.hasChildren ? (f.expanded ? "▾" : "▸") : "";
    if (f.hasChildren) {
      chev.addEventListener("click", (e) => {
        e.stopPropagation();
        if (state.expandedFolders.has(f.id)) {
          state.expandedFolders.delete(f.id);
        } else {
          state.expandedFolders.add(f.id);
        }
        renderSidebar();
      });
    }

    const label = document.createElement("span");
    label.className = "nav-label";
    label.textContent = f.name;

    const count = document.createElement("span");
    count.className = "nav-count";
    count.textContent = String(f.bookmarkCount);

    left.append(chev, label);
    btn.append(left, count);
    btn.addEventListener("click", () => {
      state.filter.collection = { type: "folder", value: f.id };
      renderSidebar();
      refreshBookmarks();
    });
    els.folderList.appendChild(btn);
  }

  els.tagList.innerHTML = "";
  for (const t of state.tags.slice(0, 40)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "nav-row tag-row";
    if (state.filter.tags.some((x) => x.toLowerCase() === t.name.toLowerCase())) {
      btn.classList.add("active");
    }

    const label = document.createElement("span");
    label.className = "nav-label";
    label.textContent = `#${t.name}`;

    const count = document.createElement("span");
    count.className = "nav-count";
    count.textContent = String(t.bookmarkCount);

    btn.append(label, count);
    btn.addEventListener("click", () => toggleTagFilter(t.name));
    els.tagList.appendChild(btn);
  }
}

function renderLensBar() {
  const chips = [];
  if (state.filter.collection.type === "folder") {
    const f = state.folders.find((x) => x.id === state.filter.collection.value);
    if (f) {
      chips.push({
        label: `folder:${f.name} ×`,
        onClick: () => {
          state.filter.collection = { type: "all" };
          renderSidebar();
          refreshBookmarks();
        },
      });
    }
  }
  if (state.filter.domain) {
    chips.push({
      label: `site:${state.filter.domain} ×`,
      onClick: () => {
        state.filter.domain = null;
        refreshBookmarks();
      },
    });
  }
  for (const tag of state.filter.tags) {
    chips.push({
      label: `#${tag} ×`,
      onClick: () => toggleTagFilter(tag),
    });
  }

  if (chips.length === 0) {
    els.lensBar.classList.add("hidden");
    return;
  }

  els.lensBar.classList.remove("hidden");
  els.lensChips.innerHTML = "";
  for (const c of chips) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lens-chip";
    btn.textContent = c.label;
    btn.addEventListener("click", c.onClick);
    els.lensChips.appendChild(btn);
  }
}

function buildRowIcon(bm) {
  if (bm.iconUri) {
    const img = document.createElement("img");
    img.className = "bm-favicon";
    img.src = bm.iconUri;
    img.alt = "";
    img.loading = "lazy";
    img.addEventListener("error", () => {
      const mono = document.createElement("span");
      mono.className = "bm-monogram";
      mono.textContent = monogramChar(bm.domain, bm.title);
      img.replaceWith(mono);
    });
    return img;
  }
  const mono = document.createElement("span");
  mono.className = "bm-monogram";
  mono.textContent = monogramChar(bm.domain, bm.title);
  return mono;
}

function renderMain() {
  renderLensBar();
  els.btnInspect.setAttribute("aria-pressed", String(state.inspectorMode === "edit"));

  els.listContainer.innerHTML = "";
  if (state.bookmarks.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const msg = document.createElement("div");
    const action = document.createElement("button");
    action.type = "button";

    if (state.totalCount === 0) {
      msg.textContent = "No bookmarks yet. Import a Firefox JSON export or drop a .json file here.";
      action.className = "btn btn-primary";
      action.textContent = "Import Firefox JSON…";
      action.addEventListener("click", importViaDialog);
    } else {
      msg.textContent = "No bookmarks match the current filters.";
      action.className = "btn btn-ghost";
      action.textContent = "Clear filters";
      action.addEventListener("click", clearFilters);
    }

    empty.append(msg, action);
    els.listContainer.appendChild(empty);
    renderInspector();
    return;
  }

  state.bookmarks.forEach((bm, ix) => {
    const row = document.createElement("div");
    row.className = "bm-row";
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(ix === state.selectedIndex));
    if (ix === state.selectedIndex) row.classList.add("selected");

    const main = document.createElement("div");
    main.className = "bm-main";
    const title = document.createElement("span");
    title.className = "bm-title";
    title.textContent = bm.title.trim() || bm.url;
    main.append(buildRowIcon(bm), title);

    const meta = document.createElement("div");
    meta.className = "bm-meta";

    if (bm.domain) {
      const domBtn = document.createElement("button");
      domBtn.type = "button";
      domBtn.className = "chip-btn";
      domBtn.textContent = bm.domain;
      domBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.filter.domain =
          state.filter.domain?.toLowerCase() === bm.domain.toLowerCase() ? null : bm.domain;
        refreshBookmarks();
      });
      meta.appendChild(domBtn);
    }

    for (const tag of bm.tags.slice(0, 3)) {
      const tBtn = document.createElement("button");
      tBtn.type = "button";
      tBtn.className = "chip-btn tag-chip";
      tBtn.textContent = `#${tag}`;
      tBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleTagFilter(tag);
      });
      meta.appendChild(tBtn);
    }

    row.append(main, meta);
    row.addEventListener("click", () => {
      if (state.selectedIndex !== ix) resetDeleteConfirm();
      state.selectedIndex = ix;
      state.iconPopoverOpen = false;
      renderMain();
    });
    row.addEventListener("dblclick", () => openUrl(bm.url));
    els.listContainer.appendChild(row);
  });

  renderInspector();
}

function populateFolderSelect(selectedId) {
  els.inspFolder.innerHTML = "";
  const unfiled = document.createElement("option");
  unfiled.value = "";
  unfiled.textContent = "Unfiled";
  els.inspFolder.appendChild(unfiled);

  for (const f of allFolderPaths()) {
    const opt = document.createElement("option");
    opt.value = String(f.id);
    opt.textContent = f.path;
    els.inspFolder.appendChild(opt);
  }
  els.inspFolder.value = selectedId == null ? "" : String(selectedId);
}

function renderSwatch(iconUri, domain, title) {
  if (iconUri) {
    els.iconSwatchImg.src = iconUri;
    els.iconSwatchImg.classList.remove("hidden");
    els.iconSwatchMono.classList.add("hidden");
    els.iconSwatchImg.onerror = () => {
      els.iconSwatchImg.classList.add("hidden");
      els.iconSwatchMono.textContent = monogramChar(domain, title);
      els.iconSwatchMono.classList.remove("hidden");
    };
  } else {
    els.iconSwatchImg.classList.add("hidden");
    els.iconSwatchMono.textContent = monogramChar(domain, title);
    els.iconSwatchMono.classList.remove("hidden");
  }
}

function renderTagSuggestions() {
  const query = els.inspTagInput.value.trim().replace(/^#/, "").toLowerCase();
  const currentTags =
    state.inspectorMode === "create"
      ? state.draft.tags
      : selectedBookmark()?.tags ?? [];
  const matches = state.tags
    .map((t) => t.name)
    .filter(
      (name) =>
        !currentTags.some((c) => c.toLowerCase() === name.toLowerCase()) &&
        (!query || name.toLowerCase().includes(query))
    )
    .slice(0, 6);

  if (matches.length === 0 || (!query && document.activeElement !== els.inspTagInput)) {
    els.tagSuggestions.classList.add("hidden");
    return;
  }

  els.tagSuggestions.innerHTML = "";
  for (const name of matches) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tag-suggestion";
    btn.textContent = `#${name}`;
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      addTagFromInspector(name);
    });
    els.tagSuggestions.appendChild(btn);
  }
  els.tagSuggestions.classList.remove("hidden");
}

function renderInspector() {
  els.iconPopover.classList.toggle("hidden", !state.iconPopoverOpen);
  els.iconSwatch.setAttribute("aria-expanded", String(state.iconPopoverOpen));
  els.inspUrlError.classList.add("hidden");

  if (state.inspectorMode === "closed") {
    els.inspector.classList.add("hidden");
    return;
  }

  if (state.inspectorMode === "create") {
    els.inspector.classList.remove("hidden");
    els.inspectorHeading.textContent = "NEW BOOKMARK";
    els.inspEditActions.classList.add("hidden");
    els.inspCreateActions.classList.remove("hidden");
    els.inspTimestamps.textContent = "";

    els.inspTitle.value = state.draft.title;
    els.inspUrl.value = state.draft.url;
    els.inspDomain.textContent = domainFromUrl(state.draft.url) || "Paste a URL below";
    populateFolderSelect(state.draft.folderId);
    renderSwatch(state.draft.iconUri, domainFromUrl(state.draft.url), state.draft.title);
    els.iconUrlInput.value = state.draft.iconUri ?? "";

    els.inspTags.innerHTML = "";
    for (const tag of state.draft.tags) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "peek-tag";
      chip.textContent = `#${tag} ×`;
      chip.addEventListener("click", () => {
        state.draft.tags = state.draft.tags.filter((t) => t !== tag);
        renderInspector();
      });
      els.inspTags.appendChild(chip);
    }
    renderTagSuggestions();
    return;
  }

  const bm = selectedBookmark();
  if (!bm) {
    els.inspector.classList.add("hidden");
    return;
  }

  els.inspector.classList.remove("hidden");
  els.inspectorHeading.textContent = "INSPECTOR";
  els.inspEditActions.classList.remove("hidden");
  els.inspCreateActions.classList.add("hidden");

  els.inspTitle.value = bm.title;
  els.inspUrl.value = bm.url;
  els.inspDomain.textContent = bm.domain || "—";
  populateFolderSelect(bm.folderId);
  renderSwatch(bm.iconUri, bm.domain, bm.title);
  els.iconUrlInput.value = bm.iconUri ?? "";

  els.inspTags.innerHTML = "";
  for (const tag of bm.tags) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "peek-tag";
    chip.textContent = `#${tag} ×`;
    chip.addEventListener("click", async () => {
      await invoke("remove_tag", { bookmarkId: bm.id, tag });
      await reloadAll();
    });
    els.inspTags.appendChild(chip);
  }

  const parts = [];
  const added = formatDate(bm.dateAdded);
  const edited = formatDate(bm.lastModified);
  if (added) parts.push(`Added ${added}`);
  if (edited && edited !== added) parts.push(`Edited ${edited}`);
  els.inspTimestamps.textContent = parts.join("  ·  ");
  renderTagSuggestions();
}

async function saveEditPatch(overrides = {}, statusPrefix = "Saved") {
  if (state.inspectorMode !== "edit") return;
  const bm = selectedBookmark();
  if (!bm) return;

  const input = {
    title: overrides.title !== undefined ? overrides.title : els.inspTitle.value.trim(),
    url: overrides.url !== undefined ? overrides.url : els.inspUrl.value.trim(),
    folderId:
      overrides.folderId !== undefined
        ? overrides.folderId
        : els.inspFolder.value
          ? Number(els.inspFolder.value)
          : null,
    iconUri: overrides.iconUri !== undefined ? overrides.iconUri : bm.iconUri,
  };

  try {
    const propagated = await invoke("update_bookmark", { bookmarkId: bm.id, input });
    els.inspUrlError.classList.add("hidden");
    const host = domainFromUrl(input.url) || "same host";
    setStatus(
      propagated > 0
        ? `${statusPrefix} (also updated ${propagated} on ${host})`
        : statusPrefix
    );
    await reloadAll();
  } catch (err) {
    els.inspUrlError.textContent = String(err);
    els.inspUrlError.classList.remove("hidden");
  }
}

async function addTagFromInspector(rawTag) {
  const tag = rawTag.trim().replace(/^#/, "");
  if (!tag) return;

  if (state.inspectorMode === "create") {
    if (!state.draft.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
      state.draft.tags.push(tag);
    }
    els.inspTagInput.value = "";
    renderInspector();
    return;
  }

  const bm = selectedBookmark();
  if (!bm) return;
  await invoke("add_tag", { bookmarkId: bm.id, tag });
  els.inspTagInput.value = "";
  setStatus(`Added tag "${tag}"`);
  await reloadAll();
}

function openCreateMode() {
  resetDeleteConfirm();
  state.inspectorMode = "create";
  state.iconPopoverOpen = false;
  state.draft = {
    title: "",
    url: "",
    folderId: state.filter.collection.type === "folder" ? state.filter.collection.value : null,
    iconUri: null,
    tags: [],
  };
  renderMain();
  els.inspUrl.focus();
}

async function saveCreate() {
  const url = els.inspUrl.value.trim();
  const title = els.inspTitle.value.trim();
  const folderId = els.inspFolder.value ? Number(els.inspFolder.value) : null;
  try {
    const newId = await invoke("create_bookmark", {
      input: {
        title,
        url,
        folderId,
        iconUri: state.draft.iconUri,
        tags: state.draft.tags,
      },
    });
    state.inspectorMode = "edit";
    state.iconPopoverOpen = false;
    setStatus("Bookmark created");
    await reloadAll();
    const idx = state.bookmarks.findIndex((b) => b.id === newId);
    if (idx >= 0) state.selectedIndex = idx;
    renderMain();
  } catch (err) {
    els.inspUrlError.textContent = String(err);
    els.inspUrlError.classList.remove("hidden");
  }
}

function toggleTagFilter(tag) {
  const idx = state.filter.tags.findIndex((t) => t.toLowerCase() === tag.toLowerCase());
  if (idx >= 0) {
    state.filter.tags.splice(idx, 1);
  } else {
    state.filter.tags.push(tag);
  }
  renderSidebar();
  refreshBookmarks();
}

function clearFilters() {
  state.filter = { collection: { type: "all" }, query: "", tags: [], domain: null };
  els.searchInput.value = "";
  renderSidebar();
  refreshBookmarks();
}

async function openUrl(url) {
  try {
    await invoke("open_url", { url });
  } catch (err) {
    setStatus(`Could not open URL: ${err}`);
  }
}

async function copySelectedUrl() {
  const bm = selectedBookmark();
  if (!bm) return;
  try {
    await navigator.clipboard.writeText(bm.url);
    setStatus(`Copied ${bm.domain || "URL"}`);
  } catch (err) {
    setStatus(`Copy failed: ${err}`);
  }
}

function showImportSummary(stats) {
  setStatus(
    `Imported ${stats.bookmarksInserted} new, ${stats.bookmarksUpdated} updated (${stats.foldersInserted} folders, ${stats.tagsLinked} tags linked)`
  );
}

async function importViaDialog() {
  try {
    const stats = await invoke("pick_and_import_firefox_json");
    if (stats) {
      showImportSummary(stats);
      await reloadAll();
    }
  } catch (err) {
    setStatus(`Import failed: ${err}`);
  }
}

// Wire controls
document.querySelectorAll("[data-collection]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.filter.collection = { type: btn.dataset.collection };
    renderSidebar();
    refreshBookmarks();
  });
});

els.searchInput.addEventListener("input", () => {
  state.filter.query = els.searchInput.value;
  refreshBookmarks();
});

els.btnInspect.addEventListener("click", () => {
  state.inspectorMode = state.inspectorMode === "edit" ? "closed" : "edit";
  state.iconPopoverOpen = false;
  resetDeleteConfirm();
  renderMain();
});

els.btnCloseInspector.addEventListener("click", () => {
  state.inspectorMode = "closed";
  state.iconPopoverOpen = false;
  resetDeleteConfirm();
  renderMain();
});

els.btnNew.addEventListener("click", openCreateMode);
els.btnImport.addEventListener("click", importViaDialog);
els.btnClearFilters.addEventListener("click", clearFilters);

els.iconSwatch.addEventListener("click", () => {
  state.iconPopoverOpen = !state.iconPopoverOpen;
  renderInspector();
  if (state.iconPopoverOpen) els.iconUrlInput.focus();
});

els.btnIconApply.addEventListener("click", async () => {
  const uri = els.iconUrlInput.value.trim() || null;
  state.iconPopoverOpen = false;
  if (state.inspectorMode === "create") {
    state.draft.iconUri = uri;
    renderInspector();
  } else {
    await saveEditPatch({ iconUri: uri });
  }
});

els.btnIconFetch.addEventListener("click", async () => {
  const url = els.inspUrl.value.trim();
  if (!url) {
    setStatus("Enter a URL first");
    return;
  }
  els.btnIconFetch.disabled = true;
  els.btnIconFetch.textContent = "Fetching…";
  try {
    const dataUri = await invoke("fetch_icon_for_url", { url });
    state.iconPopoverOpen = false;
    if (state.inspectorMode === "create") {
      state.draft.iconUri = dataUri;
      renderInspector();
      setStatus("Fetched icon");
    } else {
      await saveEditPatch({ iconUri: dataUri }, "Fetched icon");
    }
  } catch (err) {
    setStatus(`Icon fetch failed: ${err}`);
  } finally {
    els.btnIconFetch.disabled = false;
    els.btnIconFetch.textContent = "Fetch icon";
  }
});

els.btnIconFile.addEventListener("click", async () => {
  try {
    const dataUri = await invoke("pick_icon_file");
    if (!dataUri) return;
    state.iconPopoverOpen = false;
    if (state.inspectorMode === "create") {
      state.draft.iconUri = dataUri;
      renderInspector();
    } else {
      await saveEditPatch({ iconUri: dataUri });
    }
  } catch (err) {
    setStatus(`Icon error: ${err}`);
  }
});

els.btnIconReset.addEventListener("click", async () => {
  state.iconPopoverOpen = false;
  if (state.inspectorMode === "create") {
    state.draft.iconUri = null;
    renderInspector();
  } else {
    await saveEditPatch({ iconUri: null });
  }
});

els.inspTitle.addEventListener("input", () => {
  if (state.inspectorMode === "create") state.draft.title = els.inspTitle.value;
});
els.inspTitle.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    els.inspTitle.blur();
  }
});
els.inspTitle.addEventListener("blur", () => {
  if (state.inspectorMode !== "edit") return;
  const bm = selectedBookmark();
  if (bm && els.inspTitle.value.trim() !== bm.title) {
    saveEditPatch();
  }
});

els.inspUrl.addEventListener("input", () => {
  if (state.inspectorMode === "create") {
    state.draft.url = els.inspUrl.value;
    els.inspDomain.textContent = domainFromUrl(state.draft.url) || "Paste a URL below";
  }
});
els.inspUrl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    if (state.inspectorMode === "create") {
      saveCreate();
    } else {
      els.inspUrl.blur();
    }
  }
});
els.inspUrl.addEventListener("blur", () => {
  if (state.inspectorMode !== "edit") return;
  const bm = selectedBookmark();
  if (bm && els.inspUrl.value.trim() !== bm.url) {
    saveEditPatch();
  }
});

els.inspFolder.addEventListener("change", () => {
  const val = els.inspFolder.value ? Number(els.inspFolder.value) : null;
  if (state.inspectorMode === "create") {
    state.draft.folderId = val;
  } else {
    saveEditPatch({ folderId: val });
  }
});

els.inspTagInput.addEventListener("input", renderTagSuggestions);
els.inspTagInput.addEventListener("focus", renderTagSuggestions);
els.inspTagInput.addEventListener("blur", () => {
  setTimeout(() => els.tagSuggestions.classList.add("hidden"), 120);
});
els.inspTagInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === ",") {
    e.preventDefault();
    addTagFromInspector(els.inspTagInput.value);
  }
});

els.btnCopy.addEventListener("click", copySelectedUrl);
els.btnOpen.addEventListener("click", () => {
  const bm = selectedBookmark();
  if (bm) openUrl(bm.url);
});

els.btnDelete.addEventListener("click", async () => {
  const bm = selectedBookmark();
  if (!bm) return;
  if (state.confirmingDeleteId !== bm.id) {
    state.confirmingDeleteId = bm.id;
    els.btnDelete.textContent = "Confirm delete";
    els.btnDelete.classList.add("confirming");
    clearTimeout(state.deleteConfirmTimer);
    state.deleteConfirmTimer = setTimeout(resetDeleteConfirm, 3000);
    return;
  }
  resetDeleteConfirm();
  await invoke("delete_bookmark", { bookmarkId: bm.id });
  setStatus("Deleted bookmark");
  await reloadAll();
});

els.btnCancelCreate.addEventListener("click", () => {
  state.inspectorMode = "closed";
  state.iconPopoverOpen = false;
  renderMain();
});
els.btnSaveCreate.addEventListener("click", saveCreate);

// Keyboard shortcuts
document.addEventListener("keydown", (e) => {
  const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    els.searchInput.focus();
    els.searchInput.select();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "i") {
    e.preventDefault();
    importViaDialog();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
    e.preventDefault();
    openCreateMode();
    return;
  }
  if (e.key === "Escape") {
    if (state.iconPopoverOpen) {
      state.iconPopoverOpen = false;
      renderInspector();
    } else if (inInput) {
      document.activeElement.blur();
    } else if (state.inspectorMode === "create") {
      state.inspectorMode = "closed";
      renderMain();
    } else {
      clearFilters();
    }
    return;
  }
  if (inInput) return;

  if (e.key === "ArrowDown" || e.key === "j") {
    e.preventDefault();
    if (state.bookmarks.length > 0) {
      resetDeleteConfirm();
      state.selectedIndex = Math.min(state.selectedIndex + 1, state.bookmarks.length - 1);
      renderMain();
      els.listContainer.children[state.selectedIndex]?.scrollIntoView({ block: "nearest" });
    }
  } else if (e.key === "ArrowUp" || e.key === "k") {
    e.preventDefault();
    if (state.bookmarks.length > 0) {
      resetDeleteConfirm();
      state.selectedIndex = Math.max(state.selectedIndex - 1, 0);
      renderMain();
      els.listContainer.children[state.selectedIndex]?.scrollIntoView({ block: "nearest" });
    }
  } else if (e.key === "Enter") {
    const bm = selectedBookmark();
    if (bm) openUrl(bm.url);
  } else if (e.key === " " || e.key.toLowerCase() === "e") {
    e.preventDefault();
    state.inspectorMode = state.inspectorMode === "edit" ? "closed" : "edit";
    state.iconPopoverOpen = false;
    resetDeleteConfirm();
    renderMain();
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
    copySelectedUrl();
  }
});

// Drag-and-drop Firefox JSON import
let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dragDepth++;
  els.dropOverlay.classList.remove("hidden");
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) els.dropOverlay.classList.add("hidden");
});
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dropOverlay.classList.add("hidden");
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  try {
    const json = await file.text();
    const stats = await invoke("import_firefox_json_content", { json });
    showImportSummary(stats);
    await reloadAll();
  } catch (err) {
    setStatus(`Import failed: ${err}`);
  }
});

reloadAll().catch((err) => setStatus(`Load error: ${err}`));
