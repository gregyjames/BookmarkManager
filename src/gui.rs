use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use serde::Serialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use zeroize::Zeroizing;

use crate::bridge;
use crate::crypto;
use crate::db::{
    self, BookmarkFilter, BookmarkRow, CreateBookmarkInput, FolderRow, LinkedBookmarkRow, TagCount,
    UpdateBookmarkInput,
};
use crate::firefox::{self, ImportStats};
use crate::flush::{FlushCoordinator, FlushSignal, FlushSnapshot, FlushStatusEvent};
use crate::netscape::{self, ExportStats};
use crate::settings::{self, AppSettings};

const MAX_ICON_BYTES: u64 = 2 * 1024 * 1024;

pub(crate) enum DbMode {
    Unopened,
    Plain {
        conn: Connection,
    },
    EncryptedUnlocked {
        conn: Connection,
        passphrase: Zeroizing<String>,
        derived_key: crypto::DerivedKey,
    },
    EncryptedLocked,
}

pub(crate) struct DbSession {
    path: String,
    mode: DbMode,
    dirty_gen: u64,
    flushed_gen: u64,
    epoch: u64,
    closing: bool,
    flush_signal: Arc<FlushSignal>,
}

impl DbSession {
    pub(crate) fn conn_mut(&mut self) -> Result<&mut Connection, String> {
        if self.closing {
            return Err("Application is shutting down.".to_string());
        }
        match &mut self.mode {
            DbMode::Unopened => Err("No database is open.".to_string()),
            DbMode::Plain { conn } | DbMode::EncryptedUnlocked { conn, .. } => Ok(conn),
            DbMode::EncryptedLocked => Err("Database is locked.".to_string()),
        }
    }

    pub(crate) fn begin_shutdown(&mut self) {
        self.closing = true;
    }

    pub(crate) fn cancel_shutdown(&mut self) {
        self.closing = false;
    }

    pub(crate) fn has_pending_flush(&self) -> bool {
        matches!(self.mode, DbMode::EncryptedUnlocked { .. }) && self.dirty_gen > self.flushed_gen
    }

    pub(crate) fn schedule_flush_if_encrypted(&mut self) {
        if matches!(self.mode, DbMode::EncryptedUnlocked { .. }) {
            self.dirty_gen += 1;
            self.flush_signal.notify_dirty();
        }
    }

    pub(crate) fn take_flush_snapshot(
        &mut self,
        force: bool,
    ) -> Result<Option<FlushSnapshot>, String> {
        let DbMode::EncryptedUnlocked {
            conn, derived_key, ..
        } = &mut self.mode
        else {
            return Ok(None);
        };
        if !force && self.dirty_gen <= self.flushed_gen {
            return Ok(None);
        }
        if force {
            self.dirty_gen += 1;
        }
        let plaintext = crypto::serialize_sqlite_bytes(conn).map_err(|e| e.to_string())?;
        Ok(Some(FlushSnapshot {
            path: self.path.clone(),
            plaintext,
            derived_key: derived_key.clone(),
            generation: self.dirty_gen,
            epoch: self.epoch,
        }))
    }

    pub(crate) fn mark_flushed(&mut self, path: &str, generation: u64) {
        if self.path == path && generation > self.flushed_gen {
            self.flushed_gen = generation;
        }
    }

    pub(crate) fn epoch(&self) -> u64 {
        self.epoch
    }

    fn advance_epoch(&mut self) -> u64 {
        self.epoch += 1;
        self.flushed_gen = self.dirty_gen;
        self.epoch
    }

    #[cfg(test)]
    pub(crate) fn new_encrypted_for_test(
        path: String,
        conn: Connection,
        passphrase: &str,
        derived_key: crypto::DerivedKey,
        flush_signal: Arc<FlushSignal>,
    ) -> Self {
        Self {
            path,
            mode: DbMode::EncryptedUnlocked {
                conn,
                passphrase: Zeroizing::new(passphrase.to_string()),
                derived_key,
            },
            dirty_gen: 0,
            flushed_gen: 0,
            epoch: 1,
            closing: false,
            flush_signal,
        }
    }

    pub(crate) fn info(&self) -> DbInfo {
        let name = if matches!(self.mode, DbMode::Unopened) {
            "No database".to_string()
        } else {
            Path::new(&self.path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(&self.path)
                .to_string()
        };
        let (opened, encrypted, locked) = match &self.mode {
            DbMode::Unopened => (false, false, false),
            DbMode::Plain { .. } => (true, false, false),
            DbMode::EncryptedUnlocked { .. } => (true, true, false),
            DbMode::EncryptedLocked => (true, true, true),
        };
        DbInfo {
            path: self.path.clone(),
            name,
            opened,
            encrypted,
            locked,
        }
    }
}

fn unix_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone, Copy)]
struct AutoLockSnapshot {
    minutes: u64,
    lock_on_sleep: bool,
    last_activity_ms: u64,
    last_unlock_ms: u64,
    unlock_gen: u64,
}

struct AutoLockState {
    config: Mutex<AutoLockSnapshot>,
    stop: AtomicBool,
}

impl AutoLockState {
    fn new(default_minutes: u64, lock_on_sleep: bool) -> Self {
        Self {
            config: Mutex::new(AutoLockSnapshot {
                minutes: default_minutes,
                lock_on_sleep,
                last_activity_ms: unix_now_ms(),
                last_unlock_ms: 0,
                unlock_gen: 0,
            }),
            stop: AtomicBool::new(false),
        }
    }

    fn set_minutes(&self, minutes: u64) {
        let mut guard = self.config.lock().unwrap_or_else(|e| e.into_inner());
        guard.minutes = minutes;
        guard.last_activity_ms = unix_now_ms();
    }

    fn set_config(&self, minutes: u64, lock_on_sleep: bool) {
        let mut guard = self.config.lock().unwrap_or_else(|e| e.into_inner());
        guard.minutes = minutes;
        guard.lock_on_sleep = lock_on_sleep;
        guard.last_activity_ms = unix_now_ms();
    }

    fn record_activity(&self) {
        let mut guard = self.config.lock().unwrap_or_else(|e| e.into_inner());
        guard.last_activity_ms = unix_now_ms();
    }

    fn record_unlock(&self) {
        let mut guard = self.config.lock().unwrap_or_else(|e| e.into_inner());
        let now = unix_now_ms();
        guard.last_activity_ms = now;
        guard.last_unlock_ms = now;
        guard.unlock_gen = guard.unlock_gen.wrapping_add(1);
    }

    fn snapshot(&self) -> AutoLockSnapshot {
        *self.config.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn unlock_gen(&self) -> u64 {
        self.snapshot().unlock_gen
    }

    fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }

