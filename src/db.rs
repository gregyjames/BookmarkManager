use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use url::Url;

use crate::error::AppError;

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum CollectionFilter {
    #[default]
    All,
    Untagged,
    Recent,
    Folder(i64),
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkFilter {
    pub collection: CollectionFilter,
    pub query: String,
    pub tags: Vec<String>,
    pub domain: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderRow {
    pub id: i64,
    pub parent_id: Option<i64>,
    pub name: String,
    pub position: i64,
    pub bookmark_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagCount {
    pub id: i64,
    pub name: String,
    pub bookmark_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkRow {
    pub id: i64,
    pub folder_id: Option<i64>,
    pub folder_path: String,
    pub title: String,
    pub url: String,
    pub domain: String,
    pub icon_uri: Option<String>,
    pub date_added: Option<i64>,
    pub last_modified: Option<i64>,
    pub tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBookmarkInput {
    pub title: String,
    pub url: String,
    pub folder_id: Option<i64>,
    pub icon_uri: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBookmarkInput {
    pub title: String,
    pub url: String,
    pub folder_id: Option<i64>,
    pub icon_uri: Option<String>,
    pub tags: Vec<String>,
}

pub struct FolderInput<'a> {
    pub parent_id: Option<i64>,
    pub name: &'a str,
    pub source_guid: Option<&'a str>,
    pub position: i64,
    pub date_added: Option<i64>,
    pub last_modified: Option<i64>,
}

pub struct BookmarkInput<'a> {
    pub folder_id: Option<i64>,
    pub title: &'a str,
    pub url: &'a str,
    pub icon_uri: Option<&'a str>,
    pub source_guid: Option<&'a str>,
    pub position: i64,
    pub date_added: Option<i64>,
    pub last_modified: Option<i64>,
}

pub fn init_db(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS icons (
            id  INTEGER PRIMARY KEY,
            uri TEXT NOT NULL UNIQUE
        );

        CREATE TABLE IF NOT EXISTS folders (
            id            INTEGER PRIMARY KEY,
            parent_id     INTEGER REFERENCES folders(id) ON DELETE CASCADE,
            name          TEXT NOT NULL,
            source_guid   TEXT UNIQUE,
            position      INTEGER NOT NULL DEFAULT 0,
            date_added    INTEGER,
            last_modified INTEGER
        );

        CREATE TABLE IF NOT EXISTS bookmarks (
            id            INTEGER PRIMARY KEY,
            folder_id     INTEGER REFERENCES folders(id) ON DELETE SET NULL,
            title         TEXT NOT NULL DEFAULT '',
            url           TEXT NOT NULL,
            icon_id       INTEGER REFERENCES icons(id) ON DELETE SET NULL,
            source_guid   TEXT UNIQUE,
            position      INTEGER NOT NULL DEFAULT 0,
            date_added    INTEGER,
            last_modified INTEGER
        );

        CREATE TABLE IF NOT EXISTS tags (
            id   INTEGER PRIMARY KEY,
            name TEXT NOT NULL UNIQUE COLLATE NOCASE
        );

        CREATE TABLE IF NOT EXISTS bookmark_tags (
            bookmark_id INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
            tag_id      INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (bookmark_id, tag_id)
        );

        CREATE INDEX IF NOT EXISTS idx_folders_parent_id ON folders(parent_id);
        CREATE INDEX IF NOT EXISTS idx_bookmarks_folder_id ON bookmarks(folder_id);
        CREATE INDEX IF NOT EXISTS idx_bookmarks_url ON bookmarks(url);",
    )?;
    Ok(())
}

pub fn normalize_icon_uri(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with("fake-favicon-uri:") {
        return None;
    }
    if trimmed.starts_with("data:") {
        return Some(trimmed.to_string());
    }
    match Url::parse(trimmed) {
        Ok(mut parsed) => {
            if matches!(parsed.scheme(), "http" | "https") {
                parsed.set_query(None);
            }
            Some(parsed.into())
        }
        Err(_) => None,
    }
}

pub fn get_or_insert_icon(conn: &Connection, raw: &str) -> Result<Option<i64>, AppError> {
    let Some(uri) = normalize_icon_uri(raw) else {
        return Ok(None);
    };
    conn.execute("INSERT OR IGNORE INTO icons (uri) VALUES (?1)", [&uri])?;
    let id = conn.query_row("SELECT id FROM icons WHERE uri = ?1", [&uri], |row| {
        row.get(0)
    })?;
    Ok(Some(id))
}

pub fn upsert_folder(conn: &Connection, input: &FolderInput<'_>) -> Result<(i64, bool), AppError> {
    let existing_id = if let Some(guid) = input.source_guid {
        conn.query_row(
            "SELECT id FROM folders WHERE source_guid = ?1",
            [guid],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
    } else {
        None
    };

    let existing_id = match existing_id {
        Some(id) => Some(id),
        None => conn
            .query_row(
                "SELECT id FROM folders WHERE parent_id IS ?1 AND name = ?2",
                params![input.parent_id, input.name],
                |row| row.get::<_, i64>(0),
            )
            .optional()?,
    };

    if let Some(id) = existing_id {
        conn.execute(
            "UPDATE folders
             SET parent_id = ?1,
                 name = ?2,
                 position = ?3,
                 date_added = COALESCE(?4, date_added),
                 last_modified = COALESCE(?5, last_modified)
             WHERE id = ?6",
            params![
                input.parent_id,
                input.name,
                input.position,
                input.date_added,
                input.last_modified,
                id
            ],
        )?;
        Ok((id, false))
    } else {
        conn.execute(
            "INSERT INTO folders (parent_id, name, source_guid, position, date_added, last_modified)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                input.parent_id,
                input.name,
                input.source_guid,
                input.position,
                input.date_added,
                input.last_modified
            ],
        )?;
        Ok((conn.last_insert_rowid(), true))
    }
}

pub fn upsert_bookmark(
    conn: &Connection,
    input: &BookmarkInput<'_>,
) -> Result<(i64, bool), AppError> {
    let icon_id = match input.icon_uri {
        Some(uri) => get_or_insert_icon(conn, uri)?,
        None => None,
    };

    let existing_id = if let Some(guid) = input.source_guid {
        conn.query_row(
            "SELECT id FROM bookmarks WHERE source_guid = ?1",
            [guid],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
    } else {
        None
    };

    let existing_id = match existing_id {
        Some(id) => Some(id),
        None => conn
            .query_row(
                "SELECT id FROM bookmarks WHERE folder_id IS ?1 AND url = ?2",
                params![input.folder_id, input.url],
                |row| row.get::<_, i64>(0),
            )
            .optional()?,
    };

    if let Some(id) = existing_id {
        conn.execute(
            "UPDATE bookmarks
             SET folder_id = ?1,
                 title = ?2,
                 url = ?3,
                 icon_id = ?4,
                 position = ?5,
                 date_added = COALESCE(?6, date_added),
                 last_modified = COALESCE(?7, last_modified)
             WHERE id = ?8",
            params![
                input.folder_id,
                input.title,
                input.url,
                icon_id,
                input.position,
                input.date_added,
                input.last_modified,
                id
            ],
        )?;
        Ok((id, false))
    } else {
        conn.execute(
            "INSERT INTO bookmarks (folder_id, title, url, icon_id, source_guid, position, date_added, last_modified)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                input.folder_id,
                input.title,
                input.url,
                icon_id,
                input.source_guid,
                input.position,
                input.date_added,
                input.last_modified
            ],
        )?;
        Ok((conn.last_insert_rowid(), true))
    }
}

pub fn attach_tags(
    conn: &Connection,
    bookmark_id: i64,
    raw_tags: &str,
) -> Result<usize, AppError> {
    let mut linked = 0;
    for tag in raw_tags.split(',').map(str::trim).filter(|t| !t.is_empty()) {
        conn.execute("INSERT OR IGNORE INTO tags (name) VALUES (?1)", [tag])?;
        let tag_id: i64 =
            conn.query_row("SELECT id FROM tags WHERE name = ?1", [tag], |row| {
                row.get(0)
            })?;
        let changed = conn.execute(
            "INSERT OR IGNORE INTO bookmark_tags (bookmark_id, tag_id) VALUES (?1, ?2)",
            params![bookmark_id, tag_id],
        )?;
        if changed > 0 {
            linked += 1;
        }
    }
    Ok(linked)
}

pub fn extract_domain(url: &str) -> String {
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_string()))
        .unwrap_or_default()
}

pub fn count_bookmarks(conn: &Connection) -> Result<(usize, usize), AppError> {
    let total: i64 = conn.query_row("SELECT COUNT(*) FROM bookmarks", [], |r| r.get(0))?;
    let untagged: i64 = conn.query_row(
        "SELECT COUNT(*) FROM bookmarks b
         WHERE NOT EXISTS (SELECT 1 FROM bookmark_tags bt WHERE bt.bookmark_id = b.id)",
        [],
        |r| r.get(0),
    )?;
    Ok((total as usize, untagged as usize))
}

pub fn list_folders(conn: &Connection) -> Result<Vec<FolderRow>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT f.id, f.parent_id, f.name, f.position, COUNT(b.id) AS bookmark_count
         FROM folders f
         LEFT JOIN bookmarks b ON b.folder_id = f.id
         GROUP BY f.id
         ORDER BY f.position ASC, f.name COLLATE NOCASE ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(FolderRow {
            id: row.get(0)?,
            parent_id: row.get(1)?,
            name: row.get(2)?,
            position: row.get(3)?,
            bookmark_count: row.get::<_, i64>(4)? as usize,
        })
    })?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

