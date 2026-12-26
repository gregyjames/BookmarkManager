import { createEffect, createSignal, Show, untrack } from "solid-js";
import { renderMarkdown, wrapSelection } from "../markdown";
import {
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
import { MOD_KEY } from "../utils";
import { Icon } from "./Icon";

type NotesViewMode = "write" | "split" | "preview";

export function NotesModal() {
  let editorRef: HTMLTextAreaElement | undefined;
  const [mode, setMode] = createSignal<NotesViewMode>("split");
  const [value, setValue] = createSignal("");
  const [saving, setSaving] = createSignal(false);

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

  createEffect(() => {
    const open = isOpen();
    const create = isCreate();
    const _bmId = create ? null : (selectedBookmark()?.id ?? null);
    if (!open) return;
    setValue(untrack(() => (create ? state.draft.notes : (selectedBookmark()?.notes ?? ""))));
    setTimeout(() => {
      if (untrack(mode) !== "preview") editorRef?.focus();
    }, 0);
  });

  const applyFormat = (before: string, after: string, placeholder: string) => {
    const el = editorRef;
    const current = value();
    const start = el ? el.selectionStart : current.length;
    const end = el ? el.selectionEnd : current.length;
    const next = wrapSelection(current, start, end, before, after, placeholder);
    setValue(next.value);
    if (el) {
      el.focus();
      requestAnimationFrame(() => {
        el.setSelectionRange(next.selectionStart, next.selectionEnd);
      });
    }
  };

  const saveAndClose = async () => {
    if (saving()) return;
    const trimmed = value().trim();
    if (isCreate()) {
      setState("draft", "notes", trimmed);
      setNotesModalOpen(false);
      return;
    }
    const bm = selectedBookmark();
    if (!bm) {
      setNotesModalOpen(false);
      return;
    }
    if (trimmed === bm.notes) {
      setNotesModalOpen(false);
      return;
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
      return;
    }

    if (state.dbSession !== reqSession) {
      setSaving(false);
      setNotesModalOpen(false);
      return;
    }

    if (state.filter.query.trim()) {
      try {
        await refreshBookmarks();
        setStatus("Saved notes");
      } catch (err) {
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
      setStatus("Saved notes");
    }
    setSaving(false);
    setNotesModalOpen(false);
  };

  const handlePreviewClick = (e: MouseEvent) => {
    const target = e.target instanceof Element ? e.target.closest("a") : null;
    if (!target) return;
    const href = target.getAttribute("href");
    e.preventDefault();
    if (href && (href.startsWith("http://") || href.startsWith("https://"))) {
      void openUrl(href);
    }
  };

  const handleEditorKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      void saveAndClose();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void saveAndClose();
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      const k = e.key.toLowerCase();
      if (k === "b") {
        e.preventDefault();
        applyFormat("**", "**", "bold text");
      } else if (k === "i") {
        e.preventDefault();
        applyFormat("*", "*", "italic text");
      } else if (k === "k") {
        e.preventDefault();
        applyFormat("[", "](https://)", "link text");
      }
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
                  title={`Bold (${MOD_KEY}B)`}
                  onClick={() => applyFormat("**", "**", "bold text")}
                >
                  <strong>B</strong>
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  title={`Italic (${MOD_KEY}I)`}
                  onClick={() => applyFormat("*", "*", "italic text")}
                >
                  <em>I</em>
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  title="Heading"
                  onClick={() => applyFormat("## ", "", "Heading")}
                >
                  H
                </button>
                <span class="notes-tool-sep" aria-hidden="true" />
                <button
                  type="button"
                  class="notes-tool-btn"
                  title="Bullet list"
                  onClick={() => applyFormat("- ", "", "list item")}
                >
                  • List
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  title="Checklist item"
                  onClick={() => applyFormat("- [ ] ", "", "task")}
                >
                  ☐ Task
                </button>
                <span class="notes-tool-sep" aria-hidden="true" />
                <button
                  type="button"
                  class="notes-tool-btn"
                  title="Inline code"
                  onClick={() => applyFormat("`", "`", "code")}
                >
                  {"</>"}
                </button>
                <button
                  type="button"
                  class="notes-tool-btn"
                  title={`Link (${MOD_KEY}K)`}
                  onClick={() => applyFormat("[", "](https://)", "link text")}
                >
                  <Icon id="ic-external" class="ico ico-sm" />
                  <span>Link</span>
                </button>
              </div>
            </Show>

            <div class="notes-body" classList={{ split: mode() === "split" }}>
              <Show when={mode() !== "preview"}>
                <textarea
                  ref={editorRef}
                  id="notes-modal-editor"
                  class="notes-editor"
                  placeholder="Write Markdown notes…"
                  value={value()}
                  onInput={(e) => setValue(e.currentTarget.value)}
                  onKeyDown={handleEditorKeyDown}
                />
              </Show>
              <Show when={mode() !== "write"}>
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: delegate link clicks to external browser */}
                {/* biome-ignore lint/a11y/noStaticElementInteractions: preview container delegates anchor clicks */}
                <div
                  class="notes-preview"
                  onClick={handlePreviewClick}
                  innerHTML={
                    value().trim()
                      ? renderMarkdown(value())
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
