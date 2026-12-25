import { els } from "./state";
import { cueWelcomePulse, syncSylvaBackdrop } from "./sylva";
import { tauri } from "./tauri";
import type { DbInfo, RecentDbEntry } from "./types";
import { svgIcon } from "./utils";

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

export function recordRecentDb(info: DbInfo): void {
  if (!info?.opened || !info.path) return;
  const existing = loadRecentDbs().filter((r) => r.path !== info.path);
  existing.unshift({ name: info.name, path: info.path });
  saveRecentDbs(existing);
}

export function removeRecentDb(path: string, onSelectDb: (info: DbInfo) => Promise<void>): void {
  saveRecentDbs(loadRecentDbs().filter((r) => r.path !== path));
  renderRecentDbs(onSelectDb);
}

export function renderRecentDbs(onSelectDb: (info: DbInfo) => Promise<void>): void {
  const recents = loadRecentDbs();
  if (!els.recentDbList) return;
  els.recentDbList.innerHTML = "";
  if (recents.length === 0) {
    els.welcomeRecentsEmpty?.classList.remove("hidden");
    els.btnClearRecents?.classList.add("hidden");
    return;
  }
  els.welcomeRecentsEmpty?.classList.add("hidden");
  els.btnClearRecents?.classList.remove("hidden");
  for (const item of recents) {
    const row = document.createElement("div");
    row.className = "welcome-recent-row";
    row.setAttribute("role", "button");
    row.tabIndex = 0;

    const meta = document.createElement("div");
    meta.className = "welcome-recent-meta";
    const name = document.createElement("span");
    name.className = "welcome-recent-name title-4";
    name.textContent = item.name;
    const pathEl = document.createElement("span");
    pathEl.className = "welcome-recent-path caption-5";
    pathEl.textContent = item.path;
    pathEl.title = item.path;
    meta.append(name, pathEl);

    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "welcome-recent-remove";
    rmBtn.title = "Remove from recents";
    rmBtn.setAttribute("aria-label", `Remove ${item.name} from recents`);
    rmBtn.appendChild(svgIcon("ic-x", "ico ico-xs"));
    rmBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeRecentDb(item.path, onSelectDb);
    });

    const openItem = async () => {
      els.welcomeError.classList.add("hidden");
      try {
        const info = await tauri.openDatabasePath(item.path);
        els.welcomeOverlay.classList.add("hidden");
        await onSelectDb(info);
        syncSylvaBackdrop();
      } catch (err) {
        els.welcomeError.textContent = String(err);
        els.welcomeError.classList.remove("hidden");
      }
    };
    row.addEventListener("click", openItem);
    row.addEventListener("pointerenter", cueWelcomePulse);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void openItem();
    });

    row.append(meta, rmBtn);
    els.recentDbList.appendChild(row);
  }
}
