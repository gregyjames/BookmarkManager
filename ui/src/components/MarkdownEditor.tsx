import {
  autocompletion,
  type CompletionContext,
  type CompletionResult,
  closeCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState, Prec } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  keymap,
  placeholder,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { createEffect, onCleanup, onMount } from "solid-js";
import { formatBookmarkMarkdownLink } from "../markdown";
import type { LinkedBookmarkRow } from "../types";

export interface MarkdownEditorHandle {
  focus: () => void;
  wrap: (before: string, after: string, placeholderText: string) => void;
  prefixLine: (prefix: string, placeholderText: string) => void;
  insertBlock: (snippet: string) => void;
  insertBookmarkLinkTrigger: () => void;
  setScrollRatio: (ratio: number) => void;
}

const evermarkEditorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--surface-elevated)",
    color: "var(--ink)",
    fontFamily: "var(--font-mono)",
    fontSize: "13.5px",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "var(--font-mono)",
    lineHeight: "1.65",
  },
  ".cm-content": {
    padding: "20px 24px",
    caretColor: "var(--accent)",
    minHeight: "100%",
  },
  ".cm-line": {
    padding: "0",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--accent)",
    borderLeftWidth: "1.75px",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--accent-wash)",
  },
  ".cm-activeLine": {
    backgroundColor: "var(--row-hover)",
    borderRadius: "4px",
  },
  ".cm-placeholder": {
    color: "var(--muted)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete": {
    backgroundColor: "var(--surface-elevated)",
    border: "1px solid var(--border)",
    borderRadius: "var(--r-md)",
    boxShadow: "var(--shadow-md)",
    padding: "4px",
    fontFamily: "var(--font-ui)",
    fontSize: "12.5px",
    overflow: "hidden",
  },
  ".cm-tooltip-autocomplete > ul": {
    maxHeight: "220px",
    fontFamily: "var(--font-ui)",
  },
  ".cm-tooltip-autocomplete > ul > li": {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    padding: "6px 8px",
    borderRadius: "var(--r-sm)",
    color: "var(--ink)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent-wash)",
    color: "var(--ink)",
  },
  ".cm-completionLabel": {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: "500",
  },
  ".cm-completionDetail": {
    marginLeft: "auto",
    color: "var(--muted)",
    fontSize: "11px",
    fontStyle: "normal",
    whiteSpace: "nowrap",
    flexShrink: "0",
  },
});

const evermarkHighlightStyle = HighlightStyle.define([
  {
    tag: tags.heading1,
    fontFamily: "var(--font-ui)",
    fontSize: "1.35em",
    fontWeight: "650",
    letterSpacing: "-0.025em",
    color: "var(--ink)",
  },
  {
    tag: tags.heading2,
    fontFamily: "var(--font-ui)",
    fontSize: "1.2em",
    fontWeight: "600",
    letterSpacing: "-0.02em",
    color: "var(--ink)",
  },
  {
    tag: [tags.heading3, tags.heading4],
    fontFamily: "var(--font-ui)",
    fontSize: "1.06em",
    fontWeight: "600",
    letterSpacing: "-0.015em",
    color: "var(--ink)",
  },
  { tag: tags.strong, fontWeight: "700", color: "var(--ink)" },
  { tag: tags.emphasis, fontStyle: "italic", color: "var(--ink)" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--muted)" },
  { tag: [tags.link, tags.url], color: "var(--accent)", textDecoration: "underline" },
  { tag: tags.monospace, color: "var(--accent)" },
  { tag: tags.quote, fontStyle: "italic", color: "var(--muted)" },
  { tag: [tags.processingInstruction, tags.meta, tags.punctuation], color: "var(--muted)" },
  { tag: tags.list, color: "var(--accent)" },
]);

