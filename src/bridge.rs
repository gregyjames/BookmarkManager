use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::db::{self, CreateBookmarkInput, UpdateBookmarkInput};
use crate::favicon;
use crate::gui::DbSession;

pub const BRIDGE_PORT: u16 = 47821;
const MAX_BODY_BYTES: usize = 256 * 1024;
const TOKEN_HEADER: &str = "x-bookmarks-token";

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
    if getrandom::getrandom(&mut buf).is_err() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        return format!("{nanos:032x}");
    }
    hex_encode(&buf)
}

fn token_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(PathBuf::from(home).join(".config/bookmarks/bridge.token"))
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
    headers: HashMap<String, String>,
    body: Vec<u8>,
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
    let path = raw_path.split('?').next().unwrap_or(raw_path).to_string();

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
             Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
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
            let saved_folder = input.folder_id;
            let saved_icon = input.icon_uri.clone();
            let saved_cover = input.thumbnail_uri.clone();
            let needs_cover = saved_cover.is_none();

            let (new_id, needs_icon) = {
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
                match db::create_bookmark(conn, &input) {
                    Ok(id) => {
                        let has_icon: Option<i64> = conn
                            .query_row("SELECT icon_id FROM bookmarks WHERE id = ?1", [id], |r| {
                                r.get(0)
                            })
                            .ok()
                            .flatten();
                        let _ = guard.flush_if_encrypted();
                        (id, has_icon.is_none())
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

            if needs_cover || needs_icon {
                let app_bg = app.clone();
                let session_bg = Arc::clone(session);
                tauri::async_runtime::spawn(async move {
                    let fetched_icon = if needs_icon {
                        favicon::fetch_favicon_data_uri(&saved_url).await.ok()
                    } else {
                        None
                    };
                    let fetched_cover = if needs_cover {
                        favicon::fetch_cover_uri(&saved_url).await.ok()
                    } else {
                        None
                    };
                    if fetched_icon.is_none() && fetched_cover.is_none() {
                        return;
                    }
                    if let Ok(mut guard) = session_bg.lock()
                        && let Ok(conn) = guard.conn_mut()
                    {
                        let _ = db::update_bookmark(
                            conn,
                            new_id,
                            &UpdateBookmarkInput {
                                title: saved_title,
                                url: saved_url,
                                folder_id: saved_folder,
                                icon_uri: fetched_icon.or(saved_icon),
                                thumbnail_uri: fetched_cover.or(saved_cover),
                            },
                        );
                        let _ = guard.flush_if_encrypted();
                    }
                    let _ = app_bg.emit("bookmarks-changed", ());
                });
            }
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
}
