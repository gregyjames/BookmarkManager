const invoke = window.__TAURI__.core.invoke;

const state = {
  totalCount: 0,
  unfiledCount: 0,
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
  coverPopoverOpen: false,
  deleteConfirmTimer: null,
  confirmingDeleteId: null,
  creatingFolder: false,
  renamingFolderId: null,
  deletingFolderId: null,
  movingFolderId: null,
  draggingFolderId: null,
  draggingBookmarkId: null,
  draft: {
    title: "",
    url: "",
    folderId: null,
    iconUri: null,
    thumbnailUri: null,
    tags: [],
  },
  statusTimer: null,
};

const els = {
  countAll: document.getElementById("count-all"),
  countUnfiled: document.getElementById("count-unfiled"),
  countUntagged: document.getElementById("count-untagged"),
  countRecent: document.getElementById("count-recent"),
  btnNewFolder: document.getElementById("btn-new-folder"),
  foldersHeader: document.querySelector(".section-header-row"),
  folderList: document.getElementById("folder-list"),
  tagList: document.getElementById("tag-list"),
  searchInput: document.getElementById("search-input"),
  btnInspect: document.getElementById("btn-inspect"),
  btnNew: document.getElementById("btn-new"),
  btnImport: document.getElementById("btn-import"),
  stageTitle: document.getElementById("stage-title"),
  stageBreadcrumb: document.getElementById("stage-breadcrumb"),
  stageCountPill: document.getElementById("stage-count-pill"),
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
  coverFrame: document.getElementById("cover-frame"),
  inspCoverImg: document.getElementById("insp-cover-img"),
  btnCoverFetch: document.getElementById("btn-cover-fetch"),
  btnCoverUrl: document.getElementById("btn-cover-url"),
  coverUrlPopover: document.getElementById("cover-url-popover"),
  coverUrlInput: document.getElementById("cover-url-input"),
  btnCoverApply: document.getElementById("btn-cover-apply"),
  btnCoverRemove: document.getElementById("btn-cover-remove"),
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
  dbSwitcher: document.getElementById("db-switcher"),
  dbMenu: document.getElementById("db-menu"),
  btnDbTrigger: document.getElementById("btn-db-trigger"),
  dbLockBadge: document.getElementById("db-lock-badge"),
  dbName: document.getElementById("db-name"),
  dbSub: document.getElementById("db-sub"),
  btnDbOpen: document.getElementById("btn-db-open"),
  btnDbNew: document.getElementById("btn-db-new"),
  btnDbEncrypt: document.getElementById("btn-db-encrypt"),
  btnDbLock: document.getElementById("btn-db-lock"),
  btnDbChangePass: document.getElementById("btn-db-change-pass"),
  btnDbAutolock: document.getElementById("btn-db-autolock"),
  dbAutolockVal: document.getElementById("db-autolock-val"),
  btnDbDecrypt: document.getElementById("btn-db-decrypt"),
  btnDbCompact: document.getElementById("btn-db-compact"),
  btnDbExportHtml: document.getElementById("btn-db-export-html"),
  sylvaBackdrop: document.getElementById("sylva-backdrop"),
  authOverlay: document.getElementById("auth-overlay"),
  authForm: document.getElementById("auth-form"),
  authTitle: document.getElementById("auth-title"),
  authDesc: document.getElementById("auth-desc"),
  authCurrentPassWrap: document.getElementById("auth-current-pass-wrap"),
  authCurrentPass: document.getElementById("auth-current-pass"),
  authPassLabel: document.getElementById("auth-pass-label"),
  authPass: document.getElementById("auth-pass"),
  authPassConfirmWrap: document.getElementById("auth-pass-confirm-wrap"),
  authPassConfirm: document.getElementById("auth-pass-confirm"),
  authError: document.getElementById("auth-error"),
  btnAuthOpenOther: document.getElementById("btn-auth-open-other"),
  btnAuthCancel: document.getElementById("btn-auth-cancel"),
  btnAuthSubmit: document.getElementById("btn-auth-submit"),
  welcomeOverlay: document.getElementById("welcome-overlay"),
  welcomeError: document.getElementById("welcome-error"),
  btnWelcomeOpen: document.getElementById("btn-welcome-open"),
  btnWelcomeNew: document.getElementById("btn-welcome-new"),
  welcomeRecents: document.getElementById("welcome-recents"),
  welcomeRecentsEmpty: document.getElementById("welcome-recents-empty"),
  btnClearRecents: document.getElementById("btn-clear-recents"),
  recentDbList: document.getElementById("recent-db-list"),
  btnExtToken: document.getElementById("btn-ext-token"),
  btnTheme: document.getElementById("btn-theme"),
  btnThemeLabel: document.getElementById("btn-theme-label"),
  statusBar: document.getElementById("status-bar"),
  dropOverlay: document.getElementById("drop-overlay"),
};

function svgIcon(id, cls = "ico") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", cls);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#${id}`);
  svg.appendChild(use);
  return svg;
}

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
  state.unfiledCount = data.unfiledCount ?? 0;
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

function subtreeIds(rootId) {
  const byParent = new Map();
  for (const f of state.folders) {
    const key = f.parentId ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(f.id);
  }
  const ids = new Set();
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop();
    if (!ids.has(id)) {
      ids.add(id);
      const kids = byParent.get(id);
      if (kids) stack.push(...kids);
    }
  }
  return ids;
}

