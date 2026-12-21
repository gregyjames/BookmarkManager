use std::fs;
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

struct AppState {
    conn: Mutex<Connection>,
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
fn get_overview(state: State<'_, AppState>) -> Result<OverviewData, String> {
    let conn = state.conn.lock().map_err(|_| "database lock poisoned")?;
    let (total_count, untagged_count) = db::count_bookmarks(&conn).map_err(|e| e.to_string())?;
    let folders = db::list_folders(&conn).map_err(|e| e.to_string())?;
    let tags = db::list_tags(&conn).map_err(|e| e.to_string())?;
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
    let conn = state.conn.lock().map_err(|_| "database lock poisoned")?;
    db::query_bookmarks(&conn, &filter).map_err(|e| e.to_string())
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

    let mut conn = state.conn.lock().map_err(|_| "database lock poisoned")?;
    let stats = firefox::import_firefox_json_file(&mut conn, &path).map_err(|e| e.to_string())?;
    Ok(Some(stats))
}

#[tauri::command]
fn import_firefox_json_content(
    state: State<'_, AppState>,
    json: String,
) -> Result<ImportStats, String> {
    let mut conn = state.conn.lock().map_err(|_| "database lock poisoned")?;
    firefox::import_firefox_json_str(&mut conn, &json).map_err(|e| e.to_string())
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
    Ok(Some(format!("data:{mime};base64,{}", base64_encode(&bytes))))
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[tauri::command]
fn add_tag(state: State<'_, AppState>, bookmark_id: i64, tag: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|_| "database lock poisoned")?;
    db::add_tag_to_bookmark(&conn, bookmark_id, &tag).map_err(|e| e.to_string())
}

#[tauri::command]
fn remove_tag(state: State<'_, AppState>, bookmark_id: i64, tag: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|_| "database lock poisoned")?;
    db::remove_tag_from_bookmark(&conn, bookmark_id, &tag).map_err(|e| e.to_string())
}

#[tauri::command]
fn update_bookmark(
    state: State<'_, AppState>,
    bookmark_id: i64,
    input: UpdateBookmarkInput,
) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|_| "database lock poisoned")?;
    db::update_bookmark(&conn, bookmark_id, &input).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_bookmark(
    state: State<'_, AppState>,
    input: CreateBookmarkInput,
) -> Result<i64, String> {
    let conn = state.conn.lock().map_err(|_| "database lock poisoned")?;
    db::create_bookmark(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_bookmark(state: State<'_, AppState>, bookmark_id: i64) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|_| "database lock poisoned")?;
    db::delete_bookmark(&conn, bookmark_id).map_err(|e| e.to_string())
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
            conn: Mutex::new(conn),
        })
        .invoke_handler(tauri::generate_handler![
            get_overview,
            query_bookmarks,
            pick_and_import_firefox_json,
            import_firefox_json_content,
            pick_icon_file,
            add_tag,
            remove_tag,
            update_bookmark,
            create_bookmark,
            delete_bookmark,
            open_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Bookmarks application");
}