pub fn list_tags(conn: &Connection) -> Result<Vec<TagCount>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name, COUNT(bt.bookmark_id) AS bookmark_count
         FROM tags t
         JOIN bookmark_tags bt ON bt.tag_id = t.id
         GROUP BY t.id
         ORDER BY bookmark_count DESC, t.name COLLATE NOCASE ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(TagCount {
            id: row.get(0)?,
            name: row.get(1)?,
            bookmark_count: row.get::<_, i64>(2)? as usize,
        })
    })?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

fn collect_folder_subtree(folders: &[FolderRow], root_id: i64) -> HashSet<i64> {
    let mut children_map: HashMap<i64, Vec<i64>> = HashMap::new();
    for f in folders {
        if let Some(pid) = f.parent_id {
            children_map.entry(pid).or_default().push(f.id);
        }
    }
    let mut ids = HashSet::new();
    let mut stack = vec![root_id];
    while let Some(id) = stack.pop() {
        if ids.insert(id)
            && let Some(kids) = children_map.get(&id)
        {
            stack.extend(kids.iter().copied());
        }
    }
    ids
}

fn build_folder_paths(folders: &[FolderRow]) -> HashMap<i64, String> {
    let by_id: HashMap<i64, &FolderRow> = folders.iter().map(|f| (f.id, f)).collect();
    let mut paths = HashMap::with_capacity(folders.len());
    for f in folders {
        let mut parts = vec![f.name.as_str()];
        let mut cursor = f.parent_id;
        let mut guard = 0;
        while let Some(pid) = cursor {
            if guard > 64 {
                break;
            }
            guard += 1;
            if let Some(parent) = by_id.get(&pid) {
                parts.push(parent.name.as_str());
                cursor = parent.parent_id;
            } else {
                break;
            }
        }
        parts.reverse();
        paths.insert(f.id, parts.join(" / "));
    }
    paths
}

