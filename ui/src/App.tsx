import { createEffect, lazy, onCleanup, onMount, Show, Suspense } from "solid-js";
import { AuthOverlay } from "./components/AuthOverlay";
import { BookmarkList } from "./components/BookmarkList";
import { Inspector } from "./components/Inspector";
import { Omnibar } from "./components/Omnibar";
import { SettingsModal } from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { Sidebar } from "./components/Sidebar";
import { SvgSprite } from "./components/SvgSprite";
import { WelcomeOverlay } from "./components/WelcomeOverlay";
import {
  activeStatusMessage,
  applyFlushStatus,
  applyLockedVault,
  applyThemeMode,
  authMode,
  bumpLinksRevision,
  clearFilters,
  clearNavHistory,
  clearThumbnailCache,
  closeGraphModal,
  copySelectedUrl,
  dbInfo,
  dropOverlayOpen,
  graphModalOpen,
  importViaDialog,
  initVaultOnLoad,
  isNotesModalVisible,
  loadSettings,
  lockVault,
  markUserActivity,
  navigateBack,
  navigateForward,
  openCreateMode,
  openGraphForBookmark,
  openUrl,
  reloadAll,
  resetDeleteConfirm,
  scrollSelectedSeq,
  selectedBookmark,
  setDropOverlayOpen,
  setSettingsModalOpen,
  setShortcutsModalOpen,
  setState,
  setStatus,
  settingsModalOpen,
  shortcutsModalOpen,
  showImportSummary,
  state,
  themeMode,
  welcomeOpen,
} from "./store";
import { syncSylvaBackdrop } from "./sylva";
import { listenBookmarksChanged, listenVaultFlushStatus, listenVaultLocked, tauri } from "./tauri";
import { computeScrollTopForIndex, IS_MAC, isFileDrag } from "./utils";

const NotesModal = lazy(() =>
  import("./components/NotesModal").then((m) => ({ default: m.NotesModal })),
);
const NeighborhoodGraphModal = lazy(() =>
  import("./components/NeighborhoodGraphModal").then((m) => ({
    default: m.NeighborhoodGraphModal,
  })),
);

function applyPlatformAdjustments(): void {
  document.documentElement.dataset.platform = IS_MAC ? "macos" : "other";
}

