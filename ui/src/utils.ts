import type { BookmarkRow, FlatFolder, FolderPathOption, FolderRow } from "./types";

export const IS_MAC =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || "");

export const MOD_KEY = IS_MAC ? "⌘" : "Ctrl+";

export function domainFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function monogramChar(domain: string, title: string): string {
  const ch = (domain || title || "•")[0];
  return ch.toUpperCase();
}

export function formatDate(micros: number | null | undefined): string | null {
  if (!micros) return null;
  return new Date(micros / 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function flattenFolders(folders: FolderRow[], expandedFolders: Set<number>): FlatFolder[] {
  const byParent = new Map<number | null, FolderRow[]>();
  for (const f of folders) {
    const key = f.parentId ?? null;
    const list = byParent.get(key) ?? [];
    list.push(f);
    byParent.set(key, list);
  }
  const out: FlatFolder[] = [];
  function walk(parentId: number | null, depth: number, pathParts: string[]): void {
    const kids = byParent.get(parentId);
    if (!kids) return;
    for (const f of kids) {
      const hasChildren = byParent.has(f.id);
      const expanded = expandedFolders.has(f.id);
      const parts = [...pathParts, f.name];
      out.push({ ...f, depth, hasChildren, expanded, fullPath: parts.join(" / ") });
      if (hasChildren && expanded) walk(f.id, depth + 1, parts);
    }
  }
  walk(null, 0, []);
  return out;
}

export function allFolderPaths(folders: FolderRow[]): FolderPathOption[] {
  const byParent = new Map<number | null, FolderRow[]>();
  for (const f of folders) {
    const key = f.parentId ?? null;
    const list = byParent.get(key) ?? [];
    list.push(f);
    byParent.set(key, list);
  }
  const out: FolderPathOption[] = [];
  function walk(parentId: number | null, pathParts: string[]): void {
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

export function subtreeIds(folders: FolderRow[], rootId: number): Set<number> {
  const byParent = new Map<number | null, number[]>();
  for (const f of folders) {
    const key = f.parentId ?? null;
    const list = byParent.get(key) ?? [];
    list.push(f.id);
    byParent.set(key, list);
  }
  const ids = new Set<number>();
  const stack: number[] = [rootId];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined) continue;
    if (!ids.has(id)) {
      ids.add(id);
      const kids = byParent.get(id);
      if (kids) stack.push(...kids);
    }
  }
  return ids;
}

export function isFileDrag(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

export function isAllowedMediaUri(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return (
    lower.startsWith("http://") || lower.startsWith("https://") || lower.startsWith("data:image/")
  );
}

export function iconProtocolUrl(iconId: number, dbGeneration: number, isWindows?: boolean): string {
  const win =
    isWindows ?? (typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent || ""));
  return win
    ? `http://evermark-icon.localhost/${iconId}?v=${dbGeneration}`
    : `evermark-icon://localhost/${iconId}?v=${dbGeneration}`;
}

export function resolveBookmarkIconSrc(
  bm: Pick<BookmarkRow, "iconId" | "iconUri">,
  dbGeneration: number,
): string | null {
  if (bm.iconId != null) {
    return iconProtocolUrl(bm.iconId, dbGeneration);
  }
  return bm.iconUri;
}

export const BOOKMARK_ROW_HEIGHT = 54;
export const BOOKMARK_ROW_GAP = 3;
export const BOOKMARK_ROW_STRIDE = BOOKMARK_ROW_HEIGHT + BOOKMARK_ROW_GAP;
export const BOOKMARK_LIST_PADDING_TOP = 8;
export const BOOKMARK_LIST_PADDING_BOTTOM = 24;
export const BOOKMARK_LIST_OVERSCAN = 8;

export function computeVirtualTotalHeight(
  totalCount: number,
  stride = BOOKMARK_ROW_STRIDE,
): number {
  if (totalCount <= 0) return 0;
  return Math.max(0, totalCount * stride - BOOKMARK_ROW_GAP);
}

export function computeMaxScrollTop(totalHeight: number, viewportHeight: number): number {
  if (totalHeight <= 0) return 0;
  return Math.max(
    0,
    totalHeight + BOOKMARK_LIST_PADDING_TOP + BOOKMARK_LIST_PADDING_BOTTOM - viewportHeight,
  );
}

export function computeVirtualWindow(
  totalCount: number,
  scrollTop: number,
  viewportHeight: number,
  stride = BOOKMARK_ROW_STRIDE,
  overscan = BOOKMARK_LIST_OVERSCAN,
): { start: number; end: number; totalHeight: number } {
  if (totalCount <= 0) {
    return { start: 0, end: -1, totalHeight: 0 };
  }
  const totalHeight = computeVirtualTotalHeight(totalCount, stride);
  const effectiveScroll = Math.max(0, scrollTop - BOOKMARK_LIST_PADDING_TOP);
  const visibleStart = Math.floor(effectiveScroll / stride);
  const visibleEnd = Math.ceil((effectiveScroll + Math.max(0, viewportHeight)) / stride);
  const start = Math.max(0, visibleStart - overscan);
  const end = Math.min(totalCount - 1, visibleEnd + overscan);
  return { start, end, totalHeight };
}

export function computeScrollTopForIndex(
  index: number,
  currentScrollTop: number,
  viewportHeight: number,
): number | null {
  const rowTop = BOOKMARK_LIST_PADDING_TOP + index * BOOKMARK_ROW_STRIDE;
  const rowBottom = rowTop + BOOKMARK_ROW_HEIGHT;
  if (rowTop < currentScrollTop + BOOKMARK_LIST_PADDING_TOP) {
    return Math.max(0, rowTop - BOOKMARK_LIST_PADDING_TOP);
  }
  if (rowBottom > currentScrollTop + viewportHeight - BOOKMARK_LIST_PADDING_TOP) {
    return Math.max(0, rowBottom - viewportHeight + BOOKMARK_LIST_PADDING_TOP);
  }
  return null;
}
