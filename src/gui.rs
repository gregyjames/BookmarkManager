use std::fs;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::Connection;
use serde::Serialize;
use tauri::State;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::db::{
    self, BookmarkFilter, BookmarkRow, CreateBookmarkInput, FolderRow, TagCount,
    UpdateBookmarkInput,
};
use crate::firefox::{self, ImportStats};

const MAX_ICON_BYTES: u64 = 2 * 1024 * 1024;

struct DbSession {
    path: String,
    conn: Connection,
}

struct AppState {
    session: Mutex<DbSession>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DbInfo {
    path: String,
    name: String,
}

fn db_info_from(path: &str) -> DbInfo {
    let name = Path::new(path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(path)
        .to_string();
    DbInfo {
        path: path.to_string(),
        name,
    }
}

fn open_and_swap(state: &State<'_, AppState>, path: &Path) -> Result<DbInfo, String> {
    let conn = Connection::open(path).map_err(|e| format!("failed to open database: {e}"))?;
    db::init_db(&conn).map_err(|e| format!("failed to initialize database: {e}"))?;
    let path_str = path.to_string_lossy().into_owned();
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    session.conn = conn;
    session.path = path_str.clone();
    Ok(db_info_from(&path_str))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OverviewData {
    total_count: usize,
    untagged_count: usize,
    folders: Vec<FolderRow>,
    tags: Vec<TagCount>,
}

#[tauri::command]
fn get_db_info(state: State<'_, AppState>) -> Result<DbInfo, String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    Ok(db_info_from(&session.path))
}

#[tauri::command]
async fn pick_and_open_database(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<DbInfo>, String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("SQLite Database", &["db", "sqlite", "sqlite3"])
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
    open_and_swap(&state, &path).map(Some)
}

#[tauri::command]
fn get_overview(state: State<'_, AppState>) -> Result<OverviewData, String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    let (total_count, untagged_count) =
        db::count_bookmarks(&session.conn).map_err(|e| e.to_string())?;
    let folders = db::list_folders(&session.conn).map_err(|e| e.to_string())?;
    let tags = db::list_tags(&session.conn).map_err(|e| e.to_string())?;
    Ok(OverviewData {
        total_count,
        untagged_count,
        folders,
        tags,
    })
}

#[tauri::command]
fn query_bookmarks(
    state: State<'_, AppState>,
    filter: BookmarkFilter,
) -> Result<Vec<BookmarkRow>, String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::query_bookmarks(&session.conn, &filter).map_err(|e| e.to_string())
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
    let stats =
        firefox::import_firefox_json_file(&mut session.conn, &path).map_err(|e| e.to_string())?;
    Ok(Some(stats))
}

#[tauri::command]
fn import_firefox_json_content(
    state: State<'_, AppState>,
    json: String,
) -> Result<ImportStats, String> {
    let mut session = state.session.lock().map_err(|_| "database lock poisoned")?;
    firefox::import_firefox_json_str(&mut session.conn, &json).map_err(|e| e.to_string())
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
fn add_tag(state: State<'_, AppState>, bookmark_id: i64, tag: String) -> Result<(), String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::add_tag_to_bookmark(&session.conn, bookmark_id, &tag).map_err(|e| e.to_string())
}

#[tauri::command]
fn remove_tag(state: State<'_, AppState>, bookmark_id: i64, tag: String) -> Result<(), String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::remove_tag_from_bookmark(&session.conn, bookmark_id, &tag).map_err(|e| e.to_string())
}

#[tauri::command]
fn update_bookmark(
    state: State<'_, AppState>,
    bookmark_id: i64,
    input: UpdateBookmarkInput,
) -> Result<usize, String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::update_bookmark(&session.conn, bookmark_id, &input).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_bookmark(
    state: State<'_, AppState>,
    input: CreateBookmarkInput,
) -> Result<i64, String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::create_bookmark(&session.conn, &input).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_bookmark(state: State<'_, AppState>, bookmark_id: i64) -> Result<(), String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::delete_bookmark(&session.conn, bookmark_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_folder(
    state: State<'_, AppState>,
    parent_id: Option<i64>,
    name: String,
) -> Result<i64, String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::create_folder(&session.conn, parent_id, &name).map_err(|e| e.to_string())
}

#[tauri::command]
fn rename_folder(state: State<'_, AppState>, folder_id: i64, name: String) -> Result<(), String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::rename_folder(&session.conn, folder_id, &name).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_folder(
    state: State<'_, AppState>,
    folder_id: i64,
    delete_bookmarks: bool,
) -> Result<usize, String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::delete_folder(&session.conn, folder_id, delete_bookmarks).map_err(|e| e.to_string())
}

#[tauri::command]
fn move_folder(
    state: State<'_, AppState>,
    folder_id: i64,
    new_parent_id: Option<i64>,
) -> Result<(), String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::move_folder(&session.conn, folder_id, new_parent_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn move_bookmark_to_folder(
    state: State<'_, AppState>,
    bookmark_id: i64,
    folder_id: Option<i64>,
) -> Result<(), String> {
    let session = state.session.lock().map_err(|_| "database lock poisoned")?;
    db::move_bookmark_to_folder(&session.conn, bookmark_id, folder_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

pub fn launch_gui(db_path: String) {
    let conn = Connection::open(&db_path).expect("failed to open SQLite database");
    db::init_db(&conn).expect("failed to initialize database schema");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            session: Mutex::new(DbSession {
                path: db_path,
                conn,
            }),
        })
        .invoke_handler(tauri::generate_handler![
            get_db_info,
            pick_and_open_database,
            pick_and_create_database,
            get_overview,
            query_bookmarks,
            pick_and_import_firefox_json,
            import_firefox_json_content,
            pick_icon_file,
            fetch_icon_for_url,
            fetch_cover_for_url,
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
            open_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Bookmarks application");
}