    fn is_stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }
}

fn evaluate_auto_lock(
    now_ms: u64,
    last_tick_ms: u64,
    snapshot: AutoLockSnapshot,
) -> Option<&'static str> {
    if snapshot.lock_on_sleep
        && now_ms.saturating_sub(last_tick_ms) > 30_000
        && snapshot.last_unlock_ms <= last_tick_ms
    {
        return Some("Locked after system sleep.");
    }
    if snapshot.minutes == 0 {
        return None;
    }
    if now_ms.saturating_sub(snapshot.last_activity_ms) >= snapshot.minutes.saturating_mul(60_000) {
        return Some("Locked due to inactivity.");
    }
    None
}

fn lock_session_if_unlocked(
    session: &Arc<Mutex<DbSession>>,
    flusher: &FlushCoordinator,
    expected_unlock: Option<(&AutoLockState, u64)>,
) -> Result<(DbInfo, bool), String> {
    flusher.with_io_and_session(session, |io_guard, session| {
        if let Some((auto_lock, expected_gen)) = expected_unlock
            && auto_lock.unlock_gen() != expected_gen
        {
            return Ok((session.info(), false));
        }
        let was_unlocked = matches!(session.mode, DbMode::EncryptedUnlocked { .. });
        if was_unlocked {
            FlushCoordinator::flush_locked(io_guard, session)?;
            session.mode = DbMode::EncryptedLocked;
            let new_epoch = session.advance_epoch();
            io_guard.fence_epoch(new_epoch);
        }
        Ok((session.info(), was_unlocked))
    })
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultLockedEvent {
    info: DbInfo,
    reason: String,
}

fn spawn_auto_lock_worker(
    app: tauri::AppHandle,
    session: Arc<Mutex<DbSession>>,
    flusher: FlushCoordinator,
    auto_lock: Arc<AutoLockState>,
) {
    let _ = std::thread::Builder::new()
        .name("evermark-autolock".to_string())
        .spawn(move || {
            let mut last_tick_ms = unix_now_ms();
            while !auto_lock.is_stopped() {
                std::thread::sleep(Duration::from_secs(5));
                if auto_lock.is_stopped() {
                    break;
                }
                let now_ms = unix_now_ms();
                let snapshot = auto_lock.snapshot();
                let reason = evaluate_auto_lock(now_ms, last_tick_ms, snapshot);
                last_tick_ms = now_ms;
                let Some(reason) = reason else {
                    continue;
                };
                let is_unlocked = session
                    .lock()
                    .map(|guard| matches!(guard.mode, DbMode::EncryptedUnlocked { .. }))
                    .unwrap_or(false);
                if !is_unlocked {
                    continue;
                }
                match lock_session_if_unlocked(
                    &session,
                    &flusher,
                    Some((auto_lock.as_ref(), snapshot.unlock_gen)),
                ) {
                    Ok((info, true)) => {
                        let _ = app.emit(
                            "vault-locked",
                            VaultLockedEvent {
                                info,
                                reason: reason.to_string(),
                            },
                        );
                    }
                    Ok((_, false)) => {}
                    Err(err) => {
                        eprintln!("auto-lock flush failed: {err}");
                        let seq = flusher.record_flush_error();
                        let _ = app.emit(
                            "vault-flush-status",
                            FlushStatusEvent {
                                seq,
                                error: Some(err),
                                recovered: false,
                            },
                        );
                    }
                }
            }
        });
}

struct AppState {
    session: Arc<Mutex<DbSession>>,
    flusher: FlushCoordinator,
    bridge_token: String,
    auto_lock: Arc<AutoLockState>,
    settings: Arc<Mutex<AppSettings>>,
    settings_path: Arc<Mutex<Option<PathBuf>>>,
    settings_persisted: Arc<AtomicBool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DbInfo {
    path: String,
    name: String,
    opened: bool,
    encrypted: bool,
    locked: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeInfo {
    port: u16,
    token: String,
}

#[tauri::command]
fn get_bridge_info(state: State<'_, AppState>) -> BridgeInfo {
    BridgeInfo {
        port: bridge::BRIDGE_PORT,
        token: state.bridge_token.clone(),
    }
}

fn open_path_into_mode(path: &Path) -> Result<DbMode, String> {
    if crypto::is_encrypted_file(path).map_err(|e| e.to_string())? {
        return Ok(DbMode::EncryptedLocked);
    }
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        let _ = fs::create_dir_all(parent);
    }
    let conn = Connection::open(path).map_err(|e| format!("failed to open database: {e}"))?;
    db::init_db(&conn).map_err(|e| format!("failed to initialize database: {e}"))?;
    Ok(DbMode::Plain { conn })
}

fn open_and_swap(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
    path: &Path,
) -> Result<DbInfo, String> {
    let mode = open_path_into_mode(path)?;
    let path_str = path.to_string_lossy().into_owned();
    let (info, clear_seq) =
        state
            .flusher
            .with_io_and_session(&state.session, |io_guard, session| {
                FlushCoordinator::flush_locked(io_guard, session)?;
                session.path = path_str;
                session.mode = mode;
                let new_epoch = session.advance_epoch();
                io_guard.fence_epoch(new_epoch);
                let clear_seq = state.flusher.clear_recorded_failure();
                Ok((session.info(), clear_seq))
            })?;
    let _ = app.emit(
        "vault-flush-status",
        FlushStatusEvent {
            seq: clear_seq,
            error: None,
            recovered: false,
        },
    );
    Ok(info)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OverviewData {
    total_count: usize,
    unfiled_count: usize,
    untagged_count: usize,
    trash_count: usize,
    folders: Vec<FolderRow>,
    tags: Vec<TagCount>,
}

#[tauri::command]
fn get_db_info(state: State<'_, AppState>) -> Result<DbInfo, String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    Ok(session.info())
}

#[tauri::command]
fn open_database_path(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<DbInfo, String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err("Database file no longer exists.".to_string());
    }
    open_and_swap(&app, &state, p)
}

#[tauri::command]
async fn pick_and_open_database(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<DbInfo>, String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("Bookmarks Database", &["db", "sqlite", "sqlite3", "enc"])
        .blocking_pick_file();

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("invalid file path: {e}"))?;
    open_and_swap(&app, &state, &path).map(Some)
}

#[tauri::command]
async fn pick_and_create_database(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<DbInfo>, String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("SQLite Database", &["db", "sqlite", "sqlite3"])
        .set_file_name("bookmarks.db")
        .blocking_save_file();

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("invalid file path: {e}"))?;
    let conn = Connection::open(&path).map_err(|e| format!("failed to create database: {e}"))?;
    db::init_db(&conn).map_err(|e| format!("failed to initialize database: {e}"))?;
    let (info, clear_seq) =
        state
            .flusher
            .with_io_and_session(&state.session, |io_guard, session| {
                FlushCoordinator::flush_locked(io_guard, session)?;
                session.path = path.to_string_lossy().into_owned();
                session.mode = DbMode::Plain { conn };
                let new_epoch = session.advance_epoch();
                io_guard.fence_epoch(new_epoch);
                let clear_seq = state.flusher.clear_recorded_failure();
                Ok((session.info(), clear_seq))
            })?;
    let _ = app.emit(
        "vault-flush-status",
        FlushStatusEvent {
            seq: clear_seq,
            error: None,
            recovered: false,
        },
    );
    Ok(Some(info))
}

