import { els, resetDeleteConfirm, selectedBookmark, setStatus, state } from "./state";
import { tauri } from "./tauri";
import type { UpdateBookmarkInput } from "./types";
import {
  allFolderPaths,
  domainFromUrl,
  formatDate,
  monogramChar,
  resolveBookmarkIconSrc,
  svgIcon,
} from "./utils";

export interface InspectorCallbacks {
  reloadAll: () => Promise<void>;
  refreshOverview: () => Promise<void>;
  refreshBookmarks: () => Promise<void>;
  updateRow: (bookmarkId: number) => void;
  syncSelection: () => void;
  openUrl: (url: string) => Promise<void>;
  copySelectedUrl: () => Promise<void>;
}

const thumbnailCache = new Map<number, string | null>();

export function clearThumbnailCache(): void {
  thumbnailCache.clear();
}

export function populateFolderSelect(selectedId: number | null): void {
  els.inspFolder.innerHTML = "";
  const unfiled = document.createElement("option");
  unfiled.value = "";
  unfiled.textContent = "Unfiled";
  els.inspFolder.appendChild(unfiled);

  for (const f of allFolderPaths(state.folders)) {
    const opt = document.createElement("option");
    opt.value = String(f.id);
    opt.textContent = f.path;
    els.inspFolder.appendChild(opt);
  }
  els.inspFolder.value = selectedId == null ? "" : String(selectedId);
}

export function renderSwatch(iconUri: string | null, domain: string, title: string): void {
  if (iconUri) {
    els.iconSwatchImg.src = iconUri;
    els.iconSwatchImg.classList.remove("hidden");
    els.iconSwatchMono.classList.add("hidden");
    els.iconSwatchImg.onerror = () => {
      els.iconSwatchImg.classList.add("hidden");
      els.iconSwatchMono.textContent = monogramChar(domain, title);
      els.iconSwatchMono.classList.remove("hidden");
    };
  } else {
    els.iconSwatchImg.classList.add("hidden");
    els.iconSwatchMono.textContent = monogramChar(domain, title);
    els.iconSwatchMono.classList.remove("hidden");
  }
}

export function renderTagSuggestions(cb: InspectorCallbacks): void {
  const query = els.inspTagInput.value.trim().replace(/^#/, "").toLowerCase();
  const currentTags =
    state.inspectorMode === "create" ? state.draft.tags : (selectedBookmark()?.tags ?? []);
  const matches = state.tags
    .map((t) => t.name)
    .filter(
      (name) =>
        !currentTags.some((c) => c.toLowerCase() === name.toLowerCase()) &&
        (!query || name.toLowerCase().includes(query)),
    )
    .slice(0, 6);

  if (matches.length === 0 || (!query && document.activeElement !== els.inspTagInput)) {
    els.tagSuggestions.classList.add("hidden");
    return;
  }

  els.tagSuggestions.innerHTML = "";
  for (const name of matches) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tag-suggestion";
    btn.textContent = name;
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      void addTagFromInspector(name, cb);
    });
    els.tagSuggestions.appendChild(btn);
  }
  els.tagSuggestions.classList.remove("hidden");
}

export function renderCover(thumbnailUri: string | null): void {
  if (thumbnailUri) {
    els.inspCoverImg.src = thumbnailUri;
    els.coverFrame.classList.remove("hidden");
    els.btnCoverRemove.classList.remove("hidden");
    els.btnCoverFetch.textContent = "Refresh cover";
    els.inspCoverImg.onerror = () => {
      els.coverFrame.classList.add("hidden");
    };
  } else {
    els.inspCoverImg.removeAttribute("src");
    els.coverFrame.classList.add("hidden");
    els.btnCoverRemove.classList.add("hidden");
    els.btnCoverFetch.textContent = "Fetch cover";
  }
}

