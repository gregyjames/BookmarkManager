use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use url::Url;

use crate::db::{
    self, BookmarkFilter, CollectionFilter, CreateBookmarkInput, UpdateBookmarkInput,
};
use crate::favicon;
use crate::gui::DbSession;

pub const BRIDGE_PORT: u16 = 47821;
const MAX_BODY_BYTES: usize = 1024 * 1024;
const TOKEN_HEADER: &str = "x-bookmarks-token";
const MAX_BATCH_METADATA_FETCH: usize = 30;

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0F) as usize] as char);
    }
    s
}

fn generate_token() -> String {
    let mut buf = [0u8; 16];
    if getrandom::fill(&mut buf).is_err() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        return format!("{nanos:032x}");
    }
    hex_encode(&buf)
}

fn token_path_from_env(
    appdata: Option<std::ffi::OsString>,
    userprofile: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
    is_windows: bool,
) -> Option<PathBuf> {
    if is_windows {
        if let Some(dir) = appdata.filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(dir).join("bookmarks").join("bridge.token"));
        }
        if let Some(dir) = userprofile.filter(|v| !v.is_empty()) {
            return Some(
                PathBuf::from(dir)
                    .join(".config")
                    .join("bookmarks")
                    .join("bridge.token"),
            );
        }
        if let Some(dir) = home.filter(|v| !v.is_empty()) {
            return Some(
                PathBuf::from(dir)
                    .join(".config")
                    .join("bookmarks")
                    .join("bridge.token"),
            );
        }
        return None;
    }

    home.filter(|v| !v.is_empty()).map(|dir| {
        PathBuf::from(dir)
            .join(".config")
            .join("bookmarks")
            .join("bridge.token")
    })
}

fn token_path() -> Option<PathBuf> {
    token_path_from_env(
        std::env::var_os("APPDATA"),
        std::env::var_os("USERPROFILE"),
        std::env::var_os("HOME"),
        cfg!(windows),
    )
}

pub fn load_or_create_token() -> String {
    if let Some(path) = token_path() {
        if let Ok(existing) = fs::read_to_string(&path) {
            let trimmed = existing.trim();
            if trimmed.len() >= 16 {
                return trimmed.to_string();
            }
        }
        let token = generate_token();
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::write(&path, format!("{token}\n")).is_ok() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
            }
        }
        token
    } else {
        generate_token()
    }
}

#[derive(Debug)]
struct HttpRequest {
    method: String,
    path: String,
    query: HashMap<String, String>,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

fn parse_path_and_query(raw_path: &str) -> (String, HashMap<String, String>) {
    if let Ok(parsed) = Url::parse(&format!("http://localhost{raw_path}")) {
        let path = parsed.path().to_string();
        let query = parsed.query_pairs().into_owned().collect();
        return (path, query);
    }
    let path = raw_path.split('?').next().unwrap_or(raw_path).to_string();
    (path, HashMap::new())
}

fn parse_bookmark_id_path(path: &str) -> Option<i64> {
    let rest = path.strip_prefix("/bookmarks/")?;
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    rest.parse::<i64>().ok()
}

fn parse_http_request(stream: &mut TcpStream) -> Option<HttpRequest> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 2048];
    let header_end;

    loop {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if buf.len() > 16 * 1024 {
            return None;
        }
    }

    let head = std::str::from_utf8(&buf[..header_end - 4]).ok()?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let raw_path = parts.next()?;
    let (path, query) = parse_path_and_query(raw_path);

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_len: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    if content_len > MAX_BODY_BYTES {
        return None;
    }

    let mut body = buf[header_end..].to_vec();
    while body.len() < content_len {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(content_len);

    Some(HttpRequest {
        method,
        path,
        query,
        headers,
        body,
    })
}

fn allowed_origin(origin: Option<&str>) -> Option<&str> {
    let origin = origin?;
    if origin.starts_with("moz-extension://") || origin.starts_with("chrome-extension://") {
        Some(origin)
    } else {
        None
    }
}