#[tauri::command]
fn unlock_database(state: State<'_, AppState>, passphrase: String) -> Result<DbInfo, String> {
    let (path_str, expected_epoch) = {
        let session = state.session.lock().map_err(|_| "database lock poisoned")?;
        if !matches!(session.mode, DbMode::EncryptedLocked) {
            return Ok(session.info());
        }
        (session.path.clone(), session.epoch)
    };

    let passphrase = Zeroizing::new(passphrase);
    let (conn, derived_key, dirty) =
        crypto::open_encrypted_connection_with_key(Path::new(&path_str), passphrase.as_str())
            .map_err(|e| e.to_string())?;
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    if session.epoch != expected_epoch
        || session.path != path_str
        || !matches!(session.mode, DbMode::EncryptedLocked)
    {
        return Ok(session.info());
    }
    session.mode = DbMode::EncryptedUnlocked {
        conn,
        passphrase,
        derived_key,
    };
    if dirty {
        session.schedule_flush_if_encrypted();
    }
    state.auto_lock.record_unlock();
    Ok(session.info())
}

#[tauri::command]
fn lock_database(state: State<'_, AppState>) -> Result<DbInfo, String> {
    lock_session_if_unlocked(&state.session, &state.flusher, None).map(|(info, _)| info)
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Option<AppSettings> {
    if !state.settings_persisted.load(Ordering::SeqCst) {
        return None;
    }
    Some(
        state
            .settings
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone(),
    )
}

#[tauri::command]
fn update_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    let normalized = settings.normalize();
    let cfg_path = state
        .settings_path
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if let Some(path) = cfg_path.as_deref() {
        settings::save_to_path(path, &normalized)?;
        state.settings_persisted.store(true, Ordering::SeqCst);
    }
    *state.settings.lock().unwrap_or_else(|e| e.into_inner()) = normalized.clone();
    state
        .auto_lock
        .set_config(normalized.auto_lock_minutes, normalized.lock_on_sleep);
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_show_menu_on_left_click(normalized.tray_click_opens_menu);
    }
    Ok(normalized)
}

#[tauri::command]
fn set_auto_lock_minutes(state: State<'_, AppState>, minutes: u64) {
    state.auto_lock.set_minutes(minutes);
    let updated = {
        let mut guard = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        guard.auto_lock_minutes = minutes;
        let normalized = guard.clone().normalize();
        *guard = normalized.clone();
        normalized
    };
    let cfg_path = state
        .settings_path
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if let Some(path) = cfg_path.as_deref()
        && settings::save_to_path(path, &updated).is_ok()
    {
        state.settings_persisted.store(true, Ordering::SeqCst);
    }
}

#[tauri::command]
fn record_activity(state: State<'_, AppState>) {
    state.auto_lock.record_activity();
}

#[tauri::command]
fn encrypt_database(state: State<'_, AppState>, passphrase: String) -> Result<DbInfo, String> {
    if passphrase.is_empty() {
        return Err("Passphrase cannot be empty.".to_string());
    }
    state
        .flusher
        .with_io_and_session(&state.session, |io_guard, session| {
            let plaintext = {
                let conn = match &mut session.mode {
                    DbMode::Plain { conn } => conn,
                    DbMode::Unopened
                    | DbMode::EncryptedUnlocked { .. }
                    | DbMode::EncryptedLocked => {
                        return Err("Open a plain database before encrypting.".to_string());
                    }
                };
                crypto::serialize_sqlite_bytes(conn).map_err(|e| e.to_string())?
            };

            let passphrase = Zeroizing::new(passphrase);
            let derived_key =
                crypto::DerivedKey::derive_new(passphrase.as_str()).map_err(|e| e.to_string())?;
            let encrypted = crypto::encrypt_bytes_with_key(plaintext.as_slice(), &derived_key)
                .map_err(|e| e.to_string())?;
            let mem_conn =
                crypto::load_sqlite_from_bytes(plaintext.as_slice()).map_err(|e| e.to_string())?;

            let path = session.path.clone();
            // Close the on-disk SQLite handle before atomic_write (required on Windows),
            // and only switch to EncryptedUnlocked after the write succeeds.
            session.mode = DbMode::Unopened;
            if let Err(err) = crypto::atomic_write(Path::new(&path), &encrypted) {
                if let Ok(conn) = Connection::open(&path) {
                    session.mode = DbMode::Plain { conn };
                }
                return Err(err.to_string());
            }

            session.mode = DbMode::EncryptedUnlocked {
                conn: mem_conn,
                passphrase,
                derived_key,
            };
            let new_epoch = session.advance_epoch();
            io_guard.record_direct_write(path, session.dirty_gen, new_epoch);
            state.auto_lock.record_unlock();
            Ok(session.info())
        })
}

#[tauri::command]
fn decrypt_database(state: State<'_, AppState>, passphrase: String) -> Result<DbInfo, String> {
    let passphrase = Zeroizing::new(passphrase);
    state
        .flusher
        .with_io_and_session(&state.session, |io_guard, session| {
            let path = session.path.clone();
            let plaintext = match &mut session.mode {
                DbMode::EncryptedUnlocked {
                    conn,
                    passphrase: current,
                    ..
                } => {
                    if passphrase.as_str() != current.as_str() {
                        return Err("Incorrect passphrase.".to_string());
                    }
                    crypto::serialize_sqlite_bytes(conn).map_err(|e| e.to_string())?
                }
                DbMode::EncryptedLocked => {
                    let raw = fs::read(&path).map_err(|e| e.to_string())?;
                    let (pt, _) = crypto::decrypt_bytes_with_key(&raw, passphrase.as_str())
                        .map_err(|e| e.to_string())?;
                    pt
                }
                DbMode::Unopened | DbMode::Plain { .. } => {
                    return Err("Database is not encrypted.".to_string());
                }
            };

            crypto::atomic_write(Path::new(&path), plaintext.as_slice())
                .map_err(|e| e.to_string())?;
            let conn =
                Connection::open(&path).map_err(|e| format!("failed to reopen database: {e}"))?;
            db::init_db(&conn).map_err(|e| format!("failed to initialize database: {e}"))?;
            session.mode = DbMode::Plain { conn };
            let new_epoch = session.advance_epoch();
            io_guard.record_direct_write(path, session.dirty_gen, new_epoch);
            state.auto_lock.record_unlock();
            Ok(session.info())
        })
}

