import { batch, createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { loadRecentDbs, RECENT_DBS_KEY, recordRecentDb, removeRecentDbEntry } from "./recents";
import { tauri } from "./tauri";
import type {
  AppSettings,
  AuthMode,
  BookmarkFilter,
  BookmarkRow,
  CollectionFilter,
  DbInfo,
  DraftBookmark,
  FolderRow,
  ImportStats,
  InspectorMode,
  RecentDbEntry,
  TagCount,
  ThemeMode,
} from "./types";
import { MOD_KEY } from "./utils";

const SEARCH_DEBOUNCE_MS = 100;
const AUTO_LOCK_KEY = "bookmarks.autoLockMinutes";
export const AUTO_LOCK_OPTIONS = [15, 30, 60, 0, 5] as const;

export const THEME_MODES: readonly ThemeMode[] = ["system", "dark", "light"];
export const THEME_LABELS: Record<ThemeMode, string> = {
  system: "System",
  dark: "Dark",
  light: "Light",
};

function isThemeMode(value: string | null): value is ThemeMode {
  return value === "system" || value === "dark" || value === "light";
}

function initialAutoLockMinutes(): number {
  const stored = localStorage.getItem(AUTO_LOCK_KEY);
  const parsed = stored == null ? 15 : Number(stored);
  return (AUTO_LOCK_OPTIONS as readonly number[]).includes(parsed) ? parsed : 15;
}

export interface ReactiveStore {
  totalCount: number;
  unfiledCount: number;
  untaggedCount: number;
  trashCount: number;
  folders: FolderRow[];
  tags: TagCount[];
  bookmarks: BookmarkRow[];
  dbGeneration: number;
  dbSession: number;
  filter: BookmarkFilter;
  selectedIndex: number;
  inspectorMode: InspectorMode;
  iconPopoverOpen: boolean;
  coverPopoverOpen: boolean;
  confirmingDeleteId: number | null;
  creatingFolder: boolean;
  renamingFolderId: number | null;
  deletingFolderId: number | null;
  movingFolderId: number | null;
  draggingFolderId: number | null;
  draggingBookmarkId: number | null;
  draft: DraftBookmark;
}

export const [state, setState] = createStore<ReactiveStore>({
  totalCount: 0,
  unfiledCount: 0,
  untaggedCount: 0,
  trashCount: 0,
  folders: [],
  tags: [],
  bookmarks: [],
  dbGeneration: 0,
  dbSession: 0,
  filter: {
    collection: { type: "all" },
    query: "",
    tags: [],
    domain: null,
    relatedTo: null,
  },
  selectedIndex: 0,
  inspectorMode: "closed",
  iconPopoverOpen: false,
  coverPopoverOpen: false,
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
    notes: "",
    iconUri: null,
    thumbnailUri: null,
    tags: [],
  },
});

export const [expandedFolders, setExpandedFolders] = createSignal<Set<number>>(new Set());
export const [dbInfo, setDbInfo] = createSignal<DbInfo | null>(null);
export const [welcomeOpen, setWelcomeOpen] = createSignal(false);
export const [welcomeError, setWelcomeError] = createSignal("");
export const [recentDbs, setRecentDbs] = createSignal<RecentDbEntry[]>(loadRecentDbs());
export const [authMode, setAuthMode] = createSignal<AuthMode | null>(null);
export const [authDescOverride, setAuthDescOverride] = createSignal<string | null>(null);
export const [dbMenuOpen, setDbMenuOpen] = createSignal(false);
export const [notesModalOpen, setNotesModalOpen] = createSignal(false);
export const [linksRevision, setLinksRevision] = createSignal(0);
export const [relatedToTitle, setRelatedToTitle] = createSignal<string | null>(null);
export const [graphModalOpen, setGraphModalOpen] = createSignal(false);
export const [graphCenterId, setGraphCenterId] = createSignal<number | null>(null);

export function bumpLinksRevision(): void {
  setLinksRevision((n) => n + 1);
}

export function openGraphForBookmark(bookmarkId: number): void {
  setGraphCenterId(bookmarkId);
  setGraphModalOpen(true);
}

