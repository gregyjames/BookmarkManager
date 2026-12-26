import DOMPurify from "dompurify";
import { marked } from "marked";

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
  const raw = (title.trim() || url.trim() || `Bookmark ${id}`).replace(/([[\]])/g, "\\$1");
  return `[${raw}](${BOOKMARK_LINK_PREFIX}${id})`;
}

export function renderMarkdown(source: string, options?: { interactiveTasks?: boolean }): string {
  if (!source.trim()) return "";
  const rawHtml = marked.parse(source, { async: false }) as string;
  const clean = DOMPurify.sanitize(rawHtml, { ALLOWED_URI_REGEXP });
  if (!options?.interactiveTasks) return clean;
  return clean.replace(/<input\b([^>]*\btype="checkbox"[^>]*)>/gi, (_match, attrs: string) => {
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
