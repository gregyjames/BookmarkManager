import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { renderMarkdown } from "../markdown";
import {
  armDeleteConfirm,
  copySelectedUrl,
  loadOverview,
  openUrl,
  refreshBookmarks,
  reloadAll,
  resetDeleteConfirm,
  selectedBookmark,
  setNotesModalOpen,
  setState,
  setStatus,
  state,
  thumbnailCache,
} from "../store";
import { tauri } from "../tauri";
import type { UpdateBookmarkInput } from "../types";
import {
  allFolderPaths,
  domainFromUrl,
  formatDate,
  isAllowedMediaUri,
  monogramChar,
  resolveBookmarkIconSrc,
} from "../utils";
import { Icon } from "./Icon";

export function Inspector() {
  let titleRef: HTMLInputElement | undefined;
  let urlRef: HTMLInputElement | undefined;
  let iconUrlRef: HTMLInputElement | undefined;
  let coverUrlRef: HTMLInputElement | undefined;
  let tagInputRef: HTMLInputElement | undefined;

  const [urlError, setUrlError] = createSignal("");
  const [titleInput, setTitleInput] = createSignal("");
  const [urlInput, setUrlInput] = createSignal("");
  const [descriptionInput, setDescriptionInput] = createSignal("");
  const [notesInput, setNotesInput] = createSignal("");
  const [iconUrlInput, setIconUrlInput] = createSignal("");
  const [coverUrlInput, setCoverUrlInput] = createSignal("");
  const [tagInput, setTagInput] = createSignal("");
  const [tagFocused, setTagFocused] = createSignal(false);
  const [coverUri, setCoverUri] = createSignal<string | null>(null);
  const [coverFailed, setCoverFailed] = createSignal(false);
  const [iconFailed, setIconFailed] = createSignal(false);
  const [fetchingIcon, setFetchingIcon] = createSignal(false);
  const [fetchingCover, setFetchingCover] = createSignal(false);
  const [fetchingMeta, setFetchingMeta] = createSignal(false);
  const [fetchingDesc, setFetchingDesc] = createSignal(false);
  let metaFetchSeq = 0;
  let lastAutofilledUrl = "";

  const isOpen = () =>
    state.inspectorMode !== "closed" &&
    (state.inspectorMode === "create" || selectedBookmark() != null);
  const isCreate = () => state.inspectorMode === "create";
  const folderOptions = createMemo(() => allFolderPaths(state.folders));

  const activeIconSrc = () => {
    if (isCreate()) return state.draft.iconUri;
    const bm = selectedBookmark();
    return bm ? resolveBookmarkIconSrc(bm, state.dbGeneration) : null;
  };

  const activeDomain = () => {
    if (isCreate()) return domainFromUrl(state.draft.url);
    return selectedBookmark()?.domain ?? "";
  };

  const activeTitle = () => {
    if (isCreate()) return state.draft.title;
    return selectedBookmark()?.title ?? "";
  };

  const activeTags = () => (isCreate() ? state.draft.tags : (selectedBookmark()?.tags ?? []));

  const tagSuggestions = createMemo(() => {
    const query = tagInput().trim().replace(/^#/, "").toLowerCase();
    if (!query && !tagFocused()) return [];
    const current = activeTags();
    return state.tags
      .map((t) => t.name)
      .filter(
        (name) =>
          !current.some((c) => c.toLowerCase() === name.toLowerCase()) &&
          (!query || name.toLowerCase().includes(query)),
      )
      .slice(0, 6);
  });

  const timestamps = () => {
    if (isCreate()) return "";
    const bm = selectedBookmark();
    if (!bm) return "";
    const parts: string[] = [];
    const added = formatDate(bm.dateAdded);
    const edited = formatDate(bm.lastModified);
    const deleted = formatDate(bm.deletedAt);
    if (deleted) parts.push(`Deleted ${deleted}`);
    if (added) parts.push(`Added ${added}`);
    if (edited && edited !== added) parts.push(`Edited ${edited}`);
    return parts.join("  ·  ");
  };

  // Sync form fields when mode or selected bookmark changes
  createEffect(() => {
    setUrlError("");
    if (isCreate()) {
      if (!state.draft.url.trim()) {
        metaFetchSeq += 1;
        lastAutofilledUrl = "";
        setFetchingMeta(false);
      }
      setTitleInput(state.draft.title);
      setUrlInput(state.draft.url);
      setDescriptionInput(state.draft.description);
      setNotesInput(state.draft.notes);
      setIconUrlInput(state.draft.iconUri ?? "");
      setCoverUri(state.draft.thumbnailUri);
      setCoverFailed(false);
      if (document.activeElement !== coverUrlRef) {
        setCoverUrlInput(state.draft.thumbnailUri ?? "");
      }
      return;
    }

    metaFetchSeq += 1;
    lastAutofilledUrl = "";
    setFetchingMeta(false);

    const bm = selectedBookmark();
    if (!bm) return;
    setTitleInput(bm.title);
    setUrlInput(bm.url);
    setDescriptionInput(bm.description);
    setNotesInput(bm.notes);
    setIconUrlInput(bm.iconUri ?? "");
    if (!bm.hasThumbnail) {
      setCoverUri(null);
      setCoverFailed(false);
      if (document.activeElement !== coverUrlRef) setCoverUrlInput("");
    } else if (thumbnailCache.has(bm.id)) {
      const cached = thumbnailCache.get(bm.id) ?? null;
      setCoverUri(cached);
      setCoverFailed(false);
      if (document.activeElement !== coverUrlRef) setCoverUrlInput(cached ?? "");
    } else {
      setCoverUri(null);
      setCoverFailed(false);
      if (document.activeElement !== coverUrlRef) setCoverUrlInput("");
      const targetId = bm.id;
      tauri
        .getBookmarkThumbnail(targetId)
        .then((uri) => {
          thumbnailCache.set(targetId, uri);
          if (state.inspectorMode === "edit" && selectedBookmark()?.id === targetId) {
            setCoverUri(uri);
            setCoverFailed(false);
            if (document.activeElement !== coverUrlRef) setCoverUrlInput(uri ?? "");
          }
        })
        .catch(() => {});
    }
  });

  createEffect(() => {
    activeIconSrc();
    setIconFailed(false);
  });

  const saveEditPatch = async (
    overrides: Partial<UpdateBookmarkInput> = {},
    statusPrefix = "Saved",
  ) => {
    if (state.inspectorMode !== "edit") return;
    const bm = selectedBookmark();
    if (!bm) return;
    const ix = state.selectedIndex;

    const input: UpdateBookmarkInput = {
      title: overrides.title !== undefined ? overrides.title : titleInput().trim(),
      url: overrides.url !== undefined ? overrides.url : urlInput().trim(),
      folderId: overrides.folderId !== undefined ? overrides.folderId : bm.folderId,
      description:
        overrides.description !== undefined ? overrides.description : descriptionInput().trim(),
      notes: overrides.notes !== undefined ? overrides.notes : notesInput().trim(),
    };
    if (overrides.iconUri !== undefined) input.iconUri = overrides.iconUri;
    if (overrides.thumbnailUri !== undefined) input.thumbnailUri = overrides.thumbnailUri;

    try {
      const propagated = await tauri.updateBookmark(bm.id, input);
      setUrlError("");
      const host = domainFromUrl(input.url) || "same host";
      setStatus(
        propagated > 0 ? `${statusPrefix} (also updated ${propagated} on ${host})` : statusPrefix,
      );
      const folderChanged = input.folderId !== bm.folderId;
      const filterMayExclude = Boolean(state.filter.query.trim() || state.filter.domain);
      if (!folderChanged && propagated === 0 && !filterMayExclude) {
        setState("bookmarks", ix, (prev) => ({
          ...prev,
          title: input.title,
          url: input.url,
          domain: domainFromUrl(input.url),
          description: input.description ?? prev.description,
          notes: input.notes ?? prev.notes,
          iconUri: overrides.iconUri !== undefined ? overrides.iconUri : prev.iconUri,
          iconId: overrides.iconUri !== undefined ? null : prev.iconId,
          hasThumbnail:
            overrides.thumbnailUri !== undefined
              ? Boolean(overrides.thumbnailUri)
              : prev.hasThumbnail,
          lastModified: Date.now() * 1000,
        }));
        if (overrides.thumbnailUri !== undefined) {
          thumbnailCache.set(bm.id, overrides.thumbnailUri);
          setCoverUri(overrides.thumbnailUri);
          setCoverFailed(false);
        }
      } else if (!folderChanged) {
        await refreshBookmarks();
      } else {
        await reloadAll();
      }
    } catch (err) {
      setUrlError(String(err));
    }
  };

  const autofillCreateMetadata = async (rawUrl: string) => {
    if (!isCreate()) return;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed === lastAutofilledUrl) return;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
    } catch {
      return;
    }
    if (
      titleInput().trim() &&
      descriptionInput().trim() &&
      state.draft.iconUri &&
      state.draft.thumbnailUri
    ) {
      return;
    }

    lastAutofilledUrl = trimmed;
    const seq = ++metaFetchSeq;
    setFetchingMeta(true);
    try {
      const meta = await tauri.fetchMetadataForUrl(trimmed);
      if (seq !== metaFetchSeq || !isCreate()) return;
      if (!titleInput().trim() && meta.title) {
        setTitleInput(meta.title);
        setState("draft", "title", meta.title);
      }
      if (!descriptionInput().trim() && meta.description) {
        setDescriptionInput(meta.description);
        setState("draft", "description", meta.description);
      }
      if (!state.draft.iconUri && meta.iconUri) {
        setState("draft", "iconUri", meta.iconUri);
        setIconUrlInput(meta.iconUri);
      }
      if (!state.draft.thumbnailUri && meta.coverUri) {
        setState("draft", "thumbnailUri", meta.coverUri);
        setCoverUri(meta.coverUri);
        setCoverFailed(false);
        if (document.activeElement !== coverUrlRef) {
          setCoverUrlInput(meta.coverUri);
        }
      }
    } catch {
      // Best-effort auto-fill; user can still save or retry manually.
    } finally {
      if (seq === metaFetchSeq) setFetchingMeta(false);
    }
  };

  const saveCreate = async () => {
    const url = urlInput().trim();
    const title = titleInput().trim();
    const description = descriptionInput().trim();
    const notes = notesInput().trim();
    const folderId = state.draft.folderId;
    try {
      const hadThumbnail = Boolean(state.draft.thumbnailUri);
      const savedIconUri = state.draft.iconUri;
      const newId = await tauri.createBookmark({
        title,
        url,
        folderId,
        description,
        notes,
        iconUri: savedIconUri,
        thumbnailUri: state.draft.thumbnailUri,
        tags: [...state.draft.tags],
      });
      setState({ inspectorMode: "edit", iconPopoverOpen: false });
      setStatus("Bookmark created");
      await reloadAll();
      const idx = state.bookmarks.findIndex((b) => b.id === newId);
      if (idx >= 0) setState("selectedIndex", idx);

      if (!hadThumbnail || !savedIconUri || !title || !description) {
        tauri
          .fetchMetadataForUrl(url)
          .then(async (meta) => {
            const nextTitle = title || meta.title || "";
            const nextDescription = description || meta.description || "";
            const nextIcon = savedIconUri ?? meta.iconUri;
            const nextCover = hadThumbnail ? state.draft.thumbnailUri : meta.coverUri;
            if (
              !nextCover &&
              !meta.iconUri &&
              nextTitle === title &&
              nextDescription === description
            ) {
              return;
            }
            await tauri.updateBookmark(newId, {
              title: nextTitle,
              url,
              folderId,
              description: nextDescription,
              notes,
              iconUri: nextIcon,
              thumbnailUri: nextCover,
            });
            if (nextCover) {
              thumbnailCache.set(newId, nextCover);
            }
            const targetIdx = state.bookmarks.findIndex((b) => b.id === newId);
            if (targetIdx >= 0) {
              setState("bookmarks", targetIdx, (prev) => ({
                ...prev,
                title: nextTitle,
                description: nextDescription,
                iconUri: nextIcon ?? prev.iconUri,
                hasThumbnail: Boolean(nextCover) || prev.hasThumbnail,
              }));
            }
            if (selectedBookmark()?.id === newId) {
              if (!title && meta.title) setTitleInput(meta.title);
              if (!description && meta.description) setDescriptionInput(meta.description);
              if (nextCover) {
                setCoverUri(nextCover);
                setCoverFailed(false);
              }
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      setUrlError(String(err));
    }
  };

  const addTag = async (rawTag: string) => {
    const tag = rawTag.trim().replace(/^#/, "");
    if (!tag) return;

    if (isCreate()) {
      if (!state.draft.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
        setState("draft", "tags", (tags) => [...tags, tag]);
      }
      setTagInput("");
      return;
    }

    const bm = selectedBookmark();
    if (!bm) return;
    const ix = state.selectedIndex;
    setTagInput("");
    try {
      await tauri.addTag(bm.id, tag);
      if (state.filter.collection.type === "untagged") {
        await reloadAll();
        return;
      }
      if (!bm.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
        setState("bookmarks", ix, "tags", (tags) =>
          [...tags, tag].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })),
        );
      }
      await loadOverview();
    } catch (err) {
      setStatus(`Add tag failed: ${err}`);
    }
  };

  const applyCoverUrl = async () => {
    const raw = coverUrlInput().trim();
    if (raw && !isAllowedMediaUri(raw)) {
      setStatus("Enter a valid image URL starting with https://, http://, or data:image/");
      return;
    }
    const uri = raw || null;
    setState("coverPopoverOpen", false);
    if (isCreate()) {
      setState("draft", "thumbnailUri", uri);
      setCoverUri(uri);
      setCoverFailed(false);
      setStatus(uri ? "Set cover URL" : "Removed cover");
    } else {
      await saveEditPatch({ thumbnailUri: uri }, uri ? "Saved cover URL" : "Removed cover");
    }
  };

  const isConfirmingDelete = () => {
    const bm = selectedBookmark();
    return bm != null && state.confirmingDeleteId === bm.id;
  };

  return (
    <aside
      id="inspector"
      class="inspector"
      classList={{ open: isOpen() }}
      aria-label="Bookmark inspector"
    >
      <div class="inspector-inner">
        <div class="inspector-header">
          <span id="inspector-heading" class="section-heading">
            {isCreate() ? "NEW BOOKMARK" : "INSPECTOR"}
          </span>
          <button
            id="btn-close-inspector"
            class="folder-act-btn"
            type="button"
            aria-label="Close inspector"
            onClick={() => {
              setState({
                inspectorMode: "closed",
                iconPopoverOpen: false,
                coverPopoverOpen: false,
              });
              resetDeleteConfirm();
            }}
          >
            <Icon id="ic-x" class="ico ico-sm" />
          </button>
        </div>

        <div class="cover-section">
          <div
            id="cover-frame"
            class="cover-frame"
            classList={{ hidden: !(coverUri() && !coverFailed()) }}
          >
            <img
              id="insp-cover-img"
              class="cover-img"
              src={coverUri() ?? undefined}
              alt="Cover preview"
              onError={() => setCoverFailed(true)}
            />
          </div>
          <div class="cover-bar">
            <button
              id="btn-cover-fetch"
              class="btn btn-ghost"
              type="button"
              disabled={fetchingCover()}
              onClick={async () => {
                const url = urlInput().trim();
                if (!url) {
                  setStatus("Enter a URL first");
                  return;
                }
                setFetchingCover(true);
                try {
                  const fetched = await tauri.fetchCoverForUrl(url);
                  if (isCreate()) {
                    setState("draft", "thumbnailUri", fetched);
                    setCoverUri(fetched);
                    setCoverFailed(false);
                    setStatus("Fetched cover");
                  } else {
                    await saveEditPatch({ thumbnailUri: fetched }, "Fetched cover");
                  }
                } catch (err) {
                  setStatus(`Cover fetch failed: ${err}`);
                } finally {
                  setFetchingCover(false);
                }
              }}
            >
              {fetchingCover() ? "Fetching…" : coverUri() ? "Refresh cover" : "Fetch cover"}
            </button>
            <button
              id="btn-cover-url"
              class="btn btn-ghost"
              type="button"
              onClick={() => {
                const next = !state.coverPopoverOpen;
                setState("coverPopoverOpen", next);
                if (next) {
                  setTimeout(() => {
                    coverUrlRef?.focus();
                    coverUrlRef?.select();
                  }, 0);
                }
              }}
            >
              Set URL
            </button>
            <button
              id="btn-cover-remove"
              class="btn-link"
              classList={{ hidden: !coverUri() }}
              type="button"
              onClick={async () => {
                if (isCreate()) {
                  setState("draft", "thumbnailUri", null);
                  setCoverUri(null);
                } else {
                  await saveEditPatch({ thumbnailUri: null }, "Removed cover");
                }
              }}
            >
              Remove
            </button>
          </div>
          <Show when={state.coverPopoverOpen}>
            <section id="cover-url-popover" class="icon-popover" aria-label="Cover image URL">
              <label class="field-label" for="cover-url-input">
                Cover URL
              </label>
              <div class="icon-url-row">
                <input
                  ref={coverUrlRef}
                  id="cover-url-input"
                  class="field-input field-mono"
                  type="url"
                  placeholder="https://… or data:image/…"
                  spellcheck={false}
                  value={coverUrlInput()}
                  onInput={(e) => setCoverUrlInput(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void applyCoverUrl();
                    }
                  }}
                />
                <button
                  id="btn-cover-apply"
                  class="btn btn-ghost"
                  type="button"
                  onClick={() => void applyCoverUrl()}
                >
                  Apply
                </button>
              </div>
            </section>
          </Show>
        </div>

        <div class="inspector-identity">
          <button
            id="icon-swatch"
            class="icon-swatch"
            type="button"
            title="Change icon"
            aria-label="Change bookmark icon"
            aria-expanded={state.iconPopoverOpen}
            onClick={() => {
              const next = !state.iconPopoverOpen;
              setState("iconPopoverOpen", next);
              if (next) setTimeout(() => iconUrlRef?.focus(), 0);
            }}
          >
            <Show
              when={activeIconSrc() && !iconFailed()}
              fallback={
                <span id="icon-swatch-mono" class="icon-swatch-mono">
                  {monogramChar(activeDomain(), activeTitle())}
                </span>
              }
            >
              <img
                id="icon-swatch-img"
                class="icon-swatch-img"
                src={activeIconSrc() ?? ""}
                alt=""
                onError={() => setIconFailed(true)}
              />
            </Show>
          </button>
          <div class="inspector-identity-text">
            <input
              ref={titleRef}
              id="insp-title"
              class="insp-title-input"
              type="text"
              placeholder="Bookmark title"
              aria-label="Bookmark title"
              value={titleInput()}
              onInput={(e) => {
                setTitleInput(e.currentTarget.value);
                if (isCreate()) setState("draft", "title", e.currentTarget.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  titleRef?.blur();
                }
              }}
              onBlur={() => {
                if (state.inspectorMode !== "edit") return;
                const bm = selectedBookmark();
                if (bm && titleInput().trim() !== bm.title) {
                  void saveEditPatch();
                }
              }}
            />
            <div id="insp-domain" class="insp-domain">
              {isCreate()
                ? fetchingMeta()
                  ? "Fetching page details…"
                  : activeDomain() || "Paste a URL below"
                : activeDomain() || "—"}
            </div>
          </div>
        </div>

        <Show when={state.iconPopoverOpen}>
          <section id="icon-popover" class="icon-popover" aria-label="Icon options">
            <label class="field-label" for="icon-url-input">
              Icon URL
            </label>
            <div class="icon-url-row">
              <input
                ref={iconUrlRef}
                id="icon-url-input"
                class="field-input field-mono"
                type="text"
                placeholder="https://… or data:image/…"
                spellcheck={false}
                value={iconUrlInput()}
                onInput={(e) => setIconUrlInput(e.currentTarget.value)}
              />
              <button
                id="btn-icon-apply"
                class="btn btn-ghost"
                type="button"
                onClick={async () => {
                  const raw = iconUrlInput().trim();
                  if (raw && !isAllowedMediaUri(raw)) {
                    setStatus(
                      "Enter a valid icon URL starting with https://, http://, or data:image/",
                    );
                    return;
                  }
                  const uri = raw || null;
                  setState("iconPopoverOpen", false);
                  if (isCreate()) {
                    setState("draft", "iconUri", uri);
                  } else {
                    await saveEditPatch({ iconUri: uri });
                  }
                }}
              >
                Apply
              </button>
            </div>
            <div class="icon-popover-actions">
              <button
                id="btn-icon-fetch"
                class="btn btn-ghost"
                type="button"
                disabled={fetchingIcon()}
                onClick={async () => {
                  const url = urlInput().trim();
                  if (!url) {
                    setStatus("Enter a URL first");
                    return;
                  }
                  setFetchingIcon(true);
                  try {
                    const dataUri = await tauri.fetchIconForUrl(url);
                    setState("iconPopoverOpen", false);
                    if (isCreate()) {
                      setState("draft", "iconUri", dataUri);
                      setStatus("Fetched icon");
                    } else {
                      await saveEditPatch({ iconUri: dataUri }, "Fetched icon");
                    }
                  } catch (err) {
                    setStatus(`Icon fetch failed: ${err}`);
                  } finally {
                    setFetchingIcon(false);
                  }
                }}
              >
                {fetchingIcon() ? "Fetching…" : "Fetch icon"}
              </button>
              <button
                id="btn-icon-file"
                class="btn btn-ghost"
                type="button"
                onClick={async () => {
                  try {
                    const dataUri = await tauri.pickIconFile();
                    if (!dataUri) return;
                    setState("iconPopoverOpen", false);
                    if (isCreate()) {
                      setState("draft", "iconUri", dataUri);
                    } else {
                      await saveEditPatch({ iconUri: dataUri });
                    }
                  } catch (err) {
                    setStatus(`Icon error: ${err}`);
                  }
                }}
              >
                Choose image…
              </button>
              <button
                id="btn-icon-reset"
                class="btn-link"
                type="button"
                onClick={async () => {
                  setState("iconPopoverOpen", false);
                  if (isCreate()) {
                    setState("draft", "iconUri", null);
                  } else {
                    await saveEditPatch({ iconUri: null });
                  }
                }}
              >
                Use monogram
              </button>
            </div>
          </section>
        </Show>

        <div class="inspector-card">
          <div class="field-group">
            <label class="field-label" for="insp-url">
              URL
            </label>
            <input
              ref={urlRef}
              id="insp-url"
              class="field-input field-mono"
              type="url"
              placeholder="https://example.com"
              spellcheck={false}
              value={urlInput()}
              onInput={(e) => {
                setUrlInput(e.currentTarget.value);
                if (isCreate()) setState("draft", "url", e.currentTarget.value);
              }}
              onPaste={() => {
                if (isCreate()) {
                  setTimeout(() => void autofillCreateMetadata(urlInput()), 0);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (isCreate()) {
                    void saveCreate();
                  } else {
                    urlRef?.blur();
                  }
                }
              }}
              onBlur={() => {
                if (isCreate()) {
                  void autofillCreateMetadata(urlInput());
                  return;
                }
                if (state.inspectorMode !== "edit") return;
                const bm = selectedBookmark();
                if (bm && urlInput().trim() !== bm.url) {
                  void saveEditPatch();
                }
              }}
            />
            <div
              id="insp-url-error"
              class="field-error"
              classList={{ hidden: !urlError() }}
              role="alert"
            >
              {urlError()}
            </div>
          </div>

          <div class="field-group">
            <label class="field-label" for="insp-folder">
              FOLDER
            </label>
            <select
              id="insp-folder"
              class="field-input"
              value={
                isCreate()
                  ? state.draft.folderId == null
                    ? ""
                    : String(state.draft.folderId)
                  : selectedBookmark()?.folderId == null
                    ? ""
                    : String(selectedBookmark()?.folderId)
              }
              onChange={(e) => {
                const val = e.currentTarget.value ? Number(e.currentTarget.value) : null;
                if (isCreate()) {
                  setState("draft", "folderId", val);
                } else {
                  void saveEditPatch({ folderId: val });
                }
              }}
            >
              <option value="">Unfiled</option>
              <For each={folderOptions()}>
                {(f) => <option value={String(f.id)}>{f.path}</option>}
              </For>
            </select>
          </div>

          <div class="field-group">
            <div class="field-label-row">
              <label class="field-label" for="insp-description">
                DESCRIPTION
              </label>
              <button
                id="btn-desc-fetch"
                class="btn-link"
                type="button"
                disabled={fetchingDesc()}
                onClick={async () => {
                  const url = urlInput().trim();
                  if (!url) {
                    setStatus("Enter a URL first");
                    return;
                  }
                  setFetchingDesc(true);
                  try {
                    const desc = await tauri.fetchDescriptionForUrl(url);
                    if (desc?.trim()) {
                      const trimmed = desc.trim();
                      setDescriptionInput(trimmed);
                      if (isCreate()) {
                        setState("draft", "description", trimmed);
                        setStatus("Fetched description");
                      } else {
                        await saveEditPatch({ description: trimmed }, "Fetched description");
                      }
                    } else {
                      setStatus("No description found on page");
                    }
                  } catch (err) {
                    setStatus(`Description fetch failed: ${err}`);
                  } finally {
                    setFetchingDesc(false);
                  }
                }}
              >
                {fetchingDesc() ? "Fetching…" : "Fetch"}
              </button>
            </div>
            <textarea
              id="insp-description"
              class="field-input field-textarea"
              placeholder="Auto-captured page description…"
              rows={2}
              value={descriptionInput()}
              onInput={(e) => {
                setDescriptionInput(e.currentTarget.value);
                if (isCreate()) setState("draft", "description", e.currentTarget.value);
              }}
              onBlur={() => {
                if (state.inspectorMode !== "edit") return;
                const bm = selectedBookmark();
                if (bm && descriptionInput().trim() !== bm.description) {
                  void saveEditPatch();
                }
              }}
            />
          </div>

          <div class="field-group">
            <div class="field-label-row">
              <label class="field-label" for="insp-notes">
                NOTES
              </label>
              <button
                id="btn-notes-expand"
                class="btn-link"
                type="button"
                onClick={() => setNotesModalOpen(true)}
              >
                {isCreate() ? "Expand" : "Edit"}
              </button>
            </div>
            <Show
              when={isCreate()}
              fallback={
                // biome-ignore lint/a11y/useSemanticElements: contains rendered markdown and links
                <div
                  id="insp-notes"
                  class="insp-notes-preview"
                  role="button"
                  tabIndex={0}
                  aria-label="Edit notes"
                  onClick={(e) => {
                    const anchor = e.target instanceof Element ? e.target.closest("a") : null;
                    if (anchor) {
                      const href = anchor.getAttribute("href");
                      e.preventDefault();
                      if (href && (href.startsWith("http://") || href.startsWith("https://"))) {
                        void openUrl(href);
                      }
                      return;
                    }
                    setNotesModalOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setNotesModalOpen(true);
                    }
                  }}
                  innerHTML={
                    notesInput().trim()
                      ? renderMarkdown(notesInput())
                      : '<p class="notes-preview-empty">Add personal notes…</p>'
                  }
                />
              }
            >
              <textarea
                id="insp-notes"
                class="field-input field-textarea"
                placeholder="Add personal notes…"
                rows={3}
                value={notesInput()}
                onInput={(e) => {
                  setNotesInput(e.currentTarget.value);
                  setState("draft", "notes", e.currentTarget.value);
                }}
              />
            </Show>
          </div>

          <div class="field-group">
            <label class="field-label" for="insp-tag-input">
              TAGS
            </label>
            <div class="tag-input-wrap">
              <input
                ref={tagInputRef}
                id="insp-tag-input"
                class="field-input"
                type="text"
                placeholder="Add a tag…"
                autocomplete="off"
                spellcheck={false}
                aria-label="Add tag"
                value={tagInput()}
                onInput={(e) => setTagInput(e.currentTarget.value)}
                onFocus={() => setTagFocused(true)}
                onBlur={() => setTimeout(() => setTagFocused(false), 120)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === ",") {
                    e.preventDefault();
                    void addTag(tagInput());
                  }
                }}
              />
              <div
                id="tag-suggestions"
                class="tag-suggestions"
                classList={{ hidden: tagSuggestions().length === 0 }}
                role="listbox"
              >
                <For each={tagSuggestions()}>
                  {(name) => (
                    <button
                      type="button"
                      class="tag-suggestion"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        void addTag(name);
                      }}
                    >
                      {name}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <div id="insp-tags" class="peek-tags">
              <For each={activeTags()}>
                {(tag) => (
                  <button
                    type="button"
                    class="peek-tag"
                    onClick={async () => {
                      if (isCreate()) {
                        setState("draft", "tags", (tags) => tags.filter((t) => t !== tag));
                        return;
                      }
                      const bm = selectedBookmark();
                      if (!bm) return;
                      const ix = state.selectedIndex;
                      await tauri.removeTag(bm.id, tag);
                      if (
                        state.filter.collection.type === "untagged" ||
                        state.filter.tags.length > 0
                      ) {
                        await reloadAll();
                        return;
                      }
                      setState("bookmarks", ix, "tags", (tags) => tags.filter((t) => t !== tag));
                      await loadOverview();
                    }}
                  >
                    <span>{tag}</span>
                    <Icon id="ic-x" class="ico tag-x" />
                  </button>
                )}
              </For>
            </div>
          </div>
        </div>

        <div class="inspector-footer">
          <div id="insp-timestamps" class="insp-timestamps">
            {timestamps()}
          </div>
          <div id="insp-edit-actions" class="insp-actions" classList={{ hidden: isCreate() }}>
            <Show
              when={selectedBookmark()?.deletedAt == null}
              fallback={
                <>
                  <button
                    id="btn-delete-forever"
                    class="btn-link btn-danger"
                    classList={{ confirming: isConfirmingDelete() }}
                    type="button"
                    onClick={async () => {
                      const bm = selectedBookmark();
                      if (!bm) return;
                      if (state.confirmingDeleteId !== bm.id) {
                        armDeleteConfirm(bm.id);
                        return;
                      }
                      resetDeleteConfirm();
                      await tauri.permanentlyDeleteBookmark(bm.id);
                      setStatus("Permanently deleted bookmark");
                      await reloadAll();
                    }}
                  >
                    {isConfirmingDelete() ? "Confirm delete" : "Delete forever"}
                  </button>
                  <div class="insp-actions-right">
                    <button
                      id="btn-restore"
                      class="btn btn-primary"
                      type="button"
                      onClick={async () => {
                        const bm = selectedBookmark();
                        if (!bm) return;
                        await tauri.restoreBookmark(bm.id);
                        setStatus("Restored bookmark");
                        await reloadAll();
                      }}
                    >
                      <Icon id="ic-restore" class="ico ico-sm" />
                      <span>Restore</span>
                    </button>
                  </div>
                </>
              }
            >
              <button
                id="btn-delete"
                class="btn-link btn-danger"
                classList={{ confirming: isConfirmingDelete() }}
                type="button"
                onClick={async () => {
                  const bm = selectedBookmark();
                  if (!bm) return;
                  if (state.confirmingDeleteId !== bm.id) {
                    armDeleteConfirm(bm.id);
                    return;
                  }
                  resetDeleteConfirm();
                  await tauri.deleteBookmark(bm.id);
                  setStatus("Moved to Trash");
                  await reloadAll();
                }}
              >
                {isConfirmingDelete() ? "Confirm delete" : "Delete"}
              </button>
              <div class="insp-actions-right">
                <button
                  id="btn-copy"
                  class="btn btn-ghost"
                  type="button"
                  onClick={() => void copySelectedUrl()}
                >
                  <Icon id="ic-copy" class="ico ico-sm" />
                  <span>Copy</span>
                </button>
                <button
                  id="btn-open"
                  class="btn btn-primary"
                  type="button"
                  onClick={() => {
                    const bm = selectedBookmark();
                    if (bm) void openUrl(bm.url);
                  }}
                >
                  <Icon id="ic-external" class="ico ico-sm" />
                  <span>Open</span>
                </button>
              </div>
            </Show>
          </div>
          <div id="insp-create-actions" class="insp-actions" classList={{ hidden: !isCreate() }}>
            <button
              id="btn-cancel-create"
              class="btn btn-ghost"
              type="button"
              onClick={() => setState({ inspectorMode: "closed", iconPopoverOpen: false })}
            >
              Cancel
            </button>
            <button
              id="btn-save-create"
              class="btn btn-primary"
              type="button"
              onClick={() => void saveCreate()}
            >
              Save bookmark
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
