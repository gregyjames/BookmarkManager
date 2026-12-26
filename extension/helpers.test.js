import { describe, expect, it } from "bun:test";
import {
  appendQuoteToNotes,
  escapeXml,
  formatBlockquote,
  isHttpUrl,
  parseTags,
  sanitizeIconUri,
} from "./helpers.js";

describe("isHttpUrl", () => {
  it("accepts http and https URLs", () => {
    expect(isHttpUrl("http://example.com")).toBe(true);
    expect(isHttpUrl("https://example.com/path?a=1")).toBe(true);
  });

  it("rejects non-http schemes and non-strings", () => {
    expect(isHttpUrl("chrome://extensions")).toBe(false);
    expect(isHttpUrl("about:blank")).toBe(false);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpUrl("")).toBe(false);
    expect(isHttpUrl(null)).toBe(false);
    expect(isHttpUrl(undefined)).toBe(false);
  });
});

describe("sanitizeIconUri", () => {
  it("allows http, https, and data:image/ URIs", () => {
    expect(sanitizeIconUri("http://example.com/icon.png")).toBe("http://example.com/icon.png");
    expect(sanitizeIconUri("https://example.com/icon.svg")).toBe("https://example.com/icon.svg");
    expect(sanitizeIconUri("data:image/png;base64,abc")).toBe("data:image/png;base64,abc");
  });

  it("rejects unsafe or empty URIs", () => {
    expect(sanitizeIconUri("data:text/html,<script>")).toBeNull();
    expect(sanitizeIconUri("chrome://favicon/https://example.com")).toBeNull();
    expect(sanitizeIconUri("")).toBeNull();
    expect(sanitizeIconUri(null)).toBeNull();
  });
});

describe("parseTags", () => {
  it("splits on commas, trims whitespace, strips leading #, and filters empties", () => {
    expect(parseTags(" rust, #docs , , video, #")).toEqual(["rust", "docs", "video"]);
    expect(parseTags("")).toEqual([]);
  });
});

describe("escapeXml", () => {
  it("escapes all five XML special characters", () => {
    expect(escapeXml(`a & b < c > d "e" 'f'`)).toBe(
      "a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;",
    );
  });
});

describe("formatBlockquote", () => {
  it("formats single and multi-line selections with contiguous paragraph breaks", () => {
    expect(formatBlockquote("hello world")).toBe("> hello world");
    expect(formatBlockquote("line one\r\n\r\nline two\rline three")).toBe(
      "> line one\n>\n> line two\n> line three",
    );
  });

  it("returns empty string for whitespace-only input", () => {
    expect(formatBlockquote("   \n\t  ")).toBe("");
    expect(formatBlockquote(null)).toBe("");
  });

  it("truncates selections exceeding maxLength with an ellipsis", () => {
    expect(formatBlockquote("hello world", 5)).toBe("> hello…");
  });
});

describe("appendQuoteToNotes", () => {
  it("sets quote directly when notes are empty", () => {
    expect(appendQuoteToNotes("", "quoted text")).toBe("> quoted text");
    expect(appendQuoteToNotes("   ", "quoted text")).toBe("> quoted text");
  });

  it("appends quote separated by a blank line when notes exist", () => {
    expect(appendQuoteToNotes("Existing note  ", "quoted text")).toBe(
      "Existing note\n\n> quoted text",
    );
  });

  it("leaves notes unchanged when selection is empty", () => {
    expect(appendQuoteToNotes("Keep me", "   ")).toBe("Keep me");
  });
});
