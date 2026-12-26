import { For, Show } from "solid-js";
import { setShortcutsModalOpen, shortcutsModalOpen } from "../store";
import { MOD_KEY } from "../utils";
import { Icon } from "./Icon";

interface ShortcutItem {
  label: string;
  keys: string[];
}

interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "Navigation",
    items: [
      { label: "Move selection", keys: ["↑", "↓"] },
      { label: "Move selection (Vim)", keys: ["J", "K"] },
      { label: "Back in linked bookmarks", keys: [`${MOD_KEY}[`] },
      { label: "Forward in linked bookmarks", keys: [`${MOD_KEY}]`] },
      { label: "Open neighborhood graph", keys: ["G"] },
      { label: "Focus search", keys: [`${MOD_KEY}K`] },
      { label: "Clear filters or close", keys: ["Esc"] },
    ],
  },
  {
    title: "Bookmarks",
    items: [
      { label: "Open selected URL", keys: ["Enter"] },
      { label: "Toggle inspector", keys: ["Space", "E"] },
      { label: "New bookmark", keys: [`${MOD_KEY}N`] },
      { label: "Copy URL", keys: [`${MOD_KEY}C`] },
    ],
  },
  {
    title: "Library & Editor",
    items: [
      { label: "Import bookmarks", keys: [`${MOD_KEY}I`] },
      { label: "Lock encrypted vault", keys: [`${MOD_KEY}L`] },
      { label: "Save & close notes editor", keys: [`${MOD_KEY}Enter`] },
      { label: "Open settings", keys: [`${MOD_KEY},`] },
      { label: "Show keyboard shortcuts", keys: ["?"] },
    ],
  },
];

export function ShortcutsModal() {
  return (
    <Show when={shortcutsModalOpen()}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss */}
      <div
        id="shortcuts-overlay"
        class="shortcuts-overlay"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) setShortcutsModalOpen(false);
        }}
      >
        <div
          class="shortcuts-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard shortcuts"
        >
          <header class="shortcuts-header">
            <h2 class="shortcuts-title">Keyboard Shortcuts</h2>
            <button
              id="btn-shortcuts-close"
              class="folder-act-btn"
              type="button"
              aria-label="Close shortcuts"
              onClick={() => setShortcutsModalOpen(false)}
            >
              <Icon id="ic-x" class="ico ico-sm" />
            </button>
          </header>
          <div class="shortcuts-body">
            <For each={SHORTCUT_GROUPS}>
              {(group) => (
                <section class="shortcuts-group">
                  <h3 class="shortcuts-group-title">{group.title}</h3>
                  <For each={group.items}>
                    {(item) => (
                      <div class="shortcuts-row">
                        <span class="shortcuts-label">{item.label}</span>
                        <span class="shortcuts-keys">
                          <For each={item.keys}>{(key) => <kbd class="kbd-hint">{key}</kbd>}</For>
                        </span>
                      </div>
                    )}
                  </For>
                </section>
              )}
            </For>
          </div>
        </div>
      </div>
    </Show>
  );
}