#[tauri::command]
fn change_passphrase(
    state: State<'_, AppState>,
    current_passphrase: String,
    new_passphrase: String,
) -> Result<DbInfo, String> {
    if new_passphrase.is_empty() {
        return Err("New passphrase cannot be empty.".to_string());
    }
    let current_passphrase = Zeroizing::new(current_passphrase);
    let new_passphrase = Zeroizing::new(new_passphrase);
    state
        .flusher
        .with_io_and_session(&state.session, |io_guard, session| {
            let path = session.path.clone();
            match &mut session.mode {
                DbMode::EncryptedUnlocked {
                    conn,
                    passphrase,
                    derived_key,
                } => {
                    if current_passphrase.as_str() != passphrase.as_str() {
                        return Err("Incorrect current passphrase.".to_string());
                    }
                    let plaintext =
                        crypto::serialize_sqlite_bytes(conn).map_err(|e| e.to_string())?;
                    let new_key = crypto::DerivedKey::derive_new(new_passphrase.as_str())
                        .map_err(|e| e.to_string())?;
                    let encrypted = crypto::encrypt_bytes_with_key(plaintext.as_slice(), &new_key)
                        .map_err(|e| e.to_string())?;
                    crypto::atomic_write(Path::new(&path), &encrypted)
                        .map_err(|e| e.to_string())?;
                    *passphrase = new_passphrase;
                    *derived_key = new_key;
                }
                DbMode::EncryptedLocked => {
                    let raw = fs::read(&path).map_err(|e| e.to_string())?;
                    let (plaintext, _) =
                        crypto::decrypt_bytes_with_key(&raw, current_passphrase.as_str())
                            .map_err(|e| e.to_string())?;
                    let new_key = crypto::DerivedKey::derive_new(new_passphrase.as_str())
                        .map_err(|e| e.to_string())?;
                    let encrypted = crypto::encrypt_bytes_with_key(plaintext.as_slice(), &new_key)
                        .map_err(|e| e.to_string())?;
                    crypto::atomic_write(Path::new(&path), &encrypted)
                        .map_err(|e| e.to_string())?;
                }
                DbMode::Unopened | DbMode::Plain { .. } => {
                    return Err("Database is not encrypted.".to_string());
                }
            }
            let new_epoch = session.advance_epoch();
            io_guard.record_direct_write(path, session.dirty_gen, new_epoch);
            state.auto_lock.record_unlock();
            Ok(session.info())
        })
}

#[tauri::command]
fn get_overview(state: State<'_, AppState>) -> Result<OverviewData, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let conn = session.conn_mut()?;
    let (total_count, untagged_count) = db::count_bookmarks(conn).map_err(|e| e.to_string())?;
    let unfiled_count = db::count_unfiled_bookmarks(conn).map_err(|e| e.to_string())?;
    let trash_count = db::count_trashed_bookmarks(conn).map_err(|e| e.to_string())?;
    let folders = db::list_folders(conn).map_err(|e| e.to_string())?;
    let tags = db::list_tags(conn).map_err(|e| e.to_string())?;
    Ok(OverviewData {
        total_count,
        unfiled_count,
        untagged_count,
        trash_count,
        folders,
        tags,
    })
}

#[tauri::command]
fn get_bookmark_thumbnail(
    state: State<'_, AppState>,
    bookmark_id: i64,
) -> Result<Option<String>, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::get_bookmark_thumbnail(session.conn_mut()?, bookmark_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn query_bookmarks(
    state: State<'_, AppState>,
    filter: BookmarkFilter,
) -> Result<Vec<BookmarkRow>, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let conn = session.conn_mut()?;
    db::query_bookmarks(conn, &filter).map_err(|e| e.to_string())
}

#[tauri::command]
async fn pick_and_import_firefox_json(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<ImportStats>, String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("Firefox JSON", &["json"])
        .blocking_pick_file();

    let Some(file_path) = picked else {
        return Ok(None);
    };

    let path = file_path
        .into_path()
        .map_err(|e| format!("invalid file path: {e}"))?;

    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let stats = {
        let conn = session.conn_mut()?;
        firefox::import_firefox_json_file(conn, &path).map_err(|e| e.to_string())?
    };
    session.schedule_flush_if_encrypted();
    Ok(Some(stats))
}

#[tauri::command]
fn import_firefox_json_content(
    state: State<'_, AppState>,
    json: String,
) -> Result<ImportStats, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let stats = {
        let conn = session.conn_mut()?;
        firefox::import_firefox_json_str(conn, &json).map_err(|e| e.to_string())?
    };
    session.schedule_flush_if_encrypted();
    Ok(stats)
}

#[tauri::command]
async fn pick_and_import_bookmarks(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<ImportStats>, String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("Bookmarks (JSON, HTML)", &["json", "html", "htm"])
        .blocking_pick_file();

    let Some(file_path) = picked else {
        return Ok(None);
    };

    let path = file_path
        .into_path()
        .map_err(|e| format!("invalid file path: {e}"))?;
    let content = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let filename = path.file_name().and_then(|s| s.to_str());

    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let stats = {
        let conn = session.conn_mut()?;
        if netscape::is_netscape_html(&content, filename) {
            netscape::import_netscape_html_str(conn, &content).map_err(|e| e.to_string())?
        } else {
            firefox::import_firefox_json_str(conn, &content).map_err(|e| e.to_string())?
        }
    };
    session.schedule_flush_if_encrypted();
    Ok(Some(stats))
}

#[tauri::command]
fn import_bookmarks_content(
    state: State<'_, AppState>,
    content: String,
    filename: Option<String>,
) -> Result<ImportStats, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let stats = {
        let conn = session.conn_mut()?;
        if netscape::is_netscape_html(&content, filename.as_deref()) {
            netscape::import_netscape_html_str(conn, &content).map_err(|e| e.to_string())?
        } else {
            firefox::import_firefox_json_str(conn, &content).map_err(|e| e.to_string())?
        }
    };
    session.schedule_flush_if_encrypted();
    Ok(stats)
}

