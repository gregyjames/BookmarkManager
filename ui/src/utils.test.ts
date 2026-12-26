import { describe, expect, it } from "bun:test";
import type { FolderRow } from "./types";
import {
  allFolderPaths,
  BOOKMARK_LIST_PADDING_BOTTOM,
  BOOKMARK_LIST_PADDING_TOP,
  BOOKMARK_ROW_STRIDE,
  computeMaxScrollTop,
  computeScrollTopForIndex,
  computeVirtualTotalHeight,
  computeVirtualWindow,
  domainFromUrl,
  flattenFolders,
  formatDate,
  iconProtocolUrl,
  isAllowedMediaUri,
  monogramChar,
  resolveBookmarkIconSrc,
  subtreeIds,
} from "./utils";

const sampleFolders: FolderRow[] = [
  { id: 1, parentId: null, name: "Work", position: 0, bookmarkCount: 2 },
  { id: 2, parentId: 1, name: "Docs", position: 0, bookmarkCount: 3 },
  { id: 3, parentId: 2, name: "Rust", position: 0, bookmarkCount: 1 },
  { id: 4, parentId: null, name: "Reading", position: 1, bookmarkCount: 4 },
];

describe("domainFromUrl", () => {
  it("extracts hostname and strips www.", () => {
    expect(domainFromUrl("https://www.example.com/path")).toBe("example.com");
    expect(domainFromUrl("https://docs.rs/tauri")).toBe("docs.rs");
  });

  it("returns empty string for invalid URLs", () => {
    expect(domainFromUrl("not-a-url")).toBe("");
  });
});

describe("monogramChar", () => {
  it("prefers domain, falls back to title, then bullet", () => {
    expect(monogramChar("example.com", "Example")).toBe("E");
    expect(monogramChar("", "notes")).toBe("N");
    expect(monogramChar("", "")).toBe("•");
  });
});

describe("formatDate", () => {
  it("returns null for null/undefined/0", () => {
    expect(formatDate(null)).toBeNull();
    expect(formatDate(undefined)).toBeNull();
    expect(formatDate(0)).toBeNull();
  });

  it("formats a microsecond timestamp", () => {
    const micros = Date.UTC(2025, 0, 15) * 1000;
    const formatted = formatDate(micros);
    expect(formatted).not.toBeNull();
    expect(formatted).toContain("2025");
  });
});

describe("folder helpers", () => {
  it("flattens only expanded branches with depth and fullPath", () => {
    const collapsed = flattenFolders(sampleFolders, new Set());
    expect(collapsed.map((f) => [f.id, f.depth, f.hasChildren, f.expanded])).toEqual([
      [1, 0, true, false],
      [4, 0, false, false],
    ]);

    const expanded = flattenFolders(sampleFolders, new Set([1, 2]));
    expect(expanded.map((f) => [f.id, f.depth, f.fullPath])).toEqual([
      [1, 0, "Work"],
      [2, 1, "Work / Docs"],
      [3, 2, "Work / Docs / Rust"],
      [4, 0, "Reading"],
    ]);
  });

  it("lists all folder paths regardless of expansion", () => {
    expect(allFolderPaths(sampleFolders)).toEqual([
      { id: 1, path: "Work" },
      { id: 2, path: "Work / Docs" },
      { id: 3, path: "Work / Docs / Rust" },
      { id: 4, path: "Reading" },
    ]);
  });

  it("collects subtree ids including root", () => {
    expect([...subtreeIds(sampleFolders, 1)].sort()).toEqual([1, 2, 3]);
    expect([...subtreeIds(sampleFolders, 2)].sort()).toEqual([2, 3]);
    expect([...subtreeIds(sampleFolders, 4)]).toEqual([4]);
  });
});

describe("icon protocol helpers", () => {
  it("builds platform-appropriate evermark-icon URLs with cache-busting generation", () => {
    expect(iconProtocolUrl(7, 3, false)).toBe("evermark-icon://localhost/7?v=3");
    expect(iconProtocolUrl(7, 3, true)).toBe("http://evermark-icon.localhost/7?v=3");
  });

  it("prefers protocol URL when iconId is set and falls back to iconUri", () => {
    expect(resolveBookmarkIconSrc({ iconId: 5, iconUri: null }, 2)).toContain("/5?v=2");
    expect(
      resolveBookmarkIconSrc({ iconId: null, iconUri: "https://example.com/favicon.ico" }, 2),
    ).toBe("https://example.com/favicon.ico");
    expect(resolveBookmarkIconSrc({ iconId: null, iconUri: null }, 2)).toBeNull();
  });
});

describe("virtualization helpers", () => {
  it("computes empty window for zero items", () => {
    expect(computeVirtualWindow(0, 0, 600)).toEqual({ start: 0, end: -1, totalHeight: 0 });
  });

  it("computes visible slice with overscan and clamps bounds", () => {
    const top = computeVirtualWindow(500, 0, 300, BOOKMARK_ROW_STRIDE, 4);
    expect(top.start).toBe(0);
    expect(top.end).toBe(10);
    expect(top.totalHeight).toBe(500 * BOOKMARK_ROW_STRIDE - 3);

    const mid = computeVirtualWindow(500, 100 * BOOKMARK_ROW_STRIDE, 300, BOOKMARK_ROW_STRIDE, 4);
    expect(mid.start).toBe(95);
    expect(mid.end).toBe(110);

    const bottom = computeVirtualWindow(
      500,
      500 * BOOKMARK_ROW_STRIDE,
      300,
      BOOKMARK_ROW_STRIDE,
      4,
    );
    expect(bottom.end).toBe(499);
  });

  it("computes minimal scrollTop adjustments for keyboard navigation", () => {
    expect(computeScrollTopForIndex(0, 200, 300)).toBe(0);
    expect(computeScrollTopForIndex(5, 200, 300)).toBeNull();
    const scrollDown = computeScrollTopForIndex(10, 0, 300);
    expect(scrollDown).not.toBeNull();
    expect(scrollDown ?? 0).toBeGreaterThan(0);
  });

  it("includes list padding in maxScroll so the last row is never clipped", () => {
    const padding = BOOKMARK_LIST_PADDING_TOP + BOOKMARK_LIST_PADDING_BOTTOM;
    expect(computeMaxScrollTop(0, 300)).toBe(0);
    expect(computeMaxScrollTop(200, 300)).toBe(0);
    // Overflow smaller than total padding must still be scrollable.
    expect(computeMaxScrollTop(290, 300)).toBe(290 + padding - 300);

    const count = 20;
    const viewport = 300;
    const totalHeight = computeVirtualTotalHeight(count);
    const maxScroll = computeMaxScrollTop(totalHeight, viewport);
    const lastRowScroll = computeScrollTopForIndex(count - 1, 0, viewport);
    expect(lastRowScroll).not.toBeNull();
    expect(lastRowScroll ?? 0).toBeLessThanOrEqual(maxScroll);
  });
});

describe("isAllowedMediaUri", () => {
  it("allows http, https, and data:image/ URIs case-insensitively", () => {
    expect(isAllowedMediaUri("https://example.com/icon.png")).toBe(true);
    expect(isAllowedMediaUri("http://example.com/icon.png")).toBe(true);
    expect(isAllowedMediaUri("  DATA:IMAGE/png;base64,abc  ")).toBe(true);
  });

  it("rejects non-image data URIs and disallowed schemes", () => {
    expect(isAllowedMediaUri("file:///etc/passwd")).toBe(false);
    expect(isAllowedMediaUri("javascript:alert(1)")).toBe(false);
    expect(isAllowedMediaUri("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isAllowedMediaUri("")).toBe(false);
  });
});
