import { createMemo, createSelector, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import appIconUrl from "../../app-icon.png";
import {
  autoLockMinutes,
  cycleAutoLock,
  cycleTheme,
  dbInfo,
  dbMenuOpen,
  expandedFolders,
  expandFolder,
  lockVault,
  onDatabaseSwitched,
  openAuthDialog,
  refreshBookmarks,
  reloadAll,
  setCollectionFilter,
  setDbMenuOpen,
  setShortcutsModalOpen,
  setState,
  setStatus,
  state,
  THEME_LABELS,
  themeMode,
  toggleExpandedFolder,
  toggleTagFilter,
} from "../store";
import { tauri } from "../tauri";
import type { CollectionFilter, FlatFolder } from "../types";
import { allFolderPaths, flattenFolders, MOD_KEY, subtreeIds } from "../utils";
import { Icon } from "./Icon";

export function Sidebar() {
  let dbSwitcherRef: HTMLDivElement | undefined;
  const [unfiledDrop, setUnfiledDrop] = createSignal(false);
  const [headerDrop, setHeaderDrop] = createSignal(false);
  const [folderDropId, setFolderDropId] = createSignal<number | null>(null);

  const flatFolders = createMemo(() => flattenFolders(state.folders, expandedFolders()));
  const topTags = createMemo(() => state.tags.slice(0, 40));
  const isActiveFolder = createSelector(() =>
    state.filter.collection.type === "folder" ? state.filter.collection.value : null,
  );

  const dbBadgeIcon = () => {
    const info = dbInfo();
    if (info?.opened && info.encrypted) {
      return info.locked ? "ic-lock" : "ic-unlock";
    }
    return "ic-bookmark";
  };

  const dbSubText = () => {
    const info = dbInfo();
    if (!info?.opened) return "No library open";
    if (info.encrypted && info.locked) return "Encrypted · Locked";
    if (info.encrypted) return "Encrypted";
    return "Local SQLite";
  };

  const selectCollection = (col: CollectionFilter) => {
    setCollectionFilter(col);
    void refreshBookmarks();
  };

  const handleDocClick = (e: MouseEvent) => {
    if (dbSwitcherRef && e.target instanceof Node && !dbSwitcherRef.contains(e.target)) {
      setDbMenuOpen(false);
    }
  };

  const handleDocKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && dbMenuOpen()) {
      setDbMenuOpen(false);
    }
  };

  onMount(() => {
    document.addEventListener("click", handleDocClick);
    document.addEventListener("keydown", handleDocKey);
  });

  onCleanup(() => {
    document.removeEventListener("click", handleDocClick);
    document.removeEventListener("keydown", handleDocKey);
  });

  const handleDbOpen = async () => {
    setDbMenuOpen(false);
    try {
      const info = await tauri.pickAndOpenDatabase();
      if (info) await onDatabaseSwitched(info, "Opened");
    } catch (err) {
      setStatus(`Could not open database: ${err}`);
    }
  };

  const handleDbNew = async () => {
    setDbMenuOpen(false);
    try {
      const info = await tauri.pickAndCreateDatabase();
      if (info) await onDatabaseSwitched(info, "Created");
    } catch (err) {
      setStatus(`Could not create database: ${err}`);
    }
  };

  const handleCompact = async () => {
    setDbMenuOpen(false);
    try {
      await tauri.compactDatabase();
      setStatus("Compacted database");
    } catch (err) {
      setStatus(`Compact failed: ${err}`);
    }
  };

  const handleExportHtml = async () => {
    setDbMenuOpen(false);
    try {
      const stats = await tauri.pickAndExportNetscapeHtml();
      if (stats) {
        setStatus(
          `Exported ${stats.bookmarksExported} bookmarks in ${stats.foldersExported} folders`,
        );
      }
    } catch (err) {
      setStatus(`Export failed: ${err}`);
    }
  };

  const handleCopyToken = async () => {
    try {
      const info = await tauri.getBridgeInfo();
      await navigator.clipboard.writeText(info.token);
      setStatus(`Copied extension token (127.0.0.1:${info.port})`);
    } catch (err) {
      setStatus(`Could not copy token: ${err}`);
    }
  };

  return (
    <aside class="sidebar" aria-label="Collections, folders, and tags">
      <div class="sidebar-drag" data-tauri-drag-region />

      <div class="sidebar-brand" data-tauri-drag-region>
        <span class="sidebar-brand-mark" aria-hidden="true">
          <img class="brand-app-icon" src={appIconUrl} alt="" />
        </span>
        <span class="sidebar-brand-title">Evermark</span>
      </div>

      <div class="sidebar-group">
        <button
          class="nav-row"
          classList={{ active: state.filter.collection.type === "all" }}
          data-collection="all"
          type="button"
          onClick={() => selectCollection({ type: "all" })}
        >
          <span class="nav-left">
            <Icon id="ic-all" />
            <span class="nav-label">All Bookmarks</span>
          </span>
          <span class="nav-count" id="count-all">
            {state.totalCount}
          </span>
        </button>

        <button
          class="nav-row"
          classList={{
            active: state.filter.collection.type === "unfiled",
            "drop-target": unfiledDrop(),
          }}
          data-collection="unfiled"
          type="button"
          onClick={() => selectCollection({ type: "unfiled" })}
          onDragOver={(e) => {
            if (state.draggingBookmarkId != null) {
              e.preventDefault();
              setUnfiledDrop(true);
            }
          }}
          onDragLeave={() => setUnfiledDrop(false)}
          onDrop={async (e) => {
            e.preventDefault();
            setUnfiledDrop(false);
            const draggedBm = state.draggingBookmarkId;
            setState("draggingBookmarkId", null);
            if (draggedBm != null) {
              try {
                await tauri.moveBookmarkToFolder(draggedBm, null);
                setStatus("Moved bookmark to Unfiled");
                await reloadAll();
              } catch (err) {
                setStatus(`Move failed: ${err}`);
              }
            }
          }}
        >
          <span class="nav-left">
            <Icon id="ic-unfiled" />
            <span class="nav-label">Unfiled</span>
          </span>
          <span class="nav-count" id="count-unfiled">
            {state.unfiledCount}
          </span>
        </button>

        <button
          class="nav-row"
          classList={{ active: state.filter.collection.type === "untagged" }}
          data-collection="untagged"
          type="button"
          onClick={() => selectCollection({ type: "untagged" })}
        >
          <span class="nav-left">
            <Icon id="ic-untagged" />
            <span class="nav-label">Untagged</span>
          </span>
          <span class="nav-count" id="count-untagged">
            {state.untaggedCount}
          </span>
        </button>

        <button
          class="nav-row"
          classList={{ active: state.filter.collection.type === "recent" }}
          data-collection="recent"
          type="button"
          onClick={() => selectCollection({ type: "recent" })}
        >
          <span class="nav-left">
            <Icon id="ic-recent" />
            <span class="nav-label">Recent</span>
          </span>
          <span class="nav-count" id="count-recent">
            {Math.min(state.totalCount, 100)}
          </span>
        </button>

        <button
          class="nav-row"
          classList={{ active: state.filter.collection.type === "trash" }}
          data-collection="trash"
          type="button"
          onClick={() => selectCollection({ type: "trash" })}
        >
          <span class="nav-left">
            <Icon id="ic-trash" />
            <span class="nav-label">Trash</span>
          </span>
          <span class="nav-count" id="count-trash">
            {state.trashCount}
          </span>
        </button>
      </div>

      <section class="sidebar-section">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: folder drop target header */}
        <div
          class="section-header-row"
          classList={{ "drop-target": headerDrop() }}
          onDragOver={(e) => {
            if (state.draggingFolderId != null) {
              e.preventDefault();
              setHeaderDrop(true);
            }
          }}
          onDragLeave={() => setHeaderDrop(false)}
          onDrop={async (e) => {
            e.preventDefault();
            setHeaderDrop(false);
            const draggedFolder = state.draggingFolderId;
            setState("draggingFolderId", null);
            if (draggedFolder != null) {
              try {
                await tauri.moveFolder(draggedFolder, null);
                setStatus("Moved folder to top level");
                await reloadAll();
              } catch (err) {
                setStatus(`Move failed: ${err}`);
              }
            }
          }}
        >
          <h2 class="section-heading">FOLDERS</h2>
          <button
            id="btn-new-folder"
            class="section-add-btn"
            type="button"
            title="New folder"
            aria-label="New folder"
            onClick={() =>
              setState({
                renamingFolderId: null,
                deletingFolderId: null,
                movingFolderId: null,
                creatingFolder: true,
              })
            }
          >
            <Icon id="ic-plus" class="ico ico-sm" />
          </button>
        </div>

        <div class="nav-list" id="folder-list">
          <Show when={state.creatingFolder}>
            <input
              type="text"
              class="folder-inline-input"
              placeholder="Folder name…"
              ref={(el) => setTimeout(() => el.focus(), 0)}
              onKeyDown={async (e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  const name = e.currentTarget.value.trim();
                  if (!name) {
                    setState("creatingFolder", false);
                    return;
                  }
                  try {
                    await tauri.createFolder(null, name);
                    setState("creatingFolder", false);
                    setStatus(`Created folder "${name}"`);
                    await reloadAll();
                  } catch (err) {
                    setStatus(`Create folder failed: ${err}`);
                  }
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setState("creatingFolder", false);
                }
              }}
              onBlur={() => setState("creatingFolder", false)}
            />
          </Show>

          <For each={flatFolders()}>
            {(f) => (
              <FolderTreeItem
                folder={f}
                active={isActiveFolder(f.id)}
                dropTarget={folderDropId() === f.id}
                onSetDrop={(active) => setFolderDropId(active ? f.id : null)}
                onSelect={() => selectCollection({ type: "folder", value: f.id })}
              />
            )}
          </For>
        </div>
      </section>

      <section class="sidebar-section sidebar-section-grow">
        <h2 class="section-heading">TAGS</h2>
        <div class="sidebar-tag-cloud" id="tag-list">
          <For each={topTags()}>
            {(t) => {
              const active = () =>
                state.filter.tags.some((x) => x.toLowerCase() === t.name.toLowerCase());
              return (
                <button
                  type="button"
                  class="sidebar-tag-pill"
                  classList={{ active: active() }}
                  onClick={() => toggleTagFilter(t.name)}
                >
                  <span class="nav-label">{t.name}</span>
                  <span class="sidebar-tag-count">{t.bookmarkCount}</span>
                </button>
              );
            }}
          </For>
        </div>
      </section>

      <div class="sidebar-footer">
        <div class="db-switcher" id="db-switcher" ref={dbSwitcherRef}>
          <Show when={dbMenuOpen()}>
            <div id="db-menu" class="db-menu" role="menu" aria-label="Database actions">
              <div class="db-menu-group">
                <button
                  id="btn-db-open"
                  class="db-menu-item"
                  type="button"
                  role="menuitem"
                  onClick={handleDbOpen}
                >
                  <Icon id="ic-folder" class="ico ico-sm" />
                  <span>Open database…</span>
                </button>
                <button
                  id="btn-db-new"
                  class="db-menu-item"
                  type="button"
                  role="menuitem"
                  onClick={handleDbNew}
                >
                  <Icon id="ic-plus" class="ico ico-sm" />
                  <span>New database…</span>
                </button>
                <button
                  id="btn-db-compact"
                  class="db-menu-item"
                  type="button"
                  role="menuitem"
                  onClick={handleCompact}
                >
                  <Icon id="ic-compact" class="ico ico-sm" />
                  <span>Compact database</span>
                </button>
                <button
                  id="btn-db-export-html"
                  class="db-menu-item"
                  type="button"
                  role="menuitem"
                  onClick={handleExportHtml}
                >
                  <Icon id="ic-export" class="ico ico-sm" />
                  <span>Export HTML…</span>
                </button>
              </div>
              <div class="db-menu-sep" aria-hidden="true" />
              <div class="db-menu-group">
                <button
                  id="btn-db-encrypt"
                  class="db-menu-item"
                  classList={{ hidden: !dbInfo()?.opened || dbInfo()?.encrypted }}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setDbMenuOpen(false);
                    openAuthDialog("encrypt");
                  }}
                >
                  <Icon id="ic-lock" class="ico ico-sm" />
                  <span>Encrypt database…</span>
                </button>
                <button
                  id="btn-db-lock"
                  class="db-menu-item"
                  classList={{
                    hidden: !dbInfo()?.opened || !dbInfo()?.encrypted || dbInfo()?.locked,
                  }}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setDbMenuOpen(false);
                    void lockVault();
                  }}
                >
                  <Icon id="ic-lock" class="ico ico-sm" />
                  <span>Lock database</span>
                  <span class="db-menu-kbd">{`${MOD_KEY}L`}</span>
                </button>
                <button
                  id="btn-db-change-pass"
                  class="db-menu-item"
                  classList={{
                    hidden: !dbInfo()?.opened || !dbInfo()?.encrypted || dbInfo()?.locked,
                  }}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setDbMenuOpen(false);
                    openAuthDialog("change");
                  }}
                >
                  <Icon id="ic-key" class="ico ico-sm" />
                  <span>Change passphrase…</span>
                </button>
                <button
                  id="btn-db-autolock"
                  class="db-menu-item"
                  classList={{
                    hidden: !dbInfo()?.opened || !dbInfo()?.encrypted || dbInfo()?.locked,
                  }}
                  type="button"
                  role="menuitem"
                  onClick={cycleAutoLock}
                >
                  <Icon id="ic-recent" class="ico ico-sm" />
                  <span>Auto-lock</span>
                  <span id="db-autolock-val" class="db-menu-kbd">
                    {autoLockMinutes() > 0 ? `${autoLockMinutes()}m` : "Off"}
                  </span>
                </button>
                <button
                  id="btn-db-decrypt"
                  class="db-menu-item"
                  classList={{ hidden: !dbInfo()?.opened || !dbInfo()?.encrypted }}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setDbMenuOpen(false);
                    openAuthDialog("decrypt");
                  }}
                >
                  <Icon id="ic-unlock" class="ico ico-sm" />
                  <span>Decrypt database…</span>
                </button>
              </div>
            </div>
          </Show>

          <button
            id="btn-db-trigger"
            class="db-trigger"
            type="button"
            aria-haspopup="menu"
            aria-expanded={dbMenuOpen()}
            title="Database options"
            onClick={(e) => {
              e.stopPropagation();
              setDbMenuOpen(!dbMenuOpen());
            }}
          >
            <span id="db-lock-badge" class="db-lock-badge" aria-hidden="true">
              <Icon id={dbBadgeIcon()} class="ico ico-sm" />
            </span>
            <span class="db-trigger-text">
              <span class="db-name" id="db-name" title={dbInfo()?.path || ""}>
                {dbInfo()?.name ?? "No database"}
              </span>
              <span class="db-sub" id="db-sub">
                {dbSubText()}
              </span>
            </span>
            <Icon id="ic-chev-up-down" class="ico ico-sm db-trigger-chev" />
          </button>
        </div>

        <div class="footer-utility-row">
          <button
            id="btn-ext-token"
            class="footer-btn"
            type="button"
            title="Copy token for browser extension"
            onClick={handleCopyToken}
          >
            <Icon id="ic-key" class="ico ico-sm" />
            <span>Token</span>
          </button>
          <button
            id="btn-theme"
            class="footer-btn"
            type="button"
            title="Switch color theme"
            onClick={cycleTheme}
          >
            <Icon id="ic-theme" class="ico ico-sm" />
            <span id="btn-theme-label">{THEME_LABELS[themeMode()]}</span>
          </button>
          <button
            id="btn-shortcuts"
            class="footer-btn footer-btn-icon tip-host"
            type="button"
            aria-label="Keyboard shortcuts"
            onClick={() => setShortcutsModalOpen(true)}
          >
            <Icon id="ic-help" class="ico ico-sm" />
            <span class="ui-tip ui-tip-top ui-tip-right" aria-hidden="true">
              <span>Shortcuts</span>
              <span class="kbd-hint">?</span>
            </span>
          </button>
        </div>
      </div>
    </aside>
  );
}