#[tauri::command]
async fn pick_and_export_netscape_html(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<ExportStats>, String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("Netscape Bookmarks HTML", &["html", "htm"])
        .set_file_name("bookmarks.html")
        .blocking_save_file();

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("invalid file path: {e}"))?;

    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let stats = netscape::export_netscape_html_file(session.conn_mut()?, &path)
        .map_err(|e| e.to_string())?;
    Ok(Some(stats))
}

#[tauri::command]
async fn pick_icon_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("Images", &["png", "jpg", "jpeg", "webp", "svg", "ico", "gif"])
        .blocking_pick_file();

    let Some(file_path) = picked else {
        return Ok(None);
    };

    let path = file_path
        .into_path()
        .map_err(|e| format!("invalid file path: {e}"))?;

    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > MAX_ICON_BYTES {
        return Err("Icon file must be 2 MB or smaller.".to_string());
    }

    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "gif" => "image/gif",
        _ => "application/octet-stream",
    };
    Ok(Some(format!(
        "data:{mime};base64,{}",
        crate::favicon::base64_encode(&bytes)
    )))
}

#[tauri::command]
async fn fetch_icon_for_url(url: String) -> Result<String, String> {
    crate::favicon::fetch_favicon_data_uri(&url)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn fetch_cover_for_url(url: String) -> Result<String, String> {
    crate::favicon::fetch_cover_uri(&url)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn fetch_metadata_for_url(url: String) -> Result<crate::favicon::PageMetadata, String> {
    crate::favicon::fetch_page_metadata(&url, true, true)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn fetch_description_for_url(url: String) -> Result<Option<String>, String> {
    crate::favicon::fetch_page_metadata(&url, false, false)
        .await
        .map(|meta| meta.description)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn add_tag(state: State<'_, AppState>, bookmark_id: i64, tag: String) -> Result<(), String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::add_tag_to_bookmark(session.conn_mut()?, bookmark_id, &tag).map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(())
}

#[tauri::command]
fn remove_tag(state: State<'_, AppState>, bookmark_id: i64, tag: String) -> Result<(), String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::remove_tag_from_bookmark(session.conn_mut()?, bookmark_id, &tag)
        .map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(())
}

#[tauri::command]
fn get_bookmark_links(
    state: State<'_, AppState>,
    bookmark_id: i64,
) -> Result<Vec<LinkedBookmarkRow>, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::list_bookmark_links(session.conn_mut()?, bookmark_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn suggest_bookmark_links(
    state: State<'_, AppState>,
    bookmark_id: i64,
    limit: Option<usize>,
) -> Result<Vec<db::SuggestedLinkRow>, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::suggest_bookmark_links(session.conn_mut()?, bookmark_id, limit.unwrap_or(4))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_bookmark_neighborhood(
    state: State<'_, AppState>,
    bookmark_id: i64,
    depth: Option<u8>,
    max_nodes: Option<usize>,
) -> Result<db::BookmarkNeighborhoodGraph, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::get_bookmark_neighborhood(
        session.conn_mut()?,
        bookmark_id,
        depth.unwrap_or(2),
        max_nodes.unwrap_or(36),
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn add_bookmark_link(
    state: State<'_, AppState>,
    bookmark_id: i64,
    target_bookmark_id: i64,
) -> Result<(), String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::add_bookmark_link(session.conn_mut()?, bookmark_id, target_bookmark_id)
        .map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(())
}

#[tauri::command]
fn remove_bookmark_link(
    state: State<'_, AppState>,
    bookmark_id: i64,
    target_bookmark_id: i64,
) -> Result<(), String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::remove_bookmark_link(session.conn_mut()?, bookmark_id, target_bookmark_id)
        .map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(())
}

#[tauri::command]
fn search_linkable_bookmarks(
    state: State<'_, AppState>,
    bookmark_id: i64,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<LinkedBookmarkRow>, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::search_linkable_bookmarks(session.conn_mut()?, bookmark_id, &query, limit.unwrap_or(8))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn search_note_link_bookmarks(
    state: State<'_, AppState>,
    bookmark_id: Option<i64>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<LinkedBookmarkRow>, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::search_note_link_bookmarks(session.conn_mut()?, bookmark_id, &query, limit.unwrap_or(8))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_bookmark_link_statuses(
    state: State<'_, AppState>,
    ids: Vec<i64>,
) -> Result<std::collections::HashMap<i64, String>, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::get_bookmark_link_statuses(session.conn_mut()?, &ids).map_err(|e| e.to_string())
}

#[tauri::command]
fn update_bookmark(
    state: State<'_, AppState>,
    bookmark_id: i64,
    input: UpdateBookmarkInput,
) -> Result<usize, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let propagated = db::update_bookmark(session.conn_mut()?, bookmark_id, &input)
        .map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(propagated)
}

#[tauri::command]
fn create_bookmark(
    state: State<'_, AppState>,
    input: CreateBookmarkInput,
) -> Result<i64, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let id = db::create_bookmark(session.conn_mut()?, &input).map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(id)
}

#[tauri::command]
fn delete_bookmark(state: State<'_, AppState>, bookmark_id: i64) -> Result<(), String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::delete_bookmark(session.conn_mut()?, bookmark_id).map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(())
}

#[tauri::command]
fn restore_bookmark(state: State<'_, AppState>, bookmark_id: i64) -> Result<(), String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::restore_bookmark(session.conn_mut()?, bookmark_id).map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(())
}

#[tauri::command]
fn permanently_delete_bookmark(
    state: State<'_, AppState>,
    bookmark_id: i64,
) -> Result<(), String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::permanently_delete_bookmark(session.conn_mut()?, bookmark_id).map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(())
}

#[tauri::command]
fn empty_trash(state: State<'_, AppState>) -> Result<usize, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let count = db::empty_trash(session.conn_mut()?).map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(count)
}

#[tauri::command]
fn create_folder(
    state: State<'_, AppState>,
    parent_id: Option<i64>,
    name: String,
) -> Result<i64, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let id =
        db::create_folder(session.conn_mut()?, parent_id, &name).map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(id)
}

#[tauri::command]
fn rename_folder(state: State<'_, AppState>, folder_id: i64, name: String) -> Result<(), String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::rename_folder(session.conn_mut()?, folder_id, &name).map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(())
}

#[tauri::command]
fn delete_folder(
    state: State<'_, AppState>,
    folder_id: i64,
    delete_bookmarks: bool,
) -> Result<usize, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let count = db::delete_folder(session.conn_mut()?, folder_id, delete_bookmarks)
        .map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(count)
}