pub fn query_bookmarks(
    conn: &Connection,
    filter: &BookmarkFilter,
) -> Result<Vec<BookmarkRow>, AppError> {
    let folders = list_folders(conn)?;
    let folder_paths = build_folder_paths(&folders);
    let subtree_ids = match filter.collection {
        CollectionFilter::Folder(fid) => Some(collect_folder_subtree(&folders, fid)),
        _ => None,
    };

    let sql = match filter.collection {
        CollectionFilter::Recent => {
            "SELECT b.id, b.folder_id, b.title, b.url, i.uri, b.date_added, b.last_modified
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             ORDER BY COALESCE(b.date_added, 0) DESC, b.id DESC
             LIMIT 100"
        }
        CollectionFilter::Untagged => {
            "SELECT b.id, b.folder_id, b.title, b.url, i.uri, b.date_added, b.last_modified
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             WHERE NOT EXISTS (SELECT 1 FROM bookmark_tags bt WHERE bt.bookmark_id = b.id)
             ORDER BY b.position ASC, b.id ASC"
        }
        _ => {
            "SELECT b.id, b.folder_id, b.title, b.url, i.uri, b.date_added, b.last_modified
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             ORDER BY b.position ASC, b.id ASC"
        }
    };

    let mut tags_stmt = conn.prepare(
        "SELECT bt.bookmark_id, t.name
         FROM bookmark_tags bt
         JOIN tags t ON t.id = bt.tag_id
         ORDER BY t.name COLLATE NOCASE ASC",
    )?;
    let mut tags_by_bookmark: HashMap<i64, Vec<String>> = HashMap::new();
    let tag_rows = tags_stmt.query_map([], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
    })?;
    for pair in tag_rows {
        let (bid, name) = pair?;
        tags_by_bookmark.entry(bid).or_default().push(name);
    }

    // Parse inline #tag and site:domain tokens from query
    let mut required_tags: Vec<String> = filter
        .tags
        .iter()
        .map(|t| t.to_lowercase())
        .collect();
    let mut required_domains: Vec<String> = filter
        .domain
        .iter()
        .map(|d| d.trim().to_lowercase())
        .filter(|d| !d.is_empty())
        .collect();
    let mut text_terms: Vec<String> = Vec::new();

    for token in filter.query.split_whitespace() {
        if let Some(tag) = token.strip_prefix('#') {
            if !tag.is_empty() {
                required_tags.push(tag.to_lowercase());
            }
        } else if let Some(dom) = token.strip_prefix("site:") {
            if !dom.is_empty() {
                required_domains.push(dom.to_lowercase());
            }
        } else {
            text_terms.push(token.to_lowercase());
        }
    }

    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |row| {
        let id: i64 = row.get(0)?;
        let folder_id: Option<i64> = row.get(1)?;
        let title: String = row.get(2)?;
        let url: String = row.get(3)?;
        let icon_uri: Option<String> = row.get(4)?;
        let date_added: Option<i64> = row.get(5)?;
        let last_modified: Option<i64> = row.get(6)?;
        Ok((id, folder_id, title, url, icon_uri, date_added, last_modified))
    })?;

    let mut result = Vec::new();
    for row in rows {
        let (id, folder_id, title, url, icon_uri, date_added, last_modified) = row?;

        if let Some(ref allowed) = subtree_ids {
            match folder_id {
                Some(fid) if allowed.contains(&fid) => {}
                _ => continue,
            }
        }

        let domain = extract_domain(&url);
        let tags = tags_by_bookmark.remove(&id).unwrap_or_default();

        if !required_domains.is_empty() {
            let d_lower = domain.to_lowercase();
            let u_lower = url.to_lowercase();
            if !required_domains
                .iter()
                .all(|req| d_lower.contains(req) || u_lower.contains(req))
            {
                continue;
            }
        }

        if !required_tags.is_empty() {
            let tags_lower: Vec<String> = tags.iter().map(|t| t.to_lowercase()).collect();
            if !required_tags
                .iter()
                .all(|req| tags_lower.iter().any(|t| t == req))
            {
                continue;
            }
        }

        let folder_path = folder_id
            .and_then(|fid| folder_paths.get(&fid).cloned())
            .unwrap_or_default();

        if !text_terms.is_empty() {
            let title_l = title.to_lowercase();
            let url_l = url.to_lowercase();
            let path_l = folder_path.to_lowercase();
            let tags_l = tags.iter().map(|t| t.to_lowercase()).collect::<Vec<_>>();
            let matches_all = text_terms.iter().all(|term| {
                title_l.contains(term)
                    || url_l.contains(term)
                    || path_l.contains(term)
                    || tags_l.iter().any(|t| t.contains(term))
            });
            if !matches_all {
                continue;
            }
        }

        result.push(BookmarkRow {
            id,
            folder_id,
            folder_path,
            title,
            url,
            domain,
            icon_uri,
            date_added,
            last_modified,
            tags,
        });
    }

    Ok(result)
}

