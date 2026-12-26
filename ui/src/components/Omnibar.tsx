import { createMemo, createSignal, For, Show } from "solid-js";
import {
  clearFilters,
  clearRelatedToFilter,
  importViaDialog,
  openCreateMode,
  refreshBookmarks,
  relatedToTitle,
  reloadAll,
  resetDeleteConfirm,
  scheduleSearchRefresh,
  setCollectionFilter,
  setState,
  setStatus,
  state,
  toggleTagFilter,
} from "../store";
import { tauri } from "../tauri";
import { MOD_KEY } from "../utils";
import { Icon } from "./Icon";

export function Omnibar(props: { searchRef?: (el: HTMLInputElement) => void }) {
  const [confirmingEmpty, setConfirmingEmpty] = createSignal(false);

  const stageMeta = createMemo(() => {
    let title = "All Bookmarks";
    let breadcrumb = "";
    const col = state.filter.collection;
    if (col.type === "unfiled") {
      title = "Unfiled";
    } else if (col.type === "untagged") {
      title = "Untagged";
    } else if (col.type === "recent") {
      title = "Recent";
    } else if (col.type === "trash") {
      title = "Trash";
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
    return { title, breadcrumb };
  });

  const lensChips = createMemo(() => {
    const chips: Array<{ label: string; onClick: () => void }> = [];
    if (state.filter.collection.type === "folder") {
      const folderId = state.filter.collection.value;
      const f = state.folders.find((x) => x.id === folderId);
      if (f) {
        chips.push({
          label: `folder:${f.name} ×`,
          onClick: () => {
            setCollectionFilter({ type: "all" });
            void refreshBookmarks();
          },
        });
      }
    }
    if (state.filter.relatedTo != null) {
      const label = relatedToTitle() ?? `#${state.filter.relatedTo}`;
      chips.push({
        label: `related: ${label} ×`,
        onClick: () => clearRelatedToFilter(),
      });
    }
    if (state.filter.domain) {
      chips.push({
        label: `site:${state.filter.domain} ×`,
        onClick: () => {
          setState("filter", "domain", null);
          void refreshBookmarks();
        },
      });
    }
    const queryTokens = state.filter.query.split(/\s+/).filter(Boolean);
    const linkFilterTokens = ["is:linked", "is:unlinked", "has:broken-links"] as const;
    for (const token of linkFilterTokens) {
      if (queryTokens.some((t) => t.toLowerCase() === token)) {
        chips.push({
          label: `${token} ×`,
          onClick: () => {
            const nextQuery = state.filter.query
              .split(/\s+/)
              .filter((t) => t && t.toLowerCase() !== token)
              .join(" ");
            setState("filter", "query", nextQuery);
            void refreshBookmarks();
          },
        });
      }
    }
    for (const tag of state.filter.tags) {
      chips.push({
        label: `#${tag} ×`,
        onClick: () => toggleTagFilter(tag),
      });
    }
    return chips;
  });

  const countText = () => {
    const n = state.bookmarks.length;
    return `${n} ${n === 1 ? "link" : "links"}`;
  };

  return (
    <>
      <header class="omnibar" data-tauri-drag-region>
        <div class="search-wrap">
          <Icon id="ic-search" class="ico search-ico" />
          <input
            ref={props.searchRef}
            id="search-input"
            type="search"
            placeholder="Filter title, notes, #tag, site:domain, is:linked…"
            autocomplete="off"
            spellcheck={false}
            aria-label="Filter bookmarks"
            value={state.filter.query}
            onInput={(e) => scheduleSearchRefresh(e.currentTarget.value)}
          />
          <span class="kbd-hint" aria-hidden="true">
            {`${MOD_KEY}K`}
          </span>
        </div>

        <button
          id="btn-inspect"
          class="btn btn-ghost tip-host"
          type="button"
          aria-pressed={state.inspectorMode === "edit"}
          onClick={() => {
            setState({
              inspectorMode: state.inspectorMode === "edit" ? "closed" : "edit",
              iconPopoverOpen: false,
              coverPopoverOpen: false,
            });
            resetDeleteConfirm();
          }}
        >
          <Icon id="ic-inspect" class="ico ico-sm" />
          <span>Inspect</span>
          <span class="ui-tip" aria-hidden="true">
            <span>Inspector</span>
            <span class="kbd-hint">Space</span>
          </span>
        </button>
        <button id="btn-new" class="btn btn-ghost tip-host" type="button" onClick={openCreateMode}>
          <Icon id="ic-plus" class="ico ico-sm" />
          <span>New</span>
          <span class="ui-tip" aria-hidden="true">
            <span>New bookmark</span>
            <span class="kbd-hint">{`${MOD_KEY}N`}</span>
          </span>
        </button>
        <button
          id="btn-import"
          class="btn btn-primary tip-host"
          type="button"
          onClick={() => void importViaDialog()}
        >
          <Icon id="ic-import" class="ico ico-sm" />
          <span>Import…</span>
          <span class="ui-tip ui-tip-right" aria-hidden="true">
            <span>Import</span>
            <span class="kbd-hint">{`${MOD_KEY}I`}</span>
          </span>
        </button>
      </header>

      <div class="stage-header">
        <div class="stage-header-text">
          <div
            class="stage-breadcrumb"
            classList={{ hidden: !stageMeta().breadcrumb }}
            id="stage-breadcrumb"
          >
            {stageMeta().breadcrumb}
          </div>
          <div class="stage-title-row">
            <h1 class="stage-title" id="stage-title">
              {stageMeta().title}
            </h1>
            <span class="stage-count-pill" id="stage-count-pill">
              {countText()}
            </span>
            <Show when={state.filter.collection.type === "trash" && state.trashCount > 0}>
              <button
                id="btn-empty-trash"
                class="btn btn-ghost"
                type="button"
                onClick={async () => {
                  if (!confirmingEmpty()) {
                    setConfirmingEmpty(true);
                    setTimeout(() => setConfirmingEmpty(false), 3000);
                    return;
                  }
                  setConfirmingEmpty(false);
                  await tauri.emptyTrash();
                  setStatus("Emptied Trash");
                  await reloadAll();
                }}
              >
                {confirmingEmpty() ? "Confirm empty" : "Empty Trash"}
              </button>
            </Show>
          </div>
        </div>
      </div>

      <section
        id="lens-bar"
        class="lens-bar"
        classList={{ hidden: lensChips().length === 0 }}
        aria-label="Active filters"
      >
        <div id="lens-chips" class="lens-chips">
          <For each={lensChips()}>
            {(c) => (
              <button type="button" class="lens-chip" onClick={c.onClick}>
                {c.label}
              </button>
            )}
          </For>
        </div>
        <button id="btn-clear-filters" class="btn-link" type="button" onClick={clearFilters}>
          Clear all
        </button>
      </section>
    </>
  );
}