export function closeGraphModal(): void {
  setGraphModalOpen(false);
}
export const [shortcutsModalOpen, setShortcutsModalOpen] = createSignal(false);
export const [settingsModalOpen, setSettingsModalOpen] = createSignal(false);
export const [autoLockMinutes, setAutoLockMinutes] = createSignal(initialAutoLockMinutes());
export const [themeMode, setThemeMode] = createSignal<ThemeMode>(
  (() => {
    const saved = localStorage.getItem("bookmarks.theme");
    return isThemeMode(saved) ? saved : "system";
  })(),
);
export const [appSettings, setAppSettings] = createSignal<AppSettings>({
  theme: themeMode(),
  autoLockMinutes: autoLockMinutes(),
  lockOnSleep: true,
  keepRunningInTray: true,
  hideDockWhenClosed: true,
  trayClickOpensMenu: true,
});
export const [statusMessage, setStatusMessage] = createSignal<string | null>(null);
export const [flushErrorMessage, setFlushErrorMessage] = createSignal<string | null>(null);
export const [dropOverlayOpen, setDropOverlayOpen] = createSignal(false);
export const [navBackStack, setNavBackStack] = createSignal<number[]>([]);
export const [navForwardStack, setNavForwardStack] = createSignal<number[]>([]);
export const [scrollSelectedSeq, setScrollSelectedSeq] = createSignal(0);

export function canGoBack(): boolean {
  return navBackStack().length > 0;
}

export function canGoForward(): boolean {
  return navForwardStack().length > 0;
}

export function clearNavHistory(): void {
  navJumpSeq += 1;
  setNavBackStack([]);
  setNavForwardStack([]);
}

export const thumbnailCache = new Map<number, string | null>();
export function clearThumbnailCache(): void {
  thumbnailCache.clear();
}

let statusTimer: ReturnType<typeof setTimeout> | null = null;
let deleteConfirmTimer: ReturnType<typeof setTimeout> | null = null;
let refreshSeq = 0;
let overviewSeq = 0;
let navJumpSeq = 0;
let pendingInspectorSaveHook: (() => Promise<boolean>) | null = null;

export function registerInspectorSaveHook(hook: (() => Promise<boolean>) | null): void {
  pendingInspectorSaveHook = hook;
}

export async function flushPendingInspectorEdits(): Promise<boolean> {
  if (!pendingInspectorSaveHook) return true;
  return pendingInspectorSaveHook();
}
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let isLocking = false;
let lastFlushStatusSeq = 0;

export function markUserActivity(): void {
  void tauri.recordActivity().catch(() => {});
}

export function setFlushError(err: string | null): void {
  setFlushErrorMessage(err ? `Failed to save encrypted vault: ${err}` : null);
}

export function applyFlushStatus(seq: number, err: string | null): boolean {
  if (seq <= lastFlushStatusSeq) return false;
  lastFlushStatusSeq = seq;
  setFlushError(err);
  return true;
}

export function activeStatusMessage(): string | null {
  return flushErrorMessage() ?? statusMessage();
}

export function setStatus(msg: string): void {
  setStatusMessage(msg);
  if (statusTimer != null) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    setStatusMessage(null);
    statusTimer = null;
  }, 4500);
}

export function resetDeleteConfirm(): void {
  if (deleteConfirmTimer != null) {
    clearTimeout(deleteConfirmTimer);
    deleteConfirmTimer = null;
  }
  setState("confirmingDeleteId", null);
}

export function armDeleteConfirm(bookmarkId: number): void {
  setState("confirmingDeleteId", bookmarkId);
  if (deleteConfirmTimer != null) clearTimeout(deleteConfirmTimer);
  deleteConfirmTimer = setTimeout(resetDeleteConfirm, 3000);
}

export function selectedBookmark(): BookmarkRow | null {
  return state.bookmarks[state.selectedIndex] ?? null;
}

export function isNotesModalVisible(): boolean {
  return notesModalOpen() && (state.inspectorMode === "create" || selectedBookmark() != null);
}