#[tauri::command]
fn move_folder(
    state: State<'_, AppState>,
    folder_id: i64,
    new_parent_id: Option<i64>,
) -> Result<(), String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::move_folder(session.conn_mut()?, folder_id, new_parent_id).map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(())
}

#[tauri::command]
fn move_bookmark_to_folder(
    state: State<'_, AppState>,
    bookmark_id: i64,
    folder_id: Option<i64>,
) -> Result<(), String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::move_bookmark_to_folder(session.conn_mut()?, bookmark_id, folder_id)
        .map_err(|e| e.to_string())?;
    session.schedule_flush_if_encrypted();
    Ok(())
}

#[tauri::command]
fn compact_database(state: State<'_, AppState>) -> Result<(), String> {
    {
        let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
        db::compact_db(session.conn_mut()?).map_err(|e| e.to_string())?;
        session.schedule_flush_if_encrypted();
    }
    state.flusher.flush_now(&state.session, true)
}

#[tauri::command]
fn open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let valid_url = db::validate_bookmark_url(&url).map_err(|e| e.to_string())?;
    app.opener()
        .open_url(valid_url, None::<&str>)
        .map_err(|e| e.to_string())
}

fn drain_for_exit_request(
    session: &Arc<Mutex<DbSession>>,
    flusher: &FlushCoordinator,
) -> Result<(), String> {
    {
        let mut guard = session
            .lock()
            .map_err(|_| "database lock poisoned".to_string())?;
        guard.begin_shutdown();
    }
    flusher.flush_until_clean(session)
}

fn prompt_discard_on_flush_error(
    app: &tauri::AppHandle,
    seq: u64,
    err: &str,
    dialog_open: &Arc<AtomicBool>,
    allow_exit_without_flush: &Arc<AtomicBool>,
    session: &Arc<Mutex<DbSession>>,
) {
    let _ = app.emit(
        "vault-flush-status",
        FlushStatusEvent {
            seq,
            error: Some(err.to_string()),
            recovered: false,
        },
    );
    if dialog_open
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    let app_handle = app.clone();
    let dialog_open = Arc::clone(dialog_open);
    let allow_exit = Arc::clone(allow_exit_without_flush);
    let session = Arc::clone(session);
    app.dialog()
        .message(format!(
            "Your encrypted vault could not be saved:\n\n{err}\n\nKeep the app open to retry saving, or discard unsaved changes and quit."
        ))
        .title("Unable to Save Encrypted Vault")
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Discard Changes & Quit".to_string(),
            "Keep App Open".to_string(),
        ))
        .show(move |discard| {
            dialog_open.store(false, Ordering::SeqCst);
            if discard {
                allow_exit.store(true, Ordering::SeqCst);
                app_handle.exit(0);
            } else if let Ok(mut guard) = session.lock() {
                guard.cancel_shutdown();
            }
        });
}

fn decode_tray_template_icon() -> Result<(Vec<u8>, u32, u32), String> {
    let bytes = include_bytes!("../icons/tray-template.png");
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes.as_slice()));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::ALPHA);
    let mut reader = decoder
        .read_info()
        .map_err(|e| format!("failed to read tray icon PNG header: {e}"))?;
    let mut buf = vec![0u8; reader.output_buffer_size().unwrap_or(0)];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|e| format!("failed to decode tray icon PNG frame: {e}"))?;
    buf.truncate(info.buffer_size());
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
        return Err(format!(
            "unexpected tray icon format: {:?} {:?}",
            info.color_type, info.bit_depth
        ));
    }
    Ok((buf, info.width, info.height))
}

fn show_main_window(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn hide_main_window(app: &tauri::AppHandle, hide_dock: bool) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    #[cfg(target_os = "macos")]
    if hide_dock {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
}

fn setup_tray(app: &tauri::App, settings: Arc<Mutex<AppSettings>>) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "Show Evermark", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Evermark", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &separator, &quit_item])?;

    let initial_opens_menu = settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .tray_click_opens_menu;
    let settings_for_click = Arc::clone(&settings);

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .show_menu_on_left_click(initial_opens_menu)
        .tooltip("Evermark")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(move |tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let s = settings_for_click
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                if s.tray_click_opens_menu {
                    return;
                }
                let app = tray.app_handle();
                let visible = app
                    .get_webview_window("main")
                    .and_then(|w| w.is_visible().ok())
                    .unwrap_or(false);
                if visible {
                    hide_main_window(app, s.hide_dock_when_closed);
                } else {
                    show_main_window(app);
                }
            }
        });

    #[cfg(target_os = "macos")]
    {
        let (rgba, width, height) = decode_tray_template_icon()
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        let icon = tauri::image::Image::new_owned(rgba, width, height);
        builder = builder.icon_templated(icon);
    }

    #[cfg(not(target_os = "macos"))]
    {
        if let Some(icon) = app.default_window_icon().cloned() {
            builder = builder.icon(icon);
        }
    }

    builder.build(app)?;
    Ok(())
}

