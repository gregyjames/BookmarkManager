import type { DbInfo, RecentDbEntry } from "./types";

export const RECENT_DBS_KEY = "bookmarks.recentDbs";
const MAX_RECENT_DBS = 6;

export function loadRecentDbs(): RecentDbEntry[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RECENT_DBS_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (r): r is RecentDbEntry =>
        typeof r === "object" &&
        r !== null &&
        typeof (r as RecentDbEntry).path === "string" &&
        (r as RecentDbEntry).path.length > 0 &&
        typeof (r as RecentDbEntry).name === "string" &&
        (r as RecentDbEntry).name.length > 0,
    );
  } catch {
    return [];
  }
}

export function saveRecentDbs(list: RecentDbEntry[]): void {
  localStorage.setItem(RECENT_DBS_KEY, JSON.stringify(list.slice(0, MAX_RECENT_DBS)));
}

export function recordRecentDb(info: DbInfo): RecentDbEntry[] {
  if (!info?.opened || !info.path) return loadRecentDbs();
  const existing = loadRecentDbs().filter((r) => r.path !== info.path);
  existing.unshift({ name: info.name, path: info.path });
  saveRecentDbs(existing);
  return existing.slice(0, MAX_RECENT_DBS);
}

export function removeRecentDbEntry(path: string): RecentDbEntry[] {
  const next = loadRecentDbs().filter((r) => r.path !== path);
  saveRecentDbs(next);
  return next;
}