pub fn add_tag_to_bookmark(
    conn: &Connection,
    bookmark_id: i64,
    tag: &str,
) -> Result<(), AppError> {
    let trimmed = tag.trim().trim_start_matches('#');
    if trimmed.is_empty() {
        return Ok(());
    }
    conn.execute("INSERT OR IGNORE INTO tags (name) VALUES (?1)", [trimmed])?;
    let tag_id: i64 =
        conn.query_row("SELECT id FROM tags WHERE name = ?1", [trimmed], |r| {
            r.get(0)
        })?;
    conn.execute(
        "INSERT OR IGNORE INTO bookmark_tags (bookmark_id, tag_id) VALUES (?1, ?2)",
        params![bookmark_id, tag_id],
    )?;
    Ok(())
}

pub fn remove_tag_from_bookmark(
    conn: &Connection,
    bookmark_id: i64,
    tag: &str,
) -> Result<(), AppError> {
    conn.execute(
        "DELETE FROM bookmark_tags
         WHERE bookmark_id = ?1
           AND tag_id IN (SELECT id FROM tags WHERE name = ?2)",
        params![bookmark_id, tag],
    )?;
    Ok(())
}

fn now_micros() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_micros() as i64)
        .unwrap_or(0)
}

fn validate_bookmark_url(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    match Url::parse(trimmed) {
        Ok(parsed) if matches!(parsed.scheme(), "http" | "https") => Ok(parsed.into()),
        _ => Err(AppError::InvalidInput(
            "Enter a valid URL starting with https:// or http://".to_string(),
        )),
    }
}

