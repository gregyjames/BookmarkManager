import { describe, expect, it } from "bun:test";
import {
  ALLOWED_URI_REGEXP,
  annotateBookmarkLinks,
  extractBookmarkLinkIds,
  formatBookmarkMarkdownLink,
  parseBookmarkLinkHref,
  toggleTaskAtIndex,
  unlinkBookmarkInMarkdown,
  wrapSelection,
} from "./markdown";

describe("wrapSelection", () => {
  it("inserts and selects placeholder when selection is empty", () => {
    const result = wrapSelection("hello ", 6, 6, "**", "**", "bold text");
    expect(result.value).toBe("hello **bold text**");
    expect(result.selectionStart).toBe(8);
    expect(result.selectionEnd).toBe(17);
  });

  it("wraps existing selection and keeps inner text selected", () => {
    const result = wrapSelection("hello world", 6, 11, "*", "*", "italic");
    expect(result.value).toBe("hello *world*");
    expect(result.selectionStart).toBe(7);
    expect(result.selectionEnd).toBe(12);
  });
});

describe("toggleTaskAtIndex", () => {
  it("toggles unchecked and checked task items including uppercase X", () => {
    const src = "- [ ] first\n- [x] second\n- [X] third";
    expect(toggleTaskAtIndex(src, 0)).toBe("- [x] first\n- [x] second\n- [X] third");
    expect(toggleTaskAtIndex(src, 1)).toBe("- [ ] first\n- [ ] second\n- [X] third");
    expect(toggleTaskAtIndex(src, 2)).toBe("- [ ] first\n- [x] second\n- [ ] third");
  });

  it("ignores task-like lines inside fenced code blocks", () => {
    const src = "```md\n- [ ] fake\n```\n- [ ] real";
    expect(toggleTaskAtIndex(src, 0)).toBe("```md\n- [ ] fake\n```\n- [x] real");
  });

  it("returns source unchanged when index is out of range", () => {
    const src = "- [ ] only one";
    expect(toggleTaskAtIndex(src, -1)).toBe(src);
    expect(toggleTaskAtIndex(src, 5)).toBe(src);
  });
});

describe("bookmark markdown links", () => {
  it("parses valid evermark bookmark hrefs and rejects invalid ones", () => {
    expect(parseBookmarkLinkHref("evermark://bookmark/42")).toBe(42);
    expect(parseBookmarkLinkHref("evermark://bookmark/1")).toBe(1);
    expect(parseBookmarkLinkHref("evermark://bookmark/0")).toBeNull();
    expect(parseBookmarkLinkHref("evermark://bookmark/-5")).toBeNull();
    expect(parseBookmarkLinkHref("evermark://bookmark/42#foo")).toBeNull();
    expect(parseBookmarkLinkHref("https://example.com")).toBeNull();
    expect(parseBookmarkLinkHref(null)).toBeNull();
  });

  it("formats markdown bookmark links and escapes backslashes and brackets", () => {
    expect(formatBookmarkMarkdownLink("Rust [Book]", "https://rust-lang.org", 42)).toBe(
      "[Rust \\[Book\\]](evermark://bookmark/42)",
    );
    expect(formatBookmarkMarkdownLink("C:\\notes\\", "https://example.com", 9)).toBe(
      "[C:\\\\notes\\\\](evermark://bookmark/9)",
    );
    expect(
      unlinkBookmarkInMarkdown(
        formatBookmarkMarkdownLink("C:\\notes\\", "https://example.com", 9),
        9,
      ),
    ).toBe("C:\\notes\\");
    expect(formatBookmarkMarkdownLink("   ", "https://example.com", 7)).toBe(
      "[https://example.com](evermark://bookmark/7)",
    );
  });

  it("allows evermark://bookmark URIs in ALLOWED_URI_REGEXP while rejecting javascript:", () => {
    expect(ALLOWED_URI_REGEXP.test("evermark://bookmark/42")).toBe(true);
    expect(ALLOWED_URI_REGEXP.test("https://example.com")).toBe(true);
    expect(ALLOWED_URI_REGEXP.test("javascript:alert(1)")).toBe(false);
    expect(ALLOWED_URI_REGEXP.test("data:text/html,<script>")).toBe(false);
  });

  it("extracts unique bookmark link IDs while skipping nested fences and multi-backtick code", () => {
    const src = [
      "See [A](evermark://bookmark/42) and [A2](evermark://bookmark/42)",
      "Inline `evermark://bookmark/99` ignored",
      "Double ``[Double](evermark://bookmark/88)`` ignored and [Vis](evermark://bookmark/19)",
      "```md",
      "[Fenced](evermark://bookmark/123)",
      "```",
      "````md",
      "```",
      "[StillFenced](evermark://bookmark/321)",
      "```",
      "````",
      "And [B](evermark://bookmark/7)",
    ].join("\n");
    expect(extractBookmarkLinkIds(src)).toEqual([42, 19, 7]);
  });

  it("unlinks inline, titled, angle-bracketed, and reference-style links while skipping code", () => {
    const src = [
      'See [Rust \\[Book\\]](evermark://bookmark/42) and [Titled](evermark://bookmark/42 "Details")',
      "Angle [A](<evermark://bookmark/42>) and [Other](evermark://bookmark/7)",
      "Ref [Gone][r] stays plain",
      "[r]: evermark://bookmark/42",
      "Double ``[Keep](evermark://bookmark/42)`` stays",
      "````md",
      "```",
      "[Fenced](evermark://bookmark/42)",
      "```",
      "````",
    ].join("\n");
    expect(unlinkBookmarkInMarkdown(src, 42)).toBe(
      [
        "See Rust [Book] and Titled",
        "Angle A and [Other](evermark://bookmark/7)",
        "Ref Gone stays plain",
        "Double ``[Keep](evermark://bookmark/42)`` stays",
        "````md",
        "```",
        "[Fenced](evermark://bookmark/42)",
        "```",
        "````",
      ].join("\n"),
    );
  });

  it("annotates trashed and missing bookmark links without modifying active ones", () => {
    const html =
      '<a href="evermark://bookmark/1">Active</a> ' +
      '<a href="evermark://bookmark/2">Trashed</a> ' +
      '<a href="evermark://bookmark/3">Missing</a>';
    const result = annotateBookmarkLinks(html, {
      "1": "active",
      "2": "trashed",
      "3": "missing",
    });
    expect(result).toContain('<a href="evermark://bookmark/1">Active</a>');
    expect(result).toContain(
      '<a href="evermark://bookmark/2" data-link-state="trashed" title="Bookmark is in Trash">Trashed</a>',
    );
    expect(result).toContain(
      '<a href="evermark://bookmark/3" data-link-state="missing" title="Deleted bookmark · Click to unlink">Missing</a>',
    );
  });
});