export function renderInspector(cb: InspectorCallbacks): void {
  els.iconPopover.classList.toggle("hidden", !state.iconPopoverOpen);
  els.iconSwatch.setAttribute("aria-expanded", String(state.iconPopoverOpen));
  els.coverUrlPopover.classList.toggle("hidden", !state.coverPopoverOpen);
  els.inspUrlError.classList.add("hidden");

  if (state.inspectorMode === "closed") {
    els.inspector.classList.remove("open");
    return;
  }

  if (state.inspectorMode === "create") {
    els.inspector.classList.add("open");
    els.inspectorHeading.textContent = "NEW BOOKMARK";
    els.inspEditActions.classList.add("hidden");
    els.inspCreateActions.classList.remove("hidden");
    els.inspTimestamps.textContent = "";

    els.inspTitle.value = state.draft.title;
    els.inspUrl.value = state.draft.url;
    els.inspDomain.textContent = domainFromUrl(state.draft.url) || "Paste a URL below";
    populateFolderSelect(state.draft.folderId);
    renderSwatch(state.draft.iconUri, domainFromUrl(state.draft.url), state.draft.title);
    renderCover(state.draft.thumbnailUri);
    els.iconUrlInput.value = state.draft.iconUri ?? "";
    if (document.activeElement !== els.coverUrlInput) {
      els.coverUrlInput.value = state.draft.thumbnailUri ?? "";
    }

    els.inspTags.innerHTML = "";
    for (const tag of state.draft.tags) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "peek-tag";
      const label = document.createElement("span");
      label.textContent = tag;
      chip.append(label, svgIcon("ic-x", "ico tag-x"));
      chip.addEventListener("click", () => {
        state.draft.tags = state.draft.tags.filter((t) => t !== tag);
        renderInspector(cb);
      });
      els.inspTags.appendChild(chip);
    }
    renderTagSuggestions(cb);
    return;
  }

  const bm = selectedBookmark();
  if (!bm) {
    els.inspector.classList.remove("open");
    return;
  }

  els.inspector.classList.add("open");
  els.inspectorHeading.textContent = "INSPECTOR";
  els.inspEditActions.classList.remove("hidden");
  els.inspCreateActions.classList.add("hidden");

  els.inspTitle.value = bm.title;
  els.inspUrl.value = bm.url;
  els.inspDomain.textContent = bm.domain || "—";
  populateFolderSelect(bm.folderId);
  renderSwatch(resolveBookmarkIconSrc(bm, state.dbGeneration), bm.domain, bm.title);
  els.iconUrlInput.value = bm.iconUri ?? "";
  if (!bm.hasThumbnail) {
    renderCover(null);
    if (document.activeElement !== els.coverUrlInput) {
      els.coverUrlInput.value = "";
    }
  } else if (thumbnailCache.has(bm.id)) {
    const cached = thumbnailCache.get(bm.id) ?? null;
    renderCover(cached);
    if (document.activeElement !== els.coverUrlInput) {
      els.coverUrlInput.value = cached ?? "";
    }
  } else {
    renderCover(null);
    if (document.activeElement !== els.coverUrlInput) {
      els.coverUrlInput.value = "";
    }
    const targetId = bm.id;
    tauri
      .getBookmarkThumbnail(targetId)
      .then((uri) => {
        thumbnailCache.set(targetId, uri);
        if (state.inspectorMode === "edit" && selectedBookmark()?.id === targetId) {
          renderCover(uri);
          if (document.activeElement !== els.coverUrlInput) {
            els.coverUrlInput.value = uri ?? "";
          }
        }
      })
      .catch(() => {});
  }

  els.inspTags.innerHTML = "";
  for (const tag of bm.tags) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "peek-tag";
    const label = document.createElement("span");
    label.textContent = tag;
    chip.append(label, svgIcon("ic-x", "ico tag-x"));
    chip.addEventListener("click", async () => {
      await tauri.removeTag(bm.id, tag);
      if (state.filter.collection.type === "untagged" || state.filter.tags.length > 0) {
        await cb.reloadAll();
        return;
      }
      bm.tags = bm.tags.filter((t) => t !== tag);
      cb.updateRow(bm.id);
      await cb.refreshOverview();
    });
    els.inspTags.appendChild(chip);
  }

  const parts: string[] = [];
  const added = formatDate(bm.dateAdded);
  const edited = formatDate(bm.lastModified);
  if (added) parts.push(`Added ${added}`);
  if (edited && edited !== added) parts.push(`Edited ${edited}`);
  els.inspTimestamps.textContent = parts.join("  ·  ");
  renderTagSuggestions(cb);
}

