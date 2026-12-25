import { createEffect, onCleanup, onMount } from "solid-js";
import { AuthOverlay } from "./components/AuthOverlay";
import { BookmarkList } from "./components/BookmarkList";
import { Inspector } from "./components/Inspector";
import { Omnibar } from "./components/Omnibar";
import { Sidebar } from "./components/Sidebar";
import { SvgSprite } from "./components/SvgSprite";
import { WelcomeOverlay } from "./components/WelcomeOverlay";
import {
  applyThemeMode,
  authMode,
  autoLockMinutes,
  clearFilters,
  copySelectedUrl,
  dbInfo,
  dropOverlayOpen,
  getLastActivityAt,
  importViaDialog,
  initVaultOnLoad,
  lockVault,
  markUserActivity,
  openCreateMode,
  openUrl,
  reloadAll,
  resetDeleteConfirm,
  selectedBookmark,
  setDropOverlayOpen,
  setState,
  setStatus,
  showImportSummary,
  state,
  statusMessage,
  themeMode,
  welcomeOpen,
} from "./store";
import { syncSylvaBackdrop } from "./sylva";
import { listenBookmarksChanged, tauri } from "./tauri";
import { isFileDrag } from "./utils";

function applyPlatformAdjustments(): void {
  const isMac = /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || "");
  document.documentElement.dataset.platform = isMac ? "macos" : "other";
  if (!isMac) {
    for (const el of document.querySelectorAll(".kbd-hint, .db-menu-kbd")) {
      if (el.textContent?.includes("⌘")) {
        el.textContent = el.textContent.replaceAll("⌘", "Ctrl+");
      }
    }
    for (const el of document.querySelectorAll('[title*="⌘"]')) {
      const title = el.getAttribute("title");
      if (title) {
        el.setAttribute("title", title.replaceAll("⌘", "Ctrl+"));
      }
    }
  }
}

export function App() {
  let sylvaRef: HTMLDivElement | undefined;
  let dragDepth = 0;
  let activityThrottled = 0;
  let lastTickAt = Date.now();

  createEffect(() => {
    syncSylvaBackdrop(sylvaRef ?? null, welcomeOpen(), authMode() != null);
  });

  onMount(() => {
    applyThemeMode(themeMode());
    applyPlatformAdjustments();

    const handleVisibility = () => {
      syncSylvaBackdrop(sylvaRef ?? null, welcomeOpen(), authMode() != null);
    };
    document.addEventListener("visibilitychange", handleVisibility);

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
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        const search = document.getElementById("search-input") as HTMLInputElement | null;
        search?.focus();
        search?.select();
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
      if (inInput) return;

      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        if (state.bookmarks.length > 0) {
          resetDeleteConfirm();
          const next = Math.min(state.selectedIndex + 1, state.bookmarks.length - 1);
          setState("selectedIndex", next);
          document
            .getElementById("list-container")
            ?.children[next]?.scrollIntoView({ block: "nearest" });
        }
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        if (state.bookmarks.length > 0) {
          resetDeleteConfirm();
          const next = Math.max(state.selectedIndex - 1, 0);
          setState("selectedIndex", next);
          document
            .getElementById("list-container")
            ?.children[next]?.scrollIntoView({ block: "nearest" });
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
      if (now - activityThrottled < 1000) return;
      activityThrottled = now;
      markUserActivity();
    };
    const activityEvents = ["mousemove", "mousedown", "keydown", "wheel", "touchstart", "focus"];
    for (const evt of activityEvents) {
      window.addEventListener(evt, handleActivity, { passive: true });
    }

    const autoLockTimer = setInterval(() => {
      const now = Date.now();
      const jumped = now - lastTickAt > 30_000;
      lastTickAt = now;
      const info = dbInfo();
      const mins = autoLockMinutes();
      if (!info?.encrypted || info?.locked || mins <= 0) return;
      if (jumped) {
        void lockVault("Locked after system sleep.");
      } else if (now - getLastActivityAt() >= mins * 60_000) {
        void lockVault("Locked due to inactivity.");
      }
    }, 10_000);

    const handleDragEnter = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepth++;
      setDropOverlayOpen(true);
    };
    const handleDragOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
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
        reloadAll().catch(() => {});
      }
    });

    initVaultOnLoad().catch((err) => setStatus(`Load error: ${err}`));

    onCleanup(() => {
      document.removeEventListener("visibilitychange", handleVisibility);
      document.removeEventListener("keydown", handleKeyDown);
      for (const evt of activityEvents) {
        window.removeEventListener(evt, handleActivity);
      }
      clearInterval(autoLockTimer);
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
            <Omnibar />
            <div class="stage-body">
              <BookmarkList />
              <Inspector />
            </div>
            <footer
              id="status-bar"
              class="status-bar"
              classList={{ hidden: !statusMessage() }}
              role="status"
              aria-live="polite"
            >
              {statusMessage() ?? ""}
            </footer>
          </div>
        </main>
      </div>

      <div
        id="drop-overlay"
        class="drop-overlay"
        classList={{ hidden: !dropOverlayOpen() }}
        aria-hidden="true"
      >
        <div class="drop-card">Drop Firefox JSON or Netscape HTML to import</div>
      </div>

      <div
        ref={sylvaRef}
        id="sylva-backdrop"
        class="threeui-background sylva-living-world-scene sylva-backdrop hidden"
        aria-hidden="true"
        data-variant="living-green"
        data-state="idle"
      />

      <WelcomeOverlay />
      <AuthOverlay />
    </>
  );
}