function renderSidebar() {
  els.countAll.textContent = String(state.totalCount);
  if (els.countUnfiled) els.countUnfiled.textContent = String(state.unfiledCount);
  els.countUntagged.textContent = String(state.untaggedCount);
  els.countRecent.textContent = String(Math.min(state.totalCount, 100));

  document.querySelectorAll("[data-collection]").forEach((btn) => {
    btn.classList.toggle("active", state.filter.collection.type === btn.dataset.collection);
  });

  els.folderList.innerHTML = "";

  if (state.creatingFolder) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "folder-inline-input";
    input.placeholder = "Folder name…";
    input.addEventListener("keydown", async (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const name = input.value.trim();
        if (!name) {
          state.creatingFolder = false;
          renderSidebar();
          return;
        }
        try {
          await invoke("create_folder", { parentId: null, name });
          state.creatingFolder = false;
          setStatus(`Created folder "${name}"`);
          await reloadAll();
        } catch (err) {
          setStatus(`Create folder failed: ${err}`);
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        state.creatingFolder = false;
        renderSidebar();
      }
    });
    input.addEventListener("blur", () => {
      if (state.creatingFolder) {
        state.creatingFolder = false;
        renderSidebar();
      }
    });
    els.folderList.appendChild(input);
    setTimeout(() => input.focus(), 0);
  }

  for (const f of flattenFolders()) {
    const wrap = document.createElement("div");
    wrap.className = "folder-row-wrap";

    if (state.renamingFolderId === f.id) {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "folder-inline-input";
      input.value = f.name;
      input.style.marginLeft = `${f.depth * 12}px`;
      let committed = false;
      const cancel = () => {
        if (committed) return;
        committed = true;
        state.renamingFolderId = null;
        renderSidebar();
      };
      input.addEventListener("keydown", async (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const name = input.value.trim();
          if (!name || name === f.name) {
            cancel();
            return;
          }
          committed = true;
          try {
            await invoke("rename_folder", { folderId: f.id, name });
            state.renamingFolderId = null;
            setStatus(`Renamed folder to "${name}"`);
            await reloadAll();
          } catch (err) {
            state.renamingFolderId = null;
            setStatus(`Rename failed: ${err}`);
            renderSidebar();
          }
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        }
      });
      input.addEventListener("blur", cancel);
      wrap.appendChild(input);
      els.folderList.appendChild(wrap);
      setTimeout(() => {
        input.focus();
        input.select();
      }, 0);
      continue;
    }

    const row = document.createElement("div");
    row.className = "nav-row";
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    row.draggable = true;
    if (state.filter.collection.type === "folder" && state.filter.collection.value === f.id) {
      row.classList.add("active");
    }
    row.style.paddingLeft = `${8 + f.depth * 12}px`;

    row.addEventListener("dragstart", (e) => {
      state.draggingFolderId = f.id;
      state.draggingBookmarkId = null;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-bookmarks-folder", String(f.id));
    });
    row.addEventListener("dragend", () => {
      state.draggingFolderId = null;
      document.querySelectorAll(".drop-target").forEach((el) => el.classList.remove("drop-target"));
    });
    row.addEventListener("dragover", (e) => {
      if (state.draggingBookmarkId != null) {
        e.preventDefault();
        row.classList.add("drop-target");
      } else if (state.draggingFolderId != null && state.draggingFolderId !== f.id) {
        if (!subtreeIds(state.draggingFolderId).has(f.id)) {
          e.preventDefault();
          row.classList.add("drop-target");
        }
      }
    });
    row.addEventListener("dragleave", () => {
      row.classList.remove("drop-target");
    });
    row.addEventListener("drop", async (e) => {
      e.preventDefault();
      row.classList.remove("drop-target");
      const draggedBm = state.draggingBookmarkId;
      const draggedFolder = state.draggingFolderId;
      state.draggingBookmarkId = null;
      state.draggingFolderId = null;

      if (draggedBm != null) {
        try {
          await invoke("move_bookmark_to_folder", { bookmarkId: draggedBm, folderId: f.id });
          setStatus(`Moved bookmark to "${f.name}"`);
          await reloadAll();
        } catch (err) {
          setStatus(`Move failed: ${err}`);
        }
      } else if (draggedFolder != null && draggedFolder !== f.id) {
        try {
          await invoke("move_folder", { folderId: draggedFolder, newParentId: f.id });
          state.expandedFolders.add(f.id);
          setStatus(`Moved folder into "${f.name}"`);
          await reloadAll();
        } catch (err) {
          setStatus(`Move failed: ${err}`);
        }
      }
    });

    const left = document.createElement("span");
    left.className = "nav-left";

    const chev = document.createElement("span");
    chev.className = "chev-btn";
    if (f.hasChildren) {
      chev.appendChild(svgIcon(f.expanded ? "ic-chev-down" : "ic-chev-right", "ico ico-sm"));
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

    const folderIco = svgIcon("ic-folder", "ico ico-sm");
    const label = document.createElement("span");
    label.className = "nav-label";
    label.textContent = f.name;

    const actions = document.createElement("span");
    actions.className = "folder-actions";

    const moveBtn = document.createElement("button");
    moveBtn.type = "button";
    moveBtn.className = "folder-act-btn";
    moveBtn.title = "Move folder";
    moveBtn.setAttribute("aria-label", `Move ${f.name}`);
    moveBtn.appendChild(svgIcon("ic-move", "ico ico-sm"));
    moveBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.renamingFolderId = null;
      state.deletingFolderId = null;
      state.movingFolderId = state.movingFolderId === f.id ? null : f.id;
      renderSidebar();
    });

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "folder-act-btn";
    renameBtn.title = "Rename folder";
    renameBtn.setAttribute("aria-label", `Rename ${f.name}`);
    renameBtn.appendChild(svgIcon("ic-edit", "ico ico-sm"));
    renameBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.deletingFolderId = null;
      state.movingFolderId = null;
      state.renamingFolderId = f.id;
      renderSidebar();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "folder-act-btn danger";
    delBtn.title = "Delete folder";
    delBtn.setAttribute("aria-label", `Delete ${f.name}`);
    delBtn.appendChild(svgIcon("ic-x", "ico ico-sm"));
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.renamingFolderId = null;
      state.movingFolderId = null;
      state.deletingFolderId = state.deletingFolderId === f.id ? null : f.id;
      renderSidebar();
    });

    actions.append(moveBtn, renameBtn, delBtn);

    const count = document.createElement("span");
    count.className = "nav-count";
    count.textContent = String(f.bookmarkCount);

    left.append(chev, folderIco, label);
    row.append(left, actions, count);
    row.addEventListener("click", () => {
      state.filter.collection = { type: "folder", value: f.id };
      renderSidebar();
      refreshBookmarks();
    });
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        state.filter.collection = { type: "folder", value: f.id };
        renderSidebar();
        refreshBookmarks();
      }
    });
    wrap.appendChild(row);

    if (state.movingFolderId === f.id) {
      const moveBar = document.createElement("div");
      moveBar.className = "folder-move-bar";

      const select = document.createElement("select");
      select.className = "field-input";
      const topOpt = document.createElement("option");
      topOpt.value = "";
      topOpt.textContent = "Top level";
      select.appendChild(topOpt);

      const blocked = subtreeIds(f.id);
      for (const dest of allFolderPaths()) {
        if (blocked.has(dest.id)) continue;
        const opt = document.createElement("option");
        opt.value = String(dest.id);
        opt.textContent = dest.path;
        select.appendChild(opt);
      }
      select.value = f.parentId == null ? "" : String(f.parentId);

      const actRow = document.createElement("div");
      actRow.className = "folder-move-actions";

      const confirmMove = document.createElement("button");
      confirmMove.type = "button";
      confirmMove.className = "folder-del-btn";
      confirmMove.textContent = "Move";
      confirmMove.addEventListener("click", async () => {
        const newParentId = select.value ? Number(select.value) : null;
        try {
          await invoke("move_folder", { folderId: f.id, newParentId });
          state.movingFolderId = null;
          if (newParentId != null) state.expandedFolders.add(newParentId);
          setStatus(`Moved folder "${f.name}"`);
          await reloadAll();
        } catch (err) {
          setStatus(`Move failed: ${err}`);
        }
      });

      const cancelMove = document.createElement("button");
      cancelMove.type = "button";
      cancelMove.className = "btn-link";
      cancelMove.textContent = "Cancel";
      cancelMove.addEventListener("click", () => {
        state.movingFolderId = null;
        renderSidebar();
      });

      actRow.append(confirmMove, cancelMove);
      moveBar.append(select, actRow);
      wrap.appendChild(moveBar);
    }

    if (state.deletingFolderId === f.id) {
      const confirmBar = document.createElement("div");
      confirmBar.className = "folder-delete-confirm";

      const keepBtn = document.createElement("button");
      keepBtn.type = "button";
      keepBtn.className = "folder-del-btn";
      keepBtn.textContent = "Keep links";
      keepBtn.addEventListener("click", async () => {
        try {
          await invoke("delete_folder", { folderId: f.id, deleteBookmarks: false });
          state.deletingFolderId = null;
          if (state.filter.collection.type === "folder" && state.filter.collection.value === f.id) {
            state.filter.collection = { type: "all" };
          }
          setStatus(`Deleted folder "${f.name}" (kept links)`);
          await reloadAll();
        } catch (err) {
          setStatus(`Delete failed: ${err}`);
        }
      });

      const purgeBtn = document.createElement("button");
      purgeBtn.type = "button";
      purgeBtn.className = "folder-del-btn danger";
      purgeBtn.textContent = "Delete all";
      purgeBtn.addEventListener("click", async () => {
        try {
          const removed = await invoke("delete_folder", {
            folderId: f.id,
            deleteBookmarks: true,
          });
          state.deletingFolderId = null;
          if (state.filter.collection.type === "folder") {
            state.filter.collection = { type: "all" };
          }
          setStatus(`Deleted "${f.name}" and ${removed} bookmark(s)`);
          await reloadAll();
        } catch (err) {
          setStatus(`Delete failed: ${err}`);
        }
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-link";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", () => {
        state.deletingFolderId = null;
        renderSidebar();
      });

      confirmBar.append(keepBtn, purgeBtn, cancelBtn);
      wrap.appendChild(confirmBar);
    }

    els.folderList.appendChild(wrap);
  }

  els.tagList.innerHTML = "";
  for (const t of state.tags.slice(0, 40)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sidebar-tag-pill";
    if (state.filter.tags.some((x) => x.toLowerCase() === t.name.toLowerCase())) {
      btn.classList.add("active");
    }

    const label = document.createElement("span");
    label.className = "nav-label";
    label.textContent = t.name;

    const count = document.createElement("span");
    count.className = "sidebar-tag-count";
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

function renderStageHeader() {
  if (!els.stageTitle) return;
  let title = "All Bookmarks";
  let breadcrumb = "";
  const col = state.filter.collection;
  if (col.type === "unfiled") {
    title = "Unfiled";
  } else if (col.type === "untagged") {
    title = "Untagged";
  } else if (col.type === "recent") {
    title = "Recent";
  } else if (col.type === "folder") {
    const folder = state.folders.find((f) => f.id === col.value);
    if (folder) {
      title = folder.name;
      const parts = [];
      let cursor = folder.parentId;
      let guard = 0;
      while (cursor != null && guard < 16) {
        guard += 1;
        const parent = state.folders.find((f) => f.id === cursor);
        if (!parent) break;
        parts.unshift(parent.name);
        cursor = parent.parentId;
      }
      if (parts.length > 0) breadcrumb = parts.join(" / ");
    }
  }
  els.stageTitle.textContent = title;
  if (els.stageBreadcrumb) {
    els.stageBreadcrumb.textContent = breadcrumb;
    els.stageBreadcrumb.classList.toggle("hidden", !breadcrumb);
  }
  if (els.stageCountPill) {
    const n = state.bookmarks.length;
    els.stageCountPill.textContent = `${n} ${n === 1 ? "link" : "links"}`;
  }
}

function renderMain() {
  renderStageHeader();
  renderLensBar();
  els.btnInspect.setAttribute("aria-pressed", String(state.inspectorMode === "edit"));

  els.listContainer.innerHTML = "";
  if (state.bookmarks.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const emblem = document.createElement("div");
    emblem.className = "empty-emblem";
    emblem.appendChild(svgIcon(state.totalCount === 0 ? "ic-bookmark" : "ic-search", "ico ico-lg"));
    const title = document.createElement("h3");
    title.className = "empty-title";
    const msg = document.createElement("p");
    msg.className = "empty-subtitle";
    const action = document.createElement("button");
    action.type = "button";

    if (state.totalCount === 0) {
      title.textContent = "Your archive is empty";
      msg.textContent = "Import a Firefox JSON or Netscape HTML export, or drop a file anywhere on this window.";
      action.className = "btn btn-primary";
      action.textContent = "Import Bookmarks…";
      action.addEventListener("click", importViaDialog);
    } else {
      title.textContent = "No matching bookmarks";
      msg.textContent = "Try adjusting your search query or clearing the active filters.";
      action.className = "btn btn-ghost";
      action.textContent = "Clear filters";
      action.addEventListener("click", clearFilters);
    }

    empty.append(emblem, title, msg, action);
    els.listContainer.appendChild(empty);
    renderInspector();
    return;
  }

  state.bookmarks.forEach((bm, ix) => {
    const row = document.createElement("div");
    row.className = "bm-row";
    if (ix < 18) {
      row.classList.add("animate-in");
      row.style.setProperty("--stagger-i", String(ix));
    }
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(ix === state.selectedIndex));
    row.draggable = true;
    row.addEventListener("dragstart", (e) => {
      state.draggingBookmarkId = bm.id;
      state.draggingFolderId = null;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-bookmarks-item", String(bm.id));
    });
    row.addEventListener("dragend", () => {
      state.draggingBookmarkId = null;
      document.querySelectorAll(".drop-target").forEach((el) => el.classList.remove("drop-target"));
    });
    if (ix === state.selectedIndex) row.classList.add("selected");

    const main = document.createElement("div");
    main.className = "bm-main";
    const textWrap = document.createElement("div");
    textWrap.className = "bm-row-text";
    const title = document.createElement("span");
    title.className = "bm-title";
    title.textContent = bm.title.trim() || bm.url;
    const subline = document.createElement("span");
    subline.className = "bm-subline";
    const subParts = [];
    if (bm.domain) subParts.push(bm.domain);
    if (bm.folderPath) subParts.push(bm.folderPath);
    const added = formatDate(bm.dateAdded);
    if (added) subParts.push(added);
    subline.textContent = subParts.join(" · ");
    textWrap.append(title, subline);
    main.append(buildRowIcon(bm), textWrap);

    const meta = document.createElement("div");
    meta.className = "bm-meta";

    for (const tag of bm.tags.slice(0, 3)) {
      const tBtn = document.createElement("button");
      tBtn.type = "button";
      tBtn.className = "chip-btn tag-chip";
      tBtn.textContent = tag;
      tBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleTagFilter(tag);
      });
      meta.appendChild(tBtn);
    }

    const quick = document.createElement("div");
    quick.className = "bm-quick-actions";
    const copyQ = document.createElement("button");
    copyQ.type = "button";
    copyQ.className = "quick-act-btn";
    copyQ.title = "Copy URL";
    copyQ.appendChild(svgIcon("ic-copy", "ico ico-sm"));
    copyQ.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(bm.url);
        setStatus(`Copied ${bm.domain || "URL"}`);
      } catch (err) {
        setStatus(`Copy failed: ${err}`);
      }
    });
    const openQ = document.createElement("button");
    openQ.type = "button";
    openQ.className = "quick-act-btn";
    openQ.title = "Open link";
    openQ.appendChild(svgIcon("ic-external", "ico ico-sm"));
    openQ.addEventListener("click", (e) => {
      e.stopPropagation();
      openUrl(bm.url);
    });
    quick.append(copyQ, openQ);
    meta.appendChild(quick);

    row.append(main, meta);
    row.addEventListener("click", () => {
      if (state.selectedIndex === ix && state.inspectorMode === "edit") {
        state.inspectorMode = "closed";
      } else {
        if (state.selectedIndex !== ix) resetDeleteConfirm();
        state.selectedIndex = ix;
        state.inspectorMode = "edit";
      }
      state.iconPopoverOpen = false;
      state.coverPopoverOpen = false;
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
    btn.textContent = name;
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      addTagFromInspector(name);
    });
    els.tagSuggestions.appendChild(btn);
  }
  els.tagSuggestions.classList.remove("hidden");
}

