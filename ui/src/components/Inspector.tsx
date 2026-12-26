import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import {
  extractBookmarkLinkIds,
  parseBookmarkLinkHref,
  renderMarkdown,
  unlinkBookmarkInMarkdown,
} from "../markdown";
import {
  armDeleteConfirm,
  bumpLinksRevision,
  canGoBack,
  canGoForward,
  copySelectedUrl,
  filterRelatedTo,
  jumpToBookmark,
  linksRevision,
  loadOverview,
  navigateBack,
  navigateForward,
  openGraphForBookmark,
  openUrl,
  refreshBookmarks,
  registerInspectorSaveHook,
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
import type {
  BookmarkLinkState,
  LinkedBookmarkRow,
  SuggestedLinkRow,
  UpdateBookmarkInput,
} from "../types";
import {
  allFolderPaths,
  domainFromUrl,
  formatDate,
  isAllowedMediaUri,
  MOD_KEY,
  monogramChar,
  resolveBookmarkIconSrc,
} from "../utils";
import { Icon } from "./Icon";

function LinkBookmarkIcon(props: {
  item: Pick<LinkedBookmarkRow, "domain" | "title" | "iconId" | "iconUri">;
}) {
  const [failed, setFailed] = createSignal(false);
  const iconSrc = () => resolveBookmarkIconSrc(props.item, state.dbGeneration);
  createEffect(() => {
    iconSrc();
    setFailed(false);
  });
  return (
    <span class="linked-bookmark-icon">
      <Show
        when={!failed() && iconSrc()}
        fallback={<span>{monogramChar(props.item.domain, props.item.title)}</span>}
      >
        {(src) => <img src={src()} alt="" onError={() => setFailed(true)} />}
      </Show>
    </span>
  );
}

export function Inspector() {
  let titleRef: HTMLInputElement | undefined;
  let urlRef: HTMLInputElement | undefined;
  let iconUrlRef: HTMLInputElement | undefined;
  let coverUrlRef: HTMLInputElement | undefined;
  let tagInputRef: HTMLInputElement | undefined;
  let linkInputRef: HTMLInputElement | undefined;
  let linkToggleBtnRef: HTMLButtonElement | undefined;
  let moreMenuWrapRef: HTMLDivElement | undefined;
  let moreTriggerRef: HTMLButtonElement | undefined;

  const [urlError, setUrlError] = createSignal("");
  const [titleInput, setTitleInput] = createSignal("");
  const [urlInput, setUrlInput] = createSignal("");
  const [notesInput, setNotesInput] = createSignal("");
  const [iconUrlInput, setIconUrlInput] = createSignal("");
  const [coverUrlInput, setCoverUrlInput] = createSignal("");
  const [tagInput, setTagInput] = createSignal("");
  const [tagFocused, setTagFocused] = createSignal(false);
  const [tagAdding, setTagAdding] = createSignal(false);
  const [moreMenuOpen, setMoreMenuOpen] = createSignal(false);
  const [linkPickerOpen, setLinkPickerOpen] = createSignal(false);
  const [coverUri, setCoverUri] = createSignal<string | null>(null);
  const [coverFailed, setCoverFailed] = createSignal(false);
  const [iconFailed, setIconFailed] = createSignal(false);
  const [fetchingIcon, setFetchingIcon] = createSignal(false);
  const [fetchingCover, setFetchingCover] = createSignal(false);
  const [fetchingMeta, setFetchingMeta] = createSignal(false);
  const [fetchingDesc, setFetchingDesc] = createSignal(false);
  const [linkedBookmarks, setLinkedBookmarks] = createSignal<LinkedBookmarkRow[]>([]);
  const [suggestedLinks, setSuggestedLinks] = createSignal<SuggestedLinkRow[]>([]);
  const [noteLinkStates, setNoteLinkStates] = createSignal<Record<string, BookmarkLinkState>>({});
  let noteLinkStatusSeq = 0;
  let suggestedLoadSeq = 0;
  const [linkQuery, setLinkQuery] = createSignal("");
  const [linkFocused, setLinkFocused] = createSignal(false);
  const [linkCandidates, setLinkCandidates] = createSignal<LinkedBookmarkRow[]>([]);
  const [linkActiveIndex, setLinkActiveIndex] = createSignal(0);
  let metaFetchSeq = 0;
  let linkLoadSeq = 0;
  let loadedLinksBookmarkId: number | null = null;
  let linkSearchSeq = 0;
  let linkSearchTimer: ReturnType<typeof setTimeout> | null = null;
  let lastAutofilledUrl = "";

  onCleanup(() => {
    if (linkSearchTimer != null) clearTimeout(linkSearchTimer);
  });

  const selectedBookmarkId = createMemo(() =>
    state.inspectorMode === "create" ? null : (selectedBookmark()?.id ?? null),
  );

  createEffect(() => {
    const _mode = state.inspectorMode;
    const _id = selectedBookmarkId();
    const _session = state.dbSession;
    setMoreMenuOpen(false);
    setTagAdding(false);
    setLinkPickerOpen(false);
  });

  createEffect(() => {
    if (!moreMenuOpen()) return;
    const handleOutside = (e: MouseEvent) => {
      if (moreMenuWrapRef && !moreMenuWrapRef.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    onCleanup(() => document.removeEventListener("mousedown", handleOutside));
  });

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
    if (!isOpen()) {
      return;
    }
    if (isCreate()) {
      if (!state.draft.url.trim()) {
        metaFetchSeq += 1;
        lastAutofilledUrl = "";
        setFetchingMeta(false);
      }
      setTitleInput(state.draft.title);
      setUrlInput(state.draft.url);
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
      const reqSession = state.dbSession;
      tauri
        .getBookmarkThumbnail(targetId)
        .then((uri) => {
          if (state.dbSession !== reqSession) return;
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

  const loadLinksFor = async (bookmarkId: number) => {
    const seq = ++linkLoadSeq;
    const reqSession = state.dbSession;
    try {
      const links = await tauri.getBookmarkLinks(bookmarkId);
      if (
        seq === linkLoadSeq &&
        state.dbSession === reqSession &&
        state.inspectorMode === "edit" &&
        selectedBookmark()?.id === bookmarkId
      ) {
        setLinkedBookmarks(links);
      }
    } catch {
      if (seq === linkLoadSeq) setLinkedBookmarks([]);
    }
  };

  createEffect(() => {
    const _gen = state.dbGeneration;
    const _rev = linksRevision();
    const bm = selectedBookmark();
    if (state.inspectorMode !== "edit" || !bm || bm.deletedAt != null) {
      linkLoadSeq += 1;
      loadedLinksBookmarkId = null;
      linkSearchSeq += 1;
      if (linkSearchTimer != null) {
        clearTimeout(linkSearchTimer);
        linkSearchTimer = null;
      }
      setLinkedBookmarks([]);
      setSuggestedLinks([]);
      setLinkQuery("");
      setLinkCandidates([]);
      setLinkActiveIndex(0);
      return;
    }
    if (loadedLinksBookmarkId !== bm.id) {
      setLinkedBookmarks([]);
      loadedLinksBookmarkId = bm.id;
    }
    setLinkQuery("");
    setLinkCandidates([]);
    setLinkActiveIndex(0);
    void loadLinksFor(bm.id);
  });

  createEffect(() => {
    const _gen = state.dbGeneration;
    const _rev = linksRevision();
    const bm = selectedBookmark();
    if (state.inspectorMode !== "edit" || !bm || bm.deletedAt != null) {
      suggestedLoadSeq += 1;
      setSuggestedLinks([]);
      return;
    }
    const targetId = bm.id;
    const reqSession = state.dbSession;
    const seq = ++suggestedLoadSeq;
    setSuggestedLinks([]);
    tauri
      .suggestBookmarkLinks(targetId, 4)
      .then((rows) => {
        if (
          seq === suggestedLoadSeq &&
          state.dbSession === reqSession &&
          state.inspectorMode === "edit" &&
          selectedBookmark()?.id === targetId
        ) {
          setSuggestedLinks(rows);
        }
      })
      .catch(() => {
        if (seq === suggestedLoadSeq) setSuggestedLinks([]);
      });
  });

  createEffect(() => {
    const _gen = state.dbGeneration;
    const _rev = linksRevision();
    const _trash = state.trashCount;
    if (state.inspectorMode !== "edit") {
      noteLinkStatusSeq += 1;
      setNoteLinkStates({});
      return;
    }
    const ids = extractBookmarkLinkIds(notesInput());
    if (ids.length === 0) {
      noteLinkStatusSeq += 1;
      setNoteLinkStates({});
      return;
    }
    const seq = ++noteLinkStatusSeq;
    const reqSession = state.dbSession;
    tauri
      .getBookmarkLinkStatuses(ids)
      .then((statuses) => {
        if (seq === noteLinkStatusSeq && state.dbSession === reqSession) {
          setNoteLinkStates(statuses);
        }
      })
      .catch(() => {
        if (seq === noteLinkStatusSeq) setNoteLinkStates({});
      });
  });

  createEffect(() => {
    const focused = linkFocused();
    const query = linkQuery();
    const create = isCreate();
    const bm = selectedBookmark();
    if (linkSearchTimer != null) {
      clearTimeout(linkSearchTimer);
      linkSearchTimer = null;
    }
    if (!focused || create || !bm || bm.deletedAt != null) {
      linkSearchSeq += 1;
      setLinkCandidates([]);
      setLinkActiveIndex(0);
      return;
    }
    const targetId = bm.id;
    const reqSession = state.dbSession;
    const seq = ++linkSearchSeq;
    setLinkCandidates([]);
    setLinkActiveIndex(0);
    linkSearchTimer = setTimeout(() => {
      linkSearchTimer = null;
      tauri
        .searchLinkableBookmarks(targetId, query, 8)
        .then((rows) => {
          if (
            seq === linkSearchSeq &&
            state.dbSession === reqSession &&
            state.inspectorMode === "edit" &&
            selectedBookmark()?.id === targetId
          ) {
            setLinkCandidates(rows);
            setLinkActiveIndex(0);
          }
        })
        .catch(() => {
          if (seq === linkSearchSeq) setLinkCandidates([]);
        });
    }, 120);
  });

  const addLinkTo = async (candidate: { id: number }) => {
    const bm = selectedBookmark();
    if (!bm || isCreate()) return;
    const bmId = bm.id;
    const reqSession = state.dbSession;
    try {
      await tauri.addBookmarkLink(bmId, candidate.id);
      if (
        state.dbSession !== reqSession ||
        state.inspectorMode !== "edit" ||
        selectedBookmark()?.id !== bmId
      ) {
        return;
      }
      setLinkQuery("");
      setLinkCandidates([]);
      setLinkActiveIndex(0);
      setStatus("Linked bookmark");
      bumpLinksRevision();
      await Promise.all([loadLinksFor(bmId), refreshBookmarks()]);
    } catch (err) {
      setStatus(`Link failed: ${err}`);
    }
  };

  const removeLinkFrom = async (targetId: number) => {
    const bm = selectedBookmark();
    if (!bm || isCreate()) return;
    const bmId = bm.id;
    const reqSession = state.dbSession;
    try {
      await tauri.removeBookmarkLink(bmId, targetId);
      if (
        state.dbSession !== reqSession ||
        state.inspectorMode !== "edit" ||
        selectedBookmark()?.id !== bmId
      ) {
        return;
      }
      setLinkedBookmarks((prev) => prev.filter((item) => item.id !== targetId));
      setStatus("Removed link");
      bumpLinksRevision();
      await refreshBookmarks();
    } catch (err) {
      setStatus(`Unlink failed: ${err}`);
    }
  };

  const saveEditPatch = async (
    overrides: Partial<UpdateBookmarkInput> = {},
    statusPrefix = "Saved",
  ): Promise<boolean> => {
    if (state.inspectorMode !== "edit") return true;
    const bm = selectedBookmark();
    if (!bm) return true;
    const targetId = bm.id;
    const reqSession = state.dbSession;

    const input: UpdateBookmarkInput = {
      title: overrides.title !== undefined ? overrides.title : titleInput().trim(),
      url: overrides.url !== undefined ? overrides.url : urlInput().trim(),
      folderId: overrides.folderId !== undefined ? overrides.folderId : bm.folderId,
      notes: overrides.notes !== undefined ? overrides.notes : notesInput().trim(),
    };
    if (overrides.iconUri !== undefined) input.iconUri = overrides.iconUri;
    if (overrides.thumbnailUri !== undefined) input.thumbnailUri = overrides.thumbnailUri;

    try {
      const propagated = await tauri.updateBookmark(targetId, input);
      if (state.dbSession !== reqSession) return true;
      setUrlError("");
      const host = domainFromUrl(input.url) || "same host";
      setStatus(
        propagated > 0 ? `${statusPrefix} (also updated ${propagated} on ${host})` : statusPrefix,
      );
      const folderChanged = input.folderId !== bm.folderId;
      const filterMayExclude = Boolean(state.filter.query.trim() || state.filter.domain);
      if (overrides.thumbnailUri !== undefined) {
        thumbnailCache.set(targetId, overrides.thumbnailUri);
      }
      if (!folderChanged && propagated === 0 && !filterMayExclude) {
        const currentIdx = state.bookmarks.findIndex((b) => b.id === targetId);
        if (currentIdx >= 0) {
          setState("bookmarks", currentIdx, (prev) => ({
            ...prev,
            title: input.title,
            url: input.url,
            domain: domainFromUrl(input.url),
            notes: input.notes ?? prev.notes,
            iconUri: overrides.iconUri !== undefined ? overrides.iconUri : prev.iconUri,
            iconId: overrides.iconUri !== undefined ? null : prev.iconId,
            hasThumbnail:
              overrides.thumbnailUri !== undefined
                ? Boolean(overrides.thumbnailUri)
                : prev.hasThumbnail,
            lastModified: Date.now() * 1000,
          }));
        }
        if (
          overrides.thumbnailUri !== undefined &&
          state.inspectorMode === "edit" &&
          selectedBookmark()?.id === targetId
        ) {
          setCoverUri(overrides.thumbnailUri);
          setCoverFailed(false);
        }
      } else if (!folderChanged) {
        await refreshBookmarks();
      } else {
        await reloadAll();
      }
      return true;
    } catch (err) {
      setUrlError(String(err));
      return false;
    }
  };

  registerInspectorSaveHook(async () => {
    if (state.inspectorMode !== "edit") return true;
    const bm = selectedBookmark();
    if (!bm) return true;
    const nextTitle = titleInput().trim();
    const nextUrl = urlInput().trim();
    if (nextTitle === bm.title && nextUrl === bm.url) return true;
    return saveEditPatch({ title: nextTitle, url: nextUrl });
  });
  onCleanup(() => registerInspectorSaveHook(null));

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
      notesInput().trim() &&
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
      if (!notesInput().trim() && meta.description) {
        setNotesInput(meta.description);
        setState("draft", "notes", meta.description);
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
    const notes = notesInput().trim();
    const folderId = state.draft.folderId;
    try {
      const savedThumbnailUri = state.draft.thumbnailUri;
      const hadThumbnail = Boolean(savedThumbnailUri);
      const savedIconUri = state.draft.iconUri;
      const newId = await tauri.createBookmark({
        title,
        url,
        folderId,
        notes,
        iconUri: savedIconUri,
        thumbnailUri: savedThumbnailUri,
        tags: [...state.draft.tags],
      });
      setState({ inspectorMode: "edit", iconPopoverOpen: false });
      setStatus("Bookmark created");
      await reloadAll();
      const idx = state.bookmarks.findIndex((b) => b.id === newId);
      const createdBm = idx >= 0 ? state.bookmarks[idx] : undefined;
      const generatedTitle = !title ? (createdBm?.title ?? "") : null;
      if (idx >= 0) setState("selectedIndex", idx);

      if (!hadThumbnail || !savedIconUri || !title || !notes) {
        const reqSession = state.dbSession;
        tauri
          .fetchMetadataForUrl(url)
          .then(async (meta) => {
            if (state.dbSession !== reqSession) return;
            const currentBm = state.bookmarks.find((b) => b.id === newId);
            const baseTitle = currentBm ? currentBm.title : title;
            const baseUrl = currentBm ? currentBm.url : url;
            const baseFolderId = currentBm ? currentBm.folderId : folderId;
            const currentNotes = currentBm ? currentBm.notes : notes;
            const canReplaceTitle =
              !title &&
              Boolean(meta.title) &&
              (!currentBm || (generatedTitle !== null && currentBm.title === generatedTitle));
            const nextTitle = canReplaceTitle ? (meta.title ?? baseTitle) : baseTitle;
            const shouldFillNotes = !currentNotes.trim() && Boolean(meta.description);
            const nextNotes = shouldFillNotes ? (meta.description ?? "") : currentNotes;
            const nextIcon = savedIconUri ?? meta.iconUri;
            const nextCover = hadThumbnail ? savedThumbnailUri : meta.coverUri;
            if (!nextCover && !meta.iconUri && !canReplaceTitle && !shouldFillNotes) {
              return;
            }
            const updatePayload: UpdateBookmarkInput = {
              title: nextTitle,
              url: baseUrl,
              folderId: baseFolderId,
              iconUri: nextIcon,
              thumbnailUri: nextCover,
            };
            if (shouldFillNotes) updatePayload.notes = nextNotes;
            await tauri.updateBookmark(newId, updatePayload);
            if (state.dbSession !== reqSession) return;
            if (nextCover) {
              thumbnailCache.set(newId, nextCover);
            }
            const targetIdx = state.bookmarks.findIndex((b) => b.id === newId);
            if (targetIdx >= 0) {
              setState("bookmarks", targetIdx, (prev) => ({
                ...prev,
                title: nextTitle,
                notes: shouldFillNotes && !prev.notes.trim() ? nextNotes : prev.notes,
                iconUri: nextIcon ?? prev.iconUri,
                hasThumbnail: Boolean(nextCover) || prev.hasThumbnail,
              }));
            }
            if (state.inspectorMode === "edit" && selectedBookmark()?.id === newId) {
              if (canReplaceTitle && meta.title) setTitleInput(meta.title);
              if (shouldFillNotes) setNotesInput(nextNotes);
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
    const targetId = bm.id;
    const reqSession = state.dbSession;
    setTagInput("");
    try {
      await tauri.addTag(targetId, tag);
      if (state.dbSession !== reqSession) return;
      if (state.filter.collection.type === "untagged") {
        await reloadAll();
        return;
      }
      const currentIdx = state.bookmarks.findIndex((b) => b.id === targetId);
      if (
        currentIdx >= 0 &&
        !state.bookmarks[currentIdx].tags.some((t) => t.toLowerCase() === tag.toLowerCase())
      ) {
        setState("bookmarks", currentIdx, "tags", (tags) =>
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

  const openIconPopover = () => {
    setMoreMenuOpen(false);
    const next = !state.iconPopoverOpen;
    setState("iconPopoverOpen", next);
    if (next) setTimeout(() => iconUrlRef?.focus(), 0);
  };

  const openCoverUrlPopover = () => {
    setMoreMenuOpen(false);
    const next = !state.coverPopoverOpen;
    setState("coverPopoverOpen", next);
    if (next) {
      setTimeout(() => {
        coverUrlRef?.focus();
        coverUrlRef?.select();
      }, 0);
    }
  };

  const fetchCover = async () => {
    const url = urlInput().trim();
    if (!url) {
      setStatus("Enter a URL first");
      return;
    }
    const reqSession = state.dbSession;
    const reqMode = state.inspectorMode;
    const reqBmId = selectedBookmark()?.id ?? null;
    setMoreMenuOpen(false);
    setFetchingCover(true);
    try {
      const fetched = await tauri.fetchCoverForUrl(url);
      const stillSameTarget =
        state.dbSession === reqSession &&
        state.inspectorMode === reqMode &&
        (reqMode === "create" || selectedBookmark()?.id === reqBmId);
      if (!stillSameTarget) return;
      if (reqMode === "create") {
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
  };

  const removeCover = async () => {
    setMoreMenuOpen(false);
    if (isCreate()) {
      setState("draft", "thumbnailUri", null);
      setCoverUri(null);
    } else {
      await saveEditPatch({ thumbnailUri: null }, "Removed cover");
    }
  };

  const fetchDescription = async () => {
    const url = urlInput().trim();
    if (!url) {
      setStatus("Enter a URL first");
      return;
    }
    setMoreMenuOpen(false);
    const reqMode = state.inspectorMode;
    const reqBmId = selectedBookmark()?.id ?? null;
    const reqUrl = url;
    const reqSession = state.dbSession;
    setFetchingDesc(true);
    try {
      const desc = await tauri.fetchDescriptionForUrl(url);
      const stillSameTarget =
        state.dbSession === reqSession &&
        state.inspectorMode === reqMode &&
        urlInput().trim() === reqUrl &&
        (reqMode === "create" || selectedBookmark()?.id === reqBmId);
      if (!stillSameTarget) return;
      if (desc?.trim()) {
        const trimmed = desc.trim();
        setNotesInput(trimmed);
        if (reqMode === "create") {
          setState("draft", "notes", trimmed);
          setStatus("Fetched description into notes");
        } else {
          await saveEditPatch({ notes: trimmed }, "Fetched description into notes");
        }
      } else {
        setStatus("No description found on page");
      }
    } catch (err) {
      setStatus(`Description fetch failed: ${err}`);
    } finally {
      setFetchingDesc(false);
    }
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
          <div class="inspector-header-left">
            <Show
              when={isCreate()}
              fallback={
                <Show when={canGoBack() || canGoForward()}>
                  <button
                    id="btn-nav-back"
                    class="folder-act-btn inspector-nav-btn tip-host"
                    type="button"
                    disabled={!canGoBack()}
                    aria-label="Back to previous bookmark"
                    onClick={() => void navigateBack()}
                  >
                    <Icon id="ic-arrow-left" class="ico ico-sm" />
                    <span class="ui-tip ui-tip-left" aria-hidden="true">
                      <span>Back</span>
                      <span class="kbd-hint">{`${MOD_KEY}[`}</span>
                    </span>
                  </button>
                  <button
                    id="btn-nav-forward"
                    class="folder-act-btn inspector-nav-btn tip-host"
                    type="button"
                    disabled={!canGoForward()}
                    aria-label="Forward to next bookmark"
                    onClick={() => void navigateForward()}
                  >
                    <Icon id="ic-arrow-right" class="ico ico-sm" />
                    <span class="ui-tip ui-tip-left" aria-hidden="true">
                      <span>Forward</span>
                      <span class="kbd-hint">{`${MOD_KEY}]`}</span>
                    </span>
                  </button>
                </Show>
              }
            >
              <span id="inspector-heading" class="insp-header-title">
                New Bookmark
              </span>
            </Show>
          </div>
          <div class="inspector-header-actions">
            <Show when={isCreate() || selectedBookmark()?.deletedAt == null}>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: delegates keyboard handling for menu trigger and popup */}
              <div
                class="insp-more-wrap"
                ref={moreMenuWrapRef}
                onKeyDown={(e) => {
                  if (!moreMenuOpen()) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setMoreMenuOpen(false);
                    moreTriggerRef?.focus();
                    return;
                  }
                  if (
                    e.key === "ArrowDown" ||
                    e.key === "ArrowUp" ||
                    e.key === "Home" ||
                    e.key === "End"
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    const items = Array.from(
                      moreMenuWrapRef?.querySelectorAll<HTMLButtonElement>(
                        '[role="menuitem"]:not(:disabled)',
                      ) ?? [],
                    );
                    if (items.length === 0) return;
                    const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
                    if (e.key === "Home") {
                      items[0]?.focus();
                    } else if (e.key === "End") {
                      items[items.length - 1]?.focus();
                    } else if (e.key === "ArrowDown") {
                      items[(currentIdx + 1) % items.length]?.focus();
                    } else {
                      items[currentIdx <= 0 ? items.length - 1 : currentIdx - 1]?.focus();
                    }
                    return;
                  }
                  if (e.key === " " || e.key === "Enter") {
                    e.stopPropagation();
                  }
                }}
              >
                <button
                  ref={moreTriggerRef}
                  id="btn-inspector-more"
                  class="folder-act-btn"
                  type="button"
                  aria-label="Bookmark actions"
                  aria-haspopup="menu"
                  aria-expanded={moreMenuOpen()}
                  onClick={() => setMoreMenuOpen((prev) => !prev)}
                >
                  <Icon id="ic-more" class="ico ico-sm" />
                </button>
                <Show when={moreMenuOpen()}>
                  <div class="insp-more-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      class="insp-more-item"
                      disabled={fetchingCover()}
                      onClick={() => void fetchCover()}
                    >
                      <Icon id="ic-refresh" class="ico ico-sm" />
                      <span>
                        {fetchingCover()
                          ? "Fetching cover…"
                          : coverUri()
                            ? "Refresh cover"
                            : "Fetch cover"}
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="insp-more-item"
                      onClick={openCoverUrlPopover}
                    >
                      <Icon id="ic-image" class="ico ico-sm" />
                      <span>Set cover URL…</span>
                    </button>
                    <Show when={coverUri()}>
                      <button
                        type="button"
                        role="menuitem"
                        class="insp-more-item"
                        onClick={() => void removeCover()}
                      >
                        <Icon id="ic-x" class="ico ico-sm" />
                        <span>Remove cover</span>
                      </button>
                    </Show>
                    <div class="insp-more-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      class="insp-more-item"
                      onClick={openIconPopover}
                    >
                      <Icon id="ic-edit" class="ico ico-sm" />
                      <span>Change icon…</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="insp-more-item"
                      disabled={fetchingDesc()}
                      onClick={() => void fetchDescription()}
                    >
                      <Icon id="ic-refresh" class="ico ico-sm" />
                      <span>{fetchingDesc() ? "Fetching description…" : "Fetch description"}</span>
                    </button>
                  </div>
                </Show>
              </div>
            </Show>
            <button
              id="btn-close-inspector"
              class="folder-act-btn"
              type="button"
              aria-label="Close inspector"
              onClick={() => {
                setMoreMenuOpen(false);
                setTagAdding(false);
                setLinkPickerOpen(false);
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
        </div>

        <Show when={coverUri() && !coverFailed()}>
          <div class="cover-hero">
            <div id="cover-frame" class="cover-frame">
              <img
                id="insp-cover-img"
                class="cover-img"
                src={coverUri() ?? undefined}
                alt="Cover preview"
                onError={() => setCoverFailed(true)}
              />
            </div>
            <Show when={isCreate() || selectedBookmark()?.deletedAt == null}>
              <div class="cover-overlay-actions">
                <button
                  id="btn-cover-fetch"
                  class="cover-overlay-btn"
                  type="button"
                  disabled={fetchingCover()}
                  aria-label="Refresh cover"
                  title="Refresh cover"
                  onClick={() => void fetchCover()}
                >
                  <Icon id="ic-refresh" class="ico ico-sm" />
                </button>
                <button
                  id="btn-cover-url"
                  class="cover-overlay-btn"
                  type="button"
                  aria-label="Set cover URL"
                  title="Set cover URL"
                  onClick={openCoverUrlPopover}
                >
                  <Icon id="ic-image" class="ico ico-sm" />
                </button>
                <button
                  id="btn-cover-remove"
                  class="cover-overlay-btn"
                  type="button"
                  aria-label="Remove cover"
                  title="Remove cover"
                  onClick={() => void removeCover()}
                >
                  <Icon id="ic-x" class="ico ico-sm" />
                </button>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={state.coverPopoverOpen}>
          <div class="insp-popover-slot">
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
          </div>
        </Show>

        <div class="inspector-identity">
          <button
            id="icon-swatch"
            class="icon-swatch"
            type="button"
            title="Change icon"
            aria-label="Change bookmark icon"
            aria-expanded={state.iconPopoverOpen}
            onClick={openIconPopover}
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
                : activeDomain()}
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
                  const reqSession = state.dbSession;
                  const reqMode = state.inspectorMode;
                  const reqBmId = selectedBookmark()?.id ?? null;
                  setFetchingIcon(true);
                  try {
                    const dataUri = await tauri.fetchIconForUrl(url);
                    const stillSameTarget =
                      state.dbSession === reqSession &&
                      state.inspectorMode === reqMode &&
                      (reqMode === "create" || selectedBookmark()?.id === reqBmId);
                    if (!stillSameTarget) return;
                    setState("iconPopoverOpen", false);
                    if (reqMode === "create") {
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
                  const reqSession = state.dbSession;
                  const reqMode = state.inspectorMode;
                  const reqBmId = selectedBookmark()?.id ?? null;
                  try {
                    const dataUri = await tauri.pickIconFile();
                    if (!dataUri) return;
                    const stillSameTarget =
                      state.dbSession === reqSession &&
                      state.inspectorMode === reqMode &&
                      (reqMode === "create" || selectedBookmark()?.id === reqBmId);
                    if (!stillSameTarget) return;
                    setState("iconPopoverOpen", false);
                    if (reqMode === "create") {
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

        <div class="insp-props">
          <div class="prop-row">
            <label class="prop-label" for="insp-folder">
              Folder
            </label>
            <select
              id="insp-folder"
              class="prop-control prop-select"
              classList={{ "prop-control-framed": isCreate() }}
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

          <div class="prop-row">
            <label class="prop-label" for="insp-url">
              URL
            </label>
            <div class="prop-value-stack">
              <input
                ref={urlRef}
                id="insp-url"
                class="prop-control prop-mono"
                classList={{ "prop-control-framed": isCreate() }}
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
          </div>

          <div class="prop-row prop-row-top">
            <label class="prop-label" for="insp-tag-input">
              Tags
            </label>
            <div class="prop-tags-cell">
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
                        const targetId = bm.id;
                        const reqSession = state.dbSession;
                        try {
                          await tauri.removeTag(targetId, tag);
                          if (state.dbSession !== reqSession) return;
                          if (
                            state.filter.collection.type === "untagged" ||
                            state.filter.tags.length > 0
                          ) {
                            await reloadAll();
                            return;
                          }
                          const currentIdx = state.bookmarks.findIndex((b) => b.id === targetId);
                          if (currentIdx >= 0) {
                            setState("bookmarks", currentIdx, "tags", (tags) =>
                              tags.filter((t) => t !== tag),
                            );
                          }
                          await loadOverview();
                        } catch (err) {
                          setStatus(`Remove tag failed: ${err}`);
                        }
                      }}
                    >
                      <span>{tag}</span>
                      <Icon id="ic-x" class="ico tag-x" />
                    </button>
                  )}
                </For>
                <Show when={!tagAdding() && !isCreate() && selectedBookmark()?.deletedAt == null}>
                  <button
                    type="button"
                    class="tag-add-chip"
                    onClick={() => {
                      setTagAdding(true);
                      setTimeout(() => tagInputRef?.focus(), 0);
                    }}
                  >
                    <Icon id="ic-plus" class="ico ico-sm" />
                    <span>Tag</span>
                  </button>
                </Show>
              </div>
              <Show when={tagAdding() || isCreate()}>
                <div class="tag-input-wrap">
                  <input
                    ref={tagInputRef}
                    id="insp-tag-input"
                    class="field-input tag-inline-input"
                    type="text"
                    placeholder="Add a tag…"
                    autocomplete="off"
                    spellcheck={false}
                    aria-label="Add tag"
                    value={tagInput()}
                    onInput={(e) => setTagInput(e.currentTarget.value)}
                    onFocus={() => setTagFocused(true)}
                    onBlur={() =>
                      setTimeout(() => {
                        setTagFocused(false);
                        if (!isCreate() && !tagInput().trim()) {
                          setTagAdding(false);
                        }
                      }, 120)
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        void addTag(tagInput());
                      } else if (e.key === "Escape" && !isCreate()) {
                        e.stopPropagation();
                        setTagInput("");
                        setTagAdding(false);
                        e.currentTarget.blur();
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
              </Show>
            </div>
          </div>
        </div>

        <section class="insp-section" aria-label="Notes">
          <div class="insp-section-header">
            <span class="insp-section-title">Notes</span>
            <button
              id="btn-notes-expand"
              class="insp-section-icon-btn"
              type="button"
              aria-label="Edit notes in expanded editor"
              title="Edit notes"
              onClick={() => setNotesModalOpen(true)}
            >
              <Icon id="ic-expand" class="ico ico-sm" />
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
                    const bmId = parseBookmarkLinkHref(href);
                    if (bmId != null) {
                      const linkState = noteLinkStates()[String(bmId)];
                      if (linkState === "trashed") {
                        setStatus("Linked bookmark is in Trash — restore it to open");
                        return;
                      }
                      if (linkState === "missing") {
                        const next = unlinkBookmarkInMarkdown(notesInput(), bmId);
                        if (next !== notesInput()) {
                          setNotesInput(next);
                          void saveEditPatch({ notes: next }, "Removed dead link from note").then(
                            (ok) => {
                              if (ok) bumpLinksRevision();
                            },
                          );
                        } else {
                          setStatus("Linked bookmark was permanently deleted");
                        }
                        return;
                      }
                      void jumpToBookmark(bmId);
                      return;
                    }
                    if (href && (href.startsWith("http://") || href.startsWith("https://"))) {
                      void openUrl(href);
                    }
                    return;
                  }
                  setNotesModalOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setNotesModalOpen(true);
                  }
                }}
                innerHTML={
                  notesInput().trim()
                    ? renderMarkdown(notesInput(), { linkStates: noteLinkStates() })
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
        </section>

        <Show when={!isCreate() && selectedBookmark()?.deletedAt == null}>
          <section class="insp-section" aria-label="Related bookmarks">
            <div class="insp-section-header">
              <span class="insp-section-title">
                Related
                <Show when={linkedBookmarks().length > 0}>
                  <span class="insp-section-count">{linkedBookmarks().length}</span>
                </Show>
              </span>
              <div class="insp-section-actions">
                <Show when={linkedBookmarks().length > 0}>
                  <button
                    type="button"
                    class="insp-section-icon-btn"
                    aria-label="Filter list to related bookmarks"
                    title="Filter list to related"
                    onClick={() => {
                      const bm = selectedBookmark();
                      if (bm) void filterRelatedTo(bm);
                    }}
                  >
                    <Icon id="ic-filter" class="ico ico-sm" />
                  </button>
                  <button
                    type="button"
                    class="insp-section-icon-btn"
                    aria-label="View neighborhood graph"
                    title="Neighborhood graph (G)"
                    onClick={() => {
                      const bm = selectedBookmark();
                      if (bm) openGraphForBookmark(bm.id);
                    }}
                  >
                    <Icon id="ic-graph" class="ico ico-sm" />
                  </button>
                </Show>
                <button
                  ref={linkToggleBtnRef}
                  type="button"
                  class="insp-section-action"
                  onClick={() => {
                    const next = !linkPickerOpen();
                    setLinkPickerOpen(next);
                    if (next) setTimeout(() => linkInputRef?.focus(), 0);
                  }}
                >
                  <Icon id="ic-plus" class="ico ico-sm" />
                  <span>Link</span>
                </button>
              </div>
            </div>
            <Show when={linkPickerOpen()}>
              <div
                class="link-input-wrap"
                onFocusIn={() => setLinkFocused(true)}
                onFocusOut={(e) => {
                  const nextTarget = e.relatedTarget as Node | null;
                  if (!e.currentTarget.contains(nextTarget)) {
                    setLinkFocused(false);
                    if (!linkQuery().trim() && !linkToggleBtnRef?.contains(nextTarget)) {
                      setLinkPickerOpen(false);
                    }
                  }
                }}
              >
                <input
                  ref={linkInputRef}
                  id="insp-link-input"
                  class="field-input"
                  type="text"
                  placeholder="Search bookmarks to link…"
                  autocomplete="off"
                  spellcheck={false}
                  aria-label="Link a bookmark"
                  value={linkQuery()}
                  onInput={(e) => setLinkQuery(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    const cands = linkCandidates();
                    if (e.key === "ArrowDown" && cands.length > 0) {
                      e.preventDefault();
                      setLinkActiveIndex((idx) => (idx + 1) % cands.length);
                    } else if (e.key === "ArrowUp" && cands.length > 0) {
                      e.preventDefault();
                      setLinkActiveIndex((idx) => (idx - 1 + cands.length) % cands.length);
                    } else if (e.key === "Enter" && cands.length > 0) {
                      e.preventDefault();
                      const chosen = cands[linkActiveIndex()] ?? cands[0];
                      if (chosen) void addLinkTo(chosen);
                    } else if (e.key === "Escape") {
                      e.stopPropagation();
                      setLinkFocused(false);
                      setLinkCandidates([]);
                      setLinkQuery("");
                      setLinkPickerOpen(false);
                      e.currentTarget.blur();
                    }
                  }}
                />
                <Show when={linkFocused() && linkCandidates().length > 0}>
                  <div id="link-suggestions" class="link-suggestions" role="listbox">
                    <For each={linkCandidates()}>
                      {(cand, idx) => (
                        <button
                          type="button"
                          class="link-suggestion"
                          classList={{ active: idx() === linkActiveIndex() }}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => void addLinkTo(cand)}
                        >
                          <LinkBookmarkIcon item={cand} />
                          <span class="linked-bookmark-text">
                            <span class="linked-bookmark-title">{cand.title || cand.url}</span>
                            <span class="linked-bookmark-domain">{cand.domain}</span>
                          </span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            </Show>
            <Show
              when={linkedBookmarks().length > 0}
              fallback={
                <Show when={!linkPickerOpen()}>
                  <p class="insp-empty-hint">No linked bookmarks</p>
                </Show>
              }
            >
              <div id="insp-links" class="linked-bookmarks">
                <For each={linkedBookmarks()}>
                  {(link) => (
                    <div class="linked-bookmark-item">
                      <button
                        type="button"
                        class="linked-bookmark-main"
                        onClick={() => void jumpToBookmark(link.id)}
                      >
                        <LinkBookmarkIcon item={link} />
                        <span class="linked-bookmark-text">
                          <span class="linked-bookmark-title">{link.title || link.url}</span>
                          <span class="linked-bookmark-meta">
                            <span class="linked-bookmark-domain">{link.domain}</span>
                            <Show when={link.inNote}>
                              <span class="linked-bookmark-badge">In note</span>
                            </Show>
                            <Show when={link.mentionedBy}>
                              <span class="linked-bookmark-badge">Backlink</span>
                            </Show>
                          </span>
                        </span>
                      </button>
                      <Show when={link.isManual}>
                        <button
                          type="button"
                          class="linked-bookmark-remove"
                          aria-label="Remove link"
                          title="Remove link"
                          onClick={() => void removeLinkFrom(link.id)}
                        >
                          <Icon id="ic-x" class="ico ico-sm" />
                        </button>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <Show when={suggestedLinks().length > 0}>
              <div class="suggested-links">
                <div class="suggested-links-label">Suggested</div>
                <div class="linked-bookmarks">
                  <For each={suggestedLinks()}>
                    {(sugg) => (
                      <div class="linked-bookmark-item suggested-link-item">
                        <button
                          type="button"
                          class="linked-bookmark-main"
                          onClick={() => void jumpToBookmark(sugg.id)}
                        >
                          <LinkBookmarkIcon item={sugg} />
                          <span class="linked-bookmark-text">
                            <span class="linked-bookmark-title">{sugg.title || sugg.url}</span>
                            <span class="linked-bookmark-meta">
                              <span class="suggested-link-reason">{sugg.reason}</span>
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          class="suggested-link-add"
                          aria-label={`Link ${sugg.title || sugg.url}`}
                          title="Add link"
                          onClick={() => void addLinkTo(sugg)}
                        >
                          <Icon id="ic-plus" class="ico ico-sm" />
                        </button>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </Show>
          </section>
        </Show>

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