function clampSelection(): void {
  if (state.bookmarks.length === 0) {
    setState("selectedIndex", -1);
    if (state.inspectorMode !== "create") {
      setNotesModalOpen(false);
    }
  } else if (state.selectedIndex >= state.bookmarks.length) {
    setState("selectedIndex", state.bookmarks.length - 1);
  } else if (state.selectedIndex < 0) {
    setState("selectedIndex", 0);
  }
}

export function cancelSearchDebounce(): void {
  if (searchDebounceTimer != null) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
}

export async function loadOverview(): Promise<void> {
  const seq = ++overviewSeq;
  const data = await tauri.getOverview();
  if (seq !== overviewSeq || dbInfo()?.locked) return;
  batch(() => {
    setState({
      totalCount: data.totalCount,
      unfiledCount: data.unfiledCount ?? 0,
      untaggedCount: data.untaggedCount,
      trashCount: data.trashCount ?? 0,
    });
    setState("folders", reconcile(data.folders, { key: "id" }));
    setState("tags", reconcile(data.tags, { key: "id" }));

    if (expandedFolders().size === 0) {
      const next = new Set<number>();
      for (const f of data.folders) {
        if (f.parentId == null) next.add(f.id);
      }
      setExpandedFolders(next);
    }
  });
}

export function toggleExpandedFolder(folderId: number): void {
  setExpandedFolders((prev) => {
    const next = new Set(prev);
    if (next.has(folderId)) {
      next.delete(folderId);
    } else {
      next.add(folderId);
    }
    return next;
  });
}

export function expandFolder(folderId: number): void {
  setExpandedFolders((prev) => {
    if (prev.has(folderId)) return prev;
    const next = new Set(prev);
    next.add(folderId);
    return next;
  });
}

export async function refreshBookmarks(): Promise<void> {
  cancelSearchDebounce();
  const seq = ++refreshSeq;
  const rows = await tauri.queryBookmarks(state.filter);
  if (seq !== refreshSeq || dbInfo()?.locked) return;
  batch(() => {
    setState("bookmarks", reconcile(rows, { key: "id" }));
    clampSelection();
  });
}

export function scheduleSearchRefresh(query: string): void {
  setState("filter", "query", query);
  cancelSearchDebounce();
  if (query === "") {
    void refreshBookmarks();
    return;
  }
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = null;
    void refreshBookmarks();
  }, SEARCH_DEBOUNCE_MS);
}

export function bumpDbGeneration(): void {
  setState("dbGeneration", (g) => g + 1);
  clearThumbnailCache();
}

export async function reloadAll(): Promise<void> {
  cancelSearchDebounce();
  const seq = ++refreshSeq;
  const [, rows] = await Promise.all([loadOverview(), tauri.queryBookmarks(state.filter)]);
  if (seq !== refreshSeq || dbInfo()?.locked) return;
  batch(() => {
    setState("bookmarks", reconcile(rows, { key: "id" }));
    clampSelection();
  });
}

export function toggleTagFilter(tag: string): void {
  clearNavHistory();
  const idx = state.filter.tags.findIndex((t) => t.toLowerCase() === tag.toLowerCase());
  if (idx >= 0) {
    setState("filter", "tags", (tags) => tags.filter((_, i) => i !== idx));
  } else {
    setState("filter", "tags", (tags) => [...tags, tag]);
  }
  void refreshBookmarks();
}

export function setCollectionFilter(col: CollectionFilter): void {
  clearNavHistory();
  setState("filter", "collection", reconcile(col));
}

export function clearFilters(): void {
  clearNavHistory();
  setRelatedToTitle(null);
  setState(
    "filter",
    reconcile({ collection: { type: "all" }, query: "", tags: [], domain: null, relatedTo: null }),
  );
  void refreshBookmarks();
}

