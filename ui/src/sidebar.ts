import { els, setStatus, state } from "./state";
import { tauri } from "./tauri";
import type { CollectionFilter } from "./types";
import { allFolderPaths, flattenFolders, subtreeIds, svgIcon } from "./utils";

export interface SidebarCallbacks {
  reloadAll: () => Promise<void>;
  refreshBookmarks: () => Promise<void>;
  toggleTagFilter: (tag: string) => void;
}

export function renderSidebar(cb: SidebarCallbacks): void {
  els.countAll.textContent = String(state.totalCount);
  if (els.countUnfiled) els.countUnfiled.textContent = String(state.unfiledCount);
  els.countUntagged.textContent = String(state.untaggedCount);
  els.countRecent.textContent = String(Math.min(state.totalCount, 100));

  for (const btn of document.querySelectorAll<HTMLElement>("[data-collection]")) {
    btn.classList.toggle("active", state.filter.collection.type === btn.dataset.collection);
  }

  const folderFrag = document.createDocumentFragment();

  if (state.creatingFolder) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "folder-inline-input";
    input.placeholder = "Folder name…";
    input.addEventListener("keydown", async (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const name = input.value.trim();
        if (!name) {
          state.creatingFolder = false;
          renderSidebar(cb);
          return;
        }
        try {
          await tauri.createFolder(null, name);
          state.creatingFolder = false;
          setStatus(`Created folder "${name}"`);
          await cb.reloadAll();
        } catch (err) {
          setStatus(`Create folder failed: ${err}`);
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        state.creatingFolder = false;
        renderSidebar(cb);
      }
    });
    input.addEventListener("blur", () => {
      if (state.creatingFolder) {
        state.creatingFolder = false;
        renderSidebar(cb);
      }
    });
    folderFrag.appendChild(input);
    setTimeout(() => input.focus(), 0);
  }

  for (const f of flattenFolders(state.folders, state.expandedFolders)) {
    const wrap = document.createElement("div");
    wrap.className = "folder-row-wrap";

    if (state.renamingFolderId === f.id) {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "folder-inline-input";
      input.value = f.name;
      input.style.marginLeft = `${f.depth * 12}px`;
      let committed = false;
      const cancel = () => {
        if (committed) return;
        committed = true;
        state.renamingFolderId = null;
        renderSidebar(cb);
      };
      input.addEventListener("keydown", async (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const name = input.value.trim();
          if (!name || name === f.name) {
            cancel();
            return;
          }
          committed = true;
          try {
            await tauri.renameFolder(f.id, name);
            state.renamingFolderId = null;
            setStatus(`Renamed folder to "${name}"`);
            await cb.reloadAll();
          } catch (err) {
            state.renamingFolderId = null;
            setStatus(`Rename failed: ${err}`);
            renderSidebar(cb);
          }
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        }
      });
      input.addEventListener("blur", cancel);
      wrap.appendChild(input);
      folderFrag.appendChild(wrap);
      setTimeout(() => {
        input.focus();
        input.select();
      }, 0);
      continue;
    }

    const row = document.createElement("div");
    row.className = "nav-row";
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    row.draggable = true;
    if (state.filter.collection.type === "folder" && state.filter.collection.value === f.id) {
      row.classList.add("active");
    }
    row.style.paddingLeft = `${8 + f.depth * 12}px`;

    row.addEventListener("dragstart", (e) => {
      state.draggingFolderId = f.id;
      state.draggingBookmarkId = null;
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("application/x-bookmarks-folder", String(f.id));
      }
    });
    row.addEventListener("dragend", () => {
      state.draggingFolderId = null;
      for (const el of document.querySelectorAll(".drop-target")) {
        el.classList.remove("drop-target");
      }
    });
    row.addEventListener("dragover", (e) => {
      if (state.draggingBookmarkId != null) {
        e.preventDefault();
        row.classList.add("drop-target");
      } else if (state.draggingFolderId != null && state.draggingFolderId !== f.id) {
        if (!subtreeIds(state.folders, state.draggingFolderId).has(f.id)) {
          e.preventDefault();
          row.classList.add("drop-target");
        }
      }
    });
    row.addEventListener("dragleave", () => {
      row.classList.remove("drop-target");
    });
    row.addEventListener("drop", async (e) => {
      e.preventDefault();
      row.classList.remove("drop-target");
      const draggedBm = state.draggingBookmarkId;
      const draggedFolder = state.draggingFolderId;
      state.draggingBookmarkId = null;
      state.draggingFolderId = null;

      if (draggedBm != null) {
        try {
          await tauri.moveBookmarkToFolder(draggedBm, f.id);
          setStatus(`Moved bookmark to "${f.name}"`);
          await cb.reloadAll();
        } catch (err) {
          setStatus(`Move failed: ${err}`);
        }
      } else if (draggedFolder != null && draggedFolder !== f.id) {
        try {
          await tauri.moveFolder(draggedFolder, f.id);
          state.expandedFolders.add(f.id);
          setStatus(`Moved folder into "${f.name}"`);
          await cb.reloadAll();
        } catch (err) {
          setStatus(`Move failed: ${err}`);
        }
      }
    });

    const left = document.createElement("span");
    left.className = "nav-left";

    const chev = document.createElement("span");
    chev.className = "chev-btn";
    if (f.hasChildren) {
      chev.appendChild(svgIcon(f.expanded ? "ic-chev-down" : "ic-chev-right", "ico ico-sm"));
      chev.addEventListener("click", (e) => {
        e.stopPropagation();
        if (state.expandedFolders.has(f.id)) {
          state.expandedFolders.delete(f.id);
        } else {
          state.expandedFolders.add(f.id);
        }
        renderSidebar(cb);
      });
    }

    const folderIco = svgIcon("ic-folder", "ico ico-sm");
    const label = document.createElement("span");
    label.className = "nav-label";
    label.textContent = f.name;

    const actions = document.createElement("span");
    actions.className = "folder-actions";

    const moveBtn = document.createElement("button");
    moveBtn.type = "button";
    moveBtn.className = "folder-act-btn";
    moveBtn.title = "Move folder";
    moveBtn.setAttribute("aria-label", `Move ${f.name}`);
    moveBtn.appendChild(svgIcon("ic-move", "ico ico-sm"));
    moveBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.renamingFolderId = null;
      state.deletingFolderId = null;
      state.movingFolderId = state.movingFolderId === f.id ? null : f.id;
      renderSidebar(cb);
    });

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "folder-act-btn";
    renameBtn.title = "Rename folder";
    renameBtn.setAttribute("aria-label", `Rename ${f.name}`);
    renameBtn.appendChild(svgIcon("ic-edit", "ico ico-sm"));
    renameBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.deletingFolderId = null;
      state.movingFolderId = null;
      state.renamingFolderId = f.id;
      renderSidebar(cb);
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "folder-act-btn danger";
    delBtn.title = "Delete folder";
    delBtn.setAttribute("aria-label", `Delete ${f.name}`);
    delBtn.appendChild(svgIcon("ic-x", "ico ico-sm"));
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.renamingFolderId = null;
      state.movingFolderId = null;
      state.deletingFolderId = state.deletingFolderId === f.id ? null : f.id;
      renderSidebar(cb);
    });

    actions.append(moveBtn, renameBtn, delBtn);

    const count = document.createElement("span");
    count.className = "nav-count";
    count.textContent = String(f.bookmarkCount);

    left.append(chev, folderIco, label);
    row.append(left, actions, count);
    row.addEventListener("click", () => {
      state.filter.collection = { type: "folder", value: f.id };
      renderSidebar(cb);
      void cb.refreshBookmarks();
    });
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        state.filter.collection = { type: "folder", value: f.id };
        renderSidebar(cb);
        void cb.refreshBookmarks();
      }
    });
    wrap.appendChild(row);

    if (state.movingFolderId === f.id) {
      const moveBar = document.createElement("div");
      moveBar.className = "folder-move-bar";

      const select = document.createElement("select");
      select.className = "field-input";
      const topOpt = document.createElement("option");
      topOpt.value = "";
      topOpt.textContent = "Top level";
      select.appendChild(topOpt);

      const blocked = subtreeIds(state.folders, f.id);
      for (const dest of allFolderPaths(state.folders)) {
        if (blocked.has(dest.id)) continue;
        const opt = document.createElement("option");
        opt.value = String(dest.id);
        opt.textContent = dest.path;
        select.appendChild(opt);
      }
      select.value = f.parentId == null ? "" : String(f.parentId);

      const actRow = document.createElement("div");
      actRow.className = "folder-move-actions";

      const confirmMove = document.createElement("button");
      confirmMove.type = "button";
      confirmMove.className = "folder-del-btn";
      confirmMove.textContent = "Move";
      confirmMove.addEventListener("click", async () => {
        const newParentId = select.value ? Number(select.value) : null;
        try {
          await tauri.moveFolder(f.id, newParentId);
          state.movingFolderId = null;
          if (newParentId != null) state.expandedFolders.add(newParentId);
          setStatus(`Moved folder "${f.name}"`);
          await cb.reloadAll();
        } catch (err) {
          setStatus(`Move failed: ${err}`);
        }
      });

      const cancelMove = document.createElement("button");
      cancelMove.type = "button";
      cancelMove.className = "btn-link";
      cancelMove.textContent = "Cancel";
      cancelMove.addEventListener("click", () => {
        state.movingFolderId = null;
        renderSidebar(cb);
      });

      actRow.append(confirmMove, cancelMove);
      moveBar.append(select, actRow);
      wrap.appendChild(moveBar);
    }

    if (state.deletingFolderId === f.id) {
      const confirmBar = document.createElement("div");
      confirmBar.className = "folder-delete-confirm";

      const keepBtn = document.createElement("button");
      keepBtn.type = "button";
      keepBtn.className = "folder-del-btn";
      keepBtn.textContent = "Keep links";
      keepBtn.addEventListener("click", async () => {
        try {
          await tauri.deleteFolder(f.id, false);
          state.deletingFolderId = null;
          if (state.filter.collection.type === "folder" && state.filter.collection.value === f.id) {
            state.filter.collection = { type: "all" };
          }
          setStatus(`Deleted folder "${f.name}" (kept links)`);
          await cb.reloadAll();
        } catch (err) {
          setStatus(`Delete failed: ${err}`);
        }
      });

      const purgeBtn = document.createElement("button");
      purgeBtn.type = "button";
      purgeBtn.className = "folder-del-btn danger";
      purgeBtn.textContent = "Delete all";
      purgeBtn.addEventListener("click", async () => {
        try {
          const removed = await tauri.deleteFolder(f.id, true);
          state.deletingFolderId = null;
          if (state.filter.collection.type === "folder") {
            state.filter.collection = { type: "all" };
          }
          setStatus(`Deleted "${f.name}" and ${removed} bookmark(s)`);
          await cb.reloadAll();
        } catch (err) {
          setStatus(`Delete failed: ${err}`);
        }
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-link";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", () => {
        state.deletingFolderId = null;
        renderSidebar(cb);
      });

      confirmBar.append(keepBtn, purgeBtn, cancelBtn);
      wrap.appendChild(confirmBar);
    }

    folderFrag.appendChild(wrap);
  }
  els.folderList.replaceChildren(folderFrag);

  const tagFrag = document.createDocumentFragment();
  for (const t of state.tags.slice(0, 40)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sidebar-tag-pill";
    if (state.filter.tags.some((x) => x.toLowerCase() === t.name.toLowerCase())) {
      btn.classList.add("active");
    }

    const label = document.createElement("span");
    label.className = "nav-label";
    label.textContent = t.name;

    const count = document.createElement("span");
    count.className = "sidebar-tag-count";
    count.textContent = String(t.bookmarkCount);

    btn.append(label, count);
    btn.addEventListener("click", () => cb.toggleTagFilter(t.name));
    tagFrag.appendChild(btn);
  }
  els.tagList.replaceChildren(tagFrag);
}

