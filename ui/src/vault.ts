import { RECENT_DBS_KEY, recordRecentDb, renderRecentDbs } from "./recents";
import { els, resetDeleteConfirm, setStatus, state } from "./state";
import { cueWelcomeButterfly, cueWelcomePulse, syncSylvaBackdrop } from "./sylva";
import { tauri } from "./tauri";
import type { AuthMode, DbInfo } from "./types";
import { svgIcon } from "./utils";

export interface VaultCallbacks {
  reloadAll: () => Promise<void>;
  renderSidebar: () => void;
  renderMain: () => void;
}

const AUTO_LOCK_KEY = "bookmarks.autoLockMinutes";
const AUTO_LOCK_OPTIONS = [15, 30, 60, 0, 5] as const;

let dbInfo: DbInfo | null = null;
let authMode: AuthMode | null = null;
let autoLockMinutes = (() => {
  const stored = localStorage.getItem(AUTO_LOCK_KEY);
  const parsed = stored == null ? 15 : Number(stored);
  return (AUTO_LOCK_OPTIONS as readonly number[]).includes(parsed) ? parsed : 15;
})();
let lastActivityAt = Date.now();
let lastTickAt = Date.now();
let isLocking = false;
let activityThrottled = 0;

export function getDbInfoState(): DbInfo | null {
  return dbInfo;
}

export function setDbMenuOpen(open: boolean): void {
  if (!els.dbMenu || !els.btnDbTrigger) return;
  els.dbMenu.classList.toggle("hidden", !open);
  els.btnDbTrigger.setAttribute("aria-expanded", String(open));
}

export function renderAutoLockLabel(): void {
  if (!els.dbAutolockVal) return;
  els.dbAutolockVal.textContent = autoLockMinutes > 0 ? `${autoLockMinutes}m` : "Off";
}

export function renderDbInfo(info: DbInfo): void {
  dbInfo = info;
  if (!info || !els.dbName) return;
  els.dbName.textContent = info.name;
  els.dbName.title = info.path || "";
  els.dbLockBadge.innerHTML = "";
  if (info.opened && info.encrypted) {
    els.dbLockBadge.appendChild(svgIcon(info.locked ? "ic-lock" : "ic-unlock", "ico ico-sm"));
  } else {
    els.dbLockBadge.appendChild(svgIcon("ic-bookmark", "ico ico-sm"));
  }
  if (els.dbSub) {
    if (!info.opened) {
      els.dbSub.textContent = "No library open";
    } else if (info.encrypted && info.locked) {
      els.dbSub.textContent = "Encrypted · Locked";
    } else if (info.encrypted) {
      els.dbSub.textContent = "Encrypted";
    } else {
      els.dbSub.textContent = "Local SQLite";
    }
  }
  els.btnDbEncrypt.classList.toggle("hidden", !info.opened || info.encrypted);
  els.btnDbLock.classList.toggle("hidden", !info.opened || !info.encrypted || info.locked);
  els.btnDbChangePass?.classList.toggle("hidden", !info.opened || !info.encrypted || info.locked);
  els.btnDbAutolock?.classList.toggle("hidden", !info.opened || !info.encrypted || info.locked);
  els.btnDbDecrypt.classList.toggle("hidden", !info.opened || !info.encrypted);
  renderAutoLockLabel();
}

export function clearUiForLock(cb: VaultCallbacks): void {
  state.totalCount = 0;
  state.unfiledCount = 0;
  state.untaggedCount = 0;
  state.folders = [];
  state.tags = [];
  state.bookmarks = [];
  state.inspectorMode = "closed";
  state.selectedIndex = -1;
  cb.renderSidebar();
  cb.renderMain();
}

