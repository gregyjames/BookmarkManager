export type CollectionFilter =
  | { type: "all" }
  | { type: "unfiled" }
  | { type: "untagged" }
  | { type: "recent" }
  | { type: "trash" }
  | { type: "folder"; value: number };

export interface BookmarkFilter {
  collection: CollectionFilter;
  query: string;
  tags: string[];
  domain: string | null;
  relatedTo: number | null;
}

export interface FolderRow {
  id: number;
  parentId: number | null;
  name: string;
  position: number;
  bookmarkCount: number;
}

export interface TagCount {
  id: number;
  name: string;
  bookmarkCount: number;
}

export interface BookmarkRow {
  id: number;
  folderId: number | null;
  folderPath: string;
  title: string;
  url: string;
  domain: string;
  notes: string;
  iconId: number | null;
  iconUri: string | null;
  hasThumbnail: boolean;
  dateAdded: number | null;
  lastModified: number | null;
  deletedAt: number | null;
  linkCount: number;
  tags: string[];
}

export type BookmarkLinkState = "active" | "trashed" | "missing";

export interface LinkedBookmarkRow {
  id: number;
  title: string;
  url: string;
  domain: string;
  iconId: number | null;
  iconUri: string | null;
  deletedAt: number | null;
  isManual: boolean;
  inNote: boolean;
  mentionedBy: boolean;
}

export interface SuggestedLinkRow {
  id: number;
  title: string;
  url: string;
  domain: string;
  iconId: number | null;
  iconUri: string | null;
  reason: string;
  score: number;
}

export interface GraphNode {
  id: number;
  title: string;
  url: string;
  domain: string;
  iconId: number | null;
  iconUri: string | null;
  hop: number;
  linkCount: number;
  tags: string[];
}

export interface GraphEdge {
  source: number;
  target: number;
  isManual: boolean;
  inNote: boolean;
}

export interface BookmarkNeighborhoodGraph {
  centerId: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface OverviewData {
  totalCount: number;
  unfiledCount: number;
  untaggedCount: number;
  trashCount: number;
  folders: FolderRow[];
  tags: TagCount[];
}

export interface DbInfo {
  path: string;
  name: string;
  opened: boolean;
  encrypted: boolean;
  locked: boolean;
}

export interface BridgeInfo {
  port: number;
  token: string;
}

export interface AppSettings {
  theme: ThemeMode;
  autoLockMinutes: number;
  lockOnSleep: boolean;
  keepRunningInTray: boolean;
  hideDockWhenClosed: boolean;
  trayClickOpensMenu: boolean;
}

export interface UpdateBookmarkInput {
  title: string;
  url: string;
  folderId: number | null;
  notes?: string;
  iconUri?: string | null;
  thumbnailUri?: string | null;
}

export interface CreateBookmarkInput {
  title: string;
  url: string;
  folderId: number | null;
  notes?: string;
  iconUri: string | null;
  thumbnailUri: string | null;
  tags: string[];
}

export interface ImportStats {
  foldersInserted: number;
  foldersUpdated: number;
  bookmarksInserted: number;
  bookmarksUpdated: number;
  tagsLinked: number;
  skippedSeparators: number;
  skippedOther: number;
}

export interface PageMetadata {
  title: string | null;
  description: string | null;
  iconUri: string | null;
  coverUri: string | null;
}

export interface ExportStats {
  foldersExported: number;
  bookmarksExported: number;
}

export type InspectorMode = "closed" | "edit" | "create";

export type AuthMode = "unlock" | "encrypt" | "change" | "decrypt";

export type ThemeMode = "system" | "dark" | "light";

export interface RecentDbEntry {
  name: string;
  path: string;
}

export interface DraftBookmark {
  title: string;
  url: string;
  folderId: number | null;
  notes: string;
  iconUri: string | null;
  thumbnailUri: string | null;
  tags: string[];
}

export interface FlatFolder extends FolderRow {
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  fullPath: string;
}

export interface FolderPathOption {
  id: number;
  path: string;
}

export interface AppState {
  totalCount: number;
  unfiledCount: number;
  untaggedCount: number;
  folders: FolderRow[];
  expandedFolders: Set<number>;
  tags: TagCount[];
  bookmarks: BookmarkRow[];
  dbGeneration: number;
  filter: BookmarkFilter;
  selectedIndex: number;
  inspectorMode: InspectorMode;
  iconPopoverOpen: boolean;
  coverPopoverOpen: boolean;
  deleteConfirmTimer: ReturnType<typeof setTimeout> | null;
  confirmingDeleteId: number | null;
  creatingFolder: boolean;
  renamingFolderId: number | null;
  deletingFolderId: number | null;
  movingFolderId: number | null;
  draggingFolderId: number | null;
  draggingBookmarkId: number | null;
  draft: DraftBookmark;
  statusTimer: ReturnType<typeof setTimeout> | null;
}

declare global {
  interface Window {
    __TAURI__: {
      core: {
        invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
      };
      event?: {
        listen: <T = unknown>(
          event: string,
          handler: (event: { payload: T }) => void,
        ) => Promise<unknown>;
      };
    };
  }
}
