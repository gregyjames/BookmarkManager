use std::fs;
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;

use rusqlite::Connection;
use serde::Serialize;
use tauri::State;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use zeroize::Zeroizing;

use crate::bridge;
use crate::crypto;
use crate::db::{
    self, BookmarkFilter, BookmarkRow, CreateBookmarkInput, FolderRow, TagCount,
    UpdateBookmarkInput,
};
use crate::firefox::{self, ImportStats};
use crate::netscape::{self, ExportStats};

const MAX_ICON_BYTES: u64 = 2 * 1024 * 1024;
const FLUSH_COALESCE_DELAY: Duration = Duration::from_millis(250);

struct FlushSignalState {
    pending: bool,
    shutdown: bool,
}

pub(crate) struct FlushSignal {
    state: Mutex<FlushSignalState>,
    cv: Condvar,
}

impl FlushSignal {
    pub(crate) fn new() -> Self {
        Self {
            state: Mutex::new(FlushSignalState {
                pending: false,
                shutdown: false,
            }),
            cv: Condvar::new(),
        }
    }

    fn notify_dirty(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.pending = true;
            self.cv.notify_one();
        }
    }

    fn notify_shutdown(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.shutdown = true;
            self.cv.notify_one();
        }
    }
}

struct FlushSnapshot {
    path: String,
    plaintext: Zeroizing<Vec<u8>>,
    derived_key: crypto::DerivedKey,
    generation: u64,
    epoch: u64,
}

struct FlushWriteState {
    last_path: String,
    last_generation: u64,
    min_epoch: u64,
}

impl FlushWriteState {
    fn new() -> Self {
        Self {
            last_path: String::new(),
            last_generation: 0,
            min_epoch: 1,
        }
    }
}

fn write_flush_snapshot_locked(
    guard: &mut FlushWriteState,
    snap: FlushSnapshot,
    encrypted: &[u8],
) -> Result<(), String> {
    if snap.epoch < guard.min_epoch {
        return Ok(());
    }
    if guard.last_path == snap.path && snap.generation <= guard.last_generation {
        return Ok(());
    }
    crypto::atomic_write(Path::new(&snap.path), encrypted).map_err(|e| e.to_string())?;
    guard.last_path = snap.path;
    guard.last_generation = snap.generation;
    Ok(())
}

fn write_flush_snapshot(
    io_state: &Mutex<FlushWriteState>,
    snap: FlushSnapshot,
) -> Result<(), String> {
    let encrypted = crypto::encrypt_bytes_with_key(snap.plaintext.as_slice(), &snap.derived_key)
        .map_err(|e| e.to_string())?;
    let mut guard = io_state.lock().map_err(|_| "flush lock poisoned")?;
    write_flush_snapshot_locked(&mut guard, snap, &encrypted)
}

fn flush_locked_session_if_dirty(
    io_guard: &mut FlushWriteState,
    session: &mut DbSession,
) -> Result<(), String> {
    let Some(snap) = session.take_flush_snapshot(false)? else {
        return Ok(());
    };
    let path = snap.path.clone();
    let generation = snap.generation;
    let encrypted = crypto::encrypt_bytes_with_key(snap.plaintext.as_slice(), &snap.derived_key)
        .map_err(|e| e.to_string())?;
    write_flush_snapshot_locked(io_guard, snap, &encrypted)?;
    session.mark_flushed(&path, generation);
    Ok(())
}

fn flush_session_now(
    session: &Arc<Mutex<DbSession>>,
    io_state: &Arc<Mutex<FlushWriteState>>,
    force: bool,
) -> Result<(), String> {
    let snap = {
        let mut guard = session.lock().map_err(|_| "database lock poisoned")?;
        guard.take_flush_snapshot(force)?
    };
    let Some(snap) = snap else {
        return Ok(());
    };
    let path = snap.path.clone();
    let generation = snap.generation;
    write_flush_snapshot(io_state, snap)?;
    if let Ok(mut guard) = session.lock() {
        guard.mark_flushed(&path, generation);
    }
    Ok(())
}

fn spawn_flush_worker(
    session: Arc<Mutex<DbSession>>,
    io_state: Arc<Mutex<FlushWriteState>>,
    signal: Arc<FlushSignal>,
) {
    thread::spawn(move || {
        loop {
            let should_shutdown = {
                let Ok(mut guard) = signal.state.lock() else {
                    break;
                };
                while !guard.pending && !guard.shutdown {
                    guard = match signal.cv.wait(guard) {
                        Ok(g) => g,
                        Err(_) => return,
                    };
                }
                guard.shutdown
            };

            if !should_shutdown {
                thread::sleep(FLUSH_COALESCE_DELAY);
            }

            let pending = if let Ok(mut guard) = signal.state.lock() {
                let was_pending = guard.pending;
                guard.pending = false;
                was_pending
            } else {
                false
            };

            if pending {
                let _ = flush_session_now(&session, &io_state, false);
            }

            if should_shutdown {
                break;
            }
        }
    });
}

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
    flush_signal: Arc<FlushSignal>,
}