export function openAuthDialog(mode: AuthMode): void {
  authMode = mode;
  if (els.authCurrentPass) els.authCurrentPass.value = "";
  els.authCurrentPassWrap?.classList.add("hidden");
  if (els.authPassLabel) els.authPassLabel.textContent = "PASSPHRASE";
  els.authPass.value = "";
  els.authPassConfirm.value = "";
  els.authError.classList.add("hidden");
  els.authError.textContent = "";

  if (mode === "unlock") {
    els.authTitle.textContent = "Unlock database";
    els.authDesc.textContent = `Enter passphrase for ${dbInfo?.name ?? "this database"}.`;
    els.authPassConfirmWrap.classList.add("hidden");
    els.btnAuthOpenOther.classList.remove("hidden");
    els.btnAuthCancel.classList.add("hidden");
    els.btnAuthSubmit.textContent = "Unlock";
  } else if (mode === "encrypt") {
    els.authTitle.textContent = "Encrypt database";
    els.authDesc.textContent =
      "Set a passphrase to encrypt this database with Argon2id + XChaCha20-Poly1305.";
    els.authPassConfirmWrap.classList.remove("hidden");
    els.btnAuthOpenOther.classList.add("hidden");
    els.btnAuthCancel.classList.remove("hidden");
    els.btnAuthSubmit.textContent = "Encrypt";
  } else if (mode === "change") {
    els.authTitle.textContent = "Change passphrase";
    els.authDesc.textContent = "Enter your current passphrase and choose a new one.";
    els.authCurrentPassWrap?.classList.remove("hidden");
    if (els.authPassLabel) els.authPassLabel.textContent = "NEW PASSPHRASE";
    els.authPassConfirmWrap.classList.remove("hidden");
    els.btnAuthOpenOther.classList.add("hidden");
    els.btnAuthCancel.classList.remove("hidden");
    els.btnAuthSubmit.textContent = "Change passphrase";
  } else if (mode === "decrypt") {
    els.authTitle.textContent = "Decrypt database";
    els.authDesc.textContent = "Enter your passphrase to write this database back as plain SQLite.";
    els.authPassConfirmWrap.classList.add("hidden");
    els.btnAuthOpenOther.classList.add("hidden");
    els.btnAuthCancel.classList.remove("hidden");
    els.btnAuthSubmit.textContent = "Decrypt";
  }

  els.authOverlay.classList.remove("hidden");
  syncSylvaBackdrop();
  setTimeout(() => {
    if (mode === "change" && els.authCurrentPass) {
      els.authCurrentPass.focus();
    } else {
      els.authPass.focus();
    }
  }, 0);
}

export function closeAuthDialog(): void {
  authMode = null;
  els.authOverlay.classList.add("hidden");
  syncSylvaBackdrop();
  if (els.authCurrentPass) els.authCurrentPass.value = "";
  els.authPass.value = "";
  els.authPassConfirm.value = "";
}

export async function onDatabaseSwitched(
  info: DbInfo,
  verb: string,
  cb: VaultCallbacks,
): Promise<void> {
  recordRecentDb(info);
  state.filter = { collection: { type: "all" }, query: "", tags: [], domain: null };
  els.searchInput.value = "";
  state.expandedFolders.clear();
  state.inspectorMode = "closed";
  state.iconPopoverOpen = false;
  state.coverPopoverOpen = false;
  state.selectedIndex = 0;
  resetDeleteConfirm();
  renderDbInfo(info);
  if (info.locked) {
    clearUiForLock(cb);
    openAuthDialog("unlock");
    return;
  }
  closeAuthDialog();
  await cb.reloadAll();
  setStatus(`${verb} ${info.name}`);
}

export async function lockVault(cb: VaultCallbacks, reason?: string): Promise<void> {
  if (!dbInfo?.encrypted || dbInfo?.locked || isLocking) return;
  isLocking = true;
  try {
    const info = await tauri.lockDatabase();
    renderDbInfo(info);
    clearUiForLock(cb);
    openAuthDialog("unlock");
    if (reason) {
      els.authDesc.textContent = reason;
    }
  } catch (err) {
    setStatus(`Lock failed: ${err}`);
  } finally {
    isLocking = false;
  }
}

function markActivity(): void {
  const now = Date.now();
  if (now - activityThrottled < 1000) return;
  activityThrottled = now;
  lastActivityAt = now;
}