fn propagate_icon_to_host_missing(
    conn: &Connection,
    host_url: &str,
    icon_id: i64,
) -> Result<usize, AppError> {
    let target_domain = extract_domain(host_url);
    if target_domain.is_empty() {
        return Ok(0);
    }

    let mut matching_ids = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT id, url FROM bookmarks WHERE icon_id IS NULL")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (id, url) = row?;
            if extract_domain(&url).eq_ignore_ascii_case(&target_domain) {
                matching_ids.push(id);
            }
        }
    }

    for id in &matching_ids {
        conn.execute(
            "UPDATE bookmarks SET icon_id = ?1 WHERE id = ?2",
            params![icon_id, id],
        )?;
    }

    Ok(matching_ids.len())
}

pub fn update_bookmark(
    conn: &Connection,
    id: i64,
    input: &UpdateBookmarkInput,
) -> Result<usize, AppError> {
    let valid_url = validate_bookmark_url(&input.url)?;
    let icon_id = match input.icon_uri.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(uri) => get_or_insert_icon(conn, uri)?,
        None => None,
    };
    let now = now_micros();
    conn.execute(
        "UPDATE bookmarks
         SET title = ?1, url = ?2, folder_id = ?3, icon_id = ?4, last_modified = ?5
         WHERE id = ?6",
        params![input.title.trim(), valid_url, input.folder_id, icon_id, now, id],
    )?;
    let propagated = match icon_id {
        Some(iid) => propagate_icon_to_host_missing(conn, &valid_url, iid)?,
        None => 0,
    };
    Ok(propagated)
}