function renderCover(thumbnailUri) {
  if (thumbnailUri) {
    els.inspCoverImg.src = thumbnailUri;
    els.coverFrame.classList.remove("hidden");
    els.btnCoverRemove.classList.remove("hidden");
    els.btnCoverFetch.textContent = "Refresh cover";
    els.inspCoverImg.onerror = () => {
      els.coverFrame.classList.add("hidden");
    };
  } else {
    els.inspCoverImg.removeAttribute("src");
    els.coverFrame.classList.add("hidden");
    els.btnCoverRemove.classList.add("hidden");
    els.btnCoverFetch.textContent = "Fetch cover";
  }
}

function renderInspector() {
  els.iconPopover.classList.toggle("hidden", !state.iconPopoverOpen);
  els.iconSwatch.setAttribute("aria-expanded", String(state.iconPopoverOpen));
  els.coverUrlPopover.classList.toggle("hidden", !state.coverPopoverOpen);
  els.inspUrlError.classList.add("hidden");

  if (state.inspectorMode === "closed") {
    els.inspector.classList.remove("open");
    return;
  }

  if (state.inspectorMode === "create") {
    els.inspector.classList.add("open");
    els.inspectorHeading.textContent = "NEW BOOKMARK";
    els.inspEditActions.classList.add("hidden");
    els.inspCreateActions.classList.remove("hidden");
    els.inspTimestamps.textContent = "";

    els.inspTitle.value = state.draft.title;
    els.inspUrl.value = state.draft.url;
    els.inspDomain.textContent = domainFromUrl(state.draft.url) || "Paste a URL below";
    populateFolderSelect(state.draft.folderId);
    renderSwatch(state.draft.iconUri, domainFromUrl(state.draft.url), state.draft.title);
    renderCover(state.draft.thumbnailUri);
    els.iconUrlInput.value = state.draft.iconUri ?? "";
    if (document.activeElement !== els.coverUrlInput) {
      els.coverUrlInput.value = state.draft.thumbnailUri ?? "";
    }

    els.inspTags.innerHTML = "";
    for (const tag of state.draft.tags) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "peek-tag";
      const label = document.createElement("span");
      label.textContent = tag;
      chip.append(label, svgIcon("ic-x", "ico tag-x"));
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
    els.inspector.classList.remove("open");
    return;
  }

  els.inspector.classList.add("open");
  els.inspectorHeading.textContent = "INSPECTOR";
  els.inspEditActions.classList.remove("hidden");
  els.inspCreateActions.classList.add("hidden");

  els.inspTitle.value = bm.title;
  els.inspUrl.value = bm.url;
  els.inspDomain.textContent = bm.domain || "—";
  populateFolderSelect(bm.folderId);
  renderSwatch(bm.iconUri, bm.domain, bm.title);
  renderCover(bm.thumbnailUri);
  els.iconUrlInput.value = bm.iconUri ?? "";
  if (document.activeElement !== els.coverUrlInput) {
    els.coverUrlInput.value = bm.thumbnailUri ?? "";
  }

  els.inspTags.innerHTML = "";
  for (const tag of bm.tags) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "peek-tag";
    const label = document.createElement("span");
    label.textContent = tag;
    chip.append(label, svgIcon("ic-x", "ico tag-x"));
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
    thumbnailUri:
      overrides.thumbnailUri !== undefined ? overrides.thumbnailUri : bm.thumbnailUri,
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
  state.coverPopoverOpen = false;
  state.draft = {
    title: "",
    url: "",
    folderId: state.filter.collection.type === "folder" ? state.filter.collection.value : null,
    iconUri: null,
    thumbnailUri: null,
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
    const hadThumbnail = Boolean(state.draft.thumbnailUri);
    const savedIconUri = state.draft.iconUri;
    const savedTitle = title;
    const savedUrl = url;
    const savedFolderId = folderId;
    const newId = await invoke("create_bookmark", {
      input: {
        title,
        url,
        folderId,
        iconUri: savedIconUri,
        thumbnailUri: state.draft.thumbnailUri,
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

    if (!hadThumbnail) {
      invoke("fetch_cover_for_url", { url: savedUrl })
        .then(async (coverUri) => {
          if (!coverUri) return;
          await invoke("update_bookmark", {
            bookmarkId: newId,
            input: {
              title: savedTitle,
              url: savedUrl,
              folderId: savedFolderId,
              iconUri: savedIconUri,
              thumbnailUri: coverUri,
            },
          });
          await reloadAll();
        })
        .catch(() => {});
    }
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
    const stats = await invoke("pick_and_import_bookmarks");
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

const unfiledBtn = document.querySelector('[data-collection="unfiled"]');
if (unfiledBtn) {
  unfiledBtn.addEventListener("dragover", (e) => {
    if (state.draggingBookmarkId != null) {
      e.preventDefault();
      unfiledBtn.classList.add("drop-target");
    }
  });
  unfiledBtn.addEventListener("dragleave", () => {
    unfiledBtn.classList.remove("drop-target");
  });
  unfiledBtn.addEventListener("drop", async (e) => {
    e.preventDefault();
    unfiledBtn.classList.remove("drop-target");
    const draggedBm = state.draggingBookmarkId;
    state.draggingBookmarkId = null;
    if (draggedBm != null) {
      try {
        await invoke("move_bookmark_to_folder", { bookmarkId: draggedBm, folderId: null });
        setStatus("Moved bookmark to Unfiled");
        await reloadAll();
      } catch (err) {
        setStatus(`Move failed: ${err}`);
      }
    }
  });
}

els.searchInput.addEventListener("input", () => {
  state.filter.query = els.searchInput.value;
  refreshBookmarks();
});

els.btnInspect.addEventListener("click", () => {
  state.inspectorMode = state.inspectorMode === "edit" ? "closed" : "edit";
  state.iconPopoverOpen = false;
  state.coverPopoverOpen = false;
  resetDeleteConfirm();
  renderMain();
});

els.btnCloseInspector.addEventListener("click", () => {
  state.inspectorMode = "closed";
  state.iconPopoverOpen = false;
  state.coverPopoverOpen = false;
  resetDeleteConfirm();
  renderMain();
});

els.btnNewFolder.addEventListener("click", () => {
  state.renamingFolderId = null;
  state.deletingFolderId = null;
  state.movingFolderId = null;
  state.creatingFolder = true;
  renderSidebar();
});

if (els.foldersHeader) {
  els.foldersHeader.addEventListener("dragover", (e) => {
    if (state.draggingFolderId != null) {
      e.preventDefault();
      els.foldersHeader.classList.add("drop-target");
    }
  });
  els.foldersHeader.addEventListener("dragleave", () => {
    els.foldersHeader.classList.remove("drop-target");
  });
  els.foldersHeader.addEventListener("drop", async (e) => {
    e.preventDefault();
    els.foldersHeader.classList.remove("drop-target");
    const draggedFolder = state.draggingFolderId;
    state.draggingFolderId = null;
    if (draggedFolder != null) {
      try {
        await invoke("move_folder", { folderId: draggedFolder, newParentId: null });
        setStatus("Moved folder to top level");
        await reloadAll();
      } catch (err) {
        setStatus(`Move failed: ${err}`);
      }
    }
  });
}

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

els.btnCoverFetch.addEventListener("click", async () => {
  const url = els.inspUrl.value.trim();
  if (!url) {
    setStatus("Enter a URL first");
    return;
  }
  els.btnCoverFetch.disabled = true;
  els.btnCoverFetch.textContent = "Fetching…";
  try {
    const coverUri = await invoke("fetch_cover_for_url", { url });
    if (state.inspectorMode === "create") {
      state.draft.thumbnailUri = coverUri;
      renderInspector();
      setStatus("Fetched cover");
    } else {
      await saveEditPatch({ thumbnailUri: coverUri }, "Fetched cover");
    }
  } catch (err) {
    setStatus(`Cover fetch failed: ${err}`);
  } finally {
    els.btnCoverFetch.disabled = false;
    renderInspector();
  }
});

async function applyCoverUrl() {
  const raw = els.coverUrlInput.value.trim();
  if (
    raw &&
    !raw.startsWith("http://") &&
    !raw.startsWith("https://") &&
    !raw.startsWith("data:image/")
  ) {
    setStatus("Enter a valid image URL starting with https://, http://, or data:image/");
    return;
  }
  const uri = raw || null;
  state.coverPopoverOpen = false;
  if (state.inspectorMode === "create") {
    state.draft.thumbnailUri = uri;
    renderInspector();
    setStatus(uri ? "Set cover URL" : "Removed cover");
  } else {
    await saveEditPatch({ thumbnailUri: uri }, uri ? "Saved cover URL" : "Removed cover");
  }
}

els.btnCoverUrl.addEventListener("click", () => {
  state.coverPopoverOpen = !state.coverPopoverOpen;
  renderInspector();
  if (state.coverPopoverOpen) {
    els.coverUrlInput.focus();
    els.coverUrlInput.select();
  }
});

els.btnCoverApply.addEventListener("click", applyCoverUrl);
els.coverUrlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    applyCoverUrl();
  }
});

els.btnCoverRemove.addEventListener("click", async () => {
  if (state.inspectorMode === "create") {
    state.draft.thumbnailUri = null;
    renderInspector();
  } else {
    await saveEditPatch({ thumbnailUri: null }, "Removed cover");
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
    if (state.iconPopoverOpen || state.coverPopoverOpen) {
      state.iconPopoverOpen = false;
      state.coverPopoverOpen = false;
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

// Drag-and-drop Firefox JSON import (external files only)
let dragDepth = 0;
function isFileDrag(e) {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}
window.addEventListener("dragenter", (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dragDepth++;
  els.dropOverlay.classList.remove("hidden");
});
window.addEventListener("dragover", (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
});
window.addEventListener("dragleave", (e) => {
  if (!isFileDrag(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) els.dropOverlay.classList.add("hidden");
});
window.addEventListener("drop", async (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dragDepth = 0;
  els.dropOverlay.classList.add("hidden");
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  try {
    const content = await file.text();
    const stats = await invoke("import_bookmarks_content", {
      content,
      filename: file.name,
    });
    showImportSummary(stats);
    await reloadAll();
  } catch (err) {
    setStatus(`Import failed: ${err}`);
  }
});

const THEME_MODES = ["system", "dark", "light"];
const THEME_LABELS = {
  system: "System",
  dark: "Dark",
  light: "Light",
};

function applyTheme(mode) {
  const safe = THEME_MODES.includes(mode) ? mode : "system";
  if (safe === "system") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = safe;
  }
  localStorage.setItem("bookmarks.theme", safe);
  if (els.btnThemeLabel) {
    els.btnThemeLabel.textContent = THEME_LABELS[safe];
  } else if (els.btnTheme) {
    els.btnTheme.textContent = THEME_LABELS[safe];
  }
}

applyTheme(localStorage.getItem("bookmarks.theme") || "system");
if (els.btnTheme) {
  els.btnTheme.addEventListener("click", () => {
    const current = localStorage.getItem("bookmarks.theme") || "system";
    const next = THEME_MODES[(THEME_MODES.indexOf(current) + 1) % THEME_MODES.length];
    applyTheme(next);
  });
}

let dbInfo = null;
let authMode = null; // null | "unlock" | "encrypt" | "decrypt"

function setDbMenuOpen(open) {
  if (!els.dbMenu || !els.btnDbTrigger) return;
  els.dbMenu.classList.toggle("hidden", !open);
  els.btnDbTrigger.setAttribute("aria-expanded", String(open));
}

if (els.btnDbTrigger) {
  els.btnDbTrigger.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = !els.dbMenu.classList.contains("hidden");
    setDbMenuOpen(!isOpen);
  });
}

document.addEventListener("click", (e) => {
  if (els.dbSwitcher && !els.dbSwitcher.contains(e.target)) {
    setDbMenuOpen(false);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && els.dbMenu && !els.dbMenu.classList.contains("hidden")) {
    setDbMenuOpen(false);
  }
});

function renderDbInfo(info) {
  dbInfo = info;
  if (!info || !els.dbName) return;
  els.dbName.textContent = info.name;
  els.dbName.title = info.path || "";
  els.dbLockBadge.innerHTML = "";
  if (info.opened && info.encrypted) {
    els.dbLockBadge.appendChild(svgIcon(info.locked ? "ic-lock" : "ic-unlock", "ico ico-sm"));
  } else {
    els.dbLockBadge.appendChild(svgIcon("ic-bookmark", "ico ico-sm"));
  }
  if (els.dbSub) {
    if (!info.opened) {
      els.dbSub.textContent = "No library open";
    } else if (info.encrypted && info.locked) {
      els.dbSub.textContent = "Encrypted · Locked";
    } else if (info.encrypted) {
      els.dbSub.textContent = "Encrypted";
    } else {
      els.dbSub.textContent = "Local SQLite";
    }
  }
  els.btnDbEncrypt.classList.toggle("hidden", !info.opened || info.encrypted);
  els.btnDbLock.classList.toggle("hidden", !info.opened || !info.encrypted || info.locked);
  if (els.btnDbChangePass) {
    els.btnDbChangePass.classList.toggle("hidden", !info.opened || !info.encrypted || info.locked);
  }
  if (els.btnDbAutolock) {
    els.btnDbAutolock.classList.toggle("hidden", !info.opened || !info.encrypted || info.locked);
  }
  els.btnDbDecrypt.classList.toggle("hidden", !info.opened || !info.encrypted);
  renderAutoLockLabel();
}

function clearUiForLock() {
  state.totalCount = 0;
  state.unfiledCount = 0;
  state.untaggedCount = 0;
  state.folders = [];
  state.tags = [];
  state.bookmarks = [];
  state.inspectorMode = "closed";
  state.selectedIndex = -1;
  renderSidebar();
  renderMain();
}

function openAuthDialog(mode) {
  authMode = mode;
  if (els.authCurrentPass) els.authCurrentPass.value = "";
  if (els.authCurrentPassWrap) els.authCurrentPassWrap.classList.add("hidden");
  if (els.authPassLabel) els.authPassLabel.textContent = "PASSPHRASE";
  els.authPass.value = "";
  els.authPassConfirm.value = "";
  els.authError.classList.add("hidden");
  els.authError.textContent = "";

  if (mode === "unlock") {
    els.authTitle.textContent = "Unlock database";
    els.authDesc.textContent = `Enter passphrase for ${dbInfo?.name ?? "this database"}.`;
    els.authPassConfirmWrap.classList.add("hidden");
    els.btnAuthOpenOther.classList.remove("hidden");
    els.btnAuthCancel.classList.add("hidden");
    els.btnAuthSubmit.textContent = "Unlock";
  } else if (mode === "encrypt") {
    els.authTitle.textContent = "Encrypt database";
    els.authDesc.textContent = "Set a passphrase to encrypt this database with Argon2id + XChaCha20-Poly1305.";
    els.authPassConfirmWrap.classList.remove("hidden");
    els.btnAuthOpenOther.classList.add("hidden");
    els.btnAuthCancel.classList.remove("hidden");
    els.btnAuthSubmit.textContent = "Encrypt";
  } else if (mode === "change") {
    els.authTitle.textContent = "Change passphrase";
    els.authDesc.textContent = "Enter your current passphrase and choose a new one.";
    if (els.authCurrentPassWrap) els.authCurrentPassWrap.classList.remove("hidden");
    if (els.authPassLabel) els.authPassLabel.textContent = "NEW PASSPHRASE";
    els.authPassConfirmWrap.classList.remove("hidden");
    els.btnAuthOpenOther.classList.add("hidden");
    els.btnAuthCancel.classList.remove("hidden");
    els.btnAuthSubmit.textContent = "Change passphrase";
  } else if (mode === "decrypt") {
    els.authTitle.textContent = "Decrypt database";
    els.authDesc.textContent = "Enter your passphrase to write this database back as plain SQLite.";
    els.authPassConfirmWrap.classList.add("hidden");
    els.btnAuthOpenOther.classList.add("hidden");
    els.btnAuthCancel.classList.remove("hidden");
    els.btnAuthSubmit.textContent = "Decrypt";
  }

  els.authOverlay.classList.remove("hidden");
  syncSylvaBackdrop();
  setTimeout(() => {
    if (mode === "change" && els.authCurrentPass) {
      els.authCurrentPass.focus();
    } else {
      els.authPass.focus();
    }
  }, 0);
}

function closeAuthDialog() {
  authMode = null;
  els.authOverlay.classList.add("hidden");
  syncSylvaBackdrop();
  if (els.authCurrentPass) els.authCurrentPass.value = "";
  els.authPass.value = "";
  els.authPassConfirm.value = "";
}

const RECENT_DBS_KEY = "bookmarks.recentDbs";
const MAX_RECENT_DBS = 6;

function loadRecentDbs() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_DBS_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((r) => r && r.path && r.name) : [];
  } catch {
    return [];
  }
}

function saveRecentDbs(list) {
  localStorage.setItem(RECENT_DBS_KEY, JSON.stringify(list.slice(0, MAX_RECENT_DBS)));
}

function recordRecentDb(info) {
  if (!info || !info.opened || !info.path) return;
  const existing = loadRecentDbs().filter((r) => r.path !== info.path);
  existing.unshift({ name: info.name, path: info.path });
  saveRecentDbs(existing);
}

function removeRecentDb(path) {
  saveRecentDbs(loadRecentDbs().filter((r) => r.path !== path));
  renderRecentDbs();
}

let currentSylvaMood = null;

function postToSylvaScene(msg) {
  const frame = els.sylvaBackdrop && els.sylvaBackdrop.querySelector("iframe");
  if (frame && frame.contentWindow) {
    frame.contentWindow.postMessage(msg, "*");
  }
}

function syncSylvaBackdrop() {
  const host = els.sylvaBackdrop;
  if (!host) return;
  const welcomeOpen = !els.welcomeOverlay.classList.contains("hidden");
  const authOpen = !els.authOverlay.classList.contains("hidden");
  if ((!welcomeOpen && !authOpen) || document.hidden) {
    host.classList.add("hidden");
    host.innerHTML = "";
    host.dataset.state = "idle";
    currentSylvaMood = null;
    return;
  }
  const desiredMood = authOpen ? "auth" : "welcome";
  host.classList.remove("hidden");
  if (!host.querySelector("iframe")) {
    host.dataset.state = "loading";
    currentSylvaMood = desiredMood;
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.src = `shaders/sylva-living-world/living-green.html?mood=${encodeURIComponent(desiredMood)}`;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.loading = "eager";
    frame.addEventListener("load", () => {
      host.dataset.state = "ready";
      frame.classList.add("is-ready");
      if (currentSylvaMood) {
        postToSylvaScene({ type: "sylva:mood", mood: currentSylvaMood });
      }
    });
    host.appendChild(frame);
  } else if (desiredMood !== currentSylvaMood) {
    currentSylvaMood = desiredMood;
    postToSylvaScene({ type: "sylva:mood", mood: desiredMood });
    if (desiredMood === "auth") postToSylvaScene({ type: "sylva:pulse" });
  }
}

let lastButterflyCue = 0;
let lastPulseCue = 0;

function cueWelcomeButterfly() {
  const now = performance.now();
  if (now - lastButterflyCue < 2500) return;
  lastButterflyCue = now;
  postToSylvaScene({ type: "sylva:butterfly" });
}

function cueWelcomePulse() {
  const now = performance.now();
  if (now - lastPulseCue < 1800) return;
  lastPulseCue = now;
  postToSylvaScene({ type: "sylva:pulse" });
}

document.addEventListener("visibilitychange", syncSylvaBackdrop);

function renderRecentDbs() {
  const recents = loadRecentDbs();
  if (!els.recentDbList) return;
  els.recentDbList.innerHTML = "";
  if (recents.length === 0) {
    if (els.welcomeRecentsEmpty) els.welcomeRecentsEmpty.classList.remove("hidden");
    if (els.btnClearRecents) els.btnClearRecents.classList.add("hidden");
    return;
  }
  if (els.welcomeRecentsEmpty) els.welcomeRecentsEmpty.classList.add("hidden");
  if (els.btnClearRecents) els.btnClearRecents.classList.remove("hidden");
  for (const item of recents) {
    const row = document.createElement("div");
    row.className = "welcome-recent-row";
    row.setAttribute("role", "button");
    row.tabIndex = 0;

    const meta = document.createElement("div");
    meta.className = "welcome-recent-meta";
    const name = document.createElement("span");
    name.className = "welcome-recent-name title-4";
    name.textContent = item.name;
    const pathEl = document.createElement("span");
    pathEl.className = "welcome-recent-path caption-5";
    pathEl.textContent = item.path;
    pathEl.title = item.path;
    meta.append(name, pathEl);

    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "welcome-recent-remove";
    rmBtn.title = "Remove from recents";
    rmBtn.setAttribute("aria-label", `Remove ${item.name} from recents`);
    rmBtn.appendChild(svgIcon("ic-x", "ico ico-xs"));
    rmBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeRecentDb(item.path);
    });

    const openItem = async () => {
      els.welcomeError.classList.add("hidden");
      try {
        const info = await invoke("open_database_path", { path: item.path });
        els.welcomeOverlay.classList.add("hidden");
        await onDatabaseSwitched(info, "Opened");
        syncSylvaBackdrop();
      } catch (err) {
        els.welcomeError.textContent = String(err);
        els.welcomeError.classList.remove("hidden");
      }
    };
    row.addEventListener("click", openItem);
    row.addEventListener("pointerenter", cueWelcomePulse);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter") openItem();
    });

    row.append(meta, rmBtn);
    els.recentDbList.appendChild(row);
  }
}

