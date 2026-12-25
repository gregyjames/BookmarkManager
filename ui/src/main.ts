import {
  clearThumbnailCache,
  type InspectorCallbacks,
  initInspectorListeners,
  openCreateMode,
  renderInspector,
} from "./inspector";
import { type ListCallbacks, renderMain, syncSelection, updateRowInList } from "./list";
import { initSidebarListeners, renderSidebar, type SidebarCallbacks } from "./sidebar";
import {
  clampSelection,
  els,
  resetDeleteConfirm,
  selectedBookmark,
  setStatus,
  state,
} from "./state";
import { initSylvaListeners } from "./sylva";
import { listenBookmarksChanged, tauri } from "./tauri";
import { applyPlatformAdjustments, initTheme } from "./theme";
import type { ImportStats } from "./types";
import { isFileDrag } from "./utils";
import { getDbInfoState, initVaultListeners, initVaultOnLoad, type VaultCallbacks } from "./vault";

async function loadOverview(): Promise<void> {
  const data = await tauri.getOverview();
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

function showImportSummary(stats: ImportStats): void {
  setStatus(
    `Imported ${stats.bookmarksInserted} new, ${stats.bookmarksUpdated} updated (${stats.foldersInserted} folders, ${stats.tagsLinked} tags linked)`,
  );
}

async function importViaDialog(): Promise<void> {
  try {
    const stats = await tauri.pickAndImportBookmarks();
    if (stats) {
      showImportSummary(stats);
      await reloadAll();
    }
  } catch (err) {
    setStatus(`Import failed: ${err}`);
  }
}

async function openUrl(url: string): Promise<void> {
  try {
    await tauri.openUrl(url);
  } catch (err) {
    setStatus(`Could not open URL: ${err}`);
  }
}

async function copySelectedUrl(): Promise<void> {
  const bm = selectedBookmark();
  if (!bm) return;
  try {
    await navigator.clipboard.writeText(bm.url);
    setStatus(`Copied ${bm.domain || "URL"}`);
  } catch (err) {
    setStatus(`Copy failed: ${err}`);
  }
}

function toggleTagFilter(tag: string): void {
  const idx = state.filter.tags.findIndex((t) => t.toLowerCase() === tag.toLowerCase());
  if (idx >= 0) {
    state.filter.tags.splice(idx, 1);
  } else {
    state.filter.tags.push(tag);
  }
  renderSidebar(sidebarCb);
  void refreshBookmarks();
}

function clearFilters(): void {
  state.filter = { collection: { type: "all" }, query: "", tags: [], domain: null };
  els.searchInput.value = "";
  renderSidebar(sidebarCb);
  void refreshBookmarks();
}

const SEARCH_DEBOUNCE_MS = 100;
let refreshSeq = 0;
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

function cancelSearchDebounce(): void {
  if (searchDebounceTimer != null) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
}

async function refreshBookmarks(): Promise<void> {
  cancelSearchDebounce();
  const seq = ++refreshSeq;
  const rows = await tauri.queryBookmarks(state.filter);
  if (seq !== refreshSeq) return;
  state.bookmarks = rows;
  clampSelection();
  renderMain(listCb);
}

async function refreshOverview(): Promise<void> {
  await loadOverview();
  renderSidebar(sidebarCb);
}

async function reloadAll(): Promise<void> {
  state.dbGeneration += 1;
  clearThumbnailCache();
  cancelSearchDebounce();
  const seq = ++refreshSeq;
  const [, rows] = await Promise.all([loadOverview(), tauri.queryBookmarks(state.filter)]);
  if (seq !== refreshSeq) return;
  state.bookmarks = rows;
  clampSelection();
  renderSidebar(sidebarCb);
  renderMain(listCb);
}

const inspectorCb: InspectorCallbacks = {
  reloadAll,
  refreshOverview,
  refreshBookmarks,
  updateRow: (bookmarkId) => updateRowInList(bookmarkId, listCb),
  syncSelection: () => syncSelection(listCb),
  openUrl,
  copySelectedUrl,
};

const sidebarCb: SidebarCallbacks = {
  reloadAll,
  refreshBookmarks,
  toggleTagFilter,
};

const listCb: ListCallbacks = {
  renderSidebar: () => renderSidebar(sidebarCb),
  refreshBookmarks,
  renderInspector: () => renderInspector(inspectorCb),
  importViaDialog,
  openUrl,
  toggleTagFilter,
  clearFilters,
};

const vaultCb: VaultCallbacks = {
  reloadAll,
  renderSidebar: () => renderSidebar(sidebarCb),
  renderMain: () => renderMain(listCb),
};

// Wire top-level controls
els.searchInput.addEventListener("input", () => {
  state.filter.query = els.searchInput.value;
  cancelSearchDebounce();
  if (state.filter.query === "") {
    void refreshBookmarks();
    return;
  }
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = null;
    void refreshBookmarks();
  }, SEARCH_DEBOUNCE_MS);
});

els.btnNew.addEventListener("click", () => openCreateMode(inspectorCb));
els.btnImport.addEventListener("click", () => {
  void importViaDialog();
});
els.btnClearFilters.addEventListener("click", clearFilters);

initSidebarListeners(sidebarCb);
initInspectorListeners(inspectorCb);
initTheme();
initSylvaListeners();
initVaultListeners(vaultCb);

// Keyboard shortcuts
document.addEventListener("keydown", (e) => {
  const activeTag = document.activeElement?.tagName ?? "";
  const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(activeTag);

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    els.searchInput.focus();
    els.searchInput.select();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "i") {
    e.preventDefault();
    void importViaDialog();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
    e.preventDefault();
    openCreateMode(inspectorCb);
    return;
  }
  if (e.key === "Escape") {
    if (state.iconPopoverOpen || state.coverPopoverOpen) {
      state.iconPopoverOpen = false;
      state.coverPopoverOpen = false;
      renderInspector(inspectorCb);
    } else if (inInput && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    } else if (state.inspectorMode === "create") {
      state.inspectorMode = "closed";
      syncSelection(listCb);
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
      syncSelection(listCb);
      els.listContainer.children[state.selectedIndex]?.scrollIntoView({ block: "nearest" });
    }
  } else if (e.key === "ArrowUp" || e.key === "k") {
    e.preventDefault();
    if (state.bookmarks.length > 0) {
      resetDeleteConfirm();
      state.selectedIndex = Math.max(state.selectedIndex - 1, 0);
      syncSelection(listCb);
      els.listContainer.children[state.selectedIndex]?.scrollIntoView({ block: "nearest" });
    }
  } else if (e.key === "Enter") {
    const bm = selectedBookmark();
    if (bm) void openUrl(bm.url);
  } else if (e.key === " " || e.key.toLowerCase() === "e") {
    e.preventDefault();
    state.inspectorMode = state.inspectorMode === "edit" ? "closed" : "edit";
    state.iconPopoverOpen = false;
    resetDeleteConfirm();
    syncSelection(listCb);
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
    void copySelectedUrl();
  }
});

// Drag-and-drop Firefox JSON / Netscape HTML import (external files only)
let dragDepth = 0;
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
    const stats = await tauri.importBookmarksContent(content, file.name);
    showImportSummary(stats);
    await reloadAll();
  } catch (err) {
    setStatus(`Import failed: ${err}`);
  }
});

listenBookmarksChanged(() => {
  if (!getDbInfoState()?.locked) {
    reloadAll().catch(() => {});
  }
});

applyPlatformAdjustments();
initVaultOnLoad(vaultCb).catch((err) => setStatus(`Load error: ${err}`));
