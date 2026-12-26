import type {
  AppSettings,
  BookmarkFilter,
  BookmarkLinkState,
  BookmarkNeighborhoodGraph,
  BookmarkRow,
  BridgeInfo,
  CreateBookmarkInput,
  DbInfo,
  ExportStats,
  ImportStats,
  LinkedBookmarkRow,
  OverviewData,
  PageMetadata,
  SuggestedLinkRow,
  UpdateBookmarkInput,
} from "./types";

function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return window.__TAURI__.core.invoke<T>(cmd, args);
}

export const tauri = {
  getOverview: () => invoke<OverviewData>("get_overview"),
  queryBookmarks: (filter: BookmarkFilter) => invoke<BookmarkRow[]>("query_bookmarks", { filter }),
  getBookmarkThumbnail: (bookmarkId: number) =>
    invoke<string | null>("get_bookmark_thumbnail", { bookmarkId }),
  createFolder: (parentId: number | null, name: string) =>
    invoke<number>("create_folder", { parentId, name }),
  renameFolder: (folderId: number, name: string) =>
    invoke<void>("rename_folder", { folderId, name }),
  moveFolder: (folderId: number, newParentId: number | null) =>
    invoke<void>("move_folder", { folderId, newParentId }),
  deleteFolder: (folderId: number, deleteBookmarks: boolean) =>
    invoke<number>("delete_folder", { folderId, deleteBookmarks }),
  moveBookmarkToFolder: (bookmarkId: number, folderId: number | null) =>
    invoke<void>("move_bookmark_to_folder", { bookmarkId, folderId }),
  createBookmark: (input: CreateBookmarkInput) => invoke<number>("create_bookmark", { input }),
  updateBookmark: (bookmarkId: number, input: UpdateBookmarkInput) =>
    invoke<number>("update_bookmark", { bookmarkId, input }),
  deleteBookmark: (bookmarkId: number) => invoke<void>("delete_bookmark", { bookmarkId }),
  restoreBookmark: (bookmarkId: number) => invoke<void>("restore_bookmark", { bookmarkId }),
  permanentlyDeleteBookmark: (bookmarkId: number) =>
    invoke<void>("permanently_delete_bookmark", { bookmarkId }),
  emptyTrash: () => invoke<number>("empty_trash"),
  addTag: (bookmarkId: number, tag: string) => invoke<void>("add_tag", { bookmarkId, tag }),
  removeTag: (bookmarkId: number, tag: string) => invoke<void>("remove_tag", { bookmarkId, tag }),
  getBookmarkLinks: (bookmarkId: number) =>
    invoke<LinkedBookmarkRow[]>("get_bookmark_links", { bookmarkId }),
  suggestBookmarkLinks: (bookmarkId: number, limit?: number) =>
    invoke<SuggestedLinkRow[]>("suggest_bookmark_links", { bookmarkId, limit }),
  getBookmarkNeighborhood: (bookmarkId: number, depth?: number, maxNodes?: number) =>
    invoke<BookmarkNeighborhoodGraph>("get_bookmark_neighborhood", {
      bookmarkId,
      depth,
      maxNodes,
    }),
  addBookmarkLink: (bookmarkId: number, targetBookmarkId: number) =>
    invoke<void>("add_bookmark_link", { bookmarkId, targetBookmarkId }),
  removeBookmarkLink: (bookmarkId: number, targetBookmarkId: number) =>
    invoke<void>("remove_bookmark_link", { bookmarkId, targetBookmarkId }),
  searchLinkableBookmarks: (bookmarkId: number, query: string, limit?: number) =>
    invoke<LinkedBookmarkRow[]>("search_linkable_bookmarks", { bookmarkId, query, limit }),
  searchNoteLinkBookmarks: (bookmarkId: number | null, query: string, limit?: number) =>
    invoke<LinkedBookmarkRow[]>("search_note_link_bookmarks", { bookmarkId, query, limit }),
  getBookmarkLinkStatuses: (ids: number[]) =>
    invoke<Record<string, BookmarkLinkState>>("get_bookmark_link_statuses", { ids }),
  openUrl: (url: string) => invoke<void>("open_url", { url }),
  fetchIconForUrl: (url: string) => invoke<string>("fetch_icon_for_url", { url }),
  pickIconFile: () => invoke<string | null>("pick_icon_file"),
  fetchCoverForUrl: (url: string) => invoke<string | null>("fetch_cover_for_url", { url }),
  fetchMetadataForUrl: (url: string) => invoke<PageMetadata>("fetch_metadata_for_url", { url }),
  fetchDescriptionForUrl: (url: string) =>
    invoke<string | null>("fetch_description_for_url", { url }),
  pickAndImportBookmarks: () => invoke<ImportStats | null>("pick_and_import_bookmarks"),
  importBookmarksContent: (content: string, filename: string) =>
    invoke<ImportStats>("import_bookmarks_content", { content, filename }),
  pickAndExportNetscapeHtml: () => invoke<ExportStats | null>("pick_and_export_netscape_html"),
  getDbInfo: () => invoke<DbInfo>("get_db_info"),
  openDatabasePath: (path: string) => invoke<DbInfo>("open_database_path", { path }),
  pickAndOpenDatabase: () => invoke<DbInfo | null>("pick_and_open_database"),
  pickAndCreateDatabase: () => invoke<DbInfo | null>("pick_and_create_database"),
  lockDatabase: () => invoke<DbInfo>("lock_database"),
  unlockDatabase: (passphrase: string) => invoke<DbInfo>("unlock_database", { passphrase }),
  setAutoLockMinutes: (minutes: number) => invoke<void>("set_auto_lock_minutes", { minutes }),
  recordActivity: () => invoke<void>("record_activity"),
  encryptDatabase: (passphrase: string) => invoke<DbInfo>("encrypt_database", { passphrase }),
  changePassphrase: (currentPassphrase: string, newPassphrase: string) =>
    invoke<DbInfo>("change_passphrase", { currentPassphrase, newPassphrase }),
  decryptDatabase: (passphrase: string) => invoke<DbInfo>("decrypt_database", { passphrase }),
  compactDatabase: () => invoke<void>("compact_database"),
  getBridgeInfo: () => invoke<BridgeInfo>("get_bridge_info"),
  getSettings: () => invoke<AppSettings | null>("get_settings"),
  updateSettings: (settings: AppSettings) => invoke<AppSettings>("update_settings", { settings }),
};

export function listenBookmarksChanged(handler: () => void): void {
  if (window.__TAURI__.event?.listen) {
    window.__TAURI__.event.listen("bookmarks-changed", () => handler());
  }
}

export interface FlushStatusEvent {
  seq: number;
  error: string | null;
  recovered: boolean;
}

export interface VaultLockedEvent {
  info: DbInfo;
  reason: string;
}

export function listenVaultLocked(handler: (event: VaultLockedEvent) => void): void {
  if (window.__TAURI__.event?.listen) {
    window.__TAURI__.event.listen<VaultLockedEvent>("vault-locked", (event) => {
      if (event.payload) handler(event.payload);
    });
  }
}

export function listenVaultFlushStatus(handler: (status: FlushStatusEvent) => void): void {
  if (window.__TAURI__.event?.listen) {
    window.__TAURI__.event.listen<FlushStatusEvent>("vault-flush-status", (event) => {
      if (event.payload) handler(event.payload);
    });
  }
}
