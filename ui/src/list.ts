import { els, resetDeleteConfirm, setStatus, state } from "./state";
import type { BookmarkRow } from "./types";
import { formatDate, monogramChar, resolveBookmarkIconSrc, svgIcon } from "./utils";

export interface ListCallbacks {
  renderSidebar: () => void;
  refreshBookmarks: () => Promise<void>;
  renderInspector: () => void;
  importViaDialog: () => Promise<void>;
  openUrl: (url: string) => Promise<void>;
  toggleTagFilter: (tag: string) => void;
  clearFilters: () => void;
}

export function renderLensBar(cb: ListCallbacks): void {
  const chips: Array<{ label: string; onClick: () => void }> = [];
  if (state.filter.collection.type === "folder") {
    const folderId = state.filter.collection.value;
    const f = state.folders.find((x) => x.id === folderId);
    if (f) {
      chips.push({
        label: `folder:${f.name} ×`,
        onClick: () => {
          state.filter.collection = { type: "all" };
          cb.renderSidebar();
          void cb.refreshBookmarks();
        },
      });
    }
  }
  if (state.filter.domain) {
    chips.push({
      label: `site:${state.filter.domain} ×`,
      onClick: () => {
        state.filter.domain = null;
        void cb.refreshBookmarks();
      },
    });
  }
  for (const tag of state.filter.tags) {
    chips.push({
      label: `#${tag} ×`,
      onClick: () => cb.toggleTagFilter(tag),
    });
  }

  if (chips.length === 0) {
    els.lensBar.classList.add("hidden");
    return;
  }

  els.lensBar.classList.remove("hidden");
  const frag = document.createDocumentFragment();
  for (const c of chips) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lens-chip";
    btn.textContent = c.label;
    btn.addEventListener("click", c.onClick);
    frag.appendChild(btn);
  }
  els.lensChips.replaceChildren(frag);
}

export function buildRowIcon(bm: BookmarkRow): HTMLImageElement | HTMLSpanElement {
  const iconSrc = resolveBookmarkIconSrc(bm, state.dbGeneration);
  if (iconSrc) {
    const img = document.createElement("img");
    img.className = "bm-favicon";
    img.src = iconSrc;
    img.alt = "";
    img.loading = "lazy";
    img.addEventListener("error", () => {
      const mono = document.createElement("span");
      mono.className = "bm-monogram";
      mono.textContent = monogramChar(bm.domain, bm.title);
      img.replaceWith(mono);
    });
    return img;
  }
  const mono = document.createElement("span");
  mono.className = "bm-monogram";
  mono.textContent = monogramChar(bm.domain, bm.title);
  return mono;
}

export function renderStageHeader(): void {
  if (!els.stageTitle) return;
  let title = "All Bookmarks";
  let breadcrumb = "";
  const col = state.filter.collection;
  if (col.type === "unfiled") {
    title = "Unfiled";
  } else if (col.type === "untagged") {
    title = "Untagged";
  } else if (col.type === "recent") {
    title = "Recent";
  } else if (col.type === "folder") {
    const folder = state.folders.find((f) => f.id === col.value);
    if (folder) {
      title = folder.name;
      const parts: string[] = [];
      let cursor = folder.parentId;
      let guard = 0;
      while (cursor != null && guard < 16) {
        guard += 1;
        const parent = state.folders.find((f) => f.id === cursor);
        if (!parent) break;
        parts.unshift(parent.name);
        cursor = parent.parentId;
      }
      if (parts.length > 0) breadcrumb = parts.join(" / ");
    }
  }
  els.stageTitle.textContent = title;
  if (els.stageBreadcrumb) {
    els.stageBreadcrumb.textContent = breadcrumb;
    els.stageBreadcrumb.classList.toggle("hidden", !breadcrumb);
  }
  if (els.stageCountPill) {
    const n = state.bookmarks.length;
    els.stageCountPill.textContent = `${n} ${n === 1 ? "link" : "links"}`;
  }
}

export function syncSelection(cb: ListCallbacks): void {
  els.btnInspect.setAttribute("aria-pressed", String(state.inspectorMode === "edit"));
  const prev = els.listContainer.querySelector<HTMLElement>(".bm-row.selected");
  const next = els.listContainer.children[state.selectedIndex];
  if (prev && prev !== next) {
    prev.classList.remove("selected");
    prev.setAttribute("aria-selected", "false");
  }
  if (next?.classList.contains("bm-row")) {
    next.classList.add("selected");
    next.setAttribute("aria-selected", "true");
  }
  cb.renderInspector();
}