async function onDatabaseSwitched(info, verb) {
  recordRecentDb(info);
  state.filter = { collection: { type: "all" }, query: "", tags: [], domain: null };
  els.searchInput.value = "";
  state.expandedFolders.clear();
  state.inspectorMode = "closed";
  state.iconPopoverOpen = false;
  state.coverPopoverOpen = false;
  state.selectedIndex = 0;
  resetDeleteConfirm();
  renderDbInfo(info);
  if (info.locked) {
    clearUiForLock();
    openAuthDialog("unlock");
    return;
  }
  closeAuthDialog();
  await reloadAll();
  setStatus(`${verb} ${info.name}`);
}

if (els.btnDbOpen) {
  els.btnDbOpen.addEventListener("click", async () => {
    setDbMenuOpen(false);
    try {
      const info = await invoke("pick_and_open_database");
      if (info) await onDatabaseSwitched(info, "Opened");
    } catch (err) {
      setStatus(`Could not open database: ${err}`);
    }
  });
}

if (els.btnDbNew) {
  els.btnDbNew.addEventListener("click", async () => {
    setDbMenuOpen(false);
    try {
      const info = await invoke("pick_and_create_database");
      if (info) await onDatabaseSwitched(info, "Created");
    } catch (err) {
      setStatus(`Could not create database: ${err}`);
    }
  });
}

