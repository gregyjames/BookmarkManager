export function isHttpUrl(url) {
  return typeof url === "string" && (url.startsWith("http://") || url.startsWith("https://"));
}

export function sanitizeIconUri(uri) {
  if (typeof uri !== "string") return null;
  if (uri.startsWith("http://") || uri.startsWith("https://") || uri.startsWith("data:image/")) {
    return uri;
  }
  return null;
}

export function parseTags(raw) {
  return String(raw ?? "")
    .split(",")
    .map((s) => s.trim().replace(/^#/, ""))
    .filter(Boolean);
}

export function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function formatBlockquote(selection, maxLength = 4000) {
  const normalized = String(selection ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
  if (!normalized) return "";

  const text =
    normalized.length > maxLength ? `${normalized.slice(0, maxLength).trimEnd()}…` : normalized;

  return text
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
}

export function appendQuoteToNotes(existingNotes, selection) {
  const quote = formatBlockquote(selection);
  if (!quote) return existingNotes ?? "";
  const current = existingNotes ?? "";
  if (current.trim().length > 0) {
    return `${current.trimEnd()}\n\n${quote}`;
  }
  return quote;
}