function buildBookmarkRow(
  bm: BookmarkRow,
  ix: number,
  cb: ListCallbacks,
  animate: boolean,
): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "bm-row";
  if (animate) {
    row.classList.add("animate-in");
    row.style.setProperty("--stagger-i", String(ix));
  }
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", String(ix === state.selectedIndex));
  row.draggable = true;
  row.addEventListener("dragstart", (e) => {
    state.draggingBookmarkId = bm.id;
    state.draggingFolderId = null;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-bookmarks-item", String(bm.id));
    }
  });
  row.addEventListener("dragend", () => {
    state.draggingBookmarkId = null;
    for (const el of document.querySelectorAll(".drop-target")) {
      el.classList.remove("drop-target");
    }
  });
  if (ix === state.selectedIndex) row.classList.add("selected");

  const main = document.createElement("div");
  main.className = "bm-main";
  const textWrap = document.createElement("div");
  textWrap.className = "bm-row-text";
  const title = document.createElement("span");
  title.className = "bm-title";
  title.textContent = bm.title.trim() || bm.url;
  const subline = document.createElement("span");
  subline.className = "bm-subline";
  const subParts: string[] = [];
  if (bm.domain) subParts.push(bm.domain);
  if (bm.folderPath) subParts.push(bm.folderPath);
  const added = formatDate(bm.dateAdded);
  if (added) subParts.push(added);
  subline.textContent = subParts.join(" · ");
  textWrap.append(title, subline);
  main.append(buildRowIcon(bm), textWrap);

  const meta = document.createElement("div");
  meta.className = "bm-meta";

  for (const tag of bm.tags.slice(0, 3)) {
    const tBtn = document.createElement("button");
    tBtn.type = "button";
    tBtn.className = "chip-btn tag-chip";
    tBtn.textContent = tag;
    tBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      cb.toggleTagFilter(tag);
    });
    meta.appendChild(tBtn);
  }

  const quick = document.createElement("div");
  quick.className = "bm-quick-actions";
  const copyQ = document.createElement("button");
  copyQ.type = "button";
  copyQ.className = "quick-act-btn";
  copyQ.title = "Copy URL";
  copyQ.appendChild(svgIcon("ic-copy", "ico ico-sm"));
  copyQ.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(bm.url);
      setStatus(`Copied ${bm.domain || "URL"}`);
    } catch (err) {
      setStatus(`Copy failed: ${err}`);
    }
  });
  const openQ = document.createElement("button");
  openQ.type = "button";
  openQ.className = "quick-act-btn";
  openQ.title = "Open link";
  openQ.appendChild(svgIcon("ic-external", "ico ico-sm"));
  openQ.addEventListener("click", (e) => {
    e.stopPropagation();
    void cb.openUrl(bm.url);
  });
  quick.append(copyQ, openQ);
  meta.appendChild(quick);

  row.append(main, meta);
  row.addEventListener("click", () => {
    if (state.selectedIndex === ix && state.inspectorMode === "edit") {
      state.inspectorMode = "closed";
    } else {
      if (state.selectedIndex !== ix) resetDeleteConfirm();
      state.selectedIndex = ix;
      state.inspectorMode = "edit";
    }
    state.iconPopoverOpen = false;
    state.coverPopoverOpen = false;
    syncSelection(cb);
  });
  row.addEventListener("dblclick", () => {
    void cb.openUrl(bm.url);
  });
  return row;
}

export function updateRowInList(bookmarkId: number, cb: ListCallbacks): void {
  const ix = state.bookmarks.findIndex((b) => b.id === bookmarkId);
  if (ix < 0) {
    cb.renderInspector();
    return;
  }
  const existing = els.listContainer.children[ix];
  if (existing?.classList.contains("bm-row")) {
    existing.replaceWith(buildBookmarkRow(state.bookmarks[ix], ix, cb, false));
  }
  cb.renderInspector();
}

export function renderMain(cb: ListCallbacks): void {
  renderStageHeader();
  renderLensBar(cb);
  els.btnInspect.setAttribute("aria-pressed", String(state.inspectorMode === "edit"));

  if (state.bookmarks.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const emblem = document.createElement("div");
    emblem.className = "empty-emblem";
    emblem.appendChild(svgIcon(state.totalCount === 0 ? "ic-bookmark" : "ic-search", "ico ico-lg"));
    const title = document.createElement("h3");
    title.className = "empty-title";
    const msg = document.createElement("p");
    msg.className = "empty-subtitle";
    const action = document.createElement("button");
    action.type = "button";

    if (state.totalCount === 0) {
      title.textContent = "Your archive is empty";
      msg.textContent =
        "Import a Firefox JSON or Netscape HTML export, or drop a file anywhere on this window.";
      action.className = "btn btn-primary";
      action.textContent = "Import Bookmarks…";
      action.addEventListener("click", () => {
        void cb.importViaDialog();
      });
    } else {
      title.textContent = "No matching bookmarks";
      msg.textContent = "Try adjusting your search query or clearing the active filters.";
      action.className = "btn btn-ghost";
      action.textContent = "Clear filters";
      action.addEventListener("click", cb.clearFilters);
    }

    empty.append(emblem, title, msg, action);
    els.listContainer.replaceChildren(empty);
    cb.renderInspector();
    return;
  }

  const frag = document.createDocumentFragment();
  state.bookmarks.forEach((bm, ix) => {
    frag.appendChild(buildBookmarkRow(bm, ix, cb, ix < 18));
  });

  els.listContainer.replaceChildren(frag);
  cb.renderInspector();
}