export async function saveEditPatch(
  cb: InspectorCallbacks,
  overrides: Partial<UpdateBookmarkInput> = {},
  statusPrefix = "Saved",
): Promise<void> {
  if (state.inspectorMode !== "edit") return;
  const bm = selectedBookmark();
  if (!bm) return;

  const input: UpdateBookmarkInput = {
    title: overrides.title !== undefined ? overrides.title : els.inspTitle.value.trim(),
    url: overrides.url !== undefined ? overrides.url : els.inspUrl.value.trim(),
    folderId:
      overrides.folderId !== undefined
        ? overrides.folderId
        : els.inspFolder.value
          ? Number(els.inspFolder.value)
          : null,
  };
  if (overrides.iconUri !== undefined) {
    input.iconUri = overrides.iconUri;
  }
  if (overrides.thumbnailUri !== undefined) {
    input.thumbnailUri = overrides.thumbnailUri;
  }

  try {
    const propagated = await tauri.updateBookmark(bm.id, input);
    els.inspUrlError.classList.add("hidden");
    const host = domainFromUrl(input.url) || "same host";
    setStatus(
      propagated > 0 ? `${statusPrefix} (also updated ${propagated} on ${host})` : statusPrefix,
    );
    const folderChanged = input.folderId !== bm.folderId;
    const onlyCoverChanged =
      !folderChanged &&
      input.title === bm.title &&
      input.url === bm.url &&
      overrides.iconUri === undefined;
    const filterMayExclude = Boolean(state.filter.query.trim() || state.filter.domain);
    if (!folderChanged && propagated === 0 && !filterMayExclude) {
      bm.title = input.title;
      bm.url = input.url;
      bm.domain = domainFromUrl(input.url);
      if (overrides.iconUri !== undefined) {
        bm.iconUri = overrides.iconUri;
        bm.iconId = null;
      }
      if (overrides.thumbnailUri !== undefined) {
        bm.hasThumbnail = Boolean(overrides.thumbnailUri);
        thumbnailCache.set(bm.id, overrides.thumbnailUri);
      }
      bm.lastModified = Date.now() * 1000;
      if (onlyCoverChanged) {
        renderInspector(cb);
      } else {
        cb.updateRow(bm.id);
      }
    } else if (!folderChanged) {
      await cb.refreshBookmarks();
    } else {
      await cb.reloadAll();
    }
  } catch (err) {
    els.inspUrlError.textContent = String(err);
    els.inspUrlError.classList.remove("hidden");
  }
}