pub fn create_bookmark(conn: &Connection, input: &CreateBookmarkInput) -> Result<i64, AppError> {
    let valid_url = validate_bookmark_url(&input.url)?;
    let icon_id = match input.icon_uri.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(uri) => get_or_insert_icon(conn, uri)?,
        None => None,
    };
    let now = now_micros();
    let title = if input.title.trim().is_empty() {
        extract_domain(&valid_url)
    } else {
        input.title.trim().to_string()
    };
    conn.execute(
        "INSERT INTO bookmarks (folder_id, title, url, icon_id, position, date_added, last_modified)
         VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6)",
        params![input.folder_id, title, valid_url, icon_id, now, now],
    )?;
    let id = conn.last_insert_rowid();
    for tag in &input.tags {
        add_tag_to_bookmark(conn, id, tag)?;
    }
    if let Some(iid) = icon_id {
        let _ = propagate_icon_to_host_missing(conn, &valid_url, iid)?;
    }
    Ok(id)
}

pub fn delete_bookmark(conn: &Connection, id: i64) -> Result<(), AppError> {
    conn.execute("DELETE FROM bookmarks WHERE id = ?1", [id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_icon_uri_handles_schemes_and_invalid_values() {
        assert_eq!(
            normalize_icon_uri("https://example.com/favicon.ico?v=123&size=32"),
            Some("https://example.com/favicon.ico".to_string())
        );
        assert_eq!(
            normalize_icon_uri("http://example.com/icon.png?cache=1"),
            Some("http://example.com/icon.png".to_string())
        );
        assert_eq!(
            normalize_icon_uri("  data:image/png;base64,abc123  "),
            Some("data:image/png;base64,abc123".to_string())
        );
        assert_eq!(
            normalize_icon_uri("fake-favicon-uri:https://example.com"),
            None
        );
        assert_eq!(normalize_icon_uri("   "), None);
        assert_eq!(normalize_icon_uri("not a valid url"), None);
    }

    #[test]
    fn query_and_tag_mutations_work_end_to_end() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let (root_id, _) = upsert_folder(
            &conn,
            &FolderInput {
                parent_id: None,
                name: "toolbar",
                source_guid: Some("f_root"),
                position: 0,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();
        let (sub_id, _) = upsert_folder(
            &conn,
            &FolderInput {
                parent_id: Some(root_id),
                name: "dev",
                source_guid: Some("f_sub"),
                position: 0,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();

        let (bm1, _) = upsert_bookmark(
            &conn,
            &BookmarkInput {
                folder_id: Some(sub_id),
                title: "Rust Lang",
                url: "https://www.rust-lang.org/",
                icon_uri: None,
                source_guid: Some("b1"),
                position: 0,
                date_added: Some(200),
                last_modified: None,
            },
        )
        .unwrap();
        let (bm2, _) = upsert_bookmark(
            &conn,
            &BookmarkInput {
                folder_id: Some(root_id),
                title: "SQLite Docs",
                url: "https://sqlite.org/docs.html",
                icon_uri: None,
                source_guid: Some("b2"),
                position: 1,
                date_added: Some(100),
                last_modified: None,
            },
        )
        .unwrap();

        add_tag_to_bookmark(&conn, bm1, "#rust").unwrap();
        add_tag_to_bookmark(&conn, bm1, "systems").unwrap();

        assert_eq!(count_bookmarks(&conn).unwrap(), (2, 1));
        assert_eq!(list_folders(&conn).unwrap().len(), 2);
        assert_eq!(list_tags(&conn).unwrap().len(), 2);

        // Folder subtree includes bm1 in child folder
        let in_root = query_bookmarks(
            &conn,
            &BookmarkFilter {
                collection: CollectionFilter::Folder(root_id),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(in_root.len(), 2);

        // Untagged returns bm2
        let untagged = query_bookmarks(
            &conn,
            &BookmarkFilter {
                collection: CollectionFilter::Untagged,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(untagged.len(), 1);
        assert_eq!(untagged[0].id, bm2);

        // Inline #tag and site: filters
        let filtered = query_bookmarks(
            &conn,
            &BookmarkFilter {
                query: "#rust site:rust-lang.org".to_string(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].folder_path, "toolbar / dev");
        assert_eq!(filtered[0].domain, "rust-lang.org");

        // Update bookmark fields, icon, remove tag & delete
        update_bookmark(
            &conn,
            bm1,
            &UpdateBookmarkInput {
                title: "The Rust Language".to_string(),
                url: "https://www.rust-lang.org/learn".to_string(),
                folder_id: Some(root_id),
                icon_uri: Some("data:image/png;base64,abc".to_string()),
            },
        )
        .unwrap();
        assert!(update_bookmark(
            &conn,
            bm1,
            &UpdateBookmarkInput {
                title: "Bad".to_string(),
                url: "not-a-url".to_string(),
                folder_id: None,
                icon_uri: None,
            },
        )
        .is_err());
        remove_tag_from_bookmark(&conn, bm1, "systems").unwrap();
        let after_rm = query_bookmarks(&conn, &BookmarkFilter::default()).unwrap();
        let b1_row = after_rm.iter().find(|r| r.id == bm1).unwrap();
        assert_eq!(b1_row.title, "The Rust Language");
        assert_eq!(b1_row.url, "https://www.rust-lang.org/learn");
        assert_eq!(b1_row.folder_id, Some(root_id));
        assert_eq!(b1_row.icon_uri.as_deref(), Some("data:image/png;base64,abc"));
        assert_eq!(b1_row.tags, vec!["rust"]);

        // Create a brand new bookmark
        let created_id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Cargo Book".to_string(),
                url: "https://doc.rust-lang.org/cargo/".to_string(),
                folder_id: Some(sub_id),
                icon_uri: None,
                tags: vec!["docs".to_string(), "rust".to_string()],
            },
        )
        .unwrap();
        assert!(created_id > 0);

        delete_bookmark(&conn, bm2).unwrap();
        assert_eq!(count_bookmarks(&conn).unwrap(), (2, 0));
    }

    #[test]
    fn update_bookmark_propagates_icon_to_missing_same_host_only() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let (a, _) = upsert_bookmark(
            &conn,
            &BookmarkInput {
                folder_id: None,
                title: "A",
                url: "https://example.com/a",
                icon_uri: None,
                source_guid: Some("a"),
                position: 0,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();
        let (b, _) = upsert_bookmark(
            &conn,
            &BookmarkInput {
                folder_id: None,
                title: "B (www, missing icon)",
                url: "https://www.example.com/b",
                icon_uri: None,
                source_guid: Some("b"),
                position: 1,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();
        let (c, _) = upsert_bookmark(
            &conn,
            &BookmarkInput {
                folder_id: None,
                title: "C (existing custom icon)",
                url: "https://example.com/c",
                icon_uri: Some("data:image/png;base64,custom"),
                source_guid: Some("c"),
                position: 2,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();
        let (d, _) = upsert_bookmark(
            &conn,
            &BookmarkInput {
                folder_id: None,
                title: "D (other host)",
                url: "https://other.org/d",
                icon_uri: None,
                source_guid: Some("d"),
                position: 3,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();

        let propagated = update_bookmark(
            &conn,
            a,
            &UpdateBookmarkInput {
                title: "A".to_string(),
                url: "https://example.com/a".to_string(),
                folder_id: None,
                icon_uri: Some("data:image/png;base64,shared".to_string()),
            },
        )
        .unwrap();
        assert_eq!(propagated, 1);

        let all = query_bookmarks(&conn, &BookmarkFilter::default()).unwrap();
        let icon_of = |id: i64| all.iter().find(|r| r.id == id).unwrap().icon_uri.clone();
        assert_eq!(icon_of(a).as_deref(), Some("data:image/png;base64,shared"));
        assert_eq!(icon_of(b).as_deref(), Some("data:image/png;base64,shared"));
        assert_eq!(icon_of(c).as_deref(), Some("data:image/png;base64,custom"));
        assert_eq!(icon_of(d), None);
    }
}