export function MarkdownEditor(props: {
  value: string;
  onChange: (next: string) => void;
  onSaveAndClose: () => void;
  onScrollRatio?: (ratio: number) => void;
  searchBookmarks?: (query: string) => Promise<LinkedBookmarkRow[]>;
  handleRef?: (handle: MarkdownEditorHandle) => void;
}) {
  let hostRef: HTMLDivElement | undefined;
  let view: EditorView | undefined;
  let applyingExternal = false;
  let scrollRaf: number | null = null;

  const wrap = (before: string, after: string, placeholderText: string) => {
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const selected = view.state.sliceDoc(from, to);
    const inner = selected || placeholderText;
    const insert = `${before}${inner}${after}`;
    view.dispatch({
      changes: { from, to, insert },
      selection: {
        anchor: from + before.length,
        head: from + before.length + inner.length,
      },
    });
    view.focus();
  };

  const prefixLine = (prefix: string, placeholderText: string) => {
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const line = view.state.doc.lineAt(from);
    if (from === to && !line.text.trim()) {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: `${prefix}${placeholderText}` },
        selection: {
          anchor: line.from + prefix.length,
          head: line.from + prefix.length + placeholderText.length,
        },
      });
    } else {
      const startLine = view.state.doc.lineAt(from).number;
      const endLine = view.state.doc.lineAt(to).number;
      const changes = [];
      for (let ln = startLine; ln <= endLine; ln++) {
        const cur = view.state.doc.line(ln);
        changes.push({ from: cur.from, insert: prefix });
      }
      view.dispatch({ changes });
    }
    view.focus();
  };

  const insertBlock = (snippet: string) => {
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const line = view.state.doc.lineAt(from);
    const needsLeadingNewline = from > line.from || line.text.trim().length > 0;
    const insert = `${needsLeadingNewline ? "\n" : ""}${snippet}`;
    const cursor = from + insert.length;
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: cursor },
    });
    view.focus();
  };

  const insertBookmarkLinkTrigger = () => {
    if (!view) return;
    const { from, to } = view.state.selection.main;
    view.dispatch({
      changes: { from, to, insert: "[[" },
      selection: { anchor: from + 2 },
    });
    view.focus();
    startCompletion(view);
  };

  const setScrollRatio = (ratio: number) => {
    if (!view) return;
    const scroller = view.scrollDOM;
    const max = scroller.scrollHeight - scroller.clientHeight;
    if (max <= 0) return;
    scroller.scrollTop = Math.max(0, Math.min(1, ratio)) * max;
  };

  onMount(() => {
    if (!hostRef) return;

    const handleScroll = () => {
      if (!view || !props.onScrollRatio || scrollRaf != null) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null;
        if (!view || !props.onScrollRatio) return;
        const scroller = view.scrollDOM;
        const max = scroller.scrollHeight - scroller.clientHeight;
        if (max <= 0) return;
        props.onScrollRatio(scroller.scrollTop / max);
      });
    };

    const bookmarkCompletionSource = async (
      context: CompletionContext,
    ): Promise<CompletionResult | null> => {
      if (!props.searchBookmarks) return null;
      const match = context.matchBefore(/\[\[[^\]\n]*$/);
      if (!match) return null;
      const query = match.text.slice(2).trim();
      const results = await props.searchBookmarks(query);
      if (results.length === 0) return null;
      return {
        from: match.from,
        filter: false,
        options: results.map((bm) => ({
          label: bm.title || bm.url,
          detail: bm.domain,
          apply: (cmView, _completion, from, to) => {
            const text = formatBookmarkMarkdownLink(bm.title, bm.url, bm.id);
            cmView.dispatch({
              changes: { from, to, insert: text },
              selection: { anchor: from + text.length },
            });
          },
        })),
      };
    };

    const state = EditorState.create({
      doc: props.value,
      extensions: [
        evermarkEditorTheme,
        syntaxHighlighting(evermarkHighlightStyle),
        history(),
        drawSelection(),
        highlightActiveLine(),
        EditorView.lineWrapping,
        placeholder("Write Markdown notes…"),
        markdown({ base: markdownLanguage }),
        autocompletion({
          override: [bookmarkCompletionSource],
          activateOnTyping: true,
          closeOnBlur: true,
          icons: false,
        }),
        Prec.highest(
          keymap.of([
            {
              key: "Escape",
              run: (v) => {
                if (closeCompletion(v)) return true;
                props.onSaveAndClose();
                return true;
              },
            },
            {
              key: "Mod-Enter",
              run: () => {
                props.onSaveAndClose();
                return true;
              },
            },
            {
              key: "Mod-b",
              run: () => {
                wrap("**", "**", "bold text");
                return true;
              },
            },
            {
              key: "Mod-i",
              run: () => {
                wrap("*", "*", "italic text");
                return true;
              },
            },
            {
              key: "Mod-k",
              run: () => {
                wrap("[", "](https://)", "link text");
                return true;
              },
            },
          ]),
        ),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !applyingExternal) {
            props.onChange(update.state.doc.toString());
          }
        }),
      ],
    });

    view = new EditorView({ state, parent: hostRef });
    view.scrollDOM.addEventListener("scroll", handleScroll, { passive: true });

    props.handleRef?.({
      focus: () => view?.focus(),
      wrap,
      prefixLine,
      insertBlock,
      insertBookmarkLinkTrigger,
      setScrollRatio,
    });

    onCleanup(() => {
      if (scrollRaf != null) cancelAnimationFrame(scrollRaf);
      view?.scrollDOM.removeEventListener("scroll", handleScroll);
      view?.destroy();
      view = undefined;
    });
  });

  createEffect(() => {
    const next = props.value;
    if (!view) return;
    const current = view.state.doc.toString();
    if (next === current) return;
    const { anchor, head } = view.state.selection.main;
    const maxPos = next.length;
    applyingExternal = true;
    try {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: next },
        selection: {
          anchor: Math.min(anchor, maxPos),
          head: Math.min(head, maxPos),
        },
      });
    } finally {
      applyingExternal = false;
    }
  });

  return <div ref={hostRef} class="notes-cm-host" />;
}
