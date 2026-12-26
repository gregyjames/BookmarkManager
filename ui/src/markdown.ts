import DOMPurify from "dompurify";
import { marked } from "marked";
import type { BookmarkLinkState } from "./types";

marked.setOptions({
  gfm: true,
  breaks: true,
});

export const BOOKMARK_LINK_PREFIX = "evermark://bookmark/";

export const ALLOWED_URI_REGEXP =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|evermark):|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i;

export function parseBookmarkLinkHref(href: string | null): number | null {
  if (!href?.startsWith(BOOKMARK_LINK_PREFIX)) return null;
  const rawId = href.slice(BOOKMARK_LINK_PREFIX.length);
  if (!/^[1-9]\d*$/.test(rawId)) return null;
  const id = Number.parseInt(rawId, 10);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function formatBookmarkMarkdownLink(title: string, url: string, id: number): string {
  const raw = (title.trim() || url.trim() || `Bookmark ${id}`)
    .replace(/\\/g, "\\\\")
    .replace(/([[\]])/g, "\\$1");
  return `[${raw}](${BOOKMARK_LINK_PREFIX}${id})`;
}

interface FenceInfo {
  marker: "`" | "~";
  length: number;
  isClosingOnly: boolean;
  hasBacktickInfo: boolean;
}

function parseFenceLine(line: string): FenceInfo | null {
  const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const marker = match[1][0] as "`" | "~";
  const length = match[1].length;
  const suffix = match[2];
  return {
    marker,
    length,
    isClosingOnly: suffix.trim().length === 0,
    hasBacktickInfo: marker === "`" && suffix.includes("`"),
  };
}

function splitInlineCodeSegments(line: string): Array<{ text: string; isCode: boolean }> {
  const segments: Array<{ text: string; isCode: boolean }> = [];
  let i = 0;
  let plainStart = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      const runStart = i;
      while (i < line.length && line[i] === "`") i += 1;
      const runLen = i - runStart;
      let j = i;
      let closeEnd = -1;
      while (j < line.length) {
        if (line[j] === "`") {
          const closeStart = j;
          while (j < line.length && line[j] === "`") j += 1;
          if (j - closeStart === runLen) {
            closeEnd = j;
            break;
          }
        } else {
          j += 1;
        }
      }
      if (closeEnd >= 0) {
        if (runStart > plainStart) {
          segments.push({ text: line.slice(plainStart, runStart), isCode: false });
        }
        segments.push({ text: line.slice(runStart, closeEnd), isCode: true });
        i = closeEnd;
        plainStart = closeEnd;
      }
    } else {
      i += 1;
    }
  }
  if (plainStart < line.length) {
    segments.push({ text: line.slice(plainStart), isCode: false });
  }
  return segments;
}

function unescapeLinkLabel(label: string): string {
  return label.replace(/\\([\\[\]])/g, "$1");
}

