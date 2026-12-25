import { els } from "./state";
import type { ThemeMode } from "./types";

export const THEME_MODES: readonly ThemeMode[] = ["system", "dark", "light"];

export const THEME_LABELS: Record<ThemeMode, string> = {
  system: "System",
  dark: "Dark",
  light: "Light",
};

function isThemeMode(value: string | null): value is ThemeMode {
  return value === "system" || value === "dark" || value === "light";
}

export function applyTheme(mode: string | null): void {
  const safe: ThemeMode = isThemeMode(mode) ? mode : "system";
  if (safe === "system") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = safe;
  }
  localStorage.setItem("bookmarks.theme", safe);
  if (els.btnThemeLabel) {
    els.btnThemeLabel.textContent = THEME_LABELS[safe];
  } else if (els.btnTheme) {
    els.btnTheme.textContent = THEME_LABELS[safe];
  }
}

export function initTheme(): void {
  applyTheme(localStorage.getItem("bookmarks.theme") || "system");
  if (els.btnTheme) {
    els.btnTheme.addEventListener("click", () => {
      const current = localStorage.getItem("bookmarks.theme");
      const currentMode: ThemeMode = isThemeMode(current) ? current : "system";
      const next = THEME_MODES[(THEME_MODES.indexOf(currentMode) + 1) % THEME_MODES.length];
      applyTheme(next);
    });
  }
}

export function applyPlatformAdjustments(): void {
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