impl DbSession {
    pub(crate) fn conn_mut(&mut self) -> Result<&mut Connection, String> {
        match &mut self.mode {
            DbMode::Unopened => Err("No database is open.".to_string()),
            DbMode::Plain { conn } | DbMode::EncryptedUnlocked { conn, .. } => Ok(conn),
            DbMode::EncryptedLocked => Err("Database is locked.".to_string()),
        }
    }

    pub(crate) fn schedule_flush_if_encrypted(&mut self) {
        if matches!(self.mode, DbMode::EncryptedUnlocked { .. }) {
            self.dirty_gen += 1;
            self.flush_signal.notify_dirty();
        }
    }

    fn take_flush_snapshot(&mut self, force: bool) -> Result<Option<FlushSnapshot>, String> {
        let DbMode::EncryptedUnlocked {
            conn, derived_key, ..
        } = &mut self.mode
        else {
            return Ok(None);
        };
        if !force && self.dirty_gen <= self.flushed_gen {
            return Ok(None);
        }
        if force && self.dirty_gen == self.flushed_gen {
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

    fn mark_flushed(&mut self, path: &str, generation: u64) {
        if self.path == path && generation > self.flushed_gen {
            self.flushed_gen = generation;
        }
    }

    fn advance_epoch(&mut self) -> u64 {
        self.epoch += 1;
        self.flushed_gen = self.dirty_gen;
        self.epoch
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

struct AppState {
    session: Arc<Mutex<DbSession>>,
    io_state: Arc<Mutex<FlushWriteState>>,
    bridge_token: String,
}

#[derive(Serialize)]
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

fn open_and_swap(state: &State<'_, AppState>, path: &Path) -> Result<DbInfo, String> {
    let mode = open_path_into_mode(path)?;
    let path_str = path.to_string_lossy().into_owned();
    let mut io_guard = state.io_state.lock().map_err(|_| "flush lock poisoned")?;
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    flush_locked_session_if_dirty(&mut io_guard, &mut session)?;
    session.path = path_str;
    session.mode = mode;
    let new_epoch = session.advance_epoch();
    io_guard.min_epoch = new_epoch;
    Ok(session.info())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OverviewData {
    total_count: usize,
    unfiled_count: usize,
    untagged_count: usize,
    folders: Vec<FolderRow>,
    tags: Vec<TagCount>,
}

#[tauri::command]
fn get_db_info(state: State<'_, AppState>) -> Result<DbInfo, String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    Ok(session.info())
}

#[tauri::command]
fn open_database_path(state: State<'_, AppState>, path: String) -> Result<DbInfo, String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err("Database file no longer exists.".to_string());
    }
    open_and_swap(&state, p)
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
    open_and_swap(&state, &path).map(Some)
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
    let mut io_guard = state.io_state.lock().map_err(|_| "flush lock poisoned")?;
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    flush_locked_session_if_dirty(&mut io_guard, &mut session)?;
    session.path = path.to_string_lossy().into_owned();
    session.mode = DbMode::Plain { conn };
    let new_epoch = session.advance_epoch();
    io_guard.min_epoch = new_epoch;
    Ok(Some(session.info()))
}

#[tauri::command]
fn unlock_database(state: State<'_, AppState>, passphrase: String) -> Result<DbInfo, String> {
    let path_str = {
        let session = state.session.lock().map_err(|_| "database lock poisoned")?;
        if !matches!(session.mode, DbMode::EncryptedLocked) {
            return Ok(session.info());
        }
        session.path.clone()
    };

    let passphrase = Zeroizing::new(passphrase);
    let (conn, derived_key) =
        crypto::open_encrypted_connection_with_key(Path::new(&path_str), passphrase.as_str())
            .map_err(|e| e.to_string())?;
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    session.mode = DbMode::EncryptedUnlocked {
        conn,
        passphrase,
        derived_key,
    };
    Ok(session.info())
}

#[tauri::command]
fn lock_database(state: State<'_, AppState>) -> Result<DbInfo, String> {
    let mut io_guard = state.io_state.lock().map_err(|_| "flush lock poisoned")?;
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    if matches!(session.mode, DbMode::EncryptedUnlocked { .. }) {
        flush_locked_session_if_dirty(&mut io_guard, &mut session)?;
        session.mode = DbMode::EncryptedLocked;
        let new_epoch = session.advance_epoch();
        io_guard.min_epoch = new_epoch;
    }
    Ok(session.info())
}

#[tauri::command]
fn encrypt_database(state: State<'_, AppState>, passphrase: String) -> Result<DbInfo, String> {
    if passphrase.is_empty() {
        return Err("Passphrase cannot be empty.".to_string());
    }
    let mut io_guard = state.io_state.lock().map_err(|_| "flush lock poisoned")?;
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let plaintext = {
        let conn = match &mut session.mode {
            DbMode::Plain { conn } => conn,
            DbMode::Unopened | DbMode::EncryptedUnlocked { .. } | DbMode::EncryptedLocked => {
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

    // Replace on-disk connection with in-memory connection before atomic write.
    session.mode = DbMode::EncryptedUnlocked {
        conn: mem_conn,
        passphrase,
        derived_key,
    };
    let path = session.path.clone();
    crypto::atomic_write(Path::new(&path), &encrypted).map_err(|e| e.to_string())?;
    let new_epoch = session.advance_epoch();
    io_guard.min_epoch = new_epoch;
    io_guard.last_path = path;
    io_guard.last_generation = session.dirty_gen;
    Ok(session.info())
}

#[tauri::command]
fn decrypt_database(state: State<'_, AppState>, passphrase: String) -> Result<DbInfo, String> {
    let passphrase = Zeroizing::new(passphrase);
    let mut io_guard = state.io_state.lock().map_err(|_| "flush lock poisoned")?;
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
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

    crypto::atomic_write(Path::new(&path), plaintext.as_slice()).map_err(|e| e.to_string())?;
    let conn = Connection::open(&path).map_err(|e| format!("failed to reopen database: {e}"))?;
    db::init_db(&conn).map_err(|e| format!("failed to initialize database: {e}"))?;
    session.mode = DbMode::Plain { conn };
    let new_epoch = session.advance_epoch();
    io_guard.min_epoch = new_epoch;
    io_guard.last_path = path;
    io_guard.last_generation = session.dirty_gen;
    Ok(session.info())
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
    let mut io_guard = state.io_state.lock().map_err(|_| "flush lock poisoned")?;
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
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
            let plaintext = crypto::serialize_sqlite_bytes(conn).map_err(|e| e.to_string())?;
            let new_key = crypto::DerivedKey::derive_new(new_passphrase.as_str())
                .map_err(|e| e.to_string())?;
            let encrypted = crypto::encrypt_bytes_with_key(plaintext.as_slice(), &new_key)
                .map_err(|e| e.to_string())?;
            crypto::atomic_write(Path::new(&path), &encrypted).map_err(|e| e.to_string())?;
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
            crypto::atomic_write(Path::new(&path), &encrypted).map_err(|e| e.to_string())?;
        }
        DbMode::Unopened | DbMode::Plain { .. } => {
            return Err("Database is not encrypted.".to_string());
        }
    }
    let new_epoch = session.advance_epoch();
    io_guard.min_epoch = new_epoch;
    io_guard.last_path = path;
    io_guard.last_generation = session.dirty_gen;
    Ok(session.info())
}

#[tauri::command]
fn get_overview(state: State<'_, AppState>) -> Result<OverviewData, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let conn = session.conn_mut()?;
    let (total_count, untagged_count) = db::count_bookmarks(conn).map_err(|e| e.to_string())?;
    let unfiled_count = db::count_unfiled_bookmarks(conn).map_err(|e| e.to_string())?;
    let folders = db::list_folders(conn).map_err(|e| e.to_string())?;
    let tags = db::list_tags(conn).map_err(|e| e.to_string())?;
    Ok(OverviewData {
        total_count,
        unfiled_count,
        untagged_count,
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
    }
    flush_session_now(&state.session, &state.io_state, true)
}

#[tauri::command]
fn open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

pub fn launch_gui(db_path: Option<String>) {
    let (path, mode) = match db_path {
        Some(p) => {
            let m = open_path_into_mode(Path::new(&p)).expect("failed to open database");
            (p, m)
        }
        None => (String::new(), DbMode::Unopened),
    };
    let flush_signal = Arc::new(FlushSignal::new());
    let io_state = Arc::new(Mutex::new(FlushWriteState::new()));
    let session = Arc::new(Mutex::new(DbSession {
        path,
        mode,
        dirty_gen: 0,
        flushed_gen: 0,
        epoch: 1,
        flush_signal: Arc::clone(&flush_signal),
    }));
    spawn_flush_worker(
        Arc::clone(&session),
        Arc::clone(&io_state),
        Arc::clone(&flush_signal),
    );
    let bridge_token = bridge::load_or_create_token();
    let session_for_bridge = Arc::clone(&session);
    let session_for_icons = Arc::clone(&session);
    let session_for_exit = Arc::clone(&session);
    let io_for_exit = Arc::clone(&io_state);
    let signal_for_exit = Arc::clone(&flush_signal);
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
            let Some(icon_id) = icon_id else {
                return tauri::http::Response::builder()
                    .status(400)
                    .body(Vec::new())
                    .unwrap();
            };
            let result = {
                let Ok(mut guard) = session_for_icons.lock() else {
                    return tauri::http::Response::builder()
                        .status(500)
                        .body(Vec::new())
                        .unwrap();
                };
                let Ok(conn) = guard.conn_mut() else {
                    return tauri::http::Response::builder()
                        .status(423)
                        .body(Vec::new())
                        .unwrap();
                };
                db::get_icon_by_id(conn, icon_id)
            };
            match result {
                Ok(Some((mime, bytes))) => tauri::http::Response::builder()
                    .status(200)
                    .header("content-type", mime)
                    .header("cache-control", "private, max-age=31536000, immutable")
                    .body(bytes)
                    .unwrap(),
                Ok(None) => tauri::http::Response::builder()
                    .status(404)
                    .body(Vec::new())
                    .unwrap(),
                Err(_) => tauri::http::Response::builder()
                    .status(500)
                    .body(Vec::new())
                    .unwrap(),
            }
        })
        .manage(AppState {
            session,
            io_state,
            bridge_token,
        })
        .setup(move |app| {
            bridge::spawn_bridge(app.handle().clone(), session_for_bridge, token_for_bridge);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_db_info,
            open_database_path,
            get_bridge_info,
            pick_and_open_database,
            pick_and_create_database,
            unlock_database,
            lock_database,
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
            add_tag,
            remove_tag,
            update_bookmark,
            create_bookmark,
            delete_bookmark,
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
        .run(move |_app, event| {
            if let tauri::RunEvent::Exit = event {
                let _ = flush_session_now(&session_for_exit, &io_for_exit, false);
                signal_for_exit.notify_shutdown();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_flush_snapshot_skips_stale_generations() {
        let tmp = std::env::temp_dir().join(format!(
            "bookmarks_flush_snapshot_test_{}.db",
            std::process::id()
        ));
        let path_str = tmp.to_string_lossy().into_owned();
        let io_state = Mutex::new(FlushWriteState::new());
        let derived_key = crypto::DerivedKey::derive_new("flush-test-pass").unwrap();

        let snap_v2 = FlushSnapshot {
            path: path_str.clone(),
            plaintext: Zeroizing::new(b"version-2".to_vec()),
            derived_key: derived_key.clone(),
            generation: 2,
            epoch: 1,
        };
        let snap_v1 = FlushSnapshot {
            path: path_str,
            plaintext: Zeroizing::new(b"version-1".to_vec()),
            derived_key,
            generation: 1,
            epoch: 1,
        };

        write_flush_snapshot(&io_state, snap_v2).unwrap();
        write_flush_snapshot(&io_state, snap_v1).unwrap();

        let raw = fs::read(&tmp).unwrap();
        let (decrypted, _) = crypto::decrypt_bytes_with_key(&raw, "flush-test-pass").unwrap();
        assert_eq!(decrypted.as_slice(), b"version-2");

        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn write_flush_snapshot_persists_after_epoch_advance_and_rejects_old_epoch() {
        let tmp = std::env::temp_dir().join(format!(
            "bookmarks_flush_epoch_test_{}.db",
            std::process::id()
        ));
        let path_str = tmp.to_string_lossy().into_owned();
        let io_state = Mutex::new(FlushWriteState::new());
        let derived_key = crypto::DerivedKey::derive_new("epoch-test-pass").unwrap();

        write_flush_snapshot(
            &io_state,
            FlushSnapshot {
                path: path_str.clone(),
                plaintext: Zeroizing::new(b"epoch-1-gen-1".to_vec()),
                derived_key: derived_key.clone(),
                generation: 1,
                epoch: 1,
            },
        )
        .unwrap();

        // Simulate epoch advance (e.g. lock/reopen/rekey) without resetting generation.
        io_state.lock().unwrap().min_epoch = 2;

        write_flush_snapshot(
            &io_state,
            FlushSnapshot {
                path: path_str.clone(),
                plaintext: Zeroizing::new(b"epoch-2-gen-2".to_vec()),
                derived_key: derived_key.clone(),
                generation: 2,
                epoch: 2,
            },
        )
        .unwrap();

        // Late snapshot from epoch 1 with higher generation must be rejected.
        write_flush_snapshot(
            &io_state,
            FlushSnapshot {
                path: path_str,
                plaintext: Zeroizing::new(b"stale-epoch-1".to_vec()),
                derived_key,
                generation: 99,
                epoch: 1,
            },
        )
        .unwrap();

        let raw = fs::read(&tmp).unwrap();
        let (decrypted, _) = crypto::decrypt_bytes_with_key(&raw, "epoch-test-pass").unwrap();
        assert_eq!(decrypted.as_slice(), b"epoch-2-gen-2");

        let _ = fs::remove_file(&tmp);
    }
}