export function initVaultListeners(cb: VaultCallbacks): void {
  const onSelectRecentDb = (info: DbInfo) => onDatabaseSwitched(info, "Opened", cb);

  if (els.btnDbTrigger) {
    els.btnDbTrigger.addEventListener("click", (e) => {
      e.stopPropagation();
      const isOpen = !(els.dbMenu?.classList.contains("hidden") ?? true);
      setDbMenuOpen(!isOpen);
    });
  }

  document.addEventListener("click", (e) => {
    if (els.dbSwitcher && e.target instanceof Node && !els.dbSwitcher.contains(e.target)) {
      setDbMenuOpen(false);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && els.dbMenu && !els.dbMenu.classList.contains("hidden")) {
      setDbMenuOpen(false);
    }
  });

  if (els.btnDbOpen) {
    els.btnDbOpen.addEventListener("click", async () => {
      setDbMenuOpen(false);
      try {
        const info = await tauri.pickAndOpenDatabase();
        if (info) await onDatabaseSwitched(info, "Opened", cb);
      } catch (err) {
        setStatus(`Could not open database: ${err}`);
      }
    });
  }

  if (els.btnDbNew) {
    els.btnDbNew.addEventListener("click", async () => {
      setDbMenuOpen(false);
      try {
        const info = await tauri.pickAndCreateDatabase();
        if (info) await onDatabaseSwitched(info, "Created", cb);
      } catch (err) {
        setStatus(`Could not create database: ${err}`);
      }
    });
  }

  els.btnDbEncrypt.addEventListener("click", () => {
    setDbMenuOpen(false);
    openAuthDialog("encrypt");
  });

  els.btnDbDecrypt.addEventListener("click", () => {
    setDbMenuOpen(false);
    openAuthDialog("decrypt");
  });

  if (els.btnDbLock) {
    els.btnDbLock.addEventListener("click", async () => {
      setDbMenuOpen(false);
      await lockVault(cb);
    });
  }

  if (els.btnDbChangePass) {
    els.btnDbChangePass.addEventListener("click", () => {
      setDbMenuOpen(false);
      openAuthDialog("change");
    });
  }

  if (els.btnDbAutolock) {
    els.btnDbAutolock.addEventListener("click", () => {
      const idx = AUTO_LOCK_OPTIONS.indexOf(autoLockMinutes as (typeof AUTO_LOCK_OPTIONS)[number]);
      autoLockMinutes = AUTO_LOCK_OPTIONS[(idx + 1) % AUTO_LOCK_OPTIONS.length];
      localStorage.setItem(AUTO_LOCK_KEY, String(autoLockMinutes));
      renderAutoLockLabel();
      lastActivityAt = Date.now();
      setStatus(
        autoLockMinutes > 0 ? `Auto-lock set to ${autoLockMinutes} min` : "Auto-lock disabled",
      );
    });
  }

  for (const evt of ["mousemove", "mousedown", "keydown", "wheel", "touchstart", "focus"]) {
    window.addEventListener(evt, markActivity, { passive: true });
  }

  setInterval(() => {
    const now = Date.now();
    const jumped = now - lastTickAt > 30_000;
    lastTickAt = now;
    if (!dbInfo?.encrypted || dbInfo?.locked || autoLockMinutes <= 0) return;
    if (jumped) {
      void lockVault(cb, "Locked after system sleep.");
    } else if (now - lastActivityAt >= autoLockMinutes * 60_000) {
      void lockVault(cb, "Locked due to inactivity.");
    }
  }, 10_000);

  if (els.btnDbCompact) {
    els.btnDbCompact.addEventListener("click", async () => {
      setDbMenuOpen(false);
      try {
        await tauri.compactDatabase();
        setStatus("Compacted database");
      } catch (err) {
        setStatus(`Compact failed: ${err}`);
      }
    });
  }

  if (els.btnDbExportHtml) {
    els.btnDbExportHtml.addEventListener("click", async () => {
      setDbMenuOpen(false);
      try {
        const stats = await tauri.pickAndExportNetscapeHtml();
        if (stats) {
          setStatus(
            `Exported ${stats.bookmarksExported} bookmarks in ${stats.foldersExported} folders`,
          );
        }
      } catch (err) {
        setStatus(`Export failed: ${err}`);
      }
    });
  }

  els.btnAuthCancel.addEventListener("click", closeAuthDialog);
  els.btnAuthOpenOther.addEventListener("click", async () => {
    try {
      const info = await tauri.pickAndOpenDatabase();
      if (info) await onDatabaseSwitched(info, "Opened", cb);
    } catch (err) {
      els.authError.textContent = String(err);
      els.authError.classList.remove("hidden");
    }
  });

  els.authForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const passphrase = els.authPass.value;
    if (!passphrase) {
      els.authError.textContent = "Enter a passphrase.";
      els.authError.classList.remove("hidden");
      return;
    }
    if (
      (authMode === "encrypt" || authMode === "change") &&
      passphrase !== els.authPassConfirm.value
    ) {
      els.authError.textContent = "Passphrases do not match.";
      els.authError.classList.remove("hidden");
      return;
    }
    const currentPassphrase = els.authCurrentPass ? els.authCurrentPass.value : "";
    if (authMode === "change" && !currentPassphrase) {
      els.authError.textContent = "Enter your current passphrase.";
      els.authError.classList.remove("hidden");
      return;
    }

    els.btnAuthSubmit.disabled = true;
    els.authError.classList.add("hidden");
    try {
      if (authMode === "unlock") {
        const info = await tauri.unlockDatabase(passphrase);
        lastActivityAt = Date.now();
        renderDbInfo(info);
        closeAuthDialog();
        await cb.reloadAll();
        setStatus("Unlocked database");
      } else if (authMode === "encrypt") {
        const info = await tauri.encryptDatabase(passphrase);
        lastActivityAt = Date.now();
        renderDbInfo(info);
        closeAuthDialog();
        setStatus("Database encrypted");
      } else if (authMode === "change") {
        const info = await tauri.changePassphrase(currentPassphrase, passphrase);
        lastActivityAt = Date.now();
        renderDbInfo(info);
        closeAuthDialog();
        setStatus("Passphrase updated");
      } else if (authMode === "decrypt") {
        const info = await tauri.decryptDatabase(passphrase);
        renderDbInfo(info);
        closeAuthDialog();
        await cb.reloadAll();
        setStatus("Database decrypted");
      }
    } catch (err) {
      els.authError.textContent = String(err);
      els.authError.classList.remove("hidden");
    } finally {
      els.btnAuthSubmit.disabled = false;
    }
  });

  document.addEventListener("keydown", async (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "l") {
      if (dbInfo?.encrypted && !dbInfo?.locked) {
        e.preventDefault();
        await lockVault(cb);
      }
    }
  });

  if (els.btnExtToken) {
    els.btnExtToken.addEventListener("click", async () => {
      try {
        const info = await tauri.getBridgeInfo();
        await navigator.clipboard.writeText(info.token);
        setStatus(`Copied extension token (127.0.0.1:${info.port})`);
      } catch (err) {
        setStatus(`Could not copy token: ${err}`);
      }
    });
  }

  if (els.btnWelcomeOpen) {
    els.btnWelcomeOpen.addEventListener("pointerenter", cueWelcomeButterfly);
    els.btnWelcomeOpen.addEventListener("click", async () => {
      cueWelcomePulse();
      try {
        const info = await tauri.pickAndOpenDatabase();
        if (info) {
          els.welcomeOverlay.classList.add("hidden");
          await onDatabaseSwitched(info, "Opened", cb);
          syncSylvaBackdrop();
        }
      } catch (err) {
        els.welcomeError.textContent = String(err);
        els.welcomeError.classList.remove("hidden");
      }
    });
  }

  if (els.btnWelcomeNew) {
    els.btnWelcomeNew.addEventListener("pointerenter", cueWelcomeButterfly);
    els.btnWelcomeNew.addEventListener("click", async () => {
      cueWelcomePulse();
      try {
        const info = await tauri.pickAndCreateDatabase();
        if (info) {
          els.welcomeOverlay.classList.add("hidden");
          await onDatabaseSwitched(info, "Created", cb);
          syncSylvaBackdrop();
        }
      } catch (err) {
        els.welcomeError.textContent = String(err);
        els.welcomeError.classList.remove("hidden");
      }
    });
  }

  if (els.btnClearRecents) {
    els.btnClearRecents.addEventListener("click", () => {
      localStorage.removeItem(RECENT_DBS_KEY);
      renderRecentDbs(onSelectRecentDb);
    });
  }
}

export async function initVaultOnLoad(cb: VaultCallbacks): Promise<void> {
  const info = await tauri.getDbInfo();
  renderDbInfo(info);
  if (!info.opened) {
    clearUiForLock(cb);
    renderRecentDbs((selected) => onDatabaseSwitched(selected, "Opened", cb));
    els.welcomeOverlay.classList.remove("hidden");
    syncSylvaBackdrop();
  } else if (info.locked) {
    clearUiForLock(cb);
    openAuthDialog("unlock");
  } else {
    await cb.reloadAll();
  }
}
