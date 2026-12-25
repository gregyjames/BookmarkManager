import { For } from "solid-js";
import appIconUrl from "../../app-icon.png";
import {
  clearRecentDbs,
  onDatabaseSwitched,
  recentDbs,
  removeRecentDb,
  setWelcomeError,
  welcomeError,
  welcomeOpen,
} from "../store";
import { cueWelcomeButterfly, cueWelcomePulse } from "../sylva";
import { tauri } from "../tauri";
import { Icon } from "./Icon";

export function WelcomeOverlay() {
  return (
    <div
      id="welcome-overlay"
      class="welcome-overlay"
      classList={{ hidden: !welcomeOpen() }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
    >
      <header class="welcome-topbar" data-tauri-drag-region>
        <div class="welcome-brand">
          <img
            class="brand-app-icon brand-app-icon-sm"
            src={appIconUrl}
            alt=""
            aria-hidden="true"
          />
          <span class="title-4">Evermark</span>
        </div>
      </header>

      <main class="welcome-main">
        <div class="welcome-container">
          <section class="welcome-hero">
            <h1 id="welcome-title" class="heading-2 welcome-hero-title">
              Your bookmarks,
              <br />
              private and local.
            </h1>
            <p class="body-3 welcome-hero-sub">
              Open an existing SQLite archive or choose where to create a new library on your
              computer.
            </p>
            <div class="welcome-cta-row">
              <button
                id="btn-welcome-open"
                class="welcome-btn-primary button-md"
                type="button"
                onPointerEnter={cueWelcomeButterfly}
                onClick={async () => {
                  cueWelcomePulse();
                  setWelcomeError("");
                  try {
                    const info = await tauri.pickAndOpenDatabase();
                    if (info) await onDatabaseSwitched(info, "Opened");
                  } catch (err) {
                    setWelcomeError(String(err));
                  }
                }}
              >
                Open database
              </button>
              <button
                id="btn-welcome-new"
                class="welcome-btn-secondary button-md"
                type="button"
                onPointerEnter={cueWelcomeButterfly}
                onClick={async () => {
                  cueWelcomePulse();
                  setWelcomeError("");
                  try {
                    const info = await tauri.pickAndCreateDatabase();
                    if (info) await onDatabaseSwitched(info, "Created");
                  } catch (err) {
                    setWelcomeError(String(err));
                  }
                }}
              >
                Create new database
              </button>
            </div>
            <div
              id="welcome-error"
              class="field-error"
              classList={{ hidden: !welcomeError() }}
              role="alert"
            >
              {welcomeError()}
            </div>
          </section>

          <section class="welcome-recents-wrap" aria-label="Recent libraries">
            <div id="welcome-recents" class="welcome-card welcome-recents-card">
              <div class="welcome-recents-header">
                <span class="title-4">Recent libraries</span>
                <button
                  id="btn-clear-recents"
                  class="welcome-clear-btn caption-4"
                  classList={{ hidden: recentDbs().length === 0 }}
                  type="button"
                  onClick={clearRecentDbs}
                >
                  Clear
                </button>
              </div>
              <div id="recent-db-list" class="welcome-recent-list">
                <For each={recentDbs()}>
                  {(item) => {
                    const openItem = async () => {
                      setWelcomeError("");
                      try {
                        const info = await tauri.openDatabasePath(item.path);
                        await onDatabaseSwitched(info, "Opened");
                      } catch (err) {
                        setWelcomeError(String(err));
                      }
                    };
                    return (
                      // biome-ignore lint/a11y/useSemanticElements: row contains nested remove button
                      <div
                        class="welcome-recent-row"
                        role="button"
                        tabIndex={0}
                        onClick={openItem}
                        onPointerEnter={cueWelcomePulse}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void openItem();
                        }}
                      >
                        <div class="welcome-recent-meta">
                          <span class="welcome-recent-name title-4">{item.name}</span>
                          <span class="welcome-recent-path caption-5" title={item.path}>
                            {item.path}
                          </span>
                        </div>
                        <button
                          type="button"
                          class="welcome-recent-remove"
                          title="Remove from recents"
                          aria-label={`Remove ${item.name} from recents`}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeRecentDb(item.path);
                          }}
                        >
                          <Icon id="ic-x" class="ico ico-xs" />
                        </button>
                      </div>
                    );
                  }}
                </For>
              </div>
              <div
                id="welcome-recents-empty"
                class="welcome-recents-empty caption-2"
                classList={{ hidden: recentDbs().length > 0 }}
              >
                Libraries you open appear here for one click access.
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