function FolderTreeItem(props: {
  folder: FlatFolder;
  active: boolean;
  dropTarget: boolean;
  onSetDrop: (active: boolean) => void;
  onSelect: () => void;
}) {
  let committed = false;
  let moveSelectRef: HTMLSelectElement | undefined;

  const moveOptions = createMemo(() => {
    const blocked = subtreeIds(state.folders, props.folder.id);
    return allFolderPaths(state.folders).filter((d) => !blocked.has(d.id));
  });

  const cancelRename = () => {
    if (committed) return;
    committed = true;
    setState("renamingFolderId", null);
  };

  return (
    <div class="folder-row-wrap">
      <Show
        when={state.renamingFolderId === props.folder.id}
        fallback={
          <div
            class="nav-row"
            classList={{ active: props.active, "drop-target": props.dropTarget }}
            role="treeitem"
            aria-selected={props.active}
            tabIndex={0}
            draggable={true}
            style={{ "padding-left": `${8 + props.folder.depth * 12}px` }}
            onDragStart={(e) => {
              setState({ draggingFolderId: props.folder.id, draggingBookmarkId: null });
              if (e.dataTransfer) {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("application/x-bookmarks-folder", String(props.folder.id));
              }
            }}
            onDragEnd={() => {
              setState("draggingFolderId", null);
              props.onSetDrop(false);
            }}
            onDragOver={(e) => {
              if (state.draggingBookmarkId != null) {
                e.preventDefault();
                props.onSetDrop(true);
              } else if (
                state.draggingFolderId != null &&
                state.draggingFolderId !== props.folder.id &&
                !subtreeIds(state.folders, state.draggingFolderId).has(props.folder.id)
              ) {
                e.preventDefault();
                props.onSetDrop(true);
              }
            }}
            onDragLeave={() => props.onSetDrop(false)}
            onDrop={async (e) => {
              e.preventDefault();
              props.onSetDrop(false);
              const draggedBm = state.draggingBookmarkId;
              const draggedFolder = state.draggingFolderId;
              setState({ draggingBookmarkId: null, draggingFolderId: null });

              if (draggedBm != null) {
                try {
                  await tauri.moveBookmarkToFolder(draggedBm, props.folder.id);
                  setStatus(`Moved bookmark to "${props.folder.name}"`);
                  await reloadAll();
                } catch (err) {
                  setStatus(`Move failed: ${err}`);
                }
              } else if (draggedFolder != null && draggedFolder !== props.folder.id) {
                try {
                  await tauri.moveFolder(draggedFolder, props.folder.id);
                  expandFolder(props.folder.id);
                  setStatus(`Moved folder into "${props.folder.name}"`);
                  await reloadAll();
                } catch (err) {
                  setStatus(`Move failed: ${err}`);
                }
              }
            }}
            onClick={props.onSelect}
            onKeyDown={(e) => {
              if (e.key === "Enter") props.onSelect();
            }}
          >
            <span class="nav-left">
              <Show when={props.folder.hasChildren} fallback={<span class="chev-btn" />}>
                <button
                  type="button"
                  class="chev-btn"
                  aria-label="Toggle folder"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleExpandedFolder(props.folder.id);
                  }}
                >
                  <Icon
                    id={props.folder.expanded ? "ic-chev-down" : "ic-chev-right"}
                    class="ico ico-sm"
                  />
                </button>
              </Show>
              <Icon id="ic-folder" class="ico ico-sm" />
              <span class="nav-label">{props.folder.name}</span>
            </span>

            <span class="folder-actions">
              <button
                type="button"
                class="folder-act-btn"
                title="Move folder"
                aria-label={`Move ${props.folder.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setState({
                    renamingFolderId: null,
                    deletingFolderId: null,
                    movingFolderId:
                      state.movingFolderId === props.folder.id ? null : props.folder.id,
                  });
                }}
              >
                <Icon id="ic-move" class="ico ico-sm" />
              </button>
              <button
                type="button"
                class="folder-act-btn"
                title="Rename folder"
                aria-label={`Rename ${props.folder.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setState({
                    deletingFolderId: null,
                    movingFolderId: null,
                    renamingFolderId: props.folder.id,
                  });
                }}
              >
                <Icon id="ic-edit" class="ico ico-sm" />
              </button>
              <button
                type="button"
                class="folder-act-btn danger"
                title="Delete folder"
                aria-label={`Delete ${props.folder.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setState({
                    renamingFolderId: null,
                    movingFolderId: null,
                    deletingFolderId:
                      state.deletingFolderId === props.folder.id ? null : props.folder.id,
                  });
                }}
              >
                <Icon id="ic-x" class="ico ico-sm" />
              </button>
            </span>

            <span class="nav-count">{props.folder.bookmarkCount}</span>
          </div>
        }
      >
        <input
          type="text"
          class="folder-inline-input"
          value={props.folder.name}
          style={{ "margin-left": `${props.folder.depth * 12}px` }}
          ref={(el) => {
            committed = false;
            setTimeout(() => {
              el.focus();
              el.select();
            }, 0);
          }}
          onKeyDown={async (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              const name = e.currentTarget.value.trim();
              if (!name || name === props.folder.name) {
                cancelRename();
                return;
              }
              committed = true;
              try {
                await tauri.renameFolder(props.folder.id, name);
                setState("renamingFolderId", null);
                setStatus(`Renamed folder to "${name}"`);
                await reloadAll();
              } catch (err) {
                setState("renamingFolderId", null);
                setStatus(`Rename failed: ${err}`);
              }
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancelRename();
            }
          }}
          onBlur={cancelRename}
        />
      </Show>

      <Show when={state.movingFolderId === props.folder.id}>
        <div class="folder-move-bar">
          <select
            class="field-input"
            ref={moveSelectRef}
            value={props.folder.parentId == null ? "" : String(props.folder.parentId)}
          >
            <option value="">Top level</option>
            <For each={moveOptions()}>
              {(dest) => <option value={String(dest.id)}>{dest.path}</option>}
            </For>
          </select>
          <div class="folder-move-actions">
            <button
              type="button"
              class="folder-del-btn"
              onClick={async () => {
                const newParentId = moveSelectRef?.value ? Number(moveSelectRef.value) : null;
                try {
                  await tauri.moveFolder(props.folder.id, newParentId);
                  setState("movingFolderId", null);
                  if (newParentId != null) expandFolder(newParentId);
                  setStatus(`Moved folder "${props.folder.name}"`);
                  await reloadAll();
                } catch (err) {
                  setStatus(`Move failed: ${err}`);
                }
              }}
            >
              Move
            </button>
            <button type="button" class="btn-link" onClick={() => setState("movingFolderId", null)}>
              Cancel
            </button>
          </div>
        </div>
      </Show>

      <Show when={state.deletingFolderId === props.folder.id}>
        <div class="folder-delete-confirm">
          <button
            type="button"
            class="folder-del-btn"
            onClick={async () => {
              try {
                await tauri.deleteFolder(props.folder.id, false);
                setState("deletingFolderId", null);
                if (
                  state.filter.collection.type === "folder" &&
                  state.filter.collection.value === props.folder.id
                ) {
                  setCollectionFilter({ type: "all" });
                }
                setStatus(`Deleted folder "${props.folder.name}" (kept links)`);
                await reloadAll();
              } catch (err) {
                setStatus(`Delete failed: ${err}`);
              }
            }}
          >
            Keep links
          </button>
          <button
            type="button"
            class="folder-del-btn danger"
            onClick={async () => {
              try {
                const removed = await tauri.deleteFolder(props.folder.id, true);
                setState("deletingFolderId", null);
                if (state.filter.collection.type === "folder") {
                  setCollectionFilter({ type: "all" });
                }
                setStatus(`Deleted "${props.folder.name}" and ${removed} bookmark(s)`);
                await reloadAll();
              } catch (err) {
                setStatus(`Delete failed: ${err}`);
              }
            }}
          >
            Delete all
          </button>
          <button type="button" class="btn-link" onClick={() => setState("deletingFolderId", null)}>
            Cancel
          </button>
        </div>
      </Show>
    </div>
  );
}