export async function filterRelatedTo(bm: {
  id: number;
  title: string;
  url: string;
}): Promise<void> {
  clearNavHistory();
  const seq = ++navJumpSeq;
  const reqSession = state.dbSession;
  setRelatedToTitle(bm.title.trim() || bm.url);
  setState(
    "filter",
    reconcile({
      collection: { type: "all" },
      query: "",
      tags: [],
      domain: null,
      relatedTo: bm.id,
    }),
  );
  await refreshBookmarks();
  if (seq !== navJumpSeq || state.dbSession !== reqSession || state.filter.relatedTo !== bm.id) {
    return;
  }
  const idx = state.bookmarks.findIndex((b) => b.id === bm.id);
  if (idx >= 0) {
    setState({ selectedIndex: idx, inspectorMode: "edit" });
  }
}

export function clearRelatedToFilter(): void {
  setRelatedToTitle(null);
  setState("filter", "relatedTo", null);
  void refreshBookmarks();
}

export function openCreateMode(): void {
  clearNavHistory();
  const defaultFolderId =
    state.filter.collection.type === "folder" ? state.filter.collection.value : null;
  setState({
    inspectorMode: "create",
    iconPopoverOpen: false,
    coverPopoverOpen: false,
    draft: {
      title: "",
      url: "",
      folderId: defaultFolderId,
      notes: "",
      iconUri: null,
      thumbnailUri: null,
      tags: [],
    },
  });
  resetDeleteConfirm();
}

export function showImportSummary(stats: ImportStats): void {
  setStatus(
    `Imported ${stats.bookmarksInserted} new, ${stats.bookmarksUpdated} updated (${stats.foldersInserted} folders, ${stats.tagsLinked} tags linked)`,
  );
}