pub fn launch_gui(db_path: Option<String>) {
    let (path, mode) = match db_path {
        Some(p) => {
            let m = open_path_into_mode(Path::new(&p)).expect("failed to open database");
            (p, m)
        }
        None => (String::new(), DbMode::Unopened),
    };
    let flusher = FlushCoordinator::new();
    let app_settings = Arc::new(Mutex::new(AppSettings::default()));
    let settings_path: Arc<Mutex<Option<PathBuf>>> = Arc::new(Mutex::new(None));
    let settings_persisted = Arc::new(AtomicBool::new(false));
    let auto_lock = Arc::new(AutoLockState::new(15, true));
    let session = Arc::new(Mutex::new(DbSession {
        path,
        mode,
        dirty_gen: 0,
        flushed_gen: 0,
        epoch: 1,
        closing: false,
        flush_signal: flusher.signal(),
    }));
    let bridge_token = bridge::load_or_create_token();
    let session_for_bridge = Arc::clone(&session);
    let session_for_icons = Arc::clone(&session);
    let session_for_setup = Arc::clone(&session);
    let session_for_autolock = Arc::clone(&session);
    let session_for_exit = Arc::clone(&session);
    let flusher_for_setup = flusher.clone();
    let flusher_for_autolock = flusher.clone();
    let flusher_for_exit = flusher.clone();
    let auto_lock_for_setup = Arc::clone(&auto_lock);
    let auto_lock_for_exit = Arc::clone(&auto_lock);
    let settings_for_setup = Arc::clone(&app_settings);
    let settings_for_tray = Arc::clone(&app_settings);
    let settings_for_run = Arc::clone(&app_settings);
    let settings_path_for_setup = Arc::clone(&settings_path);
    let settings_persisted_for_setup = Arc::clone(&settings_persisted);
    let allow_exit_without_flush = Arc::new(AtomicBool::new(false));
    let exit_dialog_open = Arc::new(AtomicBool::new(false));
    let token_for_bridge = bridge_token.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol("evermark-icon", move |_ctx, request| {
            let icon_id = request
                .uri()
                .path()
                .trim_start_matches('/')
                .split('/')
                .next()
                .and_then(|s| s.parse::<i64>().ok());
            let empty_response = |status: u16| {
                tauri::http::Response::builder()
                    .status(status)
                    .body(Vec::new())
                    .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
            };
            let Some(icon_id) = icon_id else {
                return empty_response(400);
            };
            let result = {
                let Ok(mut guard) = session_for_icons.lock() else {
                    return empty_response(500);
                };
                let Ok(conn) = guard.conn_mut() else {
                    return empty_response(423);
                };
                db::get_icon_by_id(conn, icon_id)
            };
            match result {
                Ok(Some((mime, bytes))) => {
                    if !crate::favicon::is_allowed_image_mime(&mime) {
                        return empty_response(415);
                    }
                    tauri::http::Response::builder()
                        .status(200)
                        .header("content-type", mime)
                        .header("x-content-type-options", "nosniff")
                        .header("content-security-policy", "default-src 'none'; sandbox")
                        .header("cache-control", "private, max-age=31536000, immutable")
                        .body(bytes)
                        .unwrap_or_else(|_| empty_response(500))
                }
                Ok(None) => empty_response(404),
                Err(_) => empty_response(500),
            }
        })
        .manage(AppState {
            session,
            flusher,
            bridge_token,
            auto_lock,
            settings: app_settings,
            settings_path,
            settings_persisted,
        })
        .setup(move |app| {
            let cfg_path = app
                .path()
                .app_config_dir()
                .ok()
                .map(|d| d.join("settings.json"));
            let existing = cfg_path
                .as_deref()
                .and_then(settings::load_existing_from_path);
            let loaded = if let Some(s) = existing {
                settings_persisted_for_setup.store(true, Ordering::SeqCst);
                s
            } else {
                AppSettings::default()
            };
            *settings_path_for_setup
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = cfg_path;
            *settings_for_setup.lock().unwrap_or_else(|e| e.into_inner()) = loaded.clone();
            auto_lock_for_setup.set_config(loaded.auto_lock_minutes, loaded.lock_on_sleep);
            setup_tray(app, settings_for_tray)?;
            let app_for_flush = app.handle().clone();
            flusher_for_setup.spawn_worker(session_for_setup, move |err| {
                let _ = app_for_flush.emit("vault-flush-status", err);
            });
            spawn_auto_lock_worker(
                app.handle().clone(),
                session_for_autolock,
                flusher_for_autolock,
                auto_lock_for_setup,
            );
            bridge::spawn_bridge(app.handle().clone(), session_for_bridge, token_for_bridge);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_db_info,
            open_database_path,
            get_bridge_info,
            get_settings,
            update_settings,
            pick_and_open_database,
            pick_and_create_database,
            unlock_database,
            lock_database,
            set_auto_lock_minutes,
            record_activity,
            encrypt_database,
            decrypt_database,
            change_passphrase,
            get_overview,
            query_bookmarks,
            get_bookmark_thumbnail,
            pick_and_import_firefox_json,
            import_firefox_json_content,
            pick_and_import_bookmarks,
            import_bookmarks_content,
            pick_and_export_netscape_html,
            pick_icon_file,
            fetch_icon_for_url,
            fetch_cover_for_url,
            fetch_metadata_for_url,
            fetch_description_for_url,
            add_tag,
            remove_tag,
            get_bookmark_links,
            suggest_bookmark_links,
            get_bookmark_neighborhood,
            add_bookmark_link,
            remove_bookmark_link,
            search_linkable_bookmarks,
            search_note_link_bookmarks,
            get_bookmark_link_statuses,
            update_bookmark,
            create_bookmark,
            delete_bookmark,
            restore_bookmark,
            permanently_delete_bookmark,
            empty_trash,
            create_folder,
            rename_folder,
            delete_folder,
            move_folder,
            move_bookmark_to_folder,
            compact_database,
            open_url,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Bookmarks application")
        .run(move |app, event| match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } => {
                if label == "main" {
                    let s = settings_for_run
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone();
                    api.prevent_close();
                    if s.keep_running_in_tray {
                        hide_main_window(app, s.hide_dock_when_closed);
                    } else {
                        app.exit(0);
                    }
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => {
                show_main_window(app);
            }
            tauri::RunEvent::ExitRequested { api, .. } => {
                if !allow_exit_without_flush.load(Ordering::SeqCst)
                    && let Err(err) = drain_for_exit_request(&session_for_exit, &flusher_for_exit)
                {
                    eprintln!("encrypted vault flush failed on exit request: {err}");
                    let seq = flusher_for_exit.record_flush_error();
                    api.prevent_exit();
                    #[cfg(target_os = "macos")]
                    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
                    prompt_discard_on_flush_error(
                        app,
                        seq,
                        &err,
                        &exit_dialog_open,
                        &allow_exit_without_flush,
                        &session_for_exit,
                    );
                }
            }
            tauri::RunEvent::Exit => {
                auto_lock_for_exit.stop();
                if let Ok(mut session) = session_for_exit.lock() {
                    session.begin_shutdown();
                }
                let discard_confirmed = allow_exit_without_flush.load(Ordering::SeqCst);
                if !discard_confirmed
                    && let Err(err) = flusher_for_exit.flush_until_clean(&session_for_exit)
                {
                    eprintln!("final encrypted vault flush failed on exit: {err}");
                }
                flusher_for_exit.shutdown(!discard_confirmed);
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluate_auto_lock_handles_disabled_active_inactivity_and_sleep() {
        let disabled = AutoLockSnapshot {
            minutes: 0,
            lock_on_sleep: false,
            last_activity_ms: 0,
            last_unlock_ms: 0,
            unlock_gen: 0,
        };
        assert_eq!(evaluate_auto_lock(1_000_000, 995_000, disabled), None);

        let sleep_with_inactivity_off = AutoLockSnapshot {
            minutes: 0,
            lock_on_sleep: true,
            last_activity_ms: 100_000,
            last_unlock_ms: 950_000,
            unlock_gen: 1,
        };
        assert_eq!(
            evaluate_auto_lock(1_000_000, 960_000, sleep_with_inactivity_off),
            Some("Locked after system sleep.")
        );
        assert_eq!(
            evaluate_auto_lock(1_000_000, 995_000, sleep_with_inactivity_off),
            None
        );

        let active = AutoLockSnapshot {
            minutes: 15,
            lock_on_sleep: true,
            last_activity_ms: 50_000,
            last_unlock_ms: 0,
            unlock_gen: 0,
        };
        assert_eq!(evaluate_auto_lock(100_000, 95_000, active), None);

        let inactive = AutoLockSnapshot {
            minutes: 15,
            lock_on_sleep: true,
            last_activity_ms: 100_000,
            last_unlock_ms: 0,
            unlock_gen: 0,
        };
        assert_eq!(
            evaluate_auto_lock(1_000_000, 995_000, inactive),
            Some("Locked due to inactivity.")
        );

        let slept = AutoLockSnapshot {
            minutes: 15,
            lock_on_sleep: true,
            last_activity_ms: 999_000,
            last_unlock_ms: 950_000,
            unlock_gen: 1,
        };
        assert_eq!(
            evaluate_auto_lock(1_000_000, 960_000, slept),
            Some("Locked after system sleep.")
        );

        let sleep_disabled = AutoLockSnapshot {
            minutes: 15,
            lock_on_sleep: false,
            last_activity_ms: 999_000,
            last_unlock_ms: 950_000,
            unlock_gen: 1,
        };
        assert_eq!(evaluate_auto_lock(1_000_000, 960_000, sleep_disabled), None);

        let unlocked_after_sleep = AutoLockSnapshot {
            minutes: 15,
            lock_on_sleep: true,
            last_activity_ms: 999_000,
            last_unlock_ms: 999_000,
            unlock_gen: 2,
        };
        assert_eq!(
            evaluate_auto_lock(1_000_000, 960_000, unlocked_after_sleep),
            None
        );
    }

    #[test]
    fn lock_session_if_unlocked_flushes_and_locks_encrypted_session() {
        let base_dir = std::env::temp_dir().join(format!(
            "bookmarks_autolock_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base_dir);
        fs::create_dir_all(&base_dir).unwrap();
        let db_path = base_dir.join("vault.db");
        let path_str = db_path.to_string_lossy().into_owned();

        let flusher = FlushCoordinator::new();
        let auto_lock = AutoLockState::new(15, true);
        let conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        let derived_key = crypto::DerivedKey::derive_new("autolock-pass").unwrap();
        let session = Arc::new(Mutex::new(DbSession::new_encrypted_for_test(
            path_str,
            conn,
            "autolock-pass",
            derived_key,
            flusher.signal(),
        )));

        let stale_gen = auto_lock.unlock_gen();
        auto_lock.record_unlock();
        let (stale_info, was_locked_with_stale_gen) =
            lock_session_if_unlocked(&session, &flusher, Some((&auto_lock, stale_gen))).unwrap();
        assert!(!was_locked_with_stale_gen);
        assert!(!stale_info.locked);

        session.lock().unwrap().schedule_flush_if_encrypted();
        let current_gen = auto_lock.unlock_gen();
        let (info, was_unlocked) =
            lock_session_if_unlocked(&session, &flusher, Some((&auto_lock, current_gen))).unwrap();
        assert!(was_unlocked);
        assert!(info.encrypted);
        assert!(info.locked);

        let (_, was_unlocked_again) = lock_session_if_unlocked(&session, &flusher, None).unwrap();
        assert!(!was_unlocked_again);

        let raw = fs::read(&db_path).unwrap();
        let _ = crypto::decrypt_bytes_with_key(&raw, "autolock-pass").unwrap();

        let _ = fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn tray_template_icon_decodes_as_44x44_rgba_with_transparency() {
        let (rgba, width, height) = decode_tray_template_icon().unwrap();
        assert_eq!(width, 44);
        assert_eq!(height, 44);
        assert_eq!(rgba.len(), 44 * 44 * 4);
        let has_transparent = rgba.chunks_exact(4).any(|px| px[3] == 0);
        let has_opaque = rgba.chunks_exact(4).any(|px| px[3] > 0);
        assert!(has_transparent, "tray icon should have transparent pixels");
        assert!(has_opaque, "tray icon should have opaque pixels");
    }

    #[test]
    fn exit_request_drain_blocks_mutations_and_flushes() {
        let base_dir = std::env::temp_dir().join(format!(
            "bookmarks_exit_drain_ok_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base_dir);
        fs::create_dir_all(&base_dir).unwrap();
        let db_path = base_dir.join("vault.db");
        let path_str = db_path.to_string_lossy().into_owned();

        let flusher = FlushCoordinator::new();
        let conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        let derived_key = crypto::DerivedKey::derive_new("exit-drain-pass").unwrap();
        let session = Arc::new(Mutex::new(DbSession::new_encrypted_for_test(
            path_str,
            conn,
            "exit-drain-pass",
            derived_key,
            flusher.signal(),
        )));

        session.lock().unwrap().schedule_flush_if_encrypted();
        drain_for_exit_request(&session, &flusher).unwrap();

        let mut guard = session.lock().unwrap();
        assert_eq!(
            guard.conn_mut().unwrap_err(),
            "Application is shutting down."
        );
        assert!(!guard.has_pending_flush());
        drop(guard);

        let raw = fs::read(&db_path).unwrap();
        let _ = crypto::decrypt_bytes_with_key(&raw, "exit-drain-pass").unwrap();

        let _ = fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn exit_request_drain_failure_restores_mutations_on_cancel() {
        let base_dir = std::env::temp_dir().join(format!(
            "bookmarks_exit_drain_fail_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base_dir);
        let db_path = base_dir.join("vault.db");
        let path_str = db_path.to_string_lossy().into_owned();

        let flusher = FlushCoordinator::new();
        let conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        let derived_key = crypto::DerivedKey::derive_new("exit-drain-fail-pass").unwrap();
        let session = Arc::new(Mutex::new(DbSession::new_encrypted_for_test(
            path_str,
            conn,
            "exit-drain-fail-pass",
            derived_key,
            flusher.signal(),
        )));

        session.lock().unwrap().schedule_flush_if_encrypted();
        assert!(drain_for_exit_request(&session, &flusher).is_err());

        {
            let mut guard = session.lock().unwrap();
            assert_eq!(
                guard.conn_mut().unwrap_err(),
                "Application is shutting down."
            );
            guard.cancel_shutdown();
            assert!(guard.conn_mut().is_ok());
        }

        fs::create_dir_all(&base_dir).unwrap();
        flusher.flush_now(&session, false).unwrap();

        let raw = fs::read(&db_path).unwrap();
        let _ = crypto::decrypt_bytes_with_key(&raw, "exit-drain-fail-pass").unwrap();

        let _ = fs::remove_dir_all(&base_dir);
    }
}