export function initSidebarListeners(cb: SidebarCallbacks): void {
  for (const btn of document.querySelectorAll<HTMLElement>("[data-collection]")) {
    btn.addEventListener("click", () => {
      const col = btn.dataset.collection;
      if (col === "all" || col === "unfiled" || col === "untagged" || col === "recent") {
        state.filter.collection = { type: col } satisfies CollectionFilter;
        renderSidebar(cb);
        void cb.refreshBookmarks();
      }
    });
  }

  const unfiledBtn = document.querySelector<HTMLElement>('[data-collection="unfiled"]');
  if (unfiledBtn) {
    unfiledBtn.addEventListener("dragover", (e) => {
      if (state.draggingBookmarkId != null) {
        e.preventDefault();
        unfiledBtn.classList.add("drop-target");
      }
    });
    unfiledBtn.addEventListener("dragleave", () => {
      unfiledBtn.classList.remove("drop-target");
    });
    unfiledBtn.addEventListener("drop", async (e) => {
      e.preventDefault();
      unfiledBtn.classList.remove("drop-target");
      const draggedBm = state.draggingBookmarkId;
      state.draggingBookmarkId = null;
      if (draggedBm != null) {
        try {
          await tauri.moveBookmarkToFolder(draggedBm, null);
          setStatus("Moved bookmark to Unfiled");
          await cb.reloadAll();
        } catch (err) {
          setStatus(`Move failed: ${err}`);
        }
      }
    });
  }

  els.btnNewFolder.addEventListener("click", () => {
    state.renamingFolderId = null;
    state.deletingFolderId = null;
    state.movingFolderId = null;
    state.creatingFolder = true;
    renderSidebar(cb);
  });

  if (els.foldersHeader) {
    const header = els.foldersHeader;
    header.addEventListener("dragover", (e) => {
      if (state.draggingFolderId != null) {
        e.preventDefault();
        header.classList.add("drop-target");
      }
    });
    header.addEventListener("dragleave", () => {
      header.classList.remove("drop-target");
    });
    header.addEventListener("drop", async (e) => {
      e.preventDefault();
      header.classList.remove("drop-target");
      const draggedFolder = state.draggingFolderId;
      state.draggingFolderId = null;
      if (draggedFolder != null) {
        try {
          await tauri.moveFolder(draggedFolder, null);
          setStatus("Moved folder to top level");
          await cb.reloadAll();
        } catch (err) {
          setStatus(`Move failed: ${err}`);
        }
      }
    });
  }
}