if (els.btnDbEncrypt) {
  els.btnDbEncrypt.addEventListener("click", () => {
    setDbMenuOpen(false);
    openAuthDialog("encrypt");
  });
}

if (els.btnDbDecrypt) {
  els.btnDbDecrypt.addEventListener("click", () => {
    setDbMenuOpen(false);
    openAuthDialog("decrypt");
  });
}

const AUTO_LOCK_KEY = "bookmarks.autoLockMinutes";
const AUTO_LOCK_OPTIONS = [15, 30, 60, 0, 5];
let autoLockMinutes = (() => {
  const stored = localStorage.getItem(AUTO_LOCK_KEY);
  const parsed = stored == null ? 15 : Number(stored);
  return AUTO_LOCK_OPTIONS.includes(parsed) ? parsed : 15;
})();
let lastActivityAt = Date.now();
let lastTickAt = Date.now();
let isLocking = false;

function renderAutoLockLabel() {
  if (!els.dbAutolockVal) return;
  els.dbAutolockVal.textContent = autoLockMinutes > 0 ? `${autoLockMinutes}m` : "Off";
}

async function lockVault(reason) {
  if (!dbInfo?.encrypted || dbInfo?.locked || isLocking) return;
  isLocking = true;
  try {
    const info = await invoke("lock_database");
    renderDbInfo(info);
    clearUiForLock();
    openAuthDialog("unlock");
    if (reason) {
      els.authDesc.textContent = reason;
    }
  } catch (err) {
    setStatus(`Lock failed: ${err}`);
  } finally {
    isLocking = false;
  }
}

