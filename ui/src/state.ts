import type { AppState, BookmarkRow } from "./types";

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

function queryOpt<T extends HTMLElement>(selector: string): T | null {
  return document.querySelector<T>(selector);
}

export const state: AppState = {
  totalCount: 0,
  unfiledCount: 0,
  untaggedCount: 0,
  folders: [],
  expandedFolders: new Set(),
  tags: [],
  bookmarks: [],
  dbGeneration: 0,
  filter: {
    collection: { type: "all" },
    query: "",
    tags: [],
    domain: null,
  },
  selectedIndex: 0,
  inspectorMode: "closed",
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

export const els = {
  countAll: byId("count-all"),
  countUnfiled: document.getElementById("count-unfiled"),
  countUntagged: byId("count-untagged"),
  countRecent: byId("count-recent"),
  btnNewFolder: byId<HTMLButtonElement>("btn-new-folder"),
  foldersHeader: queryOpt(".section-header-row"),
  folderList: byId("folder-list"),
  tagList: byId("tag-list"),
  searchInput: byId<HTMLInputElement>("search-input"),
  btnInspect: byId<HTMLButtonElement>("btn-inspect"),
  btnNew: byId<HTMLButtonElement>("btn-new"),
  btnImport: byId<HTMLButtonElement>("btn-import"),
  stageTitle: document.getElementById("stage-title"),
  stageBreadcrumb: document.getElementById("stage-breadcrumb"),
  stageCountPill: document.getElementById("stage-count-pill"),
  lensBar: byId("lens-bar"),
  lensChips: byId("lens-chips"),
  btnClearFilters: byId<HTMLButtonElement>("btn-clear-filters"),
  listContainer: byId("list-container"),
  inspector: byId("inspector"),
  inspectorHeading: byId("inspector-heading"),
  btnCloseInspector: byId<HTMLButtonElement>("btn-close-inspector"),
  iconSwatch: byId<HTMLButtonElement>("icon-swatch"),
  iconSwatchImg: byId<HTMLImageElement>("icon-swatch-img"),
  iconSwatchMono: byId("icon-swatch-mono"),
  iconPopover: byId("icon-popover"),
  iconUrlInput: byId<HTMLInputElement>("icon-url-input"),
  btnIconApply: byId<HTMLButtonElement>("btn-icon-apply"),
  btnIconFetch: byId<HTMLButtonElement>("btn-icon-fetch"),
  btnIconFile: byId<HTMLButtonElement>("btn-icon-file"),
  btnIconReset: byId<HTMLButtonElement>("btn-icon-reset"),
  coverFrame: byId("cover-frame"),
  inspCoverImg: byId<HTMLImageElement>("insp-cover-img"),
  btnCoverFetch: byId<HTMLButtonElement>("btn-cover-fetch"),
  btnCoverUrl: byId<HTMLButtonElement>("btn-cover-url"),
  coverUrlPopover: byId("cover-url-popover"),
  coverUrlInput: byId<HTMLInputElement>("cover-url-input"),
  btnCoverApply: byId<HTMLButtonElement>("btn-cover-apply"),
  btnCoverRemove: byId<HTMLButtonElement>("btn-cover-remove"),
  inspTitle: byId<HTMLInputElement>("insp-title"),
  inspDomain: byId("insp-domain"),
  inspUrl: byId<HTMLInputElement>("insp-url"),
  inspUrlError: byId("insp-url-error"),
  inspFolder: byId<HTMLSelectElement>("insp-folder"),
  inspTags: byId("insp-tags"),
  inspTagInput: byId<HTMLInputElement>("insp-tag-input"),
  tagSuggestions: byId("tag-suggestions"),
  inspTimestamps: byId("insp-timestamps"),
  inspEditActions: byId("insp-edit-actions"),
  inspCreateActions: byId("insp-create-actions"),
  btnDelete: byId<HTMLButtonElement>("btn-delete"),
  btnCopy: byId<HTMLButtonElement>("btn-copy"),
  btnOpen: byId<HTMLButtonElement>("btn-open"),
  btnCancelCreate: byId<HTMLButtonElement>("btn-cancel-create"),
  btnSaveCreate: byId<HTMLButtonElement>("btn-save-create"),
  dbSwitcher: document.getElementById("db-switcher"),
  dbMenu: document.getElementById("db-menu"),
  btnDbTrigger: document.getElementById("btn-db-trigger") as HTMLButtonElement | null,
  dbLockBadge: byId("db-lock-badge"),
  dbName: document.getElementById("db-name"),
  dbSub: document.getElementById("db-sub"),
  btnDbOpen: document.getElementById("btn-db-open") as HTMLButtonElement | null,
  btnDbNew: document.getElementById("btn-db-new") as HTMLButtonElement | null,
  btnDbEncrypt: byId<HTMLButtonElement>("btn-db-encrypt"),
  btnDbLock: byId<HTMLButtonElement>("btn-db-lock"),
  btnDbChangePass: document.getElementById("btn-db-change-pass") as HTMLButtonElement | null,
  btnDbAutolock: document.getElementById("btn-db-autolock") as HTMLButtonElement | null,
  dbAutolockVal: document.getElementById("db-autolock-val"),
  btnDbDecrypt: byId<HTMLButtonElement>("btn-db-decrypt"),
  btnDbCompact: document.getElementById("btn-db-compact") as HTMLButtonElement | null,
  btnDbExportHtml: document.getElementById("btn-db-export-html") as HTMLButtonElement | null,
  sylvaBackdrop: document.getElementById("sylva-backdrop"),
  authOverlay: byId("auth-overlay"),
  authForm: byId<HTMLFormElement>("auth-form"),
  authTitle: byId("auth-title"),
  authDesc: byId("auth-desc"),
  authCurrentPassWrap: document.getElementById("auth-current-pass-wrap"),
  authCurrentPass: document.getElementById("auth-current-pass") as HTMLInputElement | null,
  authPassLabel: document.getElementById("auth-pass-label"),
  authPass: byId<HTMLInputElement>("auth-pass"),
  authPassConfirmWrap: byId("auth-pass-confirm-wrap"),
  authPassConfirm: byId<HTMLInputElement>("auth-pass-confirm"),
  authError: byId("auth-error"),
  btnAuthOpenOther: byId<HTMLButtonElement>("btn-auth-open-other"),
  btnAuthCancel: byId<HTMLButtonElement>("btn-auth-cancel"),
  btnAuthSubmit: byId<HTMLButtonElement>("btn-auth-submit"),
  welcomeOverlay: byId("welcome-overlay"),
  welcomeError: byId("welcome-error"),
  btnWelcomeOpen: document.getElementById("btn-welcome-open") as HTMLButtonElement | null,
  btnWelcomeNew: document.getElementById("btn-welcome-new") as HTMLButtonElement | null,
  welcomeRecents: document.getElementById("welcome-recents"),
  welcomeRecentsEmpty: document.getElementById("welcome-recents-empty"),
  btnClearRecents: document.getElementById("btn-clear-recents") as HTMLButtonElement | null,
  recentDbList: document.getElementById("recent-db-list"),
  btnExtToken: document.getElementById("btn-ext-token") as HTMLButtonElement | null,
  btnTheme: document.getElementById("btn-theme") as HTMLButtonElement | null,
  btnThemeLabel: document.getElementById("btn-theme-label"),
  statusBar: byId("status-bar"),
  dropOverlay: byId("drop-overlay"),
};

export function setStatus(message: string): void {
  els.statusBar.textContent = message;
  els.statusBar.classList.remove("hidden");
  if (state.statusTimer != null) clearTimeout(state.statusTimer);
  state.statusTimer = setTimeout(() => {
    els.statusBar.classList.add("hidden");
  }, 4000);
}

export function selectedBookmark(): BookmarkRow | null {
  return state.bookmarks[state.selectedIndex] ?? null;
}

export function clampSelection(): void {
  if (state.bookmarks.length === 0) {
    state.selectedIndex = -1;
  } else if (state.selectedIndex < 0) {
    state.selectedIndex = 0;
  } else if (state.selectedIndex >= state.bookmarks.length) {
    state.selectedIndex = state.bookmarks.length - 1;
  }
}

export function resetDeleteConfirm(): void {
  if (state.deleteConfirmTimer != null) clearTimeout(state.deleteConfirmTimer);
  state.deleteConfirmTimer = null;
  state.confirmingDeleteId = null;
  els.btnDelete.textContent = "Delete";
  els.btnDelete.classList.remove("confirming");
}