export function extractBookmarkLinkIds(source: string): number[] {
  const ids: number[] = [];
  const seen = new Set<number>();
  let fence: { marker: "`" | "~"; length: number } | null = null;

  for (const line of source.split("\n")) {
    if (fence) {
      const parsed = parseFenceLine(line);
      if (
        parsed &&
        parsed.marker === fence.marker &&
        parsed.length >= fence.length &&
        parsed.isClosingOnly
      ) {
        fence = null;
      }
      continue;
    }
    const open = parseFenceLine(line);
    if (open && !(open.marker === "`" && open.hasBacktickInfo)) {
      fence = { marker: open.marker, length: open.length };
      continue;
    }

    const plain = splitInlineCodeSegments(line)
      .filter((s) => !s.isCode)
      .map((s) => s.text)
      .join("");

    let rest = plain;
    while (true) {
      const pos = rest.indexOf(BOOKMARK_LINK_PREFIX);
      if (pos < 0) break;
      const after = rest.slice(pos + BOOKMARK_LINK_PREFIX.length);
      const match = /^([1-9]\d*)/.exec(after);
      if (match) {
        const id = Number.parseInt(match[1], 10);
        if (Number.isSafeInteger(id) && id > 0 && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
        rest = after.slice(match[1].length);
      } else {
        rest = after;
      }
    }
  }
  return ids;
}

export function unlinkBookmarkInMarkdown(source: string, bookmarkId: number): string {
  const titlePart = `(?:"[^"\\n]*"|'[^'\\n]*'|\\([^)\\n]*\\))`;
  const inlineLinkRe = new RegExp(
    `\\[((?:\\\\[\\\\[\\]]|[^\\]\\n])+)\\]\\(\\s*<?evermark://bookmark/${bookmarkId}>?(?:\\s+${titlePart})?\\s*\\)`,
    "g",
  );
  const refDefRe = new RegExp(
    `^\\s{0,3}\\[([^\\]]+)\\]:\\s*<?evermark://bookmark/${bookmarkId}>?(?:\\s+${titlePart})?\\s*$`,
  );

  const lines = source.split("\n");
  const matchedRefs = new Set<string>();
  const refDefLineIndices = new Set<number>();

  let fence: { marker: "`" | "~"; length: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      const parsed = parseFenceLine(line);
      if (
        parsed &&
        parsed.marker === fence.marker &&
        parsed.length >= fence.length &&
        parsed.isClosingOnly
      ) {
        fence = null;
      }
      continue;
    }
    const open = parseFenceLine(line);
    if (open && !(open.marker === "`" && open.hasBacktickInfo)) {
      fence = { marker: open.marker, length: open.length };
      continue;
    }
    const defMatch = refDefRe.exec(line);
    if (defMatch) {
      matchedRefs.add(defMatch[1].trim().toLowerCase());
      refDefLineIndices.add(i);
    }
  }

  const out: string[] = [];
  fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (refDefLineIndices.has(i)) continue;
    if (fence) {
      out.push(line);
      const parsed = parseFenceLine(line);
      if (
        parsed &&
        parsed.marker === fence.marker &&
        parsed.length >= fence.length &&
        parsed.isClosingOnly
      ) {
        fence = null;
      }
      continue;
    }
    const open = parseFenceLine(line);
    if (open && !(open.marker === "`" && open.hasBacktickInfo)) {
      out.push(line);
      fence = { marker: open.marker, length: open.length };
      continue;
    }

    const segments = splitInlineCodeSegments(line);
    const updated = segments
      .map((seg) => {
        if (seg.isCode) return seg.text;
        let text = seg.text.replace(inlineLinkRe, (_m, label: string) => unescapeLinkLabel(label));
        if (matchedRefs.size > 0) {
          text = text.replace(
            /\[((?:\\[[\]\\]|[^\]\n])+)\]\[([^\]]*)\]/g,
            (full, label: string, ref: string) => {
              const key = (ref.trim() || label.trim()).toLowerCase();
              return matchedRefs.has(key) ? unescapeLinkLabel(label) : full;
            },
          );
          text = text.replace(/\[((?:\\[[\]\\]|[^\]\n])+)\](?![([\]])/g, (full, label: string) => {
            const key = label.trim().toLowerCase();
            return matchedRefs.has(key) ? unescapeLinkLabel(label) : full;
          });
        }
        return text;
      })
      .join("");
    out.push(updated);
  }
  return out.join("\n");
}

export function annotateBookmarkLinks(
  html: string,
  linkStates?: Record<string, BookmarkLinkState>,
): string {
  if (!linkStates) return html;
  return html.replace(
    /<a\b([^>]*\bhref="evermark:\/\/bookmark\/([1-9]\d*)"[^>]*)>/gi,
    (full, attrs: string, id: string) => {
      const state = linkStates[id];
      if (state === "trashed") {
        return `<a${attrs} data-link-state="trashed" title="Bookmark is in Trash">`;
      }
      if (state === "missing") {
        return `<a${attrs} data-link-state="missing" title="Deleted bookmark · Click to unlink">`;
      }
      return full;
    },
  );
}

export function renderMarkdown(
  source: string,
  options?: { interactiveTasks?: boolean; linkStates?: Record<string, BookmarkLinkState> },
): string {
  if (!source.trim()) return "";
  const rawHtml = marked.parse(source, { async: false }) as string;
  const clean = DOMPurify.sanitize(rawHtml, { ALLOWED_URI_REGEXP });
  const annotated = annotateBookmarkLinks(clean, options?.linkStates);
  if (!options?.interactiveTasks) return annotated;
  return annotated.replace(/<input\b([^>]*\btype="checkbox"[^>]*)>/gi, (_match, attrs: string) => {
    const enabledAttrs = attrs.replace(/\s+disabled(?:="[^"]*")?/gi, "");
    return `<input${enabledAttrs} class="task-checkbox">`;
  });
}

const TASK_LINE_RE = /^(\s*(?:>\s*)*(?:[-*+]|\d+\.)\s+\[)([ xX])(\])/;
const FENCE_RE = /^\s*(```|~~~)/;

export function toggleTaskAtIndex(source: string, targetIndex: number): string {
  if (targetIndex < 0) return source;
  const lines = source.split("\n");
  let inFence = false;
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = TASK_LINE_RE.exec(line);
    if (!match) continue;
    if (seen === targetIndex) {
      const nextMark = match[2] === " " ? "x" : " ";
      lines[i] = `${match[1]}${nextMark}${match[3]}${line.slice(match[0].length)}`;
      return lines.join("\n");
    }
    seen += 1;
  }
  return source;
}

export function wrapSelection(
  text: string,
  start: number,
  end: number,
  before: string,
  after: string,
  placeholder: string,
): { value: string; selectionStart: number; selectionEnd: number } {
  const selected = text.slice(start, end);
  const inner = selected || placeholder;
  const value = `${text.slice(0, start)}${before}${inner}${after}${text.slice(end)}`;
  const selectionStart = start + before.length;
  const selectionEnd = selectionStart + inner.length;
  return { value, selectionStart, selectionEnd };
}