if (els.btnDbLock) {
  els.btnDbLock.addEventListener("click", async () => {
    setDbMenuOpen(false);
    await lockVault();
  });
}

if (els.btnDbChangePass) {
  els.btnDbChangePass.addEventListener("click", () => {
    setDbMenuOpen(false);
    openAuthDialog("change");
  });
}

if (els.btnDbAutolock) {
  els.btnDbAutolock.addEventListener("click", () => {
    const idx = AUTO_LOCK_OPTIONS.indexOf(autoLockMinutes);
    autoLockMinutes = AUTO_LOCK_OPTIONS[(idx + 1) % AUTO_LOCK_OPTIONS.length];
    localStorage.setItem(AUTO_LOCK_KEY, String(autoLockMinutes));
    renderAutoLockLabel();
    lastActivityAt = Date.now();
    setStatus(
      autoLockMinutes > 0
        ? `Auto-lock set to ${autoLockMinutes} min`
        : "Auto-lock disabled"
    );
  });
}

let activityThrottled = 0;
function markActivity() {
  const now = Date.now();
  if (now - activityThrottled < 1000) return;
  activityThrottled = now;
  lastActivityAt = now;
}
for (const evt of ["mousemove", "mousedown", "keydown", "wheel", "touchstart", "focus"]) {
  window.addEventListener(evt, markActivity, { passive: true });
}