export async function addTagFromInspector(rawTag: string, cb: InspectorCallbacks): Promise<void> {
  const tag = rawTag.trim().replace(/^#/, "");
  if (!tag) return;

  if (state.inspectorMode === "create") {
    if (!state.draft.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
      state.draft.tags.push(tag);
    }
    els.inspTagInput.value = "";
    renderInspector(cb);
    return;
  }

  const bm = selectedBookmark();
  if (!bm) return;
  await tauri.addTag(bm.id, tag);
  els.inspTagInput.value = "";
  setStatus(`Added tag "${tag}"`);
  if (state.filter.collection.type === "untagged" || state.filter.tags.length > 0) {
    await cb.reloadAll();
    return;
  }
  if (!bm.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
    bm.tags.push(tag);
  }
  cb.updateRow(bm.id);
  await cb.refreshOverview();
}

export function openCreateMode(cb: InspectorCallbacks): void {
  resetDeleteConfirm();
  state.inspectorMode = "create";
  state.iconPopoverOpen = false;
  state.coverPopoverOpen = false;
  state.draft = {
    title: "",
    url: "",
    folderId: state.filter.collection.type === "folder" ? state.filter.collection.value : null,
    iconUri: null,
    thumbnailUri: null,
    tags: [],
  };
  cb.syncSelection();
  els.inspUrl.focus();
}

export async function saveCreate(cb: InspectorCallbacks): Promise<void> {
  const url = els.inspUrl.value.trim();
  const title = els.inspTitle.value.trim();
  const folderId = els.inspFolder.value ? Number(els.inspFolder.value) : null;
  try {
    const hadThumbnail = Boolean(state.draft.thumbnailUri);
    const savedIconUri = state.draft.iconUri;
    const savedTitle = title;
    const savedUrl = url;
    const savedFolderId = folderId;
    const newId = await tauri.createBookmark({
      title,
      url,
      folderId,
      iconUri: savedIconUri,
      thumbnailUri: state.draft.thumbnailUri,
      tags: state.draft.tags,
    });
    state.inspectorMode = "edit";
    state.iconPopoverOpen = false;
    setStatus("Bookmark created");
    await cb.reloadAll();
    const idx = state.bookmarks.findIndex((b) => b.id === newId);
    if (idx >= 0) state.selectedIndex = idx;
    cb.syncSelection();

    if (!hadThumbnail) {
      tauri
        .fetchCoverForUrl(savedUrl)
        .then(async (coverUri) => {
          if (!coverUri) return;
          await tauri.updateBookmark(newId, {
            title: savedTitle,
            url: savedUrl,
            folderId: savedFolderId,
            iconUri: savedIconUri,
            thumbnailUri: coverUri,
          });
          const target = state.bookmarks.find((b) => b.id === newId);
          if (target) {
            target.hasThumbnail = true;
            thumbnailCache.set(newId, coverUri);
            if (selectedBookmark()?.id === newId) {
              renderInspector(cb);
            }
          }
        })
        .catch(() => {});
    }
  } catch (err) {
    els.inspUrlError.textContent = String(err);
    els.inspUrlError.classList.remove("hidden");
  }
}

async function applyCoverUrl(cb: InspectorCallbacks): Promise<void> {
  const raw = els.coverUrlInput.value.trim();
  if (
    raw &&
    !raw.startsWith("http://") &&
    !raw.startsWith("https://") &&
    !raw.startsWith("data:image/")
  ) {
    setStatus("Enter a valid image URL starting with https://, http://, or data:image/");
    return;
  }
  const uri = raw || null;
  state.coverPopoverOpen = false;
  if (state.inspectorMode === "create") {
    state.draft.thumbnailUri = uri;
    renderInspector(cb);
    setStatus(uri ? "Set cover URL" : "Removed cover");
  } else {
    await saveEditPatch(cb, { thumbnailUri: uri }, uri ? "Saved cover URL" : "Removed cover");
  }
}

export function initInspectorListeners(cb: InspectorCallbacks): void {
  els.btnInspect.addEventListener("click", () => {
    state.inspectorMode = state.inspectorMode === "edit" ? "closed" : "edit";
    state.iconPopoverOpen = false;
    state.coverPopoverOpen = false;
    resetDeleteConfirm();
    cb.syncSelection();
  });

  els.btnCloseInspector.addEventListener("click", () => {
    state.inspectorMode = "closed";
    state.iconPopoverOpen = false;
    state.coverPopoverOpen = false;
    resetDeleteConfirm();
    cb.syncSelection();
  });

  els.iconSwatch.addEventListener("click", () => {
    state.iconPopoverOpen = !state.iconPopoverOpen;
    renderInspector(cb);
    if (state.iconPopoverOpen) els.iconUrlInput.focus();
  });

  els.btnIconApply.addEventListener("click", async () => {
    const uri = els.iconUrlInput.value.trim() || null;
    state.iconPopoverOpen = false;
    if (state.inspectorMode === "create") {
      state.draft.iconUri = uri;
      renderInspector(cb);
    } else {
      await saveEditPatch(cb, { iconUri: uri });
    }
  });

  els.btnIconFetch.addEventListener("click", async () => {
    const url = els.inspUrl.value.trim();
    if (!url) {
      setStatus("Enter a URL first");
      return;
    }
    els.btnIconFetch.disabled = true;
    els.btnIconFetch.textContent = "Fetching…";
    try {
      const dataUri = await tauri.fetchIconForUrl(url);
      state.iconPopoverOpen = false;
      if (state.inspectorMode === "create") {
        state.draft.iconUri = dataUri;
        renderInspector(cb);
        setStatus("Fetched icon");
      } else {
        await saveEditPatch(cb, { iconUri: dataUri }, "Fetched icon");
      }
    } catch (err) {
      setStatus(`Icon fetch failed: ${err}`);
    } finally {
      els.btnIconFetch.disabled = false;
      els.btnIconFetch.textContent = "Fetch icon";
    }
  });

  els.btnIconFile.addEventListener("click", async () => {
    try {
      const dataUri = await tauri.pickIconFile();
      if (!dataUri) return;
      state.iconPopoverOpen = false;
      if (state.inspectorMode === "create") {
        state.draft.iconUri = dataUri;
        renderInspector(cb);
      } else {
        await saveEditPatch(cb, { iconUri: dataUri });
      }
    } catch (err) {
      setStatus(`Icon error: ${err}`);
    }
  });

  els.btnIconReset.addEventListener("click", async () => {
    state.iconPopoverOpen = false;
    if (state.inspectorMode === "create") {
      state.draft.iconUri = null;
      renderInspector(cb);
    } else {
      await saveEditPatch(cb, { iconUri: null });
    }
  });

  els.btnCoverFetch.addEventListener("click", async () => {
    const url = els.inspUrl.value.trim();
    if (!url) {
      setStatus("Enter a URL first");
      return;
    }
    els.btnCoverFetch.disabled = true;
    els.btnCoverFetch.textContent = "Fetching…";
    try {
      const coverUri = await tauri.fetchCoverForUrl(url);
      if (state.inspectorMode === "create") {
        state.draft.thumbnailUri = coverUri;
        renderInspector(cb);
        setStatus("Fetched cover");
      } else {
        await saveEditPatch(cb, { thumbnailUri: coverUri }, "Fetched cover");
      }
    } catch (err) {
      setStatus(`Cover fetch failed: ${err}`);
    } finally {
      els.btnCoverFetch.disabled = false;
      renderInspector(cb);
    }
  });

  els.btnCoverUrl.addEventListener("click", () => {
    state.coverPopoverOpen = !state.coverPopoverOpen;
    renderInspector(cb);
    if (state.coverPopoverOpen) {
      els.coverUrlInput.focus();
      els.coverUrlInput.select();
    }
  });

  els.btnCoverApply.addEventListener("click", () => {
    void applyCoverUrl(cb);
  });
  els.coverUrlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void applyCoverUrl(cb);
    }
  });

  els.btnCoverRemove.addEventListener("click", async () => {
    if (state.inspectorMode === "create") {
      state.draft.thumbnailUri = null;
      renderInspector(cb);
    } else {
      await saveEditPatch(cb, { thumbnailUri: null }, "Removed cover");
    }
  });

  els.inspTitle.addEventListener("input", () => {
    if (state.inspectorMode === "create") state.draft.title = els.inspTitle.value;
  });
  els.inspTitle.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      els.inspTitle.blur();
    }
  });
  els.inspTitle.addEventListener("blur", () => {
    if (state.inspectorMode !== "edit") return;
    const bm = selectedBookmark();
    if (bm && els.inspTitle.value.trim() !== bm.title) {
      void saveEditPatch(cb);
    }
  });

  els.inspUrl.addEventListener("input", () => {
    if (state.inspectorMode === "create") {
      state.draft.url = els.inspUrl.value;
      els.inspDomain.textContent = domainFromUrl(state.draft.url) || "Paste a URL below";
    }
  });
  els.inspUrl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (state.inspectorMode === "create") {
        void saveCreate(cb);
      } else {
        els.inspUrl.blur();
      }
    }
  });
  els.inspUrl.addEventListener("blur", () => {
    if (state.inspectorMode !== "edit") return;
    const bm = selectedBookmark();
    if (bm && els.inspUrl.value.trim() !== bm.url) {
      void saveEditPatch(cb);
    }
  });

  els.inspFolder.addEventListener("change", () => {
    const val = els.inspFolder.value ? Number(els.inspFolder.value) : null;
    if (state.inspectorMode === "create") {
      state.draft.folderId = val;
    } else {
      void saveEditPatch(cb, { folderId: val });
    }
  });

  els.inspTagInput.addEventListener("input", () => renderTagSuggestions(cb));
  els.inspTagInput.addEventListener("focus", () => renderTagSuggestions(cb));
  els.inspTagInput.addEventListener("blur", () => {
    setTimeout(() => els.tagSuggestions.classList.add("hidden"), 120);
  });
  els.inspTagInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      void addTagFromInspector(els.inspTagInput.value, cb);
    }
  });

  els.btnCopy.addEventListener("click", () => {
    void cb.copySelectedUrl();
  });
  els.btnOpen.addEventListener("click", () => {
    const bm = selectedBookmark();
    if (bm) void cb.openUrl(bm.url);
  });
  els.btnDelete.addEventListener("click", async () => {
    const bm = selectedBookmark();
    if (!bm) return;
    if (state.confirmingDeleteId !== bm.id) {
      state.confirmingDeleteId = bm.id;
      els.btnDelete.textContent = "Confirm delete";
      els.btnDelete.classList.add("confirming");
      if (state.deleteConfirmTimer != null) clearTimeout(state.deleteConfirmTimer);
      state.deleteConfirmTimer = setTimeout(resetDeleteConfirm, 3000);
      return;
    }
    resetDeleteConfirm();
    await tauri.deleteBookmark(bm.id);
    setStatus("Deleted bookmark");
    await cb.reloadAll();
  });

  els.btnCancelCreate.addEventListener("click", () => {
    state.inspectorMode = "closed";
    state.iconPopoverOpen = false;
    cb.syncSelection();
  });
  els.btnSaveCreate.addEventListener("click", () => {
    void saveCreate(cb);
  });
}