export function App() {
  let sylvaRef: HTMLDivElement | undefined;
  let searchInputRef: HTMLInputElement | undefined;
  let listContainerRef: HTMLDivElement | undefined;
  let dragDepth = 0;
  let activityThrottled = 0;

  createEffect(() => {
    syncSylvaBackdrop(sylvaRef ?? null, welcomeOpen(), authMode() != null);
  });

  createEffect(() => {
    const seq = scrollSelectedSeq();
    if (seq === 0) return;
    requestAnimationFrame(() => {
      if (!listContainerRef || state.selectedIndex < 0) return;
      const target = computeScrollTopForIndex(
        state.selectedIndex,
        listContainerRef.scrollTop,
        listContainerRef.clientHeight,
      );
      if (target != null) listContainerRef.scrollTop = target;
    });
  });

  onMount(() => {
    applyThemeMode(themeMode());
    applyPlatformAdjustments();

    const handleVisibility = () => {
      syncSylvaBackdrop(sylvaRef ?? null, welcomeOpen(), authMode() != null);
    };
    document.addEventListener("visibilitychange", handleVisibility);

    const isVaultBlocked = () => welcomeOpen() || authMode() != null || Boolean(dbInfo()?.locked);

    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName ?? "";
      const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(activeTag);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "l") {
        const info = dbInfo();
        if (info?.encrypted && !info?.locked) {
          e.preventDefault();
          void lockVault();
          return;
        }
      }
      if (isVaultBlocked()) return;
      if (isNotesModalVisible()) return;
      if (graphModalOpen()) {
        if (e.key === "Escape") {
          e.preventDefault();
          closeGraphModal();
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setSettingsModalOpen(!settingsModalOpen());
        return;
      }
      if (settingsModalOpen()) {
        if (e.key === "Escape") {
          e.preventDefault();
          setSettingsModalOpen(false);
        }
        return;
      }
      if (shortcutsModalOpen()) {
        if (e.key === "Escape") {
          e.preventDefault();
          setShortcutsModalOpen(false);
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef?.focus();
        searchInputRef?.select();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "i") {
        e.preventDefault();
        void importViaDialog();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        openCreateMode();
        return;
      }
      if (e.key === "Escape") {
        if (state.iconPopoverOpen || state.coverPopoverOpen) {
          setState({ iconPopoverOpen: false, coverPopoverOpen: false });
        } else if (inInput && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        } else if (state.inspectorMode === "create") {
          setState("inspectorMode", "closed");
        } else {
          clearFilters();
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        if (e.key === "[" || e.code === "BracketLeft") {
          e.preventDefault();
          void navigateBack();
          return;
        }
        if (e.key === "]" || e.code === "BracketRight") {
          e.preventDefault();
          void navigateForward();
          return;
        }
      }
      if (inInput) return;

      if (e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey && !authMode() && !welcomeOpen()) {
        e.preventDefault();
        setShortcutsModalOpen(true);
        return;
      }

      const scrollRowIntoView = (index: number) => {
        if (!listContainerRef) return;
        const target = computeScrollTopForIndex(
          index,
          listContainerRef.scrollTop,
          listContainerRef.clientHeight,
        );
        if (target != null) listContainerRef.scrollTop = target;
      };

      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        if (state.bookmarks.length > 0) {
          resetDeleteConfirm();
          const next = Math.min(state.selectedIndex + 1, state.bookmarks.length - 1);
          if (next !== state.selectedIndex) clearNavHistory();
          setState("selectedIndex", next);
          scrollRowIntoView(next);
        }
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        if (state.bookmarks.length > 0) {
          resetDeleteConfirm();
          const next = Math.max(state.selectedIndex - 1, 0);
          if (next !== state.selectedIndex) clearNavHistory();
          setState("selectedIndex", next);
          scrollRowIntoView(next);
        }
      } else if (e.key.toLowerCase() === "g" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const bm = selectedBookmark();
        if (bm && bm.deletedAt == null) {
          e.preventDefault();
          openGraphForBookmark(bm.id);
        }
      } else if (e.key === "Enter") {
        const bm = selectedBookmark();
        if (bm) void openUrl(bm.url);
      } else if (e.key === " " || e.key.toLowerCase() === "e") {
        e.preventDefault();
        setState({
          inspectorMode: state.inspectorMode === "edit" ? "closed" : "edit",
          iconPopoverOpen: false,
        });
        resetDeleteConfirm();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
        void copySelectedUrl();
      }
    };
    document.addEventListener("keydown", handleKeyDown);

    const handleActivity = () => {
      const now = Date.now();
      if (now - activityThrottled < 5000) return;
      activityThrottled = now;
      markUserActivity();
    };
    const activityEvents = ["mousemove", "mousedown", "keydown", "wheel", "touchstart", "focus"];
    for (const evt of activityEvents) {
      window.addEventListener(evt, handleActivity, { passive: true });
    }

    void loadSettings();

    const handleDragEnter = (e: DragEvent) => {
      if (isVaultBlocked() || !isFileDrag(e)) return;
      e.preventDefault();
      dragDepth++;
      setDropOverlayOpen(true);
    };
    const handleDragOver = (e: DragEvent) => {
      if (isVaultBlocked() || !isFileDrag(e)) return;
      e.preventDefault();
    };
    const handleDragLeave = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setDropOverlayOpen(false);
    };
    const handleDrop = async (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepth = 0;
      setDropOverlayOpen(false);
      if (isVaultBlocked()) return;
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      try {
        const content = await file.text();
        const stats = await tauri.importBookmarksContent(content, file.name);
        showImportSummary(stats);
        await reloadAll();
      } catch (err) {
        setStatus(`Import failed: ${err}`);
      }
    };
    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("drop", handleDrop);

    listenBookmarksChanged(() => {
      if (!dbInfo()?.locked) {
        clearThumbnailCache();
        bumpLinksRevision();
        reloadAll().catch(() => {});
      }
    });

    listenVaultLocked(({ info, reason }) => {
      applyLockedVault(info, reason);
    });

    listenVaultFlushStatus(({ seq, error, recovered }) => {
      if (!applyFlushStatus(seq, error)) return;
      if (!error && recovered) {
        setStatus("Encrypted vault saved.");
      }
    });

    initVaultOnLoad().catch((err) => setStatus(`Load error: ${err}`));

    onCleanup(() => {
      document.removeEventListener("visibilitychange", handleVisibility);
      document.removeEventListener("keydown", handleKeyDown);
      for (const evt of activityEvents) {
        window.removeEventListener(evt, handleActivity);
      }
      window.removeEventListener("dragenter", handleDragEnter);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("drop", handleDrop);
    });
  });

  return (
    <>
      <SvgSprite />

      <div class="app-shell">
        <Sidebar />
        <main class="stage-wrap">
          <div class="stage">
            <Omnibar
              searchRef={(el) => {
                searchInputRef = el;
              }}
            />
            <div class="stage-body">
              <BookmarkList
                listRef={(el) => {
                  listContainerRef = el;
                }}
              />
              <Inspector />
            </div>
            <footer
              id="status-bar"
              class="status-bar"
              classList={{ hidden: !activeStatusMessage() }}
              role="status"
              aria-live="polite"
            >
              {activeStatusMessage() ?? ""}
            </footer>
          </div>
        </main>
      </div>

      <Show when={dropOverlayOpen()}>
        <div id="drop-overlay" class="drop-overlay" aria-hidden="true">
          <div class="drop-card">Drop Firefox JSON or Netscape HTML to import</div>
        </div>
      </Show>

      <div
        ref={sylvaRef}
        id="sylva-backdrop"
        class="threeui-background sylva-living-world-scene sylva-backdrop hidden"
        aria-hidden="true"
        data-variant="living-green"
        data-state="idle"
      />

      <Show when={welcomeOpen()}>
        <WelcomeOverlay />
      </Show>
      <Show when={authMode()}>
        <AuthOverlay />
      </Show>
      <Show when={isNotesModalVisible()}>
        <Suspense>
          <NotesModal />
        </Suspense>
      </Show>
      <Show when={graphModalOpen()}>
        <Suspense>
          <NeighborhoodGraphModal />
        </Suspense>
      </Show>
      <SettingsModal />
      <ShortcutsModal />
    </>
  );
}