setInterval(() => {
  const now = Date.now();
  const jumped = now - lastTickAt > 30_000;
  lastTickAt = now;
  if (!dbInfo?.encrypted || dbInfo?.locked || autoLockMinutes <= 0) return;
  if (jumped) {
    lockVault("Locked after system sleep.");
  } else if (now - lastActivityAt >= autoLockMinutes * 60_000) {
    lockVault("Locked due to inactivity.");
  }
}, 10_000);

if (els.btnDbCompact) {
  els.btnDbCompact.addEventListener("click", async () => {
    setDbMenuOpen(false);
    try {
      await invoke("compact_database");
      setStatus("Compacted database");
    } catch (err) {
      setStatus(`Compact failed: ${err}`);
    }
  });
}

if (els.btnDbExportHtml) {
  els.btnDbExportHtml.addEventListener("click", async () => {
    setDbMenuOpen(false);
    try {
      const stats = await invoke("pick_and_export_netscape_html");
      if (stats) {
        setStatus(
          `Exported ${stats.bookmarksExported} bookmarks in ${stats.foldersExported} folders`
        );
      }
    } catch (err) {
      setStatus(`Export failed: ${err}`);
    }
  });
}

els.btnAuthCancel.addEventListener("click", closeAuthDialog);
els.btnAuthOpenOther.addEventListener("click", async () => {
  try {
    const info = await invoke("pick_and_open_database");
    if (info) await onDatabaseSwitched(info, "Opened");
  } catch (err) {
    els.authError.textContent = String(err);
    els.authError.classList.remove("hidden");
  }
});