export async function importViaDialog(): Promise<void> {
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

export async function openUrl(url: string): Promise<void> {
  try {
    await tauri.openUrl(url);
  } catch (err) {
    setStatus(`Could not open URL: ${err}`);
  }
}

export async function copySelectedUrl(): Promise<void> {
  const bm = selectedBookmark();
  if (!bm) return;
  try {
    await navigator.clipboard.writeText(bm.url);
    setStatus(`Copied ${bm.domain || "URL"}`);
  } catch (err) {
    setStatus(`Copy failed: ${err}`);
  }
}

export async function jumpToBookmark(
  targetId: number,
  options?: { recordHistory?: boolean },
): Promise<"ok" | "not_found" | "aborted"> {
  const seq = ++navJumpSeq;
  const fromId = selectedBookmark()?.id ?? null;
  const reqSession = state.dbSession;

  if (fromId === targetId) {
    setState({
      inspectorMode: "edit",
      iconPopoverOpen: false,
      coverPopoverOpen: false,
    });
    setScrollSelectedSeq((s) => s + 1);
    return "ok";
  }

  let idx = state.bookmarks.findIndex((b) => b.id === targetId);
  if (idx < 0) {
    setRelatedToTitle(null);
    setState(
      "filter",
      reconcile({
        collection: { type: "all" },
        query: "",
        tags: [],
        domain: null,
        relatedTo: null,
      }),
    );
    try {
      await refreshBookmarks();
    } catch (err) {
      if (seq === navJumpSeq && state.dbSession === reqSession) {
        setStatus(`Navigation failed: ${err}`);
      }
      return "aborted";
    }
    if (seq !== navJumpSeq || state.dbSession !== reqSession) return "aborted";
    idx = state.bookmarks.findIndex((b) => b.id === targetId);
  }

  if (idx < 0) {
    setStatus("Linked bookmark not found");
    return "not_found";
  }

  if (options?.recordHistory !== false && fromId != null) {
    setNavBackStack((prev) => [...prev, fromId].slice(-50));
    setNavForwardStack([]);
  }

  batch(() => {
    setState({
      selectedIndex: idx,
      inspectorMode: "edit",
      iconPopoverOpen: false,
      coverPopoverOpen: false,
    });
    resetDeleteConfirm();
    setScrollSelectedSeq((s) => s + 1);
  });
  if (options?.recordHistory !== false && fromId != null) {
    setStatus(`Opened linked bookmark · ${MOD_KEY}[ to go back`);
  }
  return "ok";
}

export async function navigateBack(): Promise<void> {
  if (navBackStack().length === 0) return;
  const reqSession = state.dbSession;
  const currentId = selectedBookmark()?.id ?? null;
  const navSeq = ++navJumpSeq;
  if (!(await flushPendingInspectorEdits())) return;
  if (navJumpSeq !== navSeq || state.dbSession !== reqSession) return;
  const back = navBackStack();
  if (back.length === 0) return;
  const targetId = back[back.length - 1];
  const result = await jumpToBookmark(targetId, { recordHistory: false });
  if (result === "aborted" || state.dbSession !== reqSession) return;
  setNavBackStack((prev) =>
    prev.length > 0 && prev[prev.length - 1] === targetId ? prev.slice(0, -1) : prev,
  );
  if (result === "ok" && currentId != null && currentId !== targetId) {
    setNavForwardStack((prev) => [...prev, currentId].slice(-50));
  }
}

export async function navigateForward(): Promise<void> {
  if (navForwardStack().length === 0) return;
  const reqSession = state.dbSession;
  const currentId = selectedBookmark()?.id ?? null;
  const navSeq = ++navJumpSeq;
  if (!(await flushPendingInspectorEdits())) return;
  if (navJumpSeq !== navSeq || state.dbSession !== reqSession) return;
  const fwd = navForwardStack();
  if (fwd.length === 0) return;
  const targetId = fwd[fwd.length - 1];
  const result = await jumpToBookmark(targetId, { recordHistory: false });
  if (result === "aborted" || state.dbSession !== reqSession) return;
  setNavForwardStack((prev) =>
    prev.length > 0 && prev[prev.length - 1] === targetId ? prev.slice(0, -1) : prev,
  );
  if (result === "ok" && currentId != null && currentId !== targetId) {
    setNavBackStack((prev) => [...prev, currentId].slice(-50));
  }
}

export function clearUiForLock(): void {
  refreshSeq += 1;
  overviewSeq += 1;
  cancelSearchDebounce();
  bumpDbGeneration();
  clearNavHistory();
  setNotesModalOpen(false);
  setShortcutsModalOpen(false);
  setGraphModalOpen(false);
  setGraphCenterId(null);
  setRelatedToTitle(null);
  setState("dbSession", (s) => s + 1);
  setState({
    totalCount: 0,
    unfiledCount: 0,
    untaggedCount: 0,
    trashCount: 0,
    folders: [],
    tags: [],
    bookmarks: [],
    inspectorMode: "closed",
    selectedIndex: -1,
  });
}

export function openAuthDialog(mode: AuthMode, descOverride: string | null = null): void {
  batch(() => {
    setAuthDescOverride(descOverride);
    setAuthMode(mode);
  });
}

export function closeAuthDialog(): void {
  batch(() => {
    setAuthMode(null);
    setAuthDescOverride(null);
  });
}

export function removeRecentDb(path: string): void {
  setRecentDbs(removeRecentDbEntry(path));
}

export function clearRecentDbs(): void {
  localStorage.removeItem(RECENT_DBS_KEY);
  setRecentDbs([]);
}

export async function onDatabaseSwitched(info: DbInfo, verb: string): Promise<void> {
  batch(() => {
    setRecentDbs(recordRecentDb(info));
    setRelatedToTitle(null);
    setGraphModalOpen(false);
    setGraphCenterId(null);
    setState(
      "filter",
      reconcile({
        collection: { type: "all" },
        query: "",
        tags: [],
        domain: null,
        relatedTo: null,
      }),
    );
    setState({
      inspectorMode: "closed",
      iconPopoverOpen: false,
      coverPopoverOpen: false,
      selectedIndex: 0,
    });
    setExpandedFolders(new Set<number>());
    clearNavHistory();
    setNotesModalOpen(false);
    setState("dbSession", (s) => s + 1);
    bumpDbGeneration();
    resetDeleteConfirm();
    setFlushError(null);
    setDbInfo(info);
    setWelcomeOpen(false);
    if (info.locked) {
      clearUiForLock();
      openAuthDialog("unlock");
    } else {
      closeAuthDialog();
    }
  });
  if (info.locked) return;
  await reloadAll();
  setStatus(`${verb} ${info.name}`);
}

export function applyLockedVault(info: DbInfo, reason?: string): void {
  batch(() => {
    setDbInfo(info);
    clearUiForLock();
    openAuthDialog("unlock", reason ?? null);
  });
}

export async function lockVault(reason?: string): Promise<void> {
  const current = dbInfo();
  if (!current?.encrypted || current?.locked || isLocking) return;
  isLocking = true;
  try {
    const info = await tauri.lockDatabase();
    applyLockedVault(info, reason);
  } catch (err) {
    setStatus(`Lock failed: ${err}`);
  } finally {
    isLocking = false;
  }
}

const DEFAULT_BACKEND_SETTINGS: AppSettings = {
  theme: "system",
  autoLockMinutes: 15,
  lockOnSleep: true,
  keepRunningInTray: true,
  hideDockWhenClosed: true,
  trayClickOpensMenu: true,
};
let confirmedSettings: AppSettings = { ...DEFAULT_BACKEND_SETTINGS };
let settingsRev = 0;
let settingsSaveChain: Promise<void> = Promise.resolve();

function applySettingsToUi(s: AppSettings): void {
  batch(() => {
    setAppSettings(s);
    setAutoLockMinutes(s.autoLockMinutes);
    localStorage.setItem(AUTO_LOCK_KEY, String(s.autoLockMinutes));
    applyThemeMode(s.theme);
  });
}

export async function loadSettings(): Promise<void> {
  const rev = settingsRev;
  try {
    const loaded = await tauri.getSettings();
    if (rev !== settingsRev) return;
    if (loaded !== null) {
      confirmedSettings = loaded;
      applySettingsToUi(loaded);
    } else {
      await patchSettings({});
    }
  } catch {
    void tauri.setAutoLockMinutes(autoLockMinutes()).catch(() => {});
  }
}

export async function patchSettings(partial: Partial<AppSettings>): Promise<void> {
  const rev = ++settingsRev;
  const next: AppSettings = { ...appSettings(), ...partial };
  applySettingsToUi(next);
  settingsSaveChain = settingsSaveChain.then(async () => {
    try {
      const saved = await tauri.updateSettings(next);
      confirmedSettings = saved;
      if (rev === settingsRev) {
        applySettingsToUi(saved);
      }
    } catch (err) {
      setStatus(`Failed to save settings: ${err}`);
      if (rev === settingsRev) {
        applySettingsToUi(confirmedSettings);
      }
    }
  });
  await settingsSaveChain;
}

export function cycleAutoLock(): void {
  const current = autoLockMinutes();
  const idx = AUTO_LOCK_OPTIONS.indexOf(current as (typeof AUTO_LOCK_OPTIONS)[number]);
  const next = AUTO_LOCK_OPTIONS[(idx + 1) % AUTO_LOCK_OPTIONS.length];
  void patchSettings({ autoLockMinutes: next });
  setStatus(next > 0 ? `Auto-lock set to ${next} min` : "Auto-lock disabled");
}

export function applyThemeMode(mode: ThemeMode): void {
  if (mode === "system") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = mode;
  }
  localStorage.setItem("bookmarks.theme", mode);
  setThemeMode(mode);
}

export function cycleTheme(): void {
  const current = themeMode();
  const next = THEME_MODES[(THEME_MODES.indexOf(current) + 1) % THEME_MODES.length];
  void patchSettings({ theme: next });
}

export async function initVaultOnLoad(): Promise<void> {
  const info = await tauri.getDbInfo();
  if (!info.opened) {
    batch(() => {
      setDbInfo(info);
      clearUiForLock();
      setRecentDbs(loadRecentDbs());
      setWelcomeOpen(true);
    });
  } else if (info.locked) {
    batch(() => {
      setDbInfo(info);
      clearUiForLock();
      openAuthDialog("unlock");
    });
  } else {
    setDbInfo(info);
    bumpDbGeneration();
    await reloadAll();
  }
}
