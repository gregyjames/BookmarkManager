import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js";
import {
  extractBookmarkLinkIds,
  parseBookmarkLinkHref,
  renderMarkdown,
  toggleTaskAtIndex,
  unlinkBookmarkInMarkdown,
} from "../markdown";
import {
  bumpLinksRevision,
  jumpToBookmark,
  notesModalOpen,
  openUrl,
  refreshBookmarks,
  selectedBookmark,
  setNotesModalOpen,
  setState,
  setStatus,
  state,
} from "../store";
import { tauri } from "../tauri";
import type { BookmarkLinkState } from "../types";
import { MOD_KEY } from "../utils";
import { Icon } from "./Icon";
import { MarkdownEditor, type MarkdownEditorHandle } from "./MarkdownEditor";

type NotesViewMode = "write" | "split" | "preview";

export function NotesModal() {
  let editorHandle: MarkdownEditorHandle | undefined;
  let previewRef: HTMLDivElement | undefined;
  let scrollSource: "editor" | "preview" | null = null;
  let scrollUnlockTimer: ReturnType<typeof setTimeout> | null = null;
  let linkStatusSeq = 0;

  const [mode, setMode] = createSignal<NotesViewMode>("split");
  const [value, setValue] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [linkStates, setLinkStates] = createSignal<Record<string, BookmarkLinkState>>({});

  const isCreate = () => state.inspectorMode === "create";
  const isOpen = () => notesModalOpen() && (isCreate() || selectedBookmark() != null);

  const headerTitle = () => {
    if (isCreate()) return state.draft.title.trim() || "New Bookmark";
    const bm = selectedBookmark();
    return bm ? bm.title.trim() || bm.url : "";
  };

  const headerDomain = () => {
    if (isCreate()) return state.draft.url.trim();
    return selectedBookmark()?.domain ?? "";
  };

  onCleanup(() => {
    if (scrollUnlockTimer != null) clearTimeout(scrollUnlockTimer);
  });

  createEffect(() => {
    if (!isOpen()) return;
    const handleModalKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key === "Enter")) {
        e.preventDefault();
        e.stopPropagation();
        void saveAndClose();
      }
    };
    document.addEventListener("keydown", handleModalKeyDown);
    onCleanup(() => document.removeEventListener("keydown", handleModalKeyDown));
  });

  createEffect(() => {
    const open = isOpen();
    const create = isCreate();
    const _bmId = create ? null : (selectedBookmark()?.id ?? null);
    if (!open) return;
    setValue(untrack(() => (create ? state.draft.notes : (selectedBookmark()?.notes ?? ""))));
    setTimeout(() => {
      if (untrack(mode) !== "preview") editorHandle?.focus();
    }, 0);
  });

  createEffect(() => {
    const _gen = state.dbGeneration;
    const _trash = state.trashCount;
    const open = isOpen();
    const ids = extractBookmarkLinkIds(value());
    if (!open || ids.length === 0) {
      linkStatusSeq += 1;
      setLinkStates({});
      return;
    }
    const seq = ++linkStatusSeq;
    const reqSession = state.dbSession;
    tauri
      .getBookmarkLinkStatuses(ids)
      .then((statuses) => {
        if (seq === linkStatusSeq && state.dbSession === reqSession) {
          setLinkStates(statuses);
        }
      })
      .catch(() => {
        if (seq === linkStatusSeq) setLinkStates({});
      });
  });

  const lockScrollSource = (source: "editor" | "preview") => {
    scrollSource = source;
    if (scrollUnlockTimer != null) clearTimeout(scrollUnlockTimer);
    scrollUnlockTimer = setTimeout(() => {
      scrollSource = null;
      scrollUnlockTimer = null;
    }, 80);
  };

  const handleEditorScrollRatio = (ratio: number) => {
    if (mode() !== "split" || !previewRef || scrollSource === "preview") return;
    const max = previewRef.scrollHeight - previewRef.clientHeight;
    if (max <= 0) return;
    lockScrollSource("editor");
    previewRef.scrollTop = ratio * max;
  };

  const handlePreviewScroll = () => {
    if (mode() !== "split" || !previewRef || scrollSource === "editor") return;
    const max = previewRef.scrollHeight - previewRef.clientHeight;
    if (max <= 0) return;
    lockScrollSource("preview");
    editorHandle?.setScrollRatio(previewRef.scrollTop / max);
  };

  const saveAndClose = async (): Promise<boolean> => {
    if (saving()) return false;
    const trimmed = value().trim();
    if (isCreate()) {
      setState("draft", "notes", trimmed);
      setNotesModalOpen(false);
      return true;
    }
    const bm = selectedBookmark();
    if (!bm) {
      setNotesModalOpen(false);
      return false;
    }
    if (trimmed === bm.notes) {
      setNotesModalOpen(false);
      return true;
    }
    const reqSession = state.dbSession;
    const targetId = bm.id;
    setSaving(true);
    try {
      await tauri.updateBookmark(targetId, {
        title: bm.title,
        url: bm.url,
        folderId: bm.folderId,
        notes: trimmed,
      });
    } catch (err) {
      setStatus(`Failed to save notes: ${err}`);
      setSaving(false);
      return false;
    }

    if (state.dbSession !== reqSession) {
      setSaving(false);
      setNotesModalOpen(false);
      return false;
    }

    if (state.filter.query.trim()) {
      try {
        await refreshBookmarks();
        if (state.dbSession !== reqSession) {
          setSaving(false);
          return false;
        }
        setStatus("Saved notes");
      } catch (err) {
        if (state.dbSession !== reqSession) {
          setSaving(false);
          return false;
        }
        setStatus(`Saved notes, but refresh failed: ${err}`);
      }
    } else {
      const currentIdx = state.bookmarks.findIndex((b) => b.id === targetId);
      if (currentIdx >= 0) {
        setState("bookmarks", currentIdx, (prev) => ({
          ...prev,
          notes: trimmed,
          lastModified: Date.now() * 1000,
        }));
      }
      await refreshBookmarks().catch(() => {});
      if (state.dbSession !== reqSession) {
        setSaving(false);
        return false;
      }
      setStatus("Saved notes");
    }
    bumpLinksRevision();
    setSaving(false);
    if (value().trim() !== trimmed) {
      return false;
    }
    setNotesModalOpen(false);
    return true;
  };

  const handlePreviewClick = (e: MouseEvent) => {
    if (saving()) {
      e.preventDefault();
      return;
    }
    const target = e.target;
    if (target instanceof HTMLInputElement && target.type === "checkbox" && previewRef) {
      const boxes = Array.from(previewRef.querySelectorAll('input[type="checkbox"]'));
      const idx = boxes.indexOf(target);
      if (idx >= 0) {
        setValue(toggleTaskAtIndex(value(), idx));
      }
      return;
    }
    const anchor = target instanceof Element ? target.closest("a") : null;
    if (!anchor) return;
    const href = anchor.getAttribute("href");
    e.preventDefault();
    const bmId = parseBookmarkLinkHref(href);
    if (bmId != null) {
      const linkState = linkStates()[String(bmId)];
      if (linkState === "trashed") {
        setStatus("Linked bookmark is in Trash — restore it to open");
        return;
      }
      if (linkState === "missing") {
        const next = unlinkBookmarkInMarkdown(value(), bmId);
        if (next !== value()) {
          setValue(next);
          setStatus("Removed dead link from note");
        } else {
          setStatus("Linked bookmark was permanently deleted");
        }
        return;
      }
      const reqSession = state.dbSession;
      void (async () => {
        const saved = await saveAndClose();
        if (saved && state.dbSession === reqSession) {
          await jumpToBookmark(bmId);
        }
      })();
      return;
    }
    if (href && (href.startsWith("http://") || href.startsWith("https://"))) {
      void openUrl(href);
    }
  };

  const wordCount = () => {
    const trimmed = value().trim();
    if (!trimmed) return 0;
    return trimmed.split(/\s+/).length;
  };

  return (
    <Show when={isOpen()}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss */}
      <div
        id="notes-overlay"
        class="notes-overlay"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) void saveAndClose();
        }}
      >
        <div class="notes-modal-shell">
          <div
            class="notes-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Markdown notes editor"
          >
            <header class="notes-modal-header">
              <div class="notes-modal-meta">
                <div class="notes-modal-title">{headerTitle()}</div>
                <Show when={headerDomain()}>
                  <div class="notes-modal-domain">{headerDomain()}</div>
                </Show>
              </div>

              <div class="notes-mode-tabs" role="tablist" aria-label="Editor view mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode() === "write"}
                  class="notes-mode-btn"
                  classList={{ active: mode() === "write" }}
                  onClick={() => setMode("write")}
                >
                  Write
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode() === "split"}
                  class="notes-mode-btn"
                  classList={{ active: mode() === "split" }}
                  onClick={() => setMode("split")}
                >
                  Split
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode() === "preview"}
                  class="notes-mode-btn"
                  classList={{ active: mode() === "preview" }}
                  onClick={() => setMode("preview")}
                >
                  Preview
                </button>
              </div>

              <button
                id="btn-notes-done"
                class="btn btn-primary tip-host"
                type="button"
                disabled={saving()}
                onClick={() => void saveAndClose()}
              >
                {saving() ? "Saving…" : "Done"}
                <span class="ui-tip ui-tip-right" aria-hidden="true">
                  <span>Save &amp; close</span>
                  <span class="kbd-hint">{`${MOD_KEY}Enter`}</span>
                </span>
              </button>
            </header>

            <Show when={mode() !== "preview"}>
              <div class="notes-toolbar" role="toolbar" aria-label="Markdown formatting toolbar">
                <button
                  type="button"
                  class="notes-tool-btn"
                  aria-label="Bold"
                  title={`Bold (${MOD_KEY}B)`}
                  onClick={() => editorHandle?.wrap("**", "**", "bold text")}
                >
                  <Icon id="ic-bold" class="ico ico-sm" />
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  aria-label="Italic"
                  title={`Italic (${MOD_KEY}I)`}
                  onClick={() => editorHandle?.wrap("*", "*", "italic text")}
                >
                  <Icon id="ic-italic" class="ico ico-sm" />
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  aria-label="Heading"
                  title="Heading"
                  onClick={() => editorHandle?.prefixLine("## ", "Heading")}
                >
                  <Icon id="ic-heading" class="ico ico-sm" />
                </button>
                <span class="notes-tool-sep" aria-hidden="true" />
                <button
                  type="button"
                  class="notes-tool-btn"
                  aria-label="Bullet list"
                  title="Bullet list"
                  onClick={() => editorHandle?.prefixLine("- ", "list item")}
                >
                  <Icon id="ic-list" class="ico ico-sm" />
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  aria-label="Checklist"
                  title="Checklist item"
                  onClick={() => editorHandle?.prefixLine("- [ ] ", "task")}
                >
                  <Icon id="ic-checklist" class="ico ico-sm" />
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  aria-label="Quote"
                  title="Quote"
                  onClick={() => editorHandle?.prefixLine("> ", "quote")}
                >
                  <Icon id="ic-quote" class="ico ico-sm" />
                </button>
                <span class="notes-tool-sep" aria-hidden="true" />
                <button
                  type="button"
                  class="notes-tool-btn"
                  aria-label="Inline code"
                  title="Inline code"
                  onClick={() => editorHandle?.wrap("`", "`", "code")}
                >
                  <Icon id="ic-code" class="ico ico-sm" />
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  aria-label="Code block"
                  title="Code block"
                  onClick={() => editorHandle?.insertBlock("```\ncode\n```\n")}
                >
                  <Icon id="ic-codeblock" class="ico ico-sm" />
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  aria-label="Link"
                  title={`Link (${MOD_KEY}K)`}
                  onClick={() => editorHandle?.wrap("[", "](https://)", "link text")}
                >
                  <Icon id="ic-link" class="ico ico-sm" />
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  aria-label="Link bookmark"
                  title="Link bookmark ([[)"
                  onClick={() => editorHandle?.insertBookmarkLinkTrigger()}
                >
                  <Icon id="ic-bookmark" class="ico ico-sm" />
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  aria-label="Horizontal rule"
                  title="Horizontal rule"
                  onClick={() => editorHandle?.insertBlock("\n---\n")}
                >
                  <Icon id="ic-hr" class="ico ico-sm" />
                </button>
              </div>
            </Show>

            <div class="notes-body" classList={{ split: mode() === "split" }}>
              <Show when={mode() !== "preview"}>
                <MarkdownEditor
                  value={value()}
                  onChange={setValue}
                  onSaveAndClose={() => void saveAndClose()}
                  onScrollRatio={handleEditorScrollRatio}
                  searchBookmarks={(q) =>
                    tauri.searchNoteLinkBookmarks(
                      isCreate() ? null : (selectedBookmark()?.id ?? null),
                      q,
                      8,
                    )
                  }
                  handleRef={(handle) => {
                    editorHandle = handle;
                  }}
                />
              </Show>
              <Show when={mode() !== "write"}>
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: delegate link and checkbox clicks */}
                {/* biome-ignore lint/a11y/noStaticElementInteractions: preview container delegates clicks */}
                <div
                  ref={previewRef}
                  class="notes-preview"
                  onScroll={handlePreviewScroll}
                  onClick={handlePreviewClick}
                  innerHTML={
                    value().trim()
                      ? renderMarkdown(value(), {
                          interactiveTasks: true,
                          linkStates: linkStates(),
                        })
                      : '<p class="notes-preview-empty">Nothing to preview yet.</p>'
                  }
                />
              </Show>
            </div>

            <footer class="notes-modal-footer">
              <span>
                {wordCount()} {wordCount() === 1 ? "word" : "words"}
              </span>
              <span>{`${MOD_KEY}Enter to save · Esc to close`}</span>
            </footer>
          </div>
        </div>
      </div>
    </Show>
  );
}
