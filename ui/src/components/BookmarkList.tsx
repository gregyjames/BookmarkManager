import {
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import {
  clearFilters,
  clearNavHistory,
  filterRelatedTo,
  importViaDialog,
  openUrl,
  refreshBookmarks,
  reloadAll,
  resetDeleteConfirm,
  setState,
  setStatus,
  state,
  toggleTagFilter,
} from "../store";
import { tauri } from "../tauri";
import type { BookmarkRow } from "../types";
import {
  BOOKMARK_ROW_STRIDE,
  computeMaxScrollTop,
  computeVirtualTotalHeight,
  computeVirtualWindow,
  formatDate,
  monogramChar,
  resolveBookmarkIconSrc,
} from "../utils";
import { Icon } from "./Icon";

function RowIcon(props: { bm: BookmarkRow }) {
  const [failed, setFailed] = createSignal(false);
  const src = () => resolveBookmarkIconSrc(props.bm, state.dbGeneration);

  createEffect(() => {
    src();
    setFailed(false);
  });

  return (
    <Show
      when={src() && !failed()}
      fallback={<span class="bm-monogram">{monogramChar(props.bm.domain, props.bm.title)}</span>}
    >
      <img
        class="bm-favicon"
        src={src() ?? ""}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
      />
    </Show>
  );
}

export function BookmarkList(props: { listRef?: (el: HTMLDivElement) => void }) {
  let containerEl: HTMLDivElement | undefined;
  let scrollRaf: number | null = null;

  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(600);

  const isSelected = createSelector(() => state.selectedIndex);

  const virtualWindow = createMemo(() =>
    computeVirtualWindow(state.bookmarks.length, scrollTop(), viewportHeight()),
  );

  const visibleBookmarks = createMemo(() => {
    const { start, end } = virtualWindow();
    if (end < start) return [];
    return state.bookmarks.slice(start, end + 1);
  });

  onMount(() => {
    if (!containerEl) return;
    setViewportHeight(containerEl.clientHeight || 600);
    const observer = new ResizeObserver(() => {
      const next = containerEl?.clientHeight;
      if (next && next > 0) setViewportHeight(next);
    });
    observer.observe(containerEl);
    onCleanup(() => {
      observer.disconnect();
      if (scrollRaf != null) cancelAnimationFrame(scrollRaf);
    });
  });

  createEffect(() => {
    const totalHeight = computeVirtualTotalHeight(state.bookmarks.length);
    const maxScroll = computeMaxScrollTop(totalHeight, viewportHeight());
    if (!containerEl) return;
    if (containerEl.scrollTop > maxScroll) {
      containerEl.scrollTop = maxScroll;
    }
    if (containerEl.scrollTop !== untrack(scrollTop)) {
      setScrollTop(containerEl.scrollTop);
    }
  });

  const handleScroll = () => {
    if (scrollRaf != null) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = null;
      if (containerEl) setScrollTop(containerEl.scrollTop);
    });
  };

  const isTrashView = () => state.filter.collection.type === "trash";
  const isTrashEmpty = () => isTrashView() && state.trashCount === 0;

  const sublineOf = (bm: BookmarkRow) => {
    const parts: string[] = [];
    if (bm.domain) parts.push(bm.domain);
    if (bm.deletedAt != null) {
      const deleted = formatDate(bm.deletedAt);
      if (deleted) parts.push(`Deleted ${deleted}`);
      return parts.join(" · ");
    }
    if (bm.folderPath) parts.push(bm.folderPath);
    const added = formatDate(bm.dateAdded);
    if (added) parts.push(added);
    return parts.join(" · ");
  };

  return (
    <div
      ref={(el) => {
        containerEl = el;
        props.listRef?.(el);
      }}
      id="list-container"
      class="bookmark-list"
      role="listbox"
      aria-label="Bookmarks"
      onScroll={handleScroll}
    >
      <Show
        when={state.bookmarks.length > 0}
        fallback={
          <div class="empty-state">
            <div class="empty-emblem">
              <Icon
                id={
                  isTrashEmpty() ? "ic-trash" : state.totalCount === 0 ? "ic-bookmark" : "ic-search"
                }
                class="ico ico-lg"
              />
            </div>
            <h3 class="empty-title">
              {isTrashEmpty()
                ? "Trash is empty"
                : !isTrashView() && state.totalCount === 0
                  ? "Your archive is empty"
                  : "No matching bookmarks"}
            </h3>
            <p class="empty-subtitle">
              {isTrashEmpty()
                ? "Deleted bookmarks stay here for 30 days before being permanently removed."
                : !isTrashView() && state.totalCount === 0
                  ? "Import a Firefox JSON or Netscape HTML export, or drop a file anywhere on this window."
                  : "Try adjusting your search query or clearing the active filters."}
            </p>
            <Show when={!isTrashEmpty()}>
              <button
                type="button"
                class={
                  !isTrashView() && state.totalCount === 0 ? "btn btn-primary" : "btn btn-ghost"
                }
                onClick={() => {
                  if (isTrashView()) {
                    setState("filter", { query: "", tags: [], domain: null });
                    void refreshBookmarks();
                  } else if (state.totalCount === 0) {
                    void importViaDialog();
                  } else {
                    clearFilters();
                  }
                }}
              >
                {!isTrashView() && state.totalCount === 0 ? "Import Bookmarks…" : "Clear filters"}
              </button>
            </Show>
          </div>
        }
      >
        <div class="bookmark-list-viewport" style={{ height: `${virtualWindow().totalHeight}px` }}>
          <For each={visibleBookmarks()}>
            {(bm, localIdx) => {
              const ix = () => virtualWindow().start + localIdx();
              return (
                <div
                  class="bm-row"
                  classList={{ selected: isSelected(ix()) }}
                  style={{
                    position: "absolute",
                    top: `${ix() * BOOKMARK_ROW_STRIDE}px`,
                    left: "0",
                    right: "0",
                  }}
                  role="option"
                  tabIndex={0}
                  aria-selected={isSelected(ix())}
                  aria-posinset={ix() + 1}
                  aria-setsize={state.bookmarks.length}
                  draggable={bm.deletedAt == null}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void openUrl(bm.url);
                    }
                  }}
                  onDragStart={(e) => {
                    setState({ draggingBookmarkId: bm.id, draggingFolderId: null });
                    if (e.dataTransfer) {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("application/x-bookmarks-item", String(bm.id));
                    }
                  }}
                  onDragEnd={() => setState("draggingBookmarkId", null)}
                  onClick={() => {
                    const idx = ix();
                    if (state.selectedIndex === idx && state.inspectorMode === "edit") {
                      setState("inspectorMode", "closed");
                    } else {
                      if (state.selectedIndex !== idx) {
                        resetDeleteConfirm();
                        clearNavHistory();
                      }
                      setState({ selectedIndex: idx, inspectorMode: "edit" });
                    }
                    setState({ iconPopoverOpen: false, coverPopoverOpen: false });
                  }}
                  onDblClick={() => void openUrl(bm.url)}
                >
                  <div class="bm-main">
                    <RowIcon bm={bm} />
                    <div class="bm-row-text">
                      <span class="bm-title">{bm.title.trim() || bm.url}</span>
                      <span class="bm-subline">{sublineOf(bm)}</span>
                    </div>
                  </div>

                  <div class="bm-meta">
                    <Show when={bm.deletedAt == null && bm.linkCount > 0}>
                      <button
                        type="button"
                        class="bm-link-count"
                        title={`${bm.linkCount} linked ${bm.linkCount === 1 ? "bookmark" : "bookmarks"} · Click to filter`}
                        aria-label={`${bm.linkCount} linked ${bm.linkCount === 1 ? "bookmark" : "bookmarks"}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void filterRelatedTo(bm);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.stopPropagation();
                          }
                        }}
                      >
                        <Icon id="ic-link" class="ico bm-link-ico" />
                        <span>{bm.linkCount}</span>
                      </button>
                    </Show>
                    <For each={bm.tags.slice(0, 3)}>
                      {(tag) => (
                        <button
                          type="button"
                          class="chip-btn tag-chip"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleTagFilter(tag);
                          }}
                        >
                          {tag}
                        </button>
                      )}
                    </For>

                    <div class="bm-quick-actions">
                      <Show
                        when={bm.deletedAt == null}
                        fallback={
                          <>
                            <button
                              type="button"
                              class="quick-act-btn"
                              title="Restore bookmark"
                              onClick={async (e) => {
                                e.stopPropagation();
                                try {
                                  await tauri.restoreBookmark(bm.id);
                                } catch (err) {
                                  setStatus(`Restore failed: ${err}`);
                                  return;
                                }
                                try {
                                  await reloadAll();
                                  setStatus("Restored bookmark");
                                } catch (err) {
                                  setStatus(`Restored bookmark, but refresh failed: ${err}`);
                                }
                              }}
                            >
                              <Icon id="ic-restore" class="ico ico-sm" />
                            </button>
                            <button
                              type="button"
                              class="quick-act-btn"
                              title="Delete permanently"
                              onClick={async (e) => {
                                e.stopPropagation();
                                try {
                                  await tauri.permanentlyDeleteBookmark(bm.id);
                                } catch (err) {
                                  setStatus(`Delete failed: ${err}`);
                                  return;
                                }
                                try {
                                  await reloadAll();
                                  setStatus("Permanently deleted bookmark");
                                } catch (err) {
                                  setStatus(
                                    `Permanently deleted bookmark, but refresh failed: ${err}`,
                                  );
                                }
                              }}
                            >
                              <Icon id="ic-x" class="ico ico-sm" />
                            </button>
                          </>
                        }
                      >
                        <button
                          type="button"
                          class="quick-act-btn"
                          title="Copy URL"
                          onClick={async (e) => {
                            e.stopPropagation();
                            try {
                              await navigator.clipboard.writeText(bm.url);
                              setStatus(`Copied ${bm.domain || "URL"}`);
                            } catch (err) {
                              setStatus(`Copy failed: ${err}`);
                            }
                          }}
                        >
                          <Icon id="ic-copy" class="ico ico-sm" />
                        </button>
                        <button
                          type="button"
                          class="quick-act-btn"
                          title="Open link"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openUrl(bm.url);
                          }}
                        >
                          <Icon id="ic-external" class="ico ico-sm" />
                        </button>
                      </Show>
                    </div>
                  </div>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}