fn write_response(
    stream: &mut TcpStream,
    status: &str,
    body: &str,
    origin: Option<&str>,
) {
    let cors = match allowed_origin(origin) {
        Some(o) => format!(
            "Access-Control-Allow-Origin: {o}\r\n\
             Access-Control-Allow-Headers: Content-Type, X-Bookmarks-Token\r\n\
             Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS\r\n\
             Vary: Origin\r\n"
        ),
        None => String::new(),
    };
    let resp = format!(
        "HTTP/1.1 {status}\r\n\
         Content-Type: application/json\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\
         {cors}\r\n\
         {body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorBody {
    error: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeUpdateInput {
    title: String,
    url: String,
    folder_id: Option<i64>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    icon_uri: Option<String>,
    thumbnail_uri: Option<String>,
    tags: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateFolderRequest {
    name: String,
    parent_id: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchBookmarkItem {
    title: String,
    url: String,
    icon_uri: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchBookmarkRequest {
    folder_name: Option<String>,
    parent_id: Option<i64>,
    folder_id: Option<i64>,
    tags: Option<Vec<String>>,
    items: Vec<BatchBookmarkItem>,
}

fn json_err(msg: impl Into<String>) -> String {
    serde_json::to_string(&ErrorBody { error: msg.into() })
        .unwrap_or_else(|_| "{\"error\":\"internal error\"}".to_string())
}

fn handle_client(
    mut stream: TcpStream,
    app: &AppHandle,
    session: &Arc<Mutex<DbSession>>,
    expected_token: &str,
) {
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
    let Some(req) = parse_http_request(&mut stream) else {
        return;
    };
    let origin = req.headers.get("origin").map(String::as_str);

    if req.method == "OPTIONS" {
        write_response(&mut stream, "204 No Content", "", origin);
        return;
    }

    let provided_token = req
        .headers
        .get(TOKEN_HEADER)
        .map(String::as_str)
        .unwrap_or("");
    if provided_token != expected_token {
        write_response(
            &mut stream,
            "401 Unauthorized",
            &json_err("Invalid or missing X-Bookmarks-Token header."),
            origin,
        );
        return;
    }

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/status") => {
            let Ok(guard) = session.lock() else {
                write_response(
                    &mut stream,
                    "500 Internal Server Error",
                    &json_err("database lock poisoned"),
                    origin,
                );
                return;
            };
            let body = serde_json::to_string(&guard.info()).unwrap_or_default();
            write_response(&mut stream, "200 OK", &body, origin);
        }
        ("GET", "/meta") => {
            let Ok(mut guard) = session.lock() else {
                write_response(
                    &mut stream,
                    "500 Internal Server Error",
                    &json_err("database lock poisoned"),
                    origin,
                );
                return;
            };
            let Ok(conn) = guard.conn_mut() else {
                write_response(
                    &mut stream,
                    "423 Locked",
                    &json_err("Database is locked. Unlock it in the Bookmarks app."),
                    origin,
                );
                return;
            };
            let folders = db::list_folders(conn).unwrap_or_default();
            let tags = db::list_tags(conn).unwrap_or_default();
            let body = serde_json::json!({ "folders": folders, "tags": tags }).to_string();
            write_response(&mut stream, "200 OK", &body, origin);
        }
        ("GET", "/bookmarks/lookup") => {
            let Some(url) = req.query.get("url").map(String::as_str) else {
                write_response(
                    &mut stream,
                    "400 Bad Request",
                    &json_err("Missing url query parameter."),
                    origin,
                );
                return;
            };
            let Ok(mut guard) = session.lock() else {
                write_response(
                    &mut stream,
                    "500 Internal Server Error",
                    &json_err("database lock poisoned"),
                    origin,
                );
                return;
            };
            let conn = match guard.conn_mut() {
                Ok(c) => c,
                Err(msg) => {
                    write_response(&mut stream, "423 Locked", &json_err(msg), origin);
                    return;
                }
            };
            match db::find_bookmark_by_url(conn, url) {
                Ok(bookmark) => {
                    let body = serde_json::json!({ "bookmark": bookmark }).to_string();
                    write_response(&mut stream, "200 OK", &body, origin);
                }
                Err(err) => {
                    write_response(
                        &mut stream,
                        "500 Internal Server Error",
                        &json_err(err.to_string()),
                        origin,
                    );
                }
            }
        }
        ("GET", "/bookmarks") => {
            let q = req.query.get("q").cloned().unwrap_or_default();
            let limit: usize = req
                .query
                .get("limit")
                .and_then(|v| v.parse().ok())
                .unwrap_or(10)
                .clamp(1, 50);
            let Ok(mut guard) = session.lock() else {
                write_response(
                    &mut stream,
                    "500 Internal Server Error",
                    &json_err("database lock poisoned"),
                    origin,
                );
                return;
            };
            let conn = match guard.conn_mut() {
                Ok(c) => c,
                Err(msg) => {
                    write_response(&mut stream, "423 Locked", &json_err(msg), origin);
                    return;
                }
            };
            let filter = BookmarkFilter {
                collection: CollectionFilter::All,
                query: q,
                tags: Vec::new(),
                domain: None,
            };
            match db::query_bookmarks(conn, &filter) {
                Ok(mut bookmarks) => {
                    bookmarks.truncate(limit);
                    let body = serde_json::json!({ "bookmarks": bookmarks }).to_string();
                    write_response(&mut stream, "200 OK", &body, origin);
                }
                Err(err) => {
                    write_response(
                        &mut stream,
                        "500 Internal Server Error",
                        &json_err(err.to_string()),
                        origin,
                    );
                }
            }
        }
        ("POST", "/folders") => {
            let input: CreateFolderRequest = match serde_json::from_slice(&req.body) {
                Ok(i) => i,
                Err(e) => {
                    write_response(
                        &mut stream,
                        "400 Bad Request",
                        &json_err(format!("Invalid JSON: {e}")),
                        origin,
                    );
                    return;
                }
            };
            let Ok(mut guard) = session.lock() else {
                write_response(
                    &mut stream,
                    "500 Internal Server Error",
                    &json_err("database lock poisoned"),
                    origin,
                );
                return;
            };
            let conn = match guard.conn_mut() {
                Ok(c) => c,
                Err(msg) => {
                    write_response(&mut stream, "423 Locked", &json_err(msg), origin);
                    return;
                }
            };
            match db::create_folder(conn, input.parent_id, &input.name) {
                Ok(id) => {
                    guard.schedule_flush_if_encrypted();
                    let _ = app.emit("bookmarks-changed", ());
                    let body =
                        serde_json::json!({ "id": id, "name": input.name.trim() }).to_string();
                    write_response(&mut stream, "201 Created", &body, origin);
                }
                Err(err) => {
                    let msg = err.to_string();
                    let status = if msg.contains("already exists") {
                        "409 Conflict"
                    } else {
                        "400 Bad Request"
                    };
                    write_response(&mut stream, status, &json_err(msg), origin);
                }
            }
        }
        ("POST", "/bookmarks/batch") => {
            let batch: BatchBookmarkRequest = match serde_json::from_slice(&req.body) {
                Ok(b) => b,
                Err(e) => {
                    write_response(
                        &mut stream,
                        "400 Bad Request",
                        &json_err(format!("Invalid JSON: {e}")),
                        origin,
                    );
                    return;
                }
            };

            let shared_tags = batch.tags.unwrap_or_default();
            let mut saved_items: Vec<(i64, String, Option<String>, bool)> = Vec::new();
            let mut skipped_existing = 0usize;
            let mut skipped_invalid = 0usize;
            let mut resolved_folder_id = batch.folder_id;
            let mut resolved_folder_name: Option<String> = None;
            let expected_epoch: u64;

            {
                let Ok(mut guard) = session.lock() else {
                    write_response(
                        &mut stream,
                        "500 Internal Server Error",
                        &json_err("database lock poisoned"),
                        origin,
                    );
                    return;
                };
                expected_epoch = guard.epoch();
                let conn = match guard.conn_mut() {
                    Ok(c) => c,
                    Err(msg) => {
                        write_response(&mut stream, "423 Locked", &json_err(msg), origin);
                        return;
                    }
                };

                if let Some(name) = batch.folder_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    match db::create_unique_folder(conn, batch.parent_id, name) {
                        Ok((fid, final_name)) => {
                            resolved_folder_id = Some(fid);
                            resolved_folder_name = Some(final_name);
                        }
                        Err(err) => {
                            write_response(
                                &mut stream,
                                "400 Bad Request",
                                &json_err(err.to_string()),
                                origin,
                            );
                            return;
                        }
                    }
                }

                for item in batch.items {
                    let trimmed_url = item.url.trim();
                    if !trimmed_url.starts_with("http://") && !trimmed_url.starts_with("https://") {
                        skipped_invalid += 1;
                        continue;
                    }
                    let create_input = CreateBookmarkInput {
                        title: item.title.clone(),
                        url: trimmed_url.to_string(),
                        folder_id: resolved_folder_id,
                        description: None,
                        notes: None,
                        icon_uri: item.icon_uri.clone(),
                        thumbnail_uri: None,
                        tags: shared_tags.clone(),
                    };
                    match db::create_bookmark(conn, &create_input) {
                        Ok(id) => {
                            let (stored_url, stored_title, has_icon): (
                                String,
                                String,
                                Option<i64>,
                            ) = conn
                                .query_row(
                                    "SELECT url, title, icon_id FROM bookmarks WHERE id = ?1",
                                    [id],
                                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                                )
                                .unwrap_or_else(|_| {
                                    (trimmed_url.to_string(), item.title.clone(), None)
                                });
                            let generated_title =
                                item.title.trim().is_empty().then_some(stored_title);
                            saved_items.push((
                                id,
                                stored_url,
                                generated_title,
                                has_icon.is_none(),
                            ));
                        }
                        Err(err) => {
                            let msg = err.to_string();
                            if msg.contains("already exists") {
                                skipped_existing += 1;
                            } else {
                                skipped_invalid += 1;
                            }
                        }
                    }
                }

                guard.schedule_flush_if_encrypted();
            }

            let saved_count = saved_items.len();
            let _ = app.emit("bookmarks-changed", ());
            let body = serde_json::json!({
                "folderId": resolved_folder_id,
                "folderName": resolved_folder_name,
                "saved": saved_count,
                "skippedExisting": skipped_existing,
                "skippedInvalid": skipped_invalid,
            })
            .to_string();
            write_response(&mut stream, "201 Created", &body, origin);

            if !saved_items.is_empty() {
                let app_bg = app.clone();
                let session_bg = Arc::clone(session);
                tauri::async_runtime::spawn(async move {
                    let mut updated_any = false;
                    for (id, saved_url, generated_title, needs_icon) in
                        saved_items.into_iter().take(MAX_BATCH_METADATA_FETCH)
                    {
                        let Ok(meta) = favicon::fetch_page_metadata(&saved_url, needs_icon, true).await else {
                            continue;
                        };
                        let fill_title = generated_title.is_some() && meta.title.is_some();
                        if meta.icon_uri.is_none()
                            && meta.cover_uri.is_none()
                            && meta.description.is_none()
                            && !fill_title
                        {
                            continue;
                        }
                        if let Ok(mut guard) = session_bg.lock() {
                            if guard.epoch() != expected_epoch {
                                break;
                            }
                            if let Ok(conn) = guard.conn_mut()
                                && let Ok(true) = db::enrich_bookmark_metadata(
                                    conn,
                                    id,
                                    &saved_url,
                                    generated_title.as_deref(),
                                    generated_title.as_ref().and(meta.title.as_deref()),
                                    meta.description.as_deref(),
                                    meta.icon_uri.as_deref(),
                                    meta.cover_uri.as_deref(),
                                )
                            {
                                guard.schedule_flush_if_encrypted();
                                updated_any = true;
                            }
                        }
                    }
                    if updated_any {
                        let _ = app_bg.emit("bookmarks-changed", ());
                    }
                });
            }
        }
        ("POST", "/bookmarks") => {
            let input: CreateBookmarkInput = match serde_json::from_slice(&req.body) {
                Ok(i) => i,
                Err(e) => {
                    write_response(
                        &mut stream,
                        "400 Bad Request",
                        &json_err(format!("Invalid JSON: {e}")),
                        origin,
                    );
                    return;
                }
            };

            let saved_url = input.url.clone();
            let saved_title = input.title.clone();
            let needs_cover = input.thumbnail_uri.is_none();
            let needs_description = input
                .description
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .is_empty();

            let (new_id, stored_url, generated_title, needs_icon, expected_epoch) = {
                let Ok(mut guard) = session.lock() else {
                    write_response(
                        &mut stream,
                        "500 Internal Server Error",
                        &json_err("database lock poisoned"),
                        origin,
                    );
                    return;
                };
                let epoch = guard.epoch();
                let conn = match guard.conn_mut() {
                    Ok(c) => c,
                    Err(msg) => {
                        write_response(&mut stream, "423 Locked", &json_err(msg), origin);
                        return;
                    }
                };
                match db::create_bookmark(conn, &input) {
                    Ok(id) => {
                        let (stored_url, stored_title, has_icon): (String, String, Option<i64>) =
                            conn.query_row(
                                "SELECT url, title, icon_id FROM bookmarks WHERE id = ?1",
                                [id],
                                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                            )
                            .unwrap_or_else(|_| (saved_url.clone(), saved_title.clone(), None));
                        let generated_title =
                            saved_title.trim().is_empty().then_some(stored_title);
                        guard.schedule_flush_if_encrypted();
                        (id, stored_url, generated_title, has_icon.is_none(), epoch)
                    }
                    Err(err) => {
                        let msg = err.to_string();
                        let status = if msg.contains("already exists") {
                            "409 Conflict"
                        } else {
                            "400 Bad Request"
                        };
                        write_response(&mut stream, status, &json_err(msg), origin);
                        return;
                    }
                }
            };

            let _ = app.emit("bookmarks-changed", ());
            write_response(
                &mut stream,
                "201 Created",
                &format!("{{\"id\":{new_id}}}"),
                origin,
            );

            if needs_cover || needs_icon || needs_description || generated_title.is_some() {
                let app_bg = app.clone();
                let session_bg = Arc::clone(session);
                tauri::async_runtime::spawn(async move {
                    let Ok(meta) = favicon::fetch_page_metadata(&stored_url, needs_icon, needs_cover).await else {
                        return;
                    };
                    let fill_title = generated_title.is_some() && meta.title.is_some();
                    if meta.icon_uri.is_none()
                        && meta.cover_uri.is_none()
                        && meta.description.is_none()
                        && !fill_title
                    {
                        return;
                    }
                    let mut updated = false;
                    if let Ok(mut guard) = session_bg.lock() {
                        if guard.epoch() != expected_epoch {
                            return;
                        }
                        if let Ok(conn) = guard.conn_mut()
                            && let Ok(true) = db::enrich_bookmark_metadata(
                                conn,
                                new_id,
                                &stored_url,
                                generated_title.as_deref(),
                                generated_title.as_ref().and(meta.title.as_deref()),
                                meta.description.as_deref(),
                                meta.icon_uri.as_deref(),
                                meta.cover_uri.as_deref(),
                            )
                        {
                            guard.schedule_flush_if_encrypted();
                            updated = true;
                        }
                    }
                    if updated {
                        let _ = app_bg.emit("bookmarks-changed", ());
                    }
                });
            }
        }
        (method, path) if method == "PUT" && parse_bookmark_id_path(path).is_some() => {
            let id = parse_bookmark_id_path(path).unwrap();
            let input: BridgeUpdateInput = match serde_json::from_slice(&req.body) {
                Ok(i) => i,
                Err(e) => {
                    write_response(
                        &mut stream,
                        "400 Bad Request",
                        &json_err(format!("Invalid JSON: {e}")),
                        origin,
                    );
                    return;
                }
            };
            let Ok(mut guard) = session.lock() else {
                write_response(
                    &mut stream,
                    "500 Internal Server Error",
                    &json_err("database lock poisoned"),
                    origin,
                );
                return;
            };
            let conn = match guard.conn_mut() {
                Ok(c) => c,
                Err(msg) => {
                    write_response(&mut stream, "423 Locked", &json_err(msg), origin);
                    return;
                }
            };
            let _existing = match db::find_bookmark_by_id(conn, id) {
                Ok(Some(bm)) => bm,
                Ok(None) => {
                    write_response(
                        &mut stream,
                        "404 Not Found",
                        &json_err("Bookmark not found."),
                        origin,
                    );
                    return;
                }
                Err(err) => {
                    write_response(
                        &mut stream,
                        "500 Internal Server Error",
                        &json_err(err.to_string()),
                        origin,
                    );
                    return;
                }
            };
            let update_input = UpdateBookmarkInput {
                title: input.title,
                url: input.url,
                folder_id: input.folder_id,
                description: input.description,
                notes: input.notes,
                icon_uri: input.icon_uri.map(Some),
                thumbnail_uri: input.thumbnail_uri.map(Some),
            };
            if let Err(err) = db::update_bookmark(conn, id, &update_input) {
                let msg = err.to_string();
                let status = if msg.contains("already exists") {
                    "409 Conflict"
                } else {
                    "400 Bad Request"
                };
                write_response(&mut stream, status, &json_err(msg), origin);
                return;
            }
            if let Some(tags) = input.tags
                && let Err(err) = db::set_bookmark_tags(conn, id, &tags)
            {
                write_response(
                    &mut stream,
                    "500 Internal Server Error",
                    &json_err(err.to_string()),
                    origin,
                );
                return;
            }
            guard.schedule_flush_if_encrypted();
            let _ = app.emit("bookmarks-changed", ());
            write_response(
                &mut stream,
                "200 OK",
                &format!("{{\"id\":{id}}}"),
                origin,
            );
        }
        (method, path) if method == "DELETE" && parse_bookmark_id_path(path).is_some() => {
            let id = parse_bookmark_id_path(path).unwrap();
            let Ok(mut guard) = session.lock() else {
                write_response(
                    &mut stream,
                    "500 Internal Server Error",
                    &json_err("database lock poisoned"),
                    origin,
                );
                return;
            };
            let conn = match guard.conn_mut() {
                Ok(c) => c,
                Err(msg) => {
                    write_response(&mut stream, "423 Locked", &json_err(msg), origin);
                    return;
                }
            };
            if let Err(err) = db::delete_bookmark(conn, id) {
                write_response(
                    &mut stream,
                    "500 Internal Server Error",
                    &json_err(err.to_string()),
                    origin,
                );
                return;
            }
            guard.schedule_flush_if_encrypted();
            let _ = app.emit("bookmarks-changed", ());
            write_response(&mut stream, "200 OK", "{\"deleted\":true}", origin);
        }
        _ => {
            write_response(
                &mut stream,
                "404 Not Found",
                &json_err("Not found."),
                origin,
            );
        }
    }
}

pub fn spawn_bridge(app: AppHandle, session: Arc<Mutex<DbSession>>, token: String) {
    thread::spawn(move || {
        let addr = format!("127.0.0.1:{BRIDGE_PORT}");
        let listener = match TcpListener::bind(&addr) {
            Ok(l) => l,
            Err(err) => {
                eprintln!("Bookmarks bridge disabled ({addr}): {err}");
                return;
            }
        };
        for stream in listener.incoming().flatten() {
            let app_c = app.clone();
            let session_c = Arc::clone(&session);
            let token_c = token.clone();
            thread::spawn(move || {
                handle_client(stream, &app_c, &session_c, &token_c);
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_encode_and_token_format() {
        assert_eq!(hex_encode(&[0x00, 0xab, 0xef, 0x12]), "00abef12");
        let tok = generate_token();
        assert_eq!(tok.len(), 32);
        assert!(tok.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn allowed_origin_only_permits_browser_extensions() {
        assert_eq!(
            allowed_origin(Some("moz-extension://abc-123")),
            Some("moz-extension://abc-123")
        );
        assert_eq!(allowed_origin(Some("https://evil.example.com")), None);
        assert_eq!(allowed_origin(None), None);
    }

    #[test]
    fn parse_path_and_query_decodes_url_and_limit() {
        let (path, query) =
            parse_path_and_query("/bookmarks/lookup?url=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&limit=5");
        assert_eq!(path, "/bookmarks/lookup");
        assert_eq!(
            query.get("url").map(String::as_str),
            Some("https://example.com/a?b=1")
        );
        assert_eq!(query.get("limit").map(String::as_str), Some("5"));
    }

    #[test]
    fn parse_bookmark_id_path_matches_numeric_ids_only() {
        assert_eq!(parse_bookmark_id_path("/bookmarks/42"), Some(42));
        assert_eq!(parse_bookmark_id_path("/bookmarks/lookup"), None);
        assert_eq!(parse_bookmark_id_path("/bookmarks/batch"), None);
        assert_eq!(parse_bookmark_id_path("/bookmarks/abc"), None);
        assert_eq!(parse_bookmark_id_path("/bookmarks/"), None);
    }

    #[test]
    fn token_path_from_env_handles_unix_and_windows() {
        use std::ffi::OsString;

        assert_eq!(
            token_path_from_env(None, None, Some(OsString::from("/Users/alice")), false),
            Some(PathBuf::from("/Users/alice/.config/bookmarks/bridge.token"))
        );
        assert_eq!(token_path_from_env(None, None, None, false), None);

        assert_eq!(
            token_path_from_env(
                Some(OsString::from("/AppData/Roaming")),
                Some(OsString::from("/Users/bob")),
                None,
                true,
            ),
            Some(PathBuf::from("/AppData/Roaming/bookmarks/bridge.token"))
        );
        assert_eq!(
            token_path_from_env(None, Some(OsString::from("/Users/bob")), None, true),
            Some(PathBuf::from("/Users/bob/.config/bookmarks/bridge.token"))
        );
    }
}