els.authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const passphrase = els.authPass.value;
  if (!passphrase) {
    els.authError.textContent = "Enter a passphrase.";
    els.authError.classList.remove("hidden");
    return;
  }
  if ((authMode === "encrypt" || authMode === "change") && passphrase !== els.authPassConfirm.value) {
    els.authError.textContent = "Passphrases do not match.";
    els.authError.classList.remove("hidden");
    return;
  }
  const currentPassphrase = els.authCurrentPass ? els.authCurrentPass.value : "";
  if (authMode === "change" && !currentPassphrase) {
    els.authError.textContent = "Enter your current passphrase.";
    els.authError.classList.remove("hidden");
    return;
  }

  els.btnAuthSubmit.disabled = true;
  els.authError.classList.add("hidden");
  try {
    if (authMode === "unlock") {
      const info = await invoke("unlock_database", { passphrase });
      lastActivityAt = Date.now();
      renderDbInfo(info);
      closeAuthDialog();
      await reloadAll();
      setStatus("Unlocked database");
    } else if (authMode === "encrypt") {
      const info = await invoke("encrypt_database", { passphrase });
      lastActivityAt = Date.now();
      renderDbInfo(info);
      closeAuthDialog();
      setStatus("Database encrypted");
    } else if (authMode === "change") {
      const info = await invoke("change_passphrase", {
        currentPassphrase,
        newPassphrase: passphrase,
      });
      lastActivityAt = Date.now();
      renderDbInfo(info);
      closeAuthDialog();
      setStatus("Passphrase updated");
    } else if (authMode === "decrypt") {
      const info = await invoke("decrypt_database", { passphrase });
      renderDbInfo(info);
      closeAuthDialog();
      await reloadAll();
      setStatus("Database decrypted");
    }
  } catch (err) {
    els.authError.textContent = String(err);
    els.authError.classList.remove("hidden");
  } finally {
    els.btnAuthSubmit.disabled = false;
  }
});

document.addEventListener("keydown", async (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "l") {
    if (dbInfo?.encrypted && !dbInfo?.locked) {
      e.preventDefault();
      await lockVault();
    }
  }
});

if (els.btnExtToken) {
  els.btnExtToken.addEventListener("click", async () => {
    try {
      const info = await invoke("get_bridge_info");
      await navigator.clipboard.writeText(info.token);
      setStatus(`Copied extension token (127.0.0.1:${info.port})`);
    } catch (err) {
      setStatus(`Could not copy token: ${err}`);
    }
  });
}

if (window.__TAURI__.event?.listen) {
  window.__TAURI__.event.listen("bookmarks-changed", () => {
    if (!dbInfo?.locked) reloadAll().catch(() => {});
  });
}

if (els.btnWelcomeOpen) {
  els.btnWelcomeOpen.addEventListener("pointerenter", cueWelcomeButterfly);
  els.btnWelcomeOpen.addEventListener("click", async () => {
    cueWelcomePulse();
    try {
      const info = await invoke("pick_and_open_database");
      if (info) {
        els.welcomeOverlay.classList.add("hidden");
        await onDatabaseSwitched(info, "Opened");
        syncSylvaBackdrop();
      }
    } catch (err) {
      els.welcomeError.textContent = String(err);
      els.welcomeError.classList.remove("hidden");
    }
  });
}

if (els.btnWelcomeNew) {
  els.btnWelcomeNew.addEventListener("pointerenter", cueWelcomeButterfly);
  els.btnWelcomeNew.addEventListener("click", async () => {
    cueWelcomePulse();
    try {
      const info = await invoke("pick_and_create_database");
      if (info) {
        els.welcomeOverlay.classList.add("hidden");
        await onDatabaseSwitched(info, "Created");
        syncSylvaBackdrop();
      }
    } catch (err) {
      els.welcomeError.textContent = String(err);
      els.welcomeError.classList.remove("hidden");
    }
  });
}

if (els.btnClearRecents) {
  els.btnClearRecents.addEventListener("click", () => {
    localStorage.removeItem(RECENT_DBS_KEY);
    renderRecentDbs();
  });
}

async function initApp() {
  const info = await invoke("get_db_info");
  renderDbInfo(info);
  if (!info.opened) {
    clearUiForLock();
    renderRecentDbs();
    els.welcomeOverlay.classList.remove("hidden");
    syncSylvaBackdrop();
  } else if (info.locked) {
    clearUiForLock();
    openAuthDialog("unlock");
  } else {
    await reloadAll();
  }
}

function applyPlatformAdjustments() {
  const isMac = /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || "");
  document.documentElement.dataset.platform = isMac ? "macos" : "other";
  if (!isMac) {
    document.querySelectorAll(".kbd-hint, .db-menu-kbd").forEach((el) => {
      if (el.textContent && el.textContent.includes("⌘")) {
        el.textContent = el.textContent.replaceAll("⌘", "Ctrl+");
      }
    });
    document.querySelectorAll('[title*="⌘"]').forEach((el) => {
      const title = el.getAttribute("title");
      if (title) {
        el.setAttribute("title", title.replaceAll("⌘", "Ctrl+"));
      }
    });
  }
}

applyPlatformAdjustments();
initApp().catch((err) => setStatus(`Load error: ${err}`));
