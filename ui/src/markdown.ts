import DOMPurify from "dompurify";
import { marked } from "marked";

marked.setOptions({
  gfm: true,
  breaks: true,
});

export function renderMarkdown(source: string): string {
  if (!source.trim()) return "";
  const rawHtml = marked.parse(source, { async: false }) as string;
  return DOMPurify.sanitize(rawHtml);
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
