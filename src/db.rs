use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use crate::error::AppError;
use crate::favicon;

pub const TRASH_RETENTION_DAYS: i64 = 30;
const MICROS_PER_DAY: i64 = 86_400 * 1_000_000;

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum CollectionFilter {
    #[default]
    All,
    Unfiled,
    Untagged,
    Recent,
    Trash,
    Folder(i64),
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkFilter {
    pub collection: CollectionFilter,
    pub query: String,
    pub tags: Vec<String>,
    pub domain: Option<String>,
    #[serde(default)]
    pub related_to: Option<i64>,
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
    pub notes: String,
    pub icon_id: Option<i64>,
    pub icon_uri: Option<String>,
    pub has_thumbnail: bool,
    pub date_added: Option<i64>,
    pub last_modified: Option<i64>,
    pub deleted_at: Option<i64>,
    pub link_count: usize,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedBookmarkRow {
    pub id: i64,
    pub title: String,
    pub url: String,
    pub domain: String,
    pub icon_id: Option<i64>,
    pub icon_uri: Option<String>,
    pub deleted_at: Option<i64>,
    pub is_manual: bool,
    pub in_note: bool,
    pub mentioned_by: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestedLinkRow {
    pub id: i64,
    pub title: String,
    pub url: String,
    pub domain: String,
    pub icon_id: Option<i64>,
    pub icon_uri: Option<String>,
    pub reason: String,
    pub score: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub id: i64,
    pub title: String,
    pub url: String,
    pub domain: String,
    pub icon_id: Option<i64>,
    pub icon_uri: Option<String>,
    pub hop: u8,
    pub link_count: usize,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub source: i64,
    pub target: i64,
    pub is_manual: bool,
    pub in_note: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkNeighborhoodGraph {
    pub center_id: i64,
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

fn deserialize_patch_opt<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBookmarkInput {
    pub title: String,
    pub url: String,
    pub folder_id: Option<i64>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default, deserialize_with = "deserialize_patch_opt")]
    pub icon_uri: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_patch_opt")]
    pub thumbnail_uri: Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBookmarkInput {
    pub title: String,
    pub url: String,
    pub folder_id: Option<i64>,
    #[serde(default)]
    pub notes: Option<String>,
    pub icon_uri: Option<String>,
    pub thumbnail_uri: Option<String>,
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

fn hash_icon_blob(mime: &str, data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"blob:");
    hasher.update(mime.as_bytes());
    hasher.update(b"\0");
    hasher.update(data);
    hasher.finalize().into()
}

fn hash_url_key(prefix: &[u8], uri: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(prefix);
    hasher.update(uri.as_bytes());
    hasher.finalize().into()
}

type PreparedIconRecord = ([u8; 32], Option<String>, Option<Vec<u8>>, Option<String>);

fn prepare_icon_record(raw: &str) -> Option<PreparedIconRecord> {
    let uri = normalize_icon_uri(raw)?;
    if uri.starts_with("data:")
        && let Some((mime, bytes)) = favicon::parse_data_uri(&uri)
    {
        let (opt_mime, opt_bytes) = favicon::optimize_icon_bytes(&bytes, &mime);
        let sha = hash_icon_blob(&opt_mime, &opt_bytes);
        return Some((sha, Some(opt_mime), Some(opt_bytes), None));
    }
    let sha = hash_url_key(b"url:", &uri);
    Some((sha, None, None, Some(uri)))
}

fn table_columns(conn: &Connection, table: &str) -> Result<Vec<String>, AppError> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let cols = stmt.query_map([], |row| row.get::<_, String>(1))?;
    let mut out = Vec::new();
    for col in cols {
        out.push(col?);
    }
    Ok(out)
}

pub fn init_db(conn: &Connection) -> Result<(), AppError> {
    init_db_with_dirty(conn).map(|_| ())
}

pub fn init_db_with_dirty(conn: &Connection) -> Result<bool, AppError> {
    conn.execute_batch(
        "PRAGMA auto_vacuum = INCREMENTAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS icons (
            id      INTEGER PRIMARY KEY,
            sha256  BLOB NOT NULL UNIQUE,
            mime    TEXT,
            data    BLOB,
            url     TEXT
        );

        CREATE TABLE IF NOT EXISTS thumbnails (
            id      INTEGER PRIMARY KEY,
            sha256  BLOB NOT NULL UNIQUE,
            uri     TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS folders (
            id            INTEGER PRIMARY KEY,
            parent_id     INTEGER REFERENCES folders(id) ON DELETE CASCADE,
            name          TEXT NOT NULL,
            source_guid   TEXT UNIQUE,
            position      INTEGER NOT NULL DEFAULT 0,
            date_added    INTEGER,
            last_modified INTEGER,
            user_renamed  INTEGER NOT NULL DEFAULT 0,
            user_moved    INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS bookmarks (
            id            INTEGER PRIMARY KEY,
            folder_id     INTEGER REFERENCES folders(id) ON DELETE SET NULL,
            title         TEXT NOT NULL DEFAULT '',
            url           TEXT NOT NULL,
            domain        TEXT NOT NULL DEFAULT '',
            notes         TEXT NOT NULL DEFAULT '',
            icon_id       INTEGER REFERENCES icons(id) ON DELETE SET NULL,
            thumbnail_id  INTEGER REFERENCES thumbnails(id) ON DELETE SET NULL,
            source_guid   TEXT UNIQUE,
            position      INTEGER NOT NULL DEFAULT 0,
            date_added    INTEGER,
            last_modified INTEGER,
            deleted_at    INTEGER
        );

        CREATE TABLE IF NOT EXISTS tags (
            id   INTEGER PRIMARY KEY,
            name TEXT NOT NULL UNIQUE COLLATE NOCASE
        );

        CREATE TABLE IF NOT EXISTS bookmark_tags (
            bookmark_id INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
            tag_id      INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (bookmark_id, tag_id)
        ) WITHOUT ROWID;

        CREATE TABLE IF NOT EXISTS bookmark_links (
            source_id  INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
            target_id  INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (source_id, target_id),
            CHECK (source_id < target_id)
        ) WITHOUT ROWID;

        CREATE TABLE IF NOT EXISTS bookmark_note_links (
            from_id    INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
            to_id      INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (from_id, to_id),
            CHECK (from_id != to_id)
        ) WITHOUT ROWID;

        CREATE INDEX IF NOT EXISTS idx_folders_parent_id ON folders(parent_id);
        CREATE INDEX IF NOT EXISTS idx_bookmarks_folder_id ON bookmarks(folder_id);
        CREATE INDEX IF NOT EXISTS idx_bookmark_links_target_id ON bookmark_links(target_id);
        CREATE INDEX IF NOT EXISTS idx_bookmark_note_links_to_id ON bookmark_note_links(to_id);",
    )?;

    let mut migrated = false;

    // 1. Drop redundant non-unique bookmarks(url) index if present
    let has_dup_url_index: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_bookmarks_url')",
            [],
            |row| row.get(0),
        )?;
    if has_dup_url_index {
        conn.execute("DROP INDEX IF EXISTS idx_bookmarks_url", [])?;
        migrated = true;
    }

    // 2. Migrate existing folders table: add user_renamed / user_moved columns if missing
    let folder_cols = table_columns(conn, "folders")?;
    if !folder_cols.iter().any(|c| c == "user_renamed") {
        conn.execute(
            "ALTER TABLE folders ADD COLUMN user_renamed INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !folder_cols.iter().any(|c| c == "user_moved") {
        conn.execute(
            "ALTER TABLE folders ADD COLUMN user_moved INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }

    // 3. Migrate legacy icons(id, uri) to icons(id, sha256, mime, data, url)
    let icon_cols = table_columns(conn, "icons")?;
    if !icon_cols.iter().any(|c| c == "sha256") {
        let old_icons: Vec<(i64, String)> = {
            let mut stmt = conn.prepare("SELECT id, uri FROM icons")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };

        conn.execute_batch("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;")?;
        let res = (|| -> Result<(), AppError> {
            conn.execute_batch(
                "CREATE TABLE icons_new (
                    id      INTEGER PRIMARY KEY,
                    sha256  BLOB NOT NULL UNIQUE,
                    mime    TEXT,
                    data    BLOB,
                    url     TEXT
                );",
            )?;
            for (old_id, raw_uri) in old_icons {
                let Some((sha, mime, data, url)) = prepare_icon_record(&raw_uri) else {
                    conn.execute(
                        "UPDATE bookmarks SET icon_id = NULL WHERE icon_id = ?1",
                        [old_id],
                    )?;
                    continue;
                };
                let existing: Option<i64> = conn
                    .query_row(
                        "SELECT id FROM icons_new WHERE sha256 = ?1",
                        [&sha[..]],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(keep_id) = existing {
                    conn.execute(
                        "UPDATE bookmarks SET icon_id = ?1 WHERE icon_id = ?2",
                        params![keep_id, old_id],
                    )?;
                } else {
                    conn.execute(
                        "INSERT INTO icons_new (id, sha256, mime, data, url)
                         VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![old_id, &sha[..], mime, data, url],
                    )?;
                }
            }
            conn.execute_batch(
                "DROP TABLE icons;
                ALTER TABLE icons_new RENAME TO icons;",
            )?;
            Ok(())
        })();
        if res.is_ok() {
            conn.execute_batch("COMMIT; PRAGMA foreign_keys = ON;")?;
            migrated = true;
        } else {
            let _ = conn.execute_batch("ROLLBACK; PRAGMA foreign_keys = ON;");
            res?;
        }
    }

    // 4. Migrate legacy bookmarks.thumbnail_uri to thumbnails table + thumbnail_id
    let bm_cols = table_columns(conn, "bookmarks")?;
    let has_thumbnail_id = bm_cols.iter().any(|c| c == "thumbnail_id");
    let has_thumbnail_uri = bm_cols.iter().any(|c| c == "thumbnail_uri");
    if !has_thumbnail_id {
        conn.execute(
            "ALTER TABLE bookmarks ADD COLUMN thumbnail_id INTEGER REFERENCES thumbnails(id) ON DELETE SET NULL",
            [],
        )?;
        migrated = true;
    }
    if has_thumbnail_uri {
        let thumbs: Vec<(i64, String)> = {
            let mut stmt = conn.prepare(
                "SELECT id, thumbnail_uri FROM bookmarks
                 WHERE thumbnail_uri IS NOT NULL AND TRIM(thumbnail_uri) != ''",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };
        for (bid, uri) in thumbs {
            if let Some(tid) = get_or_insert_thumbnail(conn, &uri)? {
                conn.execute(
                    "UPDATE bookmarks SET thumbnail_id = ?1 WHERE id = ?2",
                    params![tid, bid],
                )?;
            }
        }
        conn.execute("ALTER TABLE bookmarks DROP COLUMN thumbnail_uri", [])?;
        migrated = true;
    }

    // 5. Migrate legacy bookmark_tags to WITHOUT ROWID
    let bt_sql: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bookmark_tags'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(sql) = bt_sql
        && !sql.to_ascii_uppercase().contains("WITHOUT ROWID")
    {
        conn.execute_batch("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;")?;
        let res = conn.execute_batch(
            "CREATE TABLE bookmark_tags_new (
                bookmark_id INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
                tag_id      INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
                PRIMARY KEY (bookmark_id, tag_id)
            ) WITHOUT ROWID;
            INSERT OR IGNORE INTO bookmark_tags_new (bookmark_id, tag_id)
            SELECT bookmark_id, tag_id FROM bookmark_tags;
            DROP TABLE bookmark_tags;
            ALTER TABLE bookmark_tags_new RENAME TO bookmark_tags;",
        );
        if res.is_ok() {
            conn.execute_batch("COMMIT; PRAGMA foreign_keys = ON;")?;
            migrated = true;
        } else {
            let _ = conn.execute_batch("ROLLBACK; PRAGMA foreign_keys = ON;");
            res.map_err(AppError::from)?;
        }
    }

    // Deduplicate any pre-existing duplicate URLs (merge tags into lowest id, delete extras)
    let dup_pairs: Vec<(i64, i64)> = {
        let mut stmt = conn.prepare(
            "SELECT b.id, keep.keep_id
             FROM bookmarks b
             JOIN (
                 SELECT url, MIN(id) AS keep_id
                 FROM bookmarks
                 GROUP BY url
                 HAVING COUNT(*) > 1
             ) keep ON keep.url = b.url
             WHERE b.id != keep.keep_id",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))?;
        let mut out = Vec::new();
        for pair in rows {
            out.push(pair?);
        }
        out
    };
    for (dup_id, keep_id) in dup_pairs {
        conn.execute(
            "INSERT OR IGNORE INTO bookmark_tags (bookmark_id, tag_id)
             SELECT ?1, tag_id FROM bookmark_tags WHERE bookmark_id = ?2",
            params![keep_id, dup_id],
        )?;
        conn.execute("DELETE FROM bookmarks WHERE id = ?1", [dup_id])?;
        migrated = true;
    }

    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_bookmarks_url_unique ON bookmarks(url)",
        [],
    )?;

    // Backfill bookmarks.domain for legacy databases before creating idx_bookmarks_domain.
    let bookmark_cols = table_columns(conn, "bookmarks")?;
    if !bookmark_cols.iter().any(|c| c == "domain") {
        conn.execute(
            "ALTER TABLE bookmarks ADD COLUMN domain TEXT NOT NULL DEFAULT ''",
            [],
        )?;
        let rows: Vec<(i64, String)> = {
            let mut stmt = conn.prepare("SELECT id, url FROM bookmarks")?;
            let mapped = stmt.query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut out = Vec::new();
            for r in mapped {
                out.push(r?);
            }
            out
        };
        for (id, url) in rows {
            let domain = extract_domain(&url);
            conn.execute(
                "UPDATE bookmarks SET domain = ?1 WHERE id = ?2",
                params![domain, id],
            )?;
        }
        migrated = true;
    }

    if !bookmark_cols.iter().any(|c| c == "notes") {
        conn.execute(
            "ALTER TABLE bookmarks ADD COLUMN notes TEXT NOT NULL DEFAULT ''",
            [],
        )?;
        migrated = true;
    }
    if bookmark_cols.iter().any(|c| c == "description") {
        conn.execute(
            "UPDATE bookmarks SET notes = description WHERE TRIM(notes) = '' AND TRIM(description) != ''",
            [],
        )?;
        conn.execute("ALTER TABLE bookmarks DROP COLUMN description", [])?;
        migrated = true;
    }
    if !bookmark_cols.iter().any(|c| c == "deleted_at") {
        conn.execute("ALTER TABLE bookmarks ADD COLUMN deleted_at INTEGER", [])?;
        migrated = true;
    }

    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_bookmarks_icon_id ON bookmarks(icon_id);
        CREATE INDEX IF NOT EXISTS idx_bookmarks_thumbnail_id ON bookmarks(thumbnail_id);
        CREATE INDEX IF NOT EXISTS idx_bookmark_tags_tag_id ON bookmark_tags(tag_id);
        CREATE INDEX IF NOT EXISTS idx_bookmarks_domain ON bookmarks(domain COLLATE NOCASE);
        CREATE INDEX IF NOT EXISTS idx_bookmarks_date_added ON bookmarks(date_added DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_bookmarks_deleted_at ON bookmarks(deleted_at);",
    )?;

    let purged = purge_expired_trash(conn, TRASH_RETENTION_DAYS)?;

    if migrated {
        prune_orphans(conn)?;
        conn.execute_batch("PRAGMA auto_vacuum = INCREMENTAL; VACUUM;")?;
    }
    Ok(migrated || purged > 0)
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
    let Some((sha, mime, data, url)) = prepare_icon_record(raw) else {
        return Ok(None);
    };
    conn.execute(
        "INSERT OR IGNORE INTO icons (sha256, mime, data, url) VALUES (?1, ?2, ?3, ?4)",
        params![&sha[..], mime, data, url],
    )?;
    let id = conn.query_row(
        "SELECT id FROM icons WHERE sha256 = ?1",
        [&sha[..]],
        |row| row.get(0),
    )?;
    Ok(Some(id))
}

pub fn get_or_insert_thumbnail(conn: &Connection, raw: &str) -> Result<Option<i64>, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let sha = hash_url_key(b"thumb:", trimmed);
    conn.execute(
        "INSERT OR IGNORE INTO thumbnails (sha256, uri) VALUES (?1, ?2)",
        params![&sha[..], trimmed],
    )?;
    let id = conn.query_row(
        "SELECT id FROM thumbnails WHERE sha256 = ?1",
        [&sha[..]],
        |row| row.get(0),
    )?;
    Ok(Some(id))
}

pub fn prune_orphans(conn: &Connection) -> Result<(usize, usize, usize), AppError> {
    let icons = conn.execute(
        "DELETE FROM icons WHERE NOT EXISTS (SELECT 1 FROM bookmarks b WHERE b.icon_id = icons.id)",
        [],
    )?;
    let thumbs = conn.execute(
        "DELETE FROM thumbnails WHERE NOT EXISTS (SELECT 1 FROM bookmarks b WHERE b.thumbnail_id = thumbnails.id)",
        [],
    )?;
    let tags = conn.execute(
        "DELETE FROM tags WHERE NOT EXISTS (SELECT 1 FROM bookmark_tags bt WHERE bt.tag_id = tags.id)",
        [],
    )?;
    Ok((icons, thumbs, tags))
}

pub fn compact_db(conn: &Connection) -> Result<(), AppError> {
    prune_orphans(conn)?;
    conn.execute_batch("VACUUM; PRAGMA optimize;")?;
    Ok(())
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
             SET parent_id = CASE WHEN user_moved = 1 THEN parent_id ELSE ?1 END,
                 name = CASE WHEN user_renamed = 1 THEN name ELSE ?2 END,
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
    let valid_url = validate_bookmark_url(input.url)?;
    let icon_id = match input.icon_uri {
        Some(uri) => get_or_insert_icon(conn, uri)?,
        None => None,
    };

    let by_url = conn
        .query_row(
            "SELECT id FROM bookmarks WHERE url = ?1",
            [valid_url.as_str()],
            |row| row.get::<_, i64>(0),
        )
        .optional()?;

    let by_guid = if let Some(guid) = input.source_guid {
        conn.query_row(
            "SELECT id FROM bookmarks WHERE source_guid = ?1",
            [guid],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
    } else {
        None
    };

    // Prefer global URL match when it differs from GUID match to prevent UNIQUE(url) violations.
    let existing_id = by_url.or(by_guid);
    let domain = extract_domain(input.url);

    if let Some(id) = existing_id {
        conn.execute(
            "UPDATE bookmarks
             SET title = ?1,
                 url = ?2,
                 domain = ?3,
                 icon_id = COALESCE(?4, icon_id),
                 position = ?5,
                 date_added = COALESCE(?6, date_added),
                 last_modified = COALESCE(?7, last_modified),
                 deleted_at = NULL
             WHERE id = ?8",
            params![
                input.title,
                valid_url.as_str(),
                domain,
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
            "INSERT INTO bookmarks (folder_id, title, url, domain, icon_id, source_guid, position, date_added, last_modified)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                input.folder_id,
                input.title,
                valid_url.as_str(),
                domain,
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

pub fn attach_tags(conn: &Connection, bookmark_id: i64, raw_tags: &str) -> Result<usize, AppError> {
    let mut linked = 0;
    for tag in raw_tags.split(',').map(str::trim).filter(|t| !t.is_empty()) {
        conn.execute("INSERT OR IGNORE INTO tags (name) VALUES (?1)", [tag])?;
        let tag_id: i64 = conn.query_row("SELECT id FROM tags WHERE name = ?1", [tag], |row| {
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
        .and_then(|u| {
            u.host_str()
                .map(|h| h.trim_start_matches("www.").to_string())
        })
        .unwrap_or_default()
}

pub fn count_unfiled_bookmarks(conn: &Connection) -> Result<usize, AppError> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM bookmarks WHERE folder_id IS NULL AND deleted_at IS NULL",
        [],
        |r| r.get(0),
    )?;
    Ok(count as usize)
}

pub fn count_trashed_bookmarks(conn: &Connection) -> Result<usize, AppError> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM bookmarks WHERE deleted_at IS NOT NULL",
        [],
        |r| r.get(0),
    )?;
    Ok(count as usize)
}

pub fn count_bookmarks(conn: &Connection) -> Result<(usize, usize), AppError> {
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM bookmarks WHERE deleted_at IS NULL",
        [],
        |r| r.get(0),
    )?;
    let untagged: i64 = conn.query_row(
        "SELECT COUNT(*) FROM bookmarks b
         WHERE b.deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM bookmark_tags bt WHERE bt.bookmark_id = b.id)",
        [],
        |r| r.get(0),
    )?;
    Ok((total as usize, untagged as usize))
}

pub fn list_folders(conn: &Connection) -> Result<Vec<FolderRow>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT f.id, f.parent_id, f.name, f.position, COUNT(b.id) AS bookmark_count
         FROM folders f
         LEFT JOIN bookmarks b ON b.folder_id = f.id AND b.deleted_at IS NULL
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
         JOIN bookmarks b ON b.id = bt.bookmark_id AND b.deleted_at IS NULL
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

    let folder_sql: String;
    let sql = match filter.collection {
        CollectionFilter::Recent => {
            "SELECT b.id, b.folder_id, b.title, b.url, b.domain, b.notes, CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END, i.url, b.thumbnail_id IS NOT NULL, b.date_added, b.last_modified, b.deleted_at
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             WHERE b.deleted_at IS NULL
             ORDER BY COALESCE(b.date_added, 0) DESC, b.id DESC
             LIMIT 100"
        }
        CollectionFilter::Unfiled => {
            "SELECT b.id, b.folder_id, b.title, b.url, b.domain, b.notes, CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END, i.url, b.thumbnail_id IS NOT NULL, b.date_added, b.last_modified, b.deleted_at
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             WHERE b.folder_id IS NULL AND b.deleted_at IS NULL
             ORDER BY b.position ASC, b.id ASC"
        }
        CollectionFilter::Untagged => {
            "SELECT b.id, b.folder_id, b.title, b.url, b.domain, b.notes, CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END, i.url, b.thumbnail_id IS NOT NULL, b.date_added, b.last_modified, b.deleted_at
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             WHERE b.deleted_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM bookmark_tags bt WHERE bt.bookmark_id = b.id)
             ORDER BY b.position ASC, b.id ASC"
        }
        CollectionFilter::Trash => {
            "SELECT b.id, b.folder_id, b.title, b.url, b.domain, b.notes, CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END, i.url, b.thumbnail_id IS NOT NULL, b.date_added, b.last_modified, b.deleted_at
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             WHERE b.deleted_at IS NOT NULL
             ORDER BY b.deleted_at DESC, b.id DESC"
        }
        CollectionFilter::Folder(_) => {
            let Some(ref allowed) = subtree_ids else {
                return Ok(Vec::new());
            };
            if allowed.is_empty() {
                return Ok(Vec::new());
            }
            let ids_csv = allowed
                .iter()
                .map(|id| id.to_string())
                .collect::<Vec<_>>()
                .join(",");
            folder_sql = format!(
                "SELECT b.id, b.folder_id, b.title, b.url, b.domain, b.notes, CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END, i.url, b.thumbnail_id IS NOT NULL, b.date_added, b.last_modified, b.deleted_at
                 FROM bookmarks b
                 LEFT JOIN icons i ON i.id = b.icon_id
                 WHERE b.folder_id IN ({ids_csv}) AND b.deleted_at IS NULL
                 ORDER BY b.position ASC, b.id ASC"
            );
            &folder_sql
        }
        CollectionFilter::All => {
            "SELECT b.id, b.folder_id, b.title, b.url, b.domain, b.notes, CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END, i.url, b.thumbnail_id IS NOT NULL, b.date_added, b.last_modified, b.deleted_at
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             WHERE b.deleted_at IS NULL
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

    let active_adjacency = load_active_link_adjacency(conn)?;
    let related_allowed: Option<HashSet<i64>> = filter.related_to.map(|anchor_id| {
        let mut set = HashSet::new();
        set.insert(anchor_id);
        if let Some(neighbors) = active_adjacency.get(&anchor_id) {
            set.extend(neighbors.iter().copied());
        }
        set
    });

    // Parse inline #tag, site:domain, and link-status tokens from query
    let mut required_tags: Vec<String> = filter.tags.iter().map(|t| t.to_lowercase()).collect();
    let mut required_domains: Vec<String> = filter
        .domain
        .iter()
        .map(|d| d.trim().to_lowercase())
        .filter(|d| !d.is_empty())
        .collect();
    let mut require_linked = false;
    let mut require_unlinked = false;
    let mut require_broken_links = false;
    let mut text_terms: Vec<String> = Vec::new();

    for token in filter.query.split_whitespace() {
        let lower = token.to_lowercase();
        if lower == "is:linked" {
            require_linked = true;
        } else if lower == "is:unlinked" {
            require_unlinked = true;
        } else if lower == "has:broken-links" {
            require_broken_links = true;
        } else if let Some(tag) = token.strip_prefix('#') {
            if !tag.is_empty() {
                required_tags.push(tag.to_lowercase());
            }
        } else if let Some(dom) = token.strip_prefix("site:") {
            if !dom.is_empty() {
                required_domains.push(dom.to_lowercase());
            }
        } else {
            text_terms.push(lower);
        }
    }

    let active_ids: Option<HashSet<i64>> = if require_broken_links {
        let mut s = HashSet::new();
        let mut id_stmt = conn.prepare("SELECT id FROM bookmarks WHERE deleted_at IS NULL")?;
        let id_rows = id_stmt.query_map([], |row| row.get::<_, i64>(0))?;
        for r in id_rows {
            s.insert(r?);
        }
        Some(s)
    } else {
        None
    };

    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |row| {
        let id: i64 = row.get(0)?;
        let folder_id: Option<i64> = row.get(1)?;
        let title: String = row.get(2)?;
        let url: String = row.get(3)?;
        let domain: String = row.get(4)?;
        let notes: String = row.get(5)?;
        let icon_id: Option<i64> = row.get(6)?;
        let icon_url: Option<String> = row.get(7)?;
        let has_thumbnail: bool = row.get(8)?;
        let date_added: Option<i64> = row.get(9)?;
        let last_modified: Option<i64> = row.get(10)?;
        let deleted_at: Option<i64> = row.get(11)?;
        Ok((
            id,
            folder_id,
            title,
            url,
            domain,
            notes,
            icon_id,
            icon_url,
            has_thumbnail,
            date_added,
            last_modified,
            deleted_at,
        ))
    })?;

    let mut result = Vec::new();
    for row in rows {
        let (
            id,
            folder_id,
            title,
            url,
            domain,
            notes,
            icon_id,
            icon_url,
            has_thumbnail,
            date_added,
            last_modified,
            deleted_at,
        ) = row?;

        let tags = tags_by_bookmark.remove(&id).unwrap_or_default();
        let link_count = if deleted_at.is_some() {
            0
        } else {
            active_adjacency.get(&id).map_or(0, HashSet::len)
        };

        if let Some(ref allowed) = related_allowed
            && !allowed.contains(&id)
        {
            continue;
        }

        if require_linked && link_count == 0 {
            continue;
        }
        if require_unlinked && link_count > 0 {
            continue;
        }
        if let Some(ref active) = active_ids {
            let has_broken = extract_note_bookmark_ids(&notes)
                .into_iter()
                .any(|tid| !active.contains(&tid));
            if !has_broken {
                continue;
            }
        }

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
            let notes_l = notes.to_lowercase();
            let path_l = folder_path.to_lowercase();
            let tags_l = tags.iter().map(|t| t.to_lowercase()).collect::<Vec<_>>();
            let matches_all = text_terms.iter().all(|term| {
                title_l.contains(term)
                    || url_l.contains(term)
                    || notes_l.contains(term)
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
            notes,
            icon_id,
            icon_uri: icon_url,
            has_thumbnail,
            date_added,
            last_modified,
            deleted_at,
            link_count,
            tags,
        });
    }

    Ok(result)
}

pub fn get_icon_by_id(
    conn: &Connection,
    icon_id: i64,
) -> Result<Option<(String, Vec<u8>)>, AppError> {
    let row: Option<(Option<String>, Option<Vec<u8>>)> = conn
        .query_row(
            "SELECT mime, data FROM icons WHERE id = ?1",
            [icon_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(match row {
        Some((Some(mime), Some(data))) => Some((mime, data)),
        _ => None,
    })
}

pub fn get_bookmark_thumbnail(
    conn: &Connection,
    bookmark_id: i64,
) -> Result<Option<String>, AppError> {
    let uri: Option<String> = conn
        .query_row(
            "SELECT th.uri
             FROM bookmarks b
             JOIN thumbnails th ON th.id = b.thumbnail_id
             WHERE b.id = ?1",
            [bookmark_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(uri)
}

pub fn add_tag_to_bookmark(conn: &Connection, bookmark_id: i64, tag: &str) -> Result<(), AppError> {
    let trimmed = tag.trim().trim_start_matches('#');
    if trimmed.is_empty() {
        return Ok(());
    }
    conn.execute("INSERT OR IGNORE INTO tags (name) VALUES (?1)", [trimmed])?;
    let tag_id: i64 = conn.query_row("SELECT id FROM tags WHERE name = ?1", [trimmed], |r| {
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
    prune_orphans(conn)?;
    let _ = conn.execute_batch("PRAGMA incremental_vacuum;");
    Ok(())
}

fn normalize_link_pair(a: i64, b: i64) -> Result<(i64, i64), AppError> {
    if a == b {
        return Err(AppError::InvalidInput(
            "Cannot link a bookmark to itself".to_string(),
        ));
    }
    Ok((a.min(b), a.max(b)))
}

const BOOKMARK_LINK_PREFIX: &str = "evermark://bookmark/";

fn parse_fence_line(line: &str) -> Option<(u8, usize, bool, bool)> {
    let trimmed = line.trim_start();
    let bytes = trimmed.as_bytes();
    let first = *bytes.first()?;
    if first != b'`' && first != b'~' {
        return None;
    }
    let count = bytes.iter().take_while(|&&b| b == first).count();
    if count < 3 {
        return None;
    }
    let suffix = &trimmed[count..];
    let is_closing_only = suffix.trim().is_empty();
    let has_backtick_info = first == b'`' && suffix.contains('`');
    Some((first, count, is_closing_only, has_backtick_info))
}

fn strip_inline_code_spans(line: &str) -> String {
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let run_start = i;
            while i < bytes.len() && bytes[i] == b'`' {
                i += 1;
            }
            let run_len = i - run_start;
            // Search ahead for an exact-length closing backtick run.
            let mut j = i;
            let mut close_end = None;
            while j < bytes.len() {
                if bytes[j] == b'`' {
                    let close_start = j;
                    while j < bytes.len() && bytes[j] == b'`' {
                        j += 1;
                    }
                    if j - close_start == run_len {
                        close_end = Some(j);
                        break;
                    }
                } else {
                    j += 1;
                }
            }
            if let Some(end) = close_end {
                i = end;
            } else {
                out.push_str(&line[run_start..i]);
            }
        } else {
            let ch_len = line[i..].chars().next().map_or(1, char::len_utf8);
            out.push_str(&line[i..i + ch_len]);
            i += ch_len;
        }
    }
    out
}

pub fn extract_note_bookmark_ids(notes: &str) -> Vec<i64> {
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    let mut fence: Option<(u8, usize)> = None;

    for line in notes.lines() {
        if let Some((open_ch, open_len)) = fence {
            if let Some((ch, len, is_closing_only, _)) = parse_fence_line(line)
                && ch == open_ch
                && len >= open_len
                && is_closing_only
            {
                fence = None;
            }
            continue;
        }
        if let Some((ch, len, _, has_backtick_info)) = parse_fence_line(line)
            && !(ch == b'`' && has_backtick_info)
        {
            fence = Some((ch, len));
            continue;
        }

        let plain = strip_inline_code_spans(line);

        let mut rest = plain.as_str();
        while let Some(pos) = rest.find(BOOKMARK_LINK_PREFIX) {
            let after = &rest[pos + BOOKMARK_LINK_PREFIX.len()..];
            let digit_len = after.bytes().take_while(|b| b.is_ascii_digit()).count();
            if digit_len > 0 {
                if let Ok(id) = after[..digit_len].parse::<i64>()
                    && id > 0
                    && seen.insert(id)
                {
                    ids.push(id);
                }
                rest = &after[digit_len..];
            } else {
                rest = after;
            }
        }
    }

    ids
}

fn sync_bookmark_note_links(conn: &Connection, from_id: i64, notes: &str) -> Result<(), AppError> {
    conn.execute(
        "DELETE FROM bookmark_note_links WHERE from_id = ?1",
        [from_id],
    )?;
    let now = now_micros();
    for target_id in extract_note_bookmark_ids(notes) {
        if target_id == from_id {
            continue;
        }
        conn.execute(
            "INSERT OR IGNORE INTO bookmark_note_links (from_id, to_id, created_at)
             SELECT ?1, id, ?3 FROM bookmarks WHERE id = ?2",
            params![from_id, target_id, now],
        )?;
    }
    Ok(())
}

pub fn get_bookmark_link_statuses(
    conn: &Connection,
    ids: &[i64],
) -> Result<HashMap<i64, String>, AppError> {
    let mut unique_ids = Vec::new();
    let mut seen = HashSet::new();
    for &id in ids {
        if id > 0 && seen.insert(id) {
            unique_ids.push(id);
        }
    }
    if unique_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let mut statuses: HashMap<i64, String> = unique_ids
        .iter()
        .map(|&id| (id, "missing".to_string()))
        .collect();

    let placeholders: Vec<String> = (1..=unique_ids.len()).map(|i| format!("?{i}")).collect();
    let sql = format!(
        "SELECT id, deleted_at FROM bookmarks WHERE id IN ({})",
        placeholders.join(", ")
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(unique_ids.iter()), |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, Option<i64>>(1)?))
    })?;
    for row in rows {
        let (id, deleted_at) = row?;
        let state = if deleted_at.is_some() {
            "trashed"
        } else {
            "active"
        };
        statuses.insert(id, state.to_string());
    }
    Ok(statuses)
}

fn load_active_link_adjacency(conn: &Connection) -> Result<HashMap<i64, HashSet<i64>>, AppError> {
    let mut adj: HashMap<i64, HashSet<i64>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT bl.source_id, bl.target_id
             FROM bookmark_links bl
             JOIN bookmarks b1 ON b1.id = bl.source_id AND b1.deleted_at IS NULL
             JOIN bookmarks b2 ON b2.id = bl.target_id AND b2.deleted_at IS NULL",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))?;
        for pair in rows {
            let (a, b) = pair?;
            adj.entry(a).or_default().insert(b);
            adj.entry(b).or_default().insert(a);
        }
    }
    {
        let mut stmt = conn.prepare(
            "SELECT nl.from_id, nl.to_id
             FROM bookmark_note_links nl
             JOIN bookmarks b1 ON b1.id = nl.from_id AND b1.deleted_at IS NULL
             JOIN bookmarks b2 ON b2.id = nl.to_id AND b2.deleted_at IS NULL",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))?;
        for pair in rows {
            let (a, b) = pair?;
            adj.entry(a).or_default().insert(b);
            adj.entry(b).or_default().insert(a);
        }
    }
    Ok(adj)
}

fn strip_evermark_links(notes: &str) -> String {
    let mut out = String::with_capacity(notes.len());
    let mut rest = notes;
    while let Some(pos) = rest.find(BOOKMARK_LINK_PREFIX) {
        out.push_str(&rest[..pos]);
        let after = &rest[pos + BOOKMARK_LINK_PREFIX.len()..];
        let digits = after.bytes().take_while(|b| b.is_ascii_digit()).count();
        rest = &after[digits..];
    }
    out.push_str(rest);
    out
}

fn contains_term_with_boundaries(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut start = 0;
    while let Some(rel) = haystack[start..].find(needle) {
        let pos = start + rel;
        let before_ok = haystack[..pos]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric());
        let after_pos = pos + needle.len();
        let after_ok = haystack[after_pos..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_alphanumeric());
        if before_ok && after_ok {
            return true;
        }
        start = pos + needle.len();
    }
    false
}

pub fn suggest_bookmark_links(
    conn: &Connection,
    bookmark_id: i64,
    limit: usize,
) -> Result<Vec<SuggestedLinkRow>, AppError> {
    let max_results = limit.clamp(1, 20);
    let current: Option<(String, String, String)> = conn
        .query_row(
            "SELECT url, domain, notes FROM bookmarks WHERE id = ?1 AND deleted_at IS NULL",
            [bookmark_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((_cur_url, cur_domain, cur_notes)) = current else {
        return Ok(Vec::new());
    };

    let adj = load_active_link_adjacency(conn)?;
    let mut excluded: HashSet<i64> = adj.get(&bookmark_id).cloned().unwrap_or_default();
    excluded.insert(bookmark_id);

    let mut tags_stmt = conn.prepare(
        "SELECT bt.bookmark_id, t.name
         FROM bookmark_tags bt
         JOIN tags t ON t.id = bt.tag_id",
    )?;
    let mut tags_by_bm: HashMap<i64, HashSet<String>> = HashMap::new();
    let tag_rows = tags_stmt.query_map([], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
    })?;
    for pair in tag_rows {
        let (bid, name) = pair?;
        tags_by_bm
            .entry(bid)
            .or_default()
            .insert(name.to_lowercase());
    }
    let cur_tags = tags_by_bm.remove(&bookmark_id).unwrap_or_default();
    let notes_lower = strip_evermark_links(&cur_notes).to_lowercase();

    let mut stmt = conn.prepare(
        "SELECT b.id, b.title, b.url, b.domain,
                CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END,
                i.url, COALESCE(b.last_modified, b.date_added, 0)
         FROM bookmarks b
         LEFT JOIN icons i ON i.id = b.icon_id
         WHERE b.deleted_at IS NULL AND b.id != ?1",
    )?;
    let rows = stmt.query_map([bookmark_id], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, Option<i64>>(4)?,
            row.get::<_, Option<String>>(5)?,
            row.get::<_, i64>(6)?,
        ))
    })?;

    let mut scored: Vec<(i32, i64, SuggestedLinkRow)> = Vec::new();
    for row in rows {
        let (id, title, url, domain, icon_id, icon_uri, sort_ts) = row?;
        if excluded.contains(&id) {
            continue;
        }

        let mut score = 0i32;
        let title_trimmed = title.trim();
        let title_l = title_trimmed.to_lowercase();
        let url_l = url.trim().to_lowercase();

        let mentioned_url = url_l.len() >= 8 && notes_lower.contains(&url_l);
        let mentioned_title = title_l.chars().count() >= 4
            && !title_l.chars().all(|c| c.is_ascii_digit())
            && contains_term_with_boundaries(&notes_lower, &title_l);
        let is_mentioned = mentioned_url || mentioned_title;
        if is_mentioned {
            score += 100;
        }

        let shared_tags = if let Some(cand_tags) = tags_by_bm.get(&id) {
            cur_tags.intersection(cand_tags).count()
        } else {
            0
        };
        if shared_tags > 0 {
            score += (shared_tags as i32) * 25;
        }

        let same_domain = !cur_domain.is_empty() && domain.eq_ignore_ascii_case(&cur_domain);
        if same_domain {
            score += 15;
        }

        if score == 0 {
            continue;
        }

        let reason = if is_mentioned {
            "Mentioned in notes".to_string()
        } else if shared_tags == 1 {
            "1 shared tag".to_string()
        } else if shared_tags > 1 {
            format!("{shared_tags} shared tags")
        } else {
            "Same domain".to_string()
        };

        scored.push((
            score,
            sort_ts,
            SuggestedLinkRow {
                id,
                title,
                url,
                domain,
                icon_id,
                icon_uri,
                reason,
                score,
            },
        ));
    }

    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.2.id.cmp(&b.2.id))
    });
    scored.truncate(max_results);
    Ok(scored.into_iter().map(|(_, _, item)| item).collect())
}

pub fn get_bookmark_neighborhood(
    conn: &Connection,
    center_id: i64,
    depth: u8,
    max_nodes: usize,
) -> Result<BookmarkNeighborhoodGraph, AppError> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT id FROM bookmarks WHERE id = ?1 AND deleted_at IS NULL",
            [center_id],
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Ok(BookmarkNeighborhoodGraph {
            center_id,
            nodes: Vec::new(),
            edges: Vec::new(),
        });
    }

    let max_depth = depth.clamp(1, 2);
    let cap = max_nodes.clamp(1, 48);
    let adj = load_active_link_adjacency(conn)?;

    let mut hop_map: HashMap<i64, u8> = HashMap::new();
    let mut selected_ids: Vec<i64> = Vec::new();
    hop_map.insert(center_id, 0);
    selected_ids.push(center_id);

    let mut hop1_ids: Vec<i64> = adj
        .get(&center_id)
        .map(|s| s.iter().copied().collect())
        .unwrap_or_default();
    hop1_ids.sort_by(|a, b| {
        let deg_a = adj.get(a).map_or(0, HashSet::len);
        let deg_b = adj.get(b).map_or(0, HashSet::len);
        deg_b.cmp(&deg_a).then_with(|| a.cmp(b))
    });
    for nid in hop1_ids {
        if selected_ids.len() >= cap {
            break;
        }
        if hop_map.insert(nid, 1).is_none() {
            selected_ids.push(nid);
        }
    }

    if max_depth >= 2 && selected_ids.len() < cap {
        let hop1_set: HashSet<i64> = selected_ids
            .iter()
            .copied()
            .filter(|&id| id != center_id)
            .collect();
        let mut hop2_counts: HashMap<i64, usize> = HashMap::new();
        for &h1 in &hop1_set {
            if let Some(neighbors) = adj.get(&h1) {
                for &nid in neighbors {
                    if !hop_map.contains_key(&nid) {
                        *hop2_counts.entry(nid).or_insert(0) += 1;
                    }
                }
            }
        }
        let mut hop2_candidates: Vec<(i64, usize, usize)> = hop2_counts
            .into_iter()
            .map(|(nid, bridge_count)| {
                let deg = adj.get(&nid).map_or(0, HashSet::len);
                (nid, bridge_count, deg)
            })
            .collect();
        hop2_candidates.sort_by(|a, b| {
            b.1.cmp(&a.1)
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| a.0.cmp(&b.0))
        });
        for (nid, _, _) in hop2_candidates {
            if selected_ids.len() >= cap {
                break;
            }
            if hop_map.insert(nid, 2).is_none() {
                selected_ids.push(nid);
            }
        }
    }

    let placeholders: Vec<String> = (1..=selected_ids.len()).map(|i| format!("?{i}")).collect();
    let in_clause = placeholders.join(", ");

    let mut tags_by_bm: HashMap<i64, Vec<String>> = HashMap::new();
    {
        let sql = format!(
            "SELECT bt.bookmark_id, t.name
             FROM bookmark_tags bt
             JOIN tags t ON t.id = bt.tag_id
             WHERE bt.bookmark_id IN ({in_clause})
             ORDER BY t.name COLLATE NOCASE ASC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(selected_ids.iter()), |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        for pair in rows {
            let (bid, name) = pair?;
            tags_by_bm.entry(bid).or_default().push(name);
        }
    }

    let mut nodes: Vec<GraphNode> = Vec::with_capacity(selected_ids.len());
    {
        let sql = format!(
            "SELECT b.id, b.title, b.url, b.domain,
                    CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END,
                    i.url
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             WHERE b.id IN ({in_clause})"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(selected_ids.iter()), |row| {
            let id: i64 = row.get(0)?;
            Ok(GraphNode {
                id,
                title: row.get(1)?,
                url: row.get(2)?,
                domain: row.get(3)?,
                icon_id: row.get(4)?,
                icon_uri: row.get(5)?,
                hop: *hop_map.get(&id).unwrap_or(&2),
                link_count: adj.get(&id).map_or(0, HashSet::len),
                tags: tags_by_bm.remove(&id).unwrap_or_default(),
            })
        })?;
        for r in rows {
            nodes.push(r?);
        }
    }
    nodes.sort_by(|a, b| {
        a.hop
            .cmp(&b.hop)
            .then_with(|| b.link_count.cmp(&a.link_count))
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut edge_map: HashMap<(i64, i64), GraphEdge> = HashMap::new();
    {
        let sql = format!(
            "SELECT from_id, to_id
             FROM bookmark_note_links
             WHERE from_id IN ({in_clause}) AND to_id IN ({in_clause})"
        );
        let mut stmt = conn.prepare(&sql)?;
        let params: Vec<i64> = selected_ids.to_vec();
        let rows = stmt.query_map(rusqlite::params_from_iter(params.iter()), |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })?;
        for pair in rows {
            let (from_id, to_id) = pair?;
            edge_map.insert(
                (from_id, to_id),
                GraphEdge {
                    source: from_id,
                    target: to_id,
                    is_manual: false,
                    in_note: true,
                },
            );
        }
    }
    {
        let sql = format!(
            "SELECT source_id, target_id
             FROM bookmark_links
             WHERE source_id IN ({in_clause}) AND target_id IN ({in_clause})"
        );
        let mut stmt = conn.prepare(&sql)?;
        let params: Vec<i64> = selected_ids.to_vec();
        let rows = stmt.query_map(rusqlite::params_from_iter(params.iter()), |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })?;
        for pair in rows {
            let (a, b) = pair?;
            if let Some(edge) = edge_map.get_mut(&(a, b)) {
                edge.is_manual = true;
            } else if let Some(edge) = edge_map.get_mut(&(b, a)) {
                edge.is_manual = true;
            } else {
                edge_map.insert(
                    (a, b),
                    GraphEdge {
                        source: a,
                        target: b,
                        is_manual: true,
                        in_note: false,
                    },
                );
            }
        }
    }
    let mut edges: Vec<GraphEdge> = edge_map.into_values().collect();
    edges.sort_by(|a, b| {
        a.source
            .cmp(&b.source)
            .then_with(|| a.target.cmp(&b.target))
    });

    Ok(BookmarkNeighborhoodGraph {
        center_id,
        nodes,
        edges,
    })
}

pub fn list_bookmark_links(
    conn: &Connection,
    bookmark_id: i64,
) -> Result<Vec<LinkedBookmarkRow>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT b.id, b.title, b.url, b.domain,
                CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END,
                i.url, b.deleted_at,
                agg.is_manual, agg.in_note, agg.mentioned_by
         FROM (
             SELECT other_id,
                    MAX(is_manual) AS is_manual,
                    MAX(in_note) AS in_note,
                    MAX(mentioned_by) AS mentioned_by,
                    MAX(created_at) AS created_at
             FROM (
                 SELECT CASE WHEN bl.source_id = ?1 THEN bl.target_id ELSE bl.source_id END AS other_id,
                        1 AS is_manual,
                        0 AS in_note,
                        0 AS mentioned_by,
                        bl.created_at AS created_at
                 FROM bookmark_links bl
                 WHERE bl.source_id = ?1 OR bl.target_id = ?1
                 UNION ALL
                 SELECT nl.to_id AS other_id,
                        0 AS is_manual,
                        1 AS in_note,
                        0 AS mentioned_by,
                        nl.created_at AS created_at
                 FROM bookmark_note_links nl
                 WHERE nl.from_id = ?1
                 UNION ALL
                 SELECT nl.from_id AS other_id,
                        0 AS is_manual,
                        0 AS in_note,
                        1 AS mentioned_by,
                        nl.created_at AS created_at
                 FROM bookmark_note_links nl
                 WHERE nl.to_id = ?1
             )
             GROUP BY other_id
         ) agg
         JOIN bookmarks b ON b.id = agg.other_id
         LEFT JOIN icons i ON i.id = b.icon_id
         WHERE b.deleted_at IS NULL
         ORDER BY agg.created_at DESC, b.title COLLATE NOCASE ASC, b.id ASC",
    )?;
    let rows = stmt.query_map([bookmark_id], |row| {
        Ok(LinkedBookmarkRow {
            id: row.get(0)?,
            title: row.get(1)?,
            url: row.get(2)?,
            domain: row.get(3)?,
            icon_id: row.get(4)?,
            icon_uri: row.get(5)?,
            deleted_at: row.get(6)?,
            is_manual: row.get::<_, i64>(7)? != 0,
            in_note: row.get::<_, i64>(8)? != 0,
            mentioned_by: row.get::<_, i64>(9)? != 0,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn add_bookmark_link(
    conn: &Connection,
    bookmark_id: i64,
    other_bookmark_id: i64,
) -> Result<(), AppError> {
    let (source_id, target_id) = normalize_link_pair(bookmark_id, other_bookmark_id)?;
    let active_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM bookmarks WHERE id IN (?1, ?2) AND deleted_at IS NULL",
        params![source_id, target_id],
        |r| r.get(0),
    )?;
    if active_count != 2 {
        return Err(AppError::InvalidInput(
            "Both bookmarks must exist and not be in Trash".to_string(),
        ));
    }
    conn.execute(
        "INSERT OR IGNORE INTO bookmark_links (source_id, target_id, created_at)
         VALUES (?1, ?2, ?3)",
        params![source_id, target_id, now_micros()],
    )?;
    Ok(())
}

pub fn remove_bookmark_link(
    conn: &Connection,
    bookmark_id: i64,
    other_bookmark_id: i64,
) -> Result<(), AppError> {
    if bookmark_id == other_bookmark_id {
        return Ok(());
    }
    let (source_id, target_id) = normalize_link_pair(bookmark_id, other_bookmark_id)?;
    conn.execute(
        "DELETE FROM bookmark_links WHERE source_id = ?1 AND target_id = ?2",
        params![source_id, target_id],
    )?;
    Ok(())
}

pub fn search_linkable_bookmarks(
    conn: &Connection,
    bookmark_id: i64,
    query: &str,
    limit: usize,
) -> Result<Vec<LinkedBookmarkRow>, AppError> {
    let max_results = limit.clamp(1, 50);
    let terms: Vec<String> = query.split_whitespace().map(|t| t.to_lowercase()).collect();
    let mut stmt = conn.prepare(
        "SELECT b.id, b.title, b.url, b.domain,
                CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END,
                i.url, b.deleted_at
         FROM bookmarks b
         LEFT JOIN icons i ON i.id = b.icon_id
         WHERE b.deleted_at IS NULL
           AND b.id != ?1
           AND NOT EXISTS (
               SELECT 1 FROM bookmark_links bl
               WHERE (bl.source_id = ?1 AND bl.target_id = b.id)
                  OR (bl.target_id = ?1 AND bl.source_id = b.id)
           )
         ORDER BY COALESCE(b.last_modified, b.date_added, 0) DESC,
                  b.title COLLATE NOCASE ASC,
                  b.id ASC",
    )?;
    let rows = stmt.query_map([bookmark_id], |row| {
        Ok(LinkedBookmarkRow {
            id: row.get(0)?,
            title: row.get(1)?,
            url: row.get(2)?,
            domain: row.get(3)?,
            icon_id: row.get(4)?,
            icon_uri: row.get(5)?,
            deleted_at: row.get(6)?,
            is_manual: false,
            in_note: false,
            mentioned_by: false,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let item = row?;
        if !terms.is_empty() {
            let title_l = item.title.to_lowercase();
            let url_l = item.url.to_lowercase();
            let domain_l = item.domain.to_lowercase();
            if !terms.iter().all(|term| {
                title_l.contains(term) || url_l.contains(term) || domain_l.contains(term)
            }) {
                continue;
            }
        }
        out.push(item);
        if out.len() >= max_results {
            break;
        }
    }
    Ok(out)
}

pub fn search_note_link_bookmarks(
    conn: &Connection,
    exclude_bookmark_id: Option<i64>,
    query: &str,
    limit: usize,
) -> Result<Vec<LinkedBookmarkRow>, AppError> {
    let max_results = limit.clamp(1, 50);
    let terms: Vec<String> = query.split_whitespace().map(|t| t.to_lowercase()).collect();
    let mut stmt = conn.prepare(
        "SELECT b.id, b.title, b.url, b.domain,
                CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END,
                i.url, b.deleted_at
         FROM bookmarks b
         LEFT JOIN icons i ON i.id = b.icon_id
         WHERE b.deleted_at IS NULL
           AND (?1 IS NULL OR b.id != ?1)
         ORDER BY COALESCE(b.last_modified, b.date_added, 0) DESC,
                  b.title COLLATE NOCASE ASC,
                  b.id ASC",
    )?;
    let rows = stmt.query_map([exclude_bookmark_id], |row| {
        Ok(LinkedBookmarkRow {
            id: row.get(0)?,
            title: row.get(1)?,
            url: row.get(2)?,
            domain: row.get(3)?,
            icon_id: row.get(4)?,
            icon_uri: row.get(5)?,
            deleted_at: row.get(6)?,
            is_manual: false,
            in_note: false,
            mentioned_by: false,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let item = row?;
        if !terms.is_empty() {
            let title_l = item.title.to_lowercase();
            let url_l = item.url.to_lowercase();
            let domain_l = item.domain.to_lowercase();
            if !terms.iter().all(|term| {
                title_l.contains(term) || url_l.contains(term) || domain_l.contains(term)
            }) {
                continue;
            }
        }
        out.push(item);
        if out.len() >= max_results {
            break;
        }
    }
    Ok(out)
}

fn now_micros() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_micros() as i64)
        .unwrap_or(0)
}

pub(crate) fn validate_bookmark_url(raw: &str) -> Result<String, AppError> {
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

    let updated = conn.execute(
        "UPDATE bookmarks SET icon_id = ?1 WHERE domain = ?2 COLLATE NOCASE AND icon_id IS NULL",
        params![icon_id, target_domain],
    )?;
    Ok(updated)
}

type ExistingBookmarkMeta = (String, String, String, Option<i64>, Option<i64>);

#[allow(clippy::too_many_arguments)]
pub fn enrich_bookmark_metadata(
    conn: &Connection,
    id: i64,
    expected_url: &str,
    replace_title_if: Option<&str>,
    title: Option<&str>,
    notes: Option<&str>,
    icon_uri: Option<&str>,
    thumbnail_uri: Option<&str>,
) -> Result<bool, AppError> {
    let existing: Option<ExistingBookmarkMeta> = conn
        .query_row(
            "SELECT title, url, notes, icon_id, thumbnail_id FROM bookmarks WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let Some((current_title, current_url, current_notes, current_icon_id, current_thumbnail_id)) =
        existing
    else {
        return Ok(false);
    };

    if current_url != expected_url {
        return Ok(false);
    }

    let can_replace_title = current_title.trim().is_empty()
        || replace_title_if.is_some_and(|generated| current_title == generated);
    let (next_title, title_changed) = if can_replace_title {
        match title.map(str::trim).filter(|s| !s.is_empty()) {
            Some(t) if t != current_title => (t.to_string(), true),
            _ => (current_title, false),
        }
    } else {
        (current_title, false)
    };

    let (next_notes, notes_changed) = if current_notes.trim().is_empty() {
        match notes.map(str::trim).filter(|s| !s.is_empty()) {
            Some(n) => (n.to_string(), true),
            None => (current_notes, false),
        }
    } else {
        (current_notes, false)
    };

    let (next_icon_id, icon_changed) = if current_icon_id.is_none() {
        match icon_uri.map(str::trim).filter(|s| !s.is_empty()) {
            Some(uri) => {
                let iid = get_or_insert_icon(conn, uri)?;
                (iid, iid.is_some())
            }
            None => (None, false),
        }
    } else {
        (current_icon_id, false)
    };

    let (next_thumbnail_id, thumb_changed) = if current_thumbnail_id.is_none() {
        match thumbnail_uri.map(str::trim).filter(|s| !s.is_empty()) {
            Some(uri) => {
                let tid = get_or_insert_thumbnail(conn, uri)?;
                (tid, tid.is_some())
            }
            None => (None, false),
        }
    } else {
        (current_thumbnail_id, false)
    };

    if !title_changed && !notes_changed && !icon_changed && !thumb_changed {
        return Ok(false);
    }

    let now = now_micros();
    conn.execute(
        "UPDATE bookmarks
         SET title = ?1, notes = ?2, icon_id = ?3, thumbnail_id = ?4, last_modified = ?5
         WHERE id = ?6",
        params![
            next_title,
            next_notes,
            next_icon_id,
            next_thumbnail_id,
            now,
            id
        ],
    )?;

    if icon_changed && let Some(iid) = next_icon_id {
        propagate_icon_to_host_missing(conn, &current_url, iid)?;
    }

    Ok(true)
}

pub fn update_bookmark(
    conn: &Connection,
    id: i64,
    input: &UpdateBookmarkInput,
) -> Result<usize, AppError> {
    let valid_url = validate_bookmark_url(&input.url)?;
    conn.execute_batch("SAVEPOINT update_bookmark;")?;
    let res = (|| -> Result<usize, AppError> {
        let duplicate: Option<(i64, Option<i64>)> = conn
            .query_row(
                "SELECT id, deleted_at FROM bookmarks WHERE url = ?1 AND id != ?2",
                params![valid_url, id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((dup_id, deleted_at)) = duplicate {
            if deleted_at.is_none() {
                return Err(AppError::InvalidInput(
                    "A bookmark with this URL already exists.".to_string(),
                ));
            }
            conn.execute("DELETE FROM bookmarks WHERE id = ?1", [dup_id])?;
        }

        let (existing_notes, existing_icon_id, existing_thumbnail_id): (
            String,
            Option<i64>,
            Option<i64>,
        ) = conn
            .query_row(
                "SELECT notes, icon_id, thumbnail_id FROM bookmarks WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .unwrap_or_else(|| (String::new(), None, None));

        let notes = match &input.notes {
            Some(s) => s.trim().to_string(),
            None => existing_notes,
        };
        let icon_id = match &input.icon_uri {
            None => existing_icon_id,
            Some(None) => None,
            Some(Some(raw)) => match Some(raw.trim()).filter(|s| !s.is_empty()) {
                Some(uri) => get_or_insert_icon(conn, uri)?,
                None => None,
            },
        };
        let thumbnail_id = match &input.thumbnail_uri {
            None => existing_thumbnail_id,
            Some(None) => None,
            Some(Some(raw)) => match Some(raw.trim()).filter(|s| !s.is_empty()) {
                Some(uri) => get_or_insert_thumbnail(conn, uri)?,
                None => None,
            },
        };
        let now = now_micros();
        let domain = extract_domain(&valid_url);
        conn.execute(
            "UPDATE bookmarks
             SET title = ?1, url = ?2, domain = ?3, notes = ?4, folder_id = ?5, icon_id = ?6, thumbnail_id = ?7, last_modified = ?8
             WHERE id = ?9",
            params![
                input.title.trim(),
                valid_url,
                domain,
                notes,
                input.folder_id,
                icon_id,
                thumbnail_id,
                now,
                id
            ],
        )?;
        if input.notes.is_some() {
            sync_bookmark_note_links(conn, id, &notes)?;
        }
        let propagated = match (input.icon_uri.is_some(), icon_id) {
            (true, Some(iid)) => propagate_icon_to_host_missing(conn, &valid_url, iid)?,
            _ => 0,
        };
        Ok(propagated)
    })();
    let propagated = match res {
        Ok(p) => {
            if let Err(err) = conn.execute_batch("RELEASE SAVEPOINT update_bookmark;") {
                let _ = conn.execute_batch(
                    "ROLLBACK TO SAVEPOINT update_bookmark; RELEASE SAVEPOINT update_bookmark;",
                );
                return Err(err.into());
            }
            p
        }
        Err(err) => {
            let _ = conn.execute_batch(
                "ROLLBACK TO SAVEPOINT update_bookmark; RELEASE SAVEPOINT update_bookmark;",
            );
            return Err(err);
        }
    };
    prune_orphans(conn)?;
    let _ = conn.execute_batch("PRAGMA incremental_vacuum;");
    Ok(propagated)
}

pub fn find_host_icon_id(conn: &Connection, host_url: &str) -> Result<Option<i64>, AppError> {
    let target_domain = extract_domain(host_url);
    if target_domain.is_empty() {
        return Ok(None);
    }

    conn.query_row(
        "SELECT icon_id
         FROM bookmarks
         WHERE domain = ?1 COLLATE NOCASE AND icon_id IS NOT NULL AND deleted_at IS NULL
         ORDER BY id DESC
         LIMIT 1",
        [target_domain],
        |row| row.get(0),
    )
    .optional()
    .map_err(AppError::from)
}

pub fn create_bookmark(conn: &Connection, input: &CreateBookmarkInput) -> Result<i64, AppError> {
    let valid_url = validate_bookmark_url(&input.url)?;
    conn.execute_batch("SAVEPOINT create_bookmark;")?;
    let res = (|| -> Result<i64, AppError> {
        let duplicate: Option<(i64, Option<i64>)> = conn
            .query_row(
                "SELECT id, deleted_at FROM bookmarks WHERE url = ?1",
                [&valid_url],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((dup_id, deleted_at)) = duplicate {
            if deleted_at.is_none() {
                return Err(AppError::InvalidInput(
                    "A bookmark with this URL already exists.".to_string(),
                ));
            }
            conn.execute("DELETE FROM bookmarks WHERE id = ?1", [dup_id])?;
        }

        let icon_id = match input
            .icon_uri
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(uri) => get_or_insert_icon(conn, uri)?,
            None => find_host_icon_id(conn, &valid_url)?,
        };
        let thumbnail_id = match input
            .thumbnail_uri
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(uri) => get_or_insert_thumbnail(conn, uri)?,
            None => None,
        };
        let now = now_micros();
        let domain = extract_domain(&valid_url);
        let title = if input.title.trim().is_empty() {
            domain.clone()
        } else {
            input.title.trim().to_string()
        };
        let notes = input
            .notes
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        conn.execute(
            "INSERT INTO bookmarks (folder_id, title, url, domain, notes, icon_id, thumbnail_id, position, date_added, last_modified)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9)",
            params![
                input.folder_id,
                title,
                valid_url,
                domain,
                notes,
                icon_id,
                thumbnail_id,
                now,
                now
            ],
        )?;
        let id = conn.last_insert_rowid();
        if !notes.is_empty() {
            sync_bookmark_note_links(conn, id, &notes)?;
        }
        for tag in &input.tags {
            add_tag_to_bookmark(conn, id, tag)?;
        }
        if let Some(iid) = icon_id {
            let _ = propagate_icon_to_host_missing(conn, &valid_url, iid)?;
        }
        Ok(id)
    })();
    match res {
        Ok(id) => {
            if let Err(err) = conn.execute_batch("RELEASE SAVEPOINT create_bookmark;") {
                let _ = conn.execute_batch(
                    "ROLLBACK TO SAVEPOINT create_bookmark; RELEASE SAVEPOINT create_bookmark;",
                );
                return Err(err.into());
            }
            Ok(id)
        }
        Err(err) => {
            let _ = conn.execute_batch(
                "ROLLBACK TO SAVEPOINT create_bookmark; RELEASE SAVEPOINT create_bookmark;",
            );
            Err(err)
        }
    }
}

pub fn delete_bookmark(conn: &Connection, id: i64) -> Result<(), AppError> {
    let now = now_micros();
    conn.execute(
        "UPDATE bookmarks SET deleted_at = ?1, last_modified = ?1 WHERE id = ?2 AND deleted_at IS NULL",
        params![now, id],
    )?;
    Ok(())
}

pub fn restore_bookmark(conn: &Connection, id: i64) -> Result<(), AppError> {
    let now = now_micros();
    conn.execute(
        "UPDATE bookmarks SET deleted_at = NULL, last_modified = ?1 WHERE id = ?2 AND deleted_at IS NOT NULL",
        params![now, id],
    )?;
    Ok(())
}

pub fn permanently_delete_bookmark(conn: &Connection, id: i64) -> Result<(), AppError> {
    conn.execute("DELETE FROM bookmarks WHERE id = ?1", [id])?;
    prune_orphans(conn)?;
    let _ = conn.execute_batch("PRAGMA incremental_vacuum;");
    Ok(())
}

pub fn empty_trash(conn: &Connection) -> Result<usize, AppError> {
    let deleted = conn.execute("DELETE FROM bookmarks WHERE deleted_at IS NOT NULL", [])?;
    prune_orphans(conn)?;
    let _ = conn.execute_batch("PRAGMA incremental_vacuum;");
    Ok(deleted)
}

pub fn purge_expired_trash(conn: &Connection, retention_days: i64) -> Result<usize, AppError> {
    let cutoff = now_micros().saturating_sub(retention_days * MICROS_PER_DAY);
    let deleted = conn.execute(
        "DELETE FROM bookmarks WHERE deleted_at IS NOT NULL AND deleted_at <= ?1",
        [cutoff],
    )?;
    if deleted > 0 {
        prune_orphans(conn)?;
        let _ = conn.execute_batch("PRAGMA incremental_vacuum;");
    }
    Ok(deleted)
}

type RawBookmarkTuple = (
    i64,
    Option<i64>,
    String,
    String,
    String,
    Option<i64>,
    Option<String>,
    bool,
    Option<i64>,
    Option<i64>,
    Option<i64>,
);

fn load_bookmark_row(conn: &Connection, row: RawBookmarkTuple) -> Result<BookmarkRow, AppError> {
    let (
        id,
        folder_id,
        title,
        url,
        notes,
        icon_id,
        icon_uri,
        has_thumbnail,
        date_added,
        last_modified,
        deleted_at,
    ) = row;
    let mut tags_stmt = conn.prepare(
        "SELECT t.name
         FROM bookmark_tags bt
         JOIN tags t ON t.id = bt.tag_id
         WHERE bt.bookmark_id = ?1
         ORDER BY t.name COLLATE NOCASE ASC",
    )?;
    let tag_rows = tags_stmt.query_map([id], |r| r.get::<_, String>(0))?;
    let mut tags = Vec::new();
    for t in tag_rows {
        tags.push(t?);
    }
    let domain = extract_domain(&url);
    let folder_path = if let Some(fid) = folder_id {
        let folders = list_folders(conn)?;
        build_folder_paths(&folders)
            .get(&fid)
            .cloned()
            .unwrap_or_default()
    } else {
        String::new()
    };
    let link_count = if deleted_at.is_some() {
        0
    } else {
        let count: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT other_id) FROM (
                 SELECT CASE WHEN bl.source_id = ?1 THEN bl.target_id ELSE bl.source_id END AS other_id
                 FROM bookmark_links bl
                 JOIN bookmarks b1 ON b1.id = bl.source_id AND b1.deleted_at IS NULL
                 JOIN bookmarks b2 ON b2.id = bl.target_id AND b2.deleted_at IS NULL
                 WHERE bl.source_id = ?1 OR bl.target_id = ?1
                 UNION
                 SELECT nl.to_id AS other_id
                 FROM bookmark_note_links nl
                 JOIN bookmarks b1 ON b1.id = nl.from_id AND b1.deleted_at IS NULL
                 JOIN bookmarks b2 ON b2.id = nl.to_id AND b2.deleted_at IS NULL
                 WHERE nl.from_id = ?1
                 UNION
                 SELECT nl.from_id AS other_id
                 FROM bookmark_note_links nl
                 JOIN bookmarks b1 ON b1.id = nl.from_id AND b1.deleted_at IS NULL
                 JOIN bookmarks b2 ON b2.id = nl.to_id AND b2.deleted_at IS NULL
                 WHERE nl.to_id = ?1
             )",
            [id],
            |r| r.get(0),
        )?;
        count as usize
    };
    Ok(BookmarkRow {
        id,
        folder_id,
        folder_path,
        title,
        url,
        domain,
        notes,
        icon_id,
        icon_uri,
        has_thumbnail,
        date_added,
        last_modified,
        deleted_at,
        link_count,
        tags,
    })
}

pub fn find_bookmark_by_url(
    conn: &Connection,
    raw_url: &str,
) -> Result<Option<BookmarkRow>, AppError> {
    let Ok(valid_url) = validate_bookmark_url(raw_url) else {
        return Ok(None);
    };
    let row = conn
        .query_row(
            "SELECT b.id, b.folder_id, b.title, b.url, b.notes, CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END, i.url, b.thumbnail_id IS NOT NULL, b.date_added, b.last_modified, b.deleted_at
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             WHERE b.url = ?1 AND b.deleted_at IS NULL",
            [&valid_url],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                    row.get(10)?,
                ))
            },
        )
        .optional()?;
    match row {
        Some(r) => Ok(Some(load_bookmark_row(conn, r)?)),
        None => Ok(None),
    }
}

pub fn find_bookmark_by_id(conn: &Connection, id: i64) -> Result<Option<BookmarkRow>, AppError> {
    let row = conn
        .query_row(
            "SELECT b.id, b.folder_id, b.title, b.url, b.notes, CASE WHEN i.data IS NOT NULL THEN b.icon_id ELSE NULL END, i.url, b.thumbnail_id IS NOT NULL, b.date_added, b.last_modified, b.deleted_at
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             WHERE b.id = ?1",
            [id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                    row.get(10)?,
                ))
            },
        )
        .optional()?;
    match row {
        Some(r) => Ok(Some(load_bookmark_row(conn, r)?)),
        None => Ok(None),
    }
}

pub fn set_bookmark_tags(
    conn: &Connection,
    bookmark_id: i64,
    tags: &[String],
) -> Result<(), AppError> {
    conn.execute(
        "DELETE FROM bookmark_tags WHERE bookmark_id = ?1",
        [bookmark_id],
    )?;
    for tag in tags {
        add_tag_to_bookmark(conn, bookmark_id, tag)?;
    }
    prune_orphans(conn)?;
    let _ = conn.execute_batch("PRAGMA incremental_vacuum;");
    Ok(())
}

pub fn create_unique_folder(
    conn: &Connection,
    parent_id: Option<i64>,
    base_name: &str,
) -> Result<(i64, String), AppError> {
    let trimmed = base_name.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Folder name cannot be empty.".to_string(),
        ));
    }
    match create_folder(conn, parent_id, trimmed) {
        Ok(id) => return Ok((id, trimmed.to_string())),
        Err(AppError::InvalidInput(msg)) if msg.contains("already exists") => {}
        Err(err) => return Err(err),
    }
    for n in 2..=100 {
        let candidate = format!("{trimmed} ({n})");
        match create_folder(conn, parent_id, &candidate) {
            Ok(id) => return Ok((id, candidate)),
            Err(AppError::InvalidInput(msg)) if msg.contains("already exists") => {}
            Err(err) => return Err(err),
        }
    }
    Err(AppError::InvalidInput(format!(
        "Could not create a unique folder name for \"{trimmed}\"."
    )))
}

pub fn create_folder(
    conn: &Connection,
    parent_id: Option<i64>,
    name: &str,
) -> Result<i64, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Folder name cannot be empty.".to_string(),
        ));
    }
    let duplicate: Option<i64> = conn
        .query_row(
            "SELECT id FROM folders WHERE parent_id IS ?1 AND name = ?2 COLLATE NOCASE",
            params![parent_id, trimmed],
            |row| row.get(0),
        )
        .optional()?;
    if duplicate.is_some() {
        return Err(AppError::InvalidInput(format!(
            "A folder named \"{trimmed}\" already exists here."
        )));
    }
    let now = now_micros();
    conn.execute(
        "INSERT INTO folders (parent_id, name, position, date_added, last_modified, user_renamed)
         VALUES (?1, ?2, 0, ?3, ?4, 1)",
        params![parent_id, trimmed, now, now],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn rename_folder(conn: &Connection, id: i64, new_name: &str) -> Result<(), AppError> {
    let trimmed = new_name.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Folder name cannot be empty.".to_string(),
        ));
    }
    let parent_id: Option<i64> = conn
        .query_row("SELECT parent_id FROM folders WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .optional()?
        .ok_or_else(|| AppError::InvalidInput("Folder not found.".to_string()))?;

    let duplicate: Option<i64> = conn
        .query_row(
            "SELECT id FROM folders WHERE parent_id IS ?1 AND name = ?2 COLLATE NOCASE AND id != ?3",
            params![parent_id, trimmed, id],
            |row| row.get(0),
        )
        .optional()?;
    if duplicate.is_some() {
        return Err(AppError::InvalidInput(format!(
            "A folder named \"{trimmed}\" already exists here."
        )));
    }

    let now = now_micros();
    conn.execute(
        "UPDATE folders SET name = ?1, user_renamed = 1, last_modified = ?2 WHERE id = ?3",
        params![trimmed, now, id],
    )?;
    Ok(())
}

pub fn delete_folder(
    conn: &Connection,
    id: i64,
    delete_bookmarks: bool,
) -> Result<usize, AppError> {
    let parent_id: Option<i64> = conn
        .query_row("SELECT parent_id FROM folders WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .optional()?
        .ok_or_else(|| AppError::InvalidInput("Folder not found.".to_string()))?;

    if delete_bookmarks {
        let folders = list_folders(conn)?;
        let subtree = collect_folder_subtree(&folders, id);
        let now = now_micros();
        let mut deleted = 0;
        for fid in subtree {
            deleted += conn.execute(
                "UPDATE bookmarks SET deleted_at = ?1, folder_id = NULL, last_modified = ?1 WHERE folder_id = ?2 AND deleted_at IS NULL",
                params![now, fid],
            )?;
        }
        conn.execute("DELETE FROM folders WHERE id = ?1", [id])?;
        Ok(deleted)
    } else {
        conn.execute(
            "UPDATE bookmarks SET folder_id = ?1 WHERE folder_id = ?2",
            params![parent_id, id],
        )?;
        conn.execute(
            "UPDATE folders SET parent_id = ?1 WHERE parent_id = ?2",
            params![parent_id, id],
        )?;
        conn.execute("DELETE FROM folders WHERE id = ?1", [id])?;
        Ok(0)
    }
}

pub fn move_folder(conn: &Connection, id: i64, new_parent_id: Option<i64>) -> Result<(), AppError> {
    let name: String = conn
        .query_row("SELECT name FROM folders WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .optional()?
        .ok_or_else(|| AppError::InvalidInput("Folder not found.".to_string()))?;

    let folders = list_folders(conn)?;
    let subtree = collect_folder_subtree(&folders, id);

    if let Some(target) = new_parent_id {
        if subtree.contains(&target) {
            return Err(AppError::InvalidInput(
                "Cannot move a folder into itself or one of its subfolders.".to_string(),
            ));
        }
        if !folders.iter().any(|f| f.id == target) {
            return Err(AppError::InvalidInput(
                "Target folder not found.".to_string(),
            ));
        }
    }

    let duplicate: Option<i64> = conn
        .query_row(
            "SELECT id FROM folders WHERE parent_id IS ?1 AND name = ?2 COLLATE NOCASE AND id != ?3",
            params![new_parent_id, name, id],
            |row| row.get(0),
        )
        .optional()?;
    if duplicate.is_some() {
        return Err(AppError::InvalidInput(format!(
            "A folder named \"{name}\" already exists in that location."
        )));
    }

    let now = now_micros();
    conn.execute(
        "UPDATE folders SET parent_id = ?1, user_moved = 1, last_modified = ?2 WHERE id = ?3",
        params![new_parent_id, now, id],
    )?;
    Ok(())
}

pub fn move_bookmark_to_folder(
    conn: &Connection,
    bookmark_id: i64,
    folder_id: Option<i64>,
) -> Result<(), AppError> {
    let now = now_micros();
    conn.execute(
        "UPDATE bookmarks SET folder_id = ?1, last_modified = ?2 WHERE id = ?3",
        params![folder_id, now, bookmark_id],
    )?;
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
                notes: None,
                icon_uri: Some(Some("data:image/png;base64,abc".to_string())),
                thumbnail_uri: Some(Some("https://i.ytimg.com/vi/abc/hqdefault.jpg".to_string())),
            },
        )
        .unwrap();
        assert!(
            update_bookmark(
                &conn,
                bm1,
                &UpdateBookmarkInput {
                    title: "Bad".to_string(),
                    url: "not-a-url".to_string(),
                    folder_id: None,
                    notes: None,
                    icon_uri: None,
                    thumbnail_uri: None,
                },
            )
            .is_err()
        );
        remove_tag_from_bookmark(&conn, bm1, "systems").unwrap();
        let after_rm = query_bookmarks(&conn, &BookmarkFilter::default()).unwrap();
        let b1_row = after_rm.iter().find(|r| r.id == bm1).unwrap();
        assert_eq!(b1_row.title, "The Rust Language");
        assert_eq!(b1_row.url, "https://www.rust-lang.org/learn");
        assert_eq!(b1_row.folder_id, Some(root_id));
        assert_eq!(
            b1_row.icon_uri.as_deref(),
            Some("data:image/png;base64,abc")
        );
        assert!(b1_row.has_thumbnail);
        assert_eq!(
            get_bookmark_thumbnail(&conn, bm1).unwrap().as_deref(),
            Some("https://i.ytimg.com/vi/abc/hqdefault.jpg")
        );
        assert_eq!(b1_row.tags, vec!["rust"]);

        // Create a brand new bookmark
        let created_id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Cargo Book".to_string(),
                url: "https://doc.rust-lang.org/cargo/".to_string(),
                folder_id: Some(sub_id),
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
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
                notes: None,
                icon_uri: Some(Some("data:image/png;base64,shared".to_string())),
                thumbnail_uri: None,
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

    #[test]
    fn rename_folder_survives_reimport() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let (fid, inserted) = upsert_folder(
            &conn,
            &FolderInput {
                parent_id: None,
                name: "unfiled",
                source_guid: Some("unfiled_____"),
                position: 0,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();
        assert!(inserted);

        rename_folder(&conn, fid, "Inbox").unwrap();

        // Re-import with original Firefox name should keep "Inbox"
        let (fid2, inserted2) = upsert_folder(
            &conn,
            &FolderInput {
                parent_id: None,
                name: "unfiled",
                source_guid: Some("unfiled_____"),
                position: 0,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();
        assert_eq!(fid, fid2);
        assert!(!inserted2);
        let folders = list_folders(&conn).unwrap();
        assert_eq!(folders[0].name, "Inbox");
    }

    #[test]
    fn delete_folder_keep_links_and_reimport_no_duplicates() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let (parent_id, _) = upsert_folder(
            &conn,
            &FolderInput {
                parent_id: None,
                name: "Parent",
                source_guid: Some("parent"),
                position: 0,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();
        let (child_id, _) = upsert_folder(
            &conn,
            &FolderInput {
                parent_id: Some(parent_id),
                name: "Child",
                source_guid: Some("child"),
                position: 0,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();
        let (_, _) = upsert_bookmark(
            &conn,
            &BookmarkInput {
                folder_id: Some(child_id),
                title: "Rust",
                url: "https://www.rust-lang.org/",
                icon_uri: None,
                source_guid: Some("bm_rust"),
                position: 0,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();

        let deleted = delete_folder(&conn, child_id, false).unwrap();
        assert_eq!(deleted, 0);
        assert_eq!(count_bookmarks(&conn).unwrap().0, 1);

        // Bookmark moved up to Parent
        let rows = query_bookmarks(&conn, &BookmarkFilter::default()).unwrap();
        assert_eq!(rows[0].folder_id, Some(parent_id));

        // Re-import with a different GUID and folder should NOT insert a duplicate
        let (bm2, inserted) = upsert_bookmark(
            &conn,
            &BookmarkInput {
                folder_id: None,
                title: "Rust Updated",
                url: "https://www.rust-lang.org/",
                icon_uri: None,
                source_guid: Some("different_guid"),
                position: 0,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();
        assert!(!inserted);
        assert_eq!(bm2, rows[0].id);
        assert_eq!(count_bookmarks(&conn).unwrap().0, 1);
    }

    #[test]
    fn delete_folder_with_bookmarks_purges_subtree() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let root = create_folder(&conn, None, "Root").unwrap();
        let sub = create_folder(&conn, Some(root), "Sub").unwrap();
        create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "One".to_string(),
                url: "https://one.example.com/".to_string(),
                folder_id: Some(root),
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();
        create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Two".to_string(),
                url: "https://two.example.com/".to_string(),
                folder_id: Some(sub),
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        // Duplicate URL blocked in create_bookmark
        assert!(
            create_bookmark(
                &conn,
                &CreateBookmarkInput {
                    title: "Dup".to_string(),
                    url: "https://one.example.com/".to_string(),
                    folder_id: None,
                    notes: None,
                    icon_uri: None,
                    thumbnail_uri: None,
                    tags: vec![],
                },
            )
            .is_err()
        );

        let deleted = delete_folder(&conn, root, true).unwrap();
        assert_eq!(deleted, 2);
        assert_eq!(count_bookmarks(&conn).unwrap().0, 0);
        assert!(list_folders(&conn).unwrap().is_empty());
    }

    #[test]
    fn move_folder_updates_parent_and_survives_reimport() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let (a, _) = upsert_folder(
            &conn,
            &FolderInput {
                parent_id: None,
                name: "A",
                source_guid: Some("guid_a"),
                position: 0,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();
        let (b, _) = upsert_folder(
            &conn,
            &FolderInput {
                parent_id: None,
                name: "B",
                source_guid: Some("guid_b"),
                position: 1,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();

        move_folder(&conn, b, Some(a)).unwrap();

        // Re-import with original parent_id = None should preserve user move
        upsert_folder(
            &conn,
            &FolderInput {
                parent_id: None,
                name: "B",
                source_guid: Some("guid_b"),
                position: 1,
                date_added: None,
                last_modified: None,
            },
        )
        .unwrap();

        let folders = list_folders(&conn).unwrap();
        let b_row = folders.iter().find(|f| f.id == b).unwrap();
        assert_eq!(b_row.parent_id, Some(a));

        // Move back to top level
        move_folder(&conn, b, None).unwrap();
        let folders = list_folders(&conn).unwrap();
        let b_row = folders.iter().find(|f| f.id == b).unwrap();
        assert_eq!(b_row.parent_id, None);
    }

    #[test]
    fn move_folder_rejects_self_and_descendant_cycles() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let root = create_folder(&conn, None, "Root").unwrap();
        let child = create_folder(&conn, Some(root), "Child").unwrap();
        let grand = create_folder(&conn, Some(child), "Grand").unwrap();

        assert!(move_folder(&conn, root, Some(root)).is_err());
        assert!(move_folder(&conn, root, Some(child)).is_err());
        assert!(move_folder(&conn, root, Some(grand)).is_err());
    }

    #[test]
    fn move_bookmark_to_folder_updates_folder_id() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let f1 = create_folder(&conn, None, "One").unwrap();
        let f2 = create_folder(&conn, None, "Two").unwrap();
        let bm = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Link".to_string(),
                url: "https://example.com/".to_string(),
                folder_id: Some(f1),
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        move_bookmark_to_folder(&conn, bm, Some(f2)).unwrap();
        let rows = query_bookmarks(&conn, &BookmarkFilter::default()).unwrap();
        assert_eq!(rows[0].folder_id, Some(f2));
    }

    #[test]
    fn create_bookmark_reuses_existing_host_icon() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "First".to_string(),
                url: "https://example.com/one".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: Some("data:image/png;base64,hosticon".to_string()),
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        let second_id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Second".to_string(),
                url: "https://www.example.com/two".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        let rows = query_bookmarks(&conn, &BookmarkFilter::default()).unwrap();
        let second = rows.iter().find(|r| r.id == second_id).unwrap();
        let first = rows.iter().find(|r| r.id != second_id).unwrap();
        let second_icon_id = second
            .icon_id
            .expect("reused binary host icon should expose icon_id");
        assert_eq!(second_icon_id, first.icon_id.unwrap());
        let (mime, bytes) = get_icon_by_id(&conn, second_icon_id).unwrap().unwrap();
        assert_eq!(
            favicon::format_data_uri(&mime, &bytes),
            "data:image/png;base64,hosticon"
        );
    }

    #[test]
    fn unfiled_collection_filters_folderless_bookmarks() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let fid = create_folder(&conn, None, "Saved").unwrap();
        create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "In folder".to_string(),
                url: "https://example.com/in-folder".to_string(),
                folder_id: Some(fid),
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();
        let unfiled_id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Loose link".to_string(),
                url: "https://example.com/loose".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        assert_eq!(count_unfiled_bookmarks(&conn).unwrap(), 1);
        let unfiled = query_bookmarks(
            &conn,
            &BookmarkFilter {
                collection: CollectionFilter::Unfiled,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(unfiled.len(), 1);
        assert_eq!(unfiled[0].id, unfiled_id);
    }

    #[test]
    fn migrates_legacy_schema_losslessly() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
            CREATE TABLE icons (
                id  INTEGER PRIMARY KEY,
                uri TEXT NOT NULL UNIQUE
            );
            CREATE TABLE folders (
                id            INTEGER PRIMARY KEY,
                parent_id     INTEGER REFERENCES folders(id) ON DELETE CASCADE,
                name          TEXT NOT NULL,
                source_guid   TEXT UNIQUE,
                position      INTEGER NOT NULL DEFAULT 0,
                date_added    INTEGER,
                last_modified INTEGER
            );
            CREATE TABLE bookmarks (
                id            INTEGER PRIMARY KEY,
                folder_id     INTEGER REFERENCES folders(id) ON DELETE SET NULL,
                title         TEXT NOT NULL DEFAULT '',
                url           TEXT NOT NULL,
                icon_id       INTEGER REFERENCES icons(id) ON DELETE SET NULL,
                thumbnail_uri TEXT,
                source_guid   TEXT UNIQUE,
                position      INTEGER NOT NULL DEFAULT 0,
                date_added    INTEGER,
                last_modified INTEGER
            );
            CREATE TABLE tags (
                id   INTEGER PRIMARY KEY,
                name TEXT NOT NULL UNIQUE COLLATE NOCASE
            );
            CREATE TABLE bookmark_tags (
                bookmark_id INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
                tag_id      INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
                PRIMARY KEY (bookmark_id, tag_id)
            );
            CREATE INDEX idx_bookmarks_url ON bookmarks(url);",
        )
        .unwrap();

        let png_bytes = b"\x89PNG\r\n\x1a\nfake";
        let data_uri = favicon::format_data_uri("image/png", png_bytes);
        conn.execute("INSERT INTO icons (id, uri) VALUES (1, ?1)", [&data_uri])
            .unwrap();
        conn.execute(
            "INSERT INTO icons (id, uri) VALUES (2, 'https://example.com/favicon.ico')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmarks (id, title, url, icon_id, thumbnail_uri)
             VALUES (1, 'One', 'https://one.example.com/', 1, 'https://cdn.example.com/cover.jpg')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmarks (id, title, url, icon_id, thumbnail_uri)
             VALUES (2, 'Two', 'https://two.example.com/', 2, 'https://cdn.example.com/cover.jpg')",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO tags (id, name) VALUES (1, 'alpha')", [])
            .unwrap();
        conn.execute(
            "INSERT INTO bookmark_tags (bookmark_id, tag_id) VALUES (1, 1)",
            [],
        )
        .unwrap();

        init_db(&conn).unwrap();

        // Redundant index dropped, unique index kept
        let has_old_idx: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_bookmarks_url')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let has_unique_idx: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_bookmarks_url_unique')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!has_old_idx);
        assert!(has_unique_idx);

        // bookmark_tags is WITHOUT ROWID
        let bt_sql: String = conn
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bookmark_tags'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(bt_sql.to_ascii_uppercase().contains("WITHOUT ROWID"));

        // icons stores raw binary BLOB + sha256
        let (mime, raw_data): (String, Vec<u8>) = conn
            .query_row("SELECT mime, data FROM icons WHERE id = 1", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(mime, "image/png");
        assert_eq!(raw_data, png_bytes);

        // Shared thumbnail URL deduplicated into a single row
        let thumb_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM thumbnails", [], |r| r.get(0))
            .unwrap();
        assert_eq!(thumb_count, 1);

        // Query returns intact data
        let rows = query_bookmarks(&conn, &BookmarkFilter::default()).unwrap();
        assert_eq!(rows.len(), 2);
        let one = rows.iter().find(|r| r.id == 1).unwrap();
        let two = rows.iter().find(|r| r.id == 2).unwrap();
        let one_icon_id = one
            .icon_id
            .expect("migrated binary icon should expose icon_id");
        assert_eq!(one.icon_uri, None);
        let (one_mime, one_bytes) = get_icon_by_id(&conn, one_icon_id).unwrap().unwrap();
        assert_eq!(favicon::format_data_uri(&one_mime, &one_bytes), data_uri);
        assert!(one.has_thumbnail);
        assert_eq!(
            get_bookmark_thumbnail(&conn, one.id).unwrap().as_deref(),
            Some("https://cdn.example.com/cover.jpg")
        );
        assert_eq!(one.tags, vec!["alpha"]);
        assert_eq!(
            two.icon_uri.as_deref(),
            Some("https://example.com/favicon.ico")
        );
        assert!(two.has_thumbnail);
        assert_eq!(
            get_bookmark_thumbnail(&conn, two.id).unwrap().as_deref(),
            Some("https://cdn.example.com/cover.jpg")
        );
    }

    #[test]
    fn prunes_orphaned_icons_thumbnails_and_tags() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Temp".to_string(),
                url: "https://temp.example.com/".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: Some("data:image/png;base64,iVBORw0KGgo=".to_string()),
                thumbnail_uri: Some("https://cdn.example.com/temp.jpg".to_string()),
                tags: vec!["ephemeral".to_string()],
            },
        )
        .unwrap();

        assert_eq!(
            conn.query_row::<i64, _, _>("SELECT COUNT(*) FROM icons", [], |r| r.get(0))
                .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row::<i64, _, _>("SELECT COUNT(*) FROM thumbnails", [], |r| r.get(0))
                .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row::<i64, _, _>("SELECT COUNT(*) FROM tags", [], |r| r.get(0))
                .unwrap(),
            1
        );

        delete_bookmark(&conn, id).unwrap();

        // Soft delete preserves icon, thumbnail, and tags for restore.
        assert_eq!(
            conn.query_row::<i64, _, _>("SELECT COUNT(*) FROM icons", [], |r| r.get(0))
                .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row::<i64, _, _>("SELECT COUNT(*) FROM thumbnails", [], |r| r.get(0))
                .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row::<i64, _, _>("SELECT COUNT(*) FROM tags", [], |r| r.get(0))
                .unwrap(),
            1
        );

        permanently_delete_bookmark(&conn, id).unwrap();

        assert_eq!(
            conn.query_row::<i64, _, _>("SELECT COUNT(*) FROM icons", [], |r| r.get(0))
                .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row::<i64, _, _>("SELECT COUNT(*) FROM thumbnails", [], |r| r.get(0))
                .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row::<i64, _, _>("SELECT COUNT(*) FROM tags", [], |r| r.get(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn find_bookmark_by_url_returns_match_and_ignores_non_http() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let fid = create_folder(&conn, None, "Reading").unwrap();
        let id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Example".to_string(),
                url: "https://example.com/post".to_string(),
                folder_id: Some(fid),
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec!["rust".to_string(), "notes".to_string()],
            },
        )
        .unwrap();

        let found = find_bookmark_by_url(&conn, "https://example.com/post")
            .unwrap()
            .expect("expected bookmark");
        assert_eq!(found.id, id);
        assert_eq!(found.folder_path, "Reading");
        assert_eq!(found.tags, vec!["notes", "rust"]);

        assert!(
            find_bookmark_by_url(&conn, "about:blank")
                .unwrap()
                .is_none()
        );
        assert!(
            find_bookmark_by_url(&conn, "chrome://settings")
                .unwrap()
                .is_none()
        );
        assert!(
            find_bookmark_by_url(&conn, "https://missing.example.com/")
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn set_bookmark_tags_replaces_and_prunes_orphans() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Docs".to_string(),
                url: "https://docs.example.com/".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec!["old".to_string(), "keep".to_string()],
            },
        )
        .unwrap();

        set_bookmark_tags(&conn, id, &["keep".to_string(), "new".to_string()]).unwrap();
        let bm = find_bookmark_by_id(&conn, id).unwrap().unwrap();
        assert_eq!(bm.tags, vec!["keep", "new"]);

        let old_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM tags WHERE name = 'old'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(old_count, 0);
    }

    #[test]
    fn create_unique_folder_deduplicates_name_collisions() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let (_, name1) = create_unique_folder(&conn, None, "Window").unwrap();
        let (_, name2) = create_unique_folder(&conn, None, "Window").unwrap();
        let (_, name3) = create_unique_folder(&conn, None, "Window").unwrap();

        assert_eq!(name1, "Window");
        assert_eq!(name2, "Window (2)");
        assert_eq!(name3, "Window (3)");
    }

    #[test]
    fn media_lookup_helpers_return_icon_blob_and_thumbnail() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Media Test".to_string(),
                url: "https://media.example.com/".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: Some("data:image/png;base64,iVBORw0KGgo=".to_string()),
                thumbnail_uri: Some("https://cdn.example.com/cover.jpg".to_string()),
                tags: vec![],
            },
        )
        .unwrap();

        let icon_id: i64 = conn
            .query_row("SELECT icon_id FROM bookmarks WHERE id = ?1", [id], |r| {
                r.get(0)
            })
            .unwrap();
        let (mime, data) = get_icon_by_id(&conn, icon_id).unwrap().unwrap();
        assert_eq!(mime, "image/png");
        assert!(!data.is_empty());
        assert_eq!(get_icon_by_id(&conn, 9999).unwrap(), None);

        assert_eq!(
            get_bookmark_thumbnail(&conn, id).unwrap().as_deref(),
            Some("https://cdn.example.com/cover.jpg")
        );
        assert_eq!(get_bookmark_thumbnail(&conn, 9999).unwrap(), None);
    }

    #[test]
    fn enrich_bookmark_metadata_fills_missing_fields_only() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "   ".to_string(),
                url: "https://enrich.example.com/".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        let (stored_url, generated_title): (String, String) = conn
            .query_row(
                "SELECT url, title FROM bookmarks WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(generated_title, "enrich.example.com");

        // Wrong expected_url must not enrich or modify the bookmark.
        let skipped = enrich_bookmark_metadata(
            &conn,
            id,
            "https://other.example.com/",
            Some(&generated_title),
            Some("Wrong Host Title"),
            Some("Wrong desc"),
            Some("data:image/png;base64,iVBORw0KGgo="),
            Some("https://cdn.example.com/wrong.jpg"),
        )
        .unwrap();
        assert!(!skipped);

        let updated = enrich_bookmark_metadata(
            &conn,
            id,
            &stored_url,
            Some(&generated_title),
            Some("Fetched Title"),
            Some("Fetched description"),
            Some("data:image/png;base64,iVBORw0KGgo="),
            Some("https://cdn.example.com/thumb.jpg"),
        )
        .unwrap();
        assert!(updated);

        let (title, notes, icon_id, thumb_id): (String, String, Option<i64>, Option<i64>) = conn
            .query_row(
                "SELECT title, notes, icon_id, thumbnail_id FROM bookmarks WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(title, "Fetched Title");
        assert_eq!(notes, "Fetched description");
        assert!(icon_id.is_some());
        assert!(thumb_id.is_some());

        // Preserves existing title, notes, icon_id, and thumbnail_id even when icon_uri is None.
        let updated_again = enrich_bookmark_metadata(
            &conn,
            id,
            &stored_url,
            Some(&generated_title),
            Some("Different Title"),
            Some("Different description"),
            None,
            Some("https://cdn.example.com/other.jpg"),
        )
        .unwrap();
        assert!(!updated_again);

        let (title2, notes2, icon_id2, thumb_id2): (String, String, Option<i64>, Option<i64>) =
            conn.query_row(
                "SELECT title, notes, icon_id, thumbnail_id FROM bookmarks WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(title2, "Fetched Title");
        assert_eq!(notes2, "Fetched description");
        assert_eq!(icon_id2, icon_id);
        assert_eq!(thumb_id2, thumb_id);

        // Returns Ok(false) for deleted or nonexistent bookmark IDs.
        assert!(
            !enrich_bookmark_metadata(
                &conn,
                9999,
                "https://ghost.example.com/",
                None,
                Some("Ghost"),
                Some("Ghost desc"),
                None,
                None,
            )
            .unwrap()
        );
    }

    #[test]
    fn upsert_bookmark_rejects_disallowed_url_schemes() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        for bad in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,hi",
        ] {
            let err = upsert_bookmark(
                &conn,
                &BookmarkInput {
                    folder_id: None,
                    title: "Bad".to_string().as_str(),
                    url: bad,
                    icon_uri: None,
                    source_guid: None,
                    position: 0,
                    date_added: None,
                    last_modified: None,
                },
            );
            assert!(err.is_err(), "expected error for {bad}");
        }
    }

    #[test]
    fn init_db_migrates_legacy_bookmarks_domain_and_creates_indexes() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE bookmarks (
                id            INTEGER PRIMARY KEY,
                folder_id     INTEGER,
                title         TEXT NOT NULL DEFAULT '',
                url           TEXT NOT NULL,
                icon_id       INTEGER,
                thumbnail_id  INTEGER,
                source_guid   TEXT UNIQUE,
                position      INTEGER NOT NULL DEFAULT 0,
                date_added    INTEGER,
                last_modified INTEGER
            );
            INSERT INTO bookmarks (title, url) VALUES ('Rust', 'https://www.rust-lang.org/learn');",
        )
        .unwrap();

        init_db(&conn).unwrap();

        let domain: String = conn
            .query_row("SELECT domain FROM bookmarks WHERE id = 1", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(domain, "rust-lang.org");

        for idx in [
            "idx_bookmarks_icon_id",
            "idx_bookmarks_thumbnail_id",
            "idx_bookmark_tags_tag_id",
            "idx_bookmarks_domain",
            "idx_bookmarks_date_added",
        ] {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?1)",
                    [idx],
                    |r| r.get(0),
                )
                .unwrap();
            assert!(exists, "missing index {idx}");
        }
    }

    #[test]
    fn query_plans_use_new_indexes() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let plan_for = |sql: &str| -> String {
            let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
            stmt.query_map([], |r| r.get::<_, String>(3))
                .unwrap()
                .map(|r| r.unwrap())
                .collect::<Vec<_>>()
                .join("\n")
        };

        let host_plan = plan_for(
            "SELECT icon_id FROM bookmarks WHERE domain = 'example.com' COLLATE NOCASE AND icon_id IS NOT NULL ORDER BY id DESC LIMIT 1",
        );
        assert!(
            host_plan.contains("idx_bookmarks_domain"),
            "expected idx_bookmarks_domain in: {host_plan}"
        );

        let icon_prune_plan = plan_for(
            "DELETE FROM icons WHERE NOT EXISTS (SELECT 1 FROM bookmarks b WHERE b.icon_id = icons.id)",
        );
        assert!(
            icon_prune_plan.contains("idx_bookmarks_icon_id"),
            "expected idx_bookmarks_icon_id in: {icon_prune_plan}"
        );

        let thumb_prune_plan = plan_for(
            "DELETE FROM thumbnails WHERE NOT EXISTS (SELECT 1 FROM bookmarks b WHERE b.thumbnail_id = thumbnails.id)",
        );
        assert!(
            thumb_prune_plan.contains("idx_bookmarks_thumbnail_id"),
            "expected idx_bookmarks_thumbnail_id in: {thumb_prune_plan}"
        );

        let tag_prune_plan = plan_for(
            "DELETE FROM tags WHERE NOT EXISTS (SELECT 1 FROM bookmark_tags bt WHERE bt.tag_id = tags.id)",
        );
        assert!(
            tag_prune_plan.contains("idx_bookmark_tags_tag_id"),
            "expected idx_bookmark_tags_tag_id in: {tag_prune_plan}"
        );
    }

    #[test]
    fn update_bookmark_updates_stored_domain() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Initial".to_string(),
                url: "https://www.alpha.example/page".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: Some("data:image/png;base64,iVBORw0KGgo=".to_string()),
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        update_bookmark(
            &conn,
            id,
            &UpdateBookmarkInput {
                title: "Moved".to_string(),
                url: "https://BETA.example/home".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
            },
        )
        .unwrap();

        let domain: String = conn
            .query_row("SELECT domain FROM bookmarks WHERE id = ?1", [id], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(domain, "beta.example");
        assert!(
            find_host_icon_id(&conn, "https://BETA.EXAMPLE/other")
                .unwrap()
                .is_some()
        );
        assert!(
            find_host_icon_id(&conn, "https://alpha.example/other")
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn notes_persist_and_are_searchable() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Rust Async".to_string(),
                url: "https://tokio.rs/".to_string(),
                folder_id: None,
                notes: Some("Check out the tracing integration.".to_string()),
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        let bm = find_bookmark_by_id(&conn, id).unwrap().unwrap();
        assert_eq!(bm.notes, "Check out the tracing integration.");

        // None preserves existing notes.
        update_bookmark(
            &conn,
            id,
            &UpdateBookmarkInput {
                title: "Tokio".to_string(),
                url: "https://tokio.rs/".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
            },
        )
        .unwrap();
        let bm = find_bookmark_by_id(&conn, id).unwrap().unwrap();
        assert_eq!(bm.notes, "Check out the tracing integration.");

        let by_notes = query_bookmarks(
            &conn,
            &BookmarkFilter {
                query: "tracing".to_string(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(by_notes.len(), 1);
    }

    #[test]
    fn soft_delete_trash_restore_and_purge() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Keep Me".to_string(),
                url: "https://example.com/keep".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec!["important".to_string()],
            },
        )
        .unwrap();

        delete_bookmark(&conn, id).unwrap();
        assert_eq!(count_bookmarks(&conn).unwrap(), (0, 0));
        assert_eq!(count_trashed_bookmarks(&conn).unwrap(), 1);
        assert!(
            find_bookmark_by_url(&conn, "https://example.com/keep")
                .unwrap()
                .is_none()
        );

        let trash = query_bookmarks(
            &conn,
            &BookmarkFilter {
                collection: CollectionFilter::Trash,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(trash.len(), 1);
        assert!(trash[0].deleted_at.is_some());

        restore_bookmark(&conn, id).unwrap();
        assert_eq!(count_bookmarks(&conn).unwrap(), (1, 0));
        assert_eq!(count_trashed_bookmarks(&conn).unwrap(), 0);
        assert!(
            find_bookmark_by_url(&conn, "https://example.com/keep")
                .unwrap()
                .is_some()
        );

        // Soft-delete again, then re-create same URL (replaces trashed row cleanly).
        delete_bookmark(&conn, id).unwrap();
        let new_id = create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Recreated".to_string(),
                url: "https://example.com/keep".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();
        assert_eq!(
            find_bookmark_by_id(&conn, new_id).unwrap().unwrap().title,
            "Recreated"
        );
        assert_eq!(count_trashed_bookmarks(&conn).unwrap(), 0);
        assert_eq!(count_bookmarks(&conn).unwrap(), (1, 1));

        // Age a trashed bookmark past retention window and verify auto-purge.
        delete_bookmark(&conn, new_id).unwrap();
        let old_ts = now_micros() - (TRASH_RETENTION_DAYS + 1) * MICROS_PER_DAY;
        conn.execute(
            "UPDATE bookmarks SET deleted_at = ?1 WHERE id = ?2",
            params![old_ts, new_id],
        )
        .unwrap();
        let purged = purge_expired_trash(&conn, TRASH_RETENTION_DAYS).unwrap();
        assert_eq!(purged, 1);
        assert_eq!(count_trashed_bookmarks(&conn).unwrap(), 0);
    }

    #[test]
    fn bookmark_links_crud_trash_and_search() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let mk = |title: &str, url: &str| {
            create_bookmark(
                &conn,
                &CreateBookmarkInput {
                    title: title.to_string(),
                    url: url.to_string(),
                    folder_id: None,
                    notes: None,
                    icon_uri: None,
                    thumbnail_uri: None,
                    tags: vec![],
                },
            )
            .unwrap()
        };

        let a = mk("Rust Book", "https://doc.rust-lang.org/book/");
        let b = mk("SQLite Docs", "https://www.sqlite.org/docs.html");
        let c = mk("Tauri Guide", "https://tauri.app/start/");
        let d = mk("Alpha Notes", "https://example.org/alpha");

        // Self-link is rejected.
        assert!(matches!(
            add_bookmark_link(&conn, a, a),
            Err(AppError::InvalidInput(_))
        ));

        // Missing bookmark is rejected.
        assert!(matches!(
            add_bookmark_link(&conn, a, 999_999),
            Err(AppError::InvalidInput(_))
        ));

        // Symmetric add and duplicate idempotency.
        add_bookmark_link(&conn, b, a).unwrap();
        add_bookmark_link(&conn, a, b).unwrap();
        let links_a = list_bookmark_links(&conn, a).unwrap();
        let links_b = list_bookmark_links(&conn, b).unwrap();
        assert_eq!(links_a.len(), 1);
        assert_eq!(links_a[0].id, b);
        assert_eq!(links_b.len(), 1);
        assert_eq!(links_b[0].id, a);

        // Search excludes self and already-linked bookmarks, matches title/domain/url, respects limit.
        let all_candidates = search_linkable_bookmarks(&conn, a, "", 10).unwrap();
        let cand_ids: Vec<i64> = all_candidates.iter().map(|r| r.id).collect();
        assert!(!cand_ids.contains(&a));
        assert!(!cand_ids.contains(&b));
        assert!(cand_ids.contains(&c));
        assert!(cand_ids.contains(&d));

        let limited = search_linkable_bookmarks(&conn, a, "", 1).unwrap();
        assert_eq!(limited.len(), 1);

        let by_domain = search_linkable_bookmarks(&conn, a, "tauri.app", 10).unwrap();
        assert_eq!(by_domain.len(), 1);
        assert_eq!(by_domain[0].id, c);

        // Soft-deleting a linked bookmark hides it from active links and search; restore brings it back.
        delete_bookmark(&conn, b).unwrap();
        assert!(list_bookmark_links(&conn, a).unwrap().is_empty());
        assert!(matches!(
            add_bookmark_link(&conn, c, b),
            Err(AppError::InvalidInput(_))
        ));
        delete_bookmark(&conn, d).unwrap();
        let after_trash = search_linkable_bookmarks(&conn, a, "", 10).unwrap();
        assert_eq!(after_trash.len(), 1);
        assert_eq!(after_trash[0].id, c);

        restore_bookmark(&conn, b).unwrap();
        let restored_links = list_bookmark_links(&conn, a).unwrap();
        assert_eq!(restored_links.len(), 1);
        assert_eq!(restored_links[0].id, b);

        // Remove from the opposite side works.
        remove_bookmark_link(&conn, a, b).unwrap();
        assert!(list_bookmark_links(&conn, a).unwrap().is_empty());
        assert!(list_bookmark_links(&conn, b).unwrap().is_empty());

        // Permanent delete cascades bookmark_links rows.
        add_bookmark_link(&conn, a, c).unwrap();
        permanently_delete_bookmark(&conn, c).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM bookmark_links", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn extract_note_bookmark_ids_handles_code_and_dupes() {
        let md = "\
See [Rust](evermark://bookmark/42) and [Again](evermark://bookmark/42)
Also [SQLite](evermark://bookmark/7#section) and `evermark://bookmark/99`
Code: ``[Double](evermark://bookmark/88)`` and [Visible](evermark://bookmark/19)
```md
[Fenced](evermark://bookmark/123)
```
````md
```
[StillFenced](evermark://bookmark/321)
```
````
~~~
[Tilde](evermark://bookmark/456)
~~~
Bad: evermark://bookmark/abc evermark://bookmark/0 evermark://bookmark/
Good: [End](evermark://bookmark/15)
";
        assert_eq!(extract_note_bookmark_ids(md), vec![42, 7, 19, 15]);
    }

    #[test]
    fn note_links_sync_origins_trash_and_search() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let mk = |title: &str, url: &str, notes: Option<&str>| {
            create_bookmark(
                &conn,
                &CreateBookmarkInput {
                    title: title.to_string(),
                    url: url.to_string(),
                    folder_id: None,
                    notes: notes.map(str::to_string),
                    icon_uri: None,
                    thumbnail_uri: None,
                    tags: vec![],
                },
            )
            .unwrap()
        };

        let a = mk("Alpha", "https://a.example/", None);
        let b = mk(
            "Beta",
            "https://b.example/",
            Some(&format!(
                "Mentions [Alpha](evermark://bookmark/{a}) and [Missing](evermark://bookmark/9999)"
            )),
        );
        let c = mk("Gamma", "https://c.example/", None);

        // b's note references a (created via create_bookmark).
        let links_b = list_bookmark_links(&conn, b).unwrap();
        assert_eq!(links_b.len(), 1);
        assert_eq!(links_b[0].id, a);
        assert!(!links_b[0].is_manual);
        assert!(links_b[0].in_note);
        assert!(!links_b[0].mentioned_by);

        let links_a = list_bookmark_links(&conn, a).unwrap();
        assert_eq!(links_a.len(), 1);
        assert_eq!(links_a[0].id, b);
        assert!(!links_a[0].is_manual);
        assert!(!links_a[0].in_note);
        assert!(links_a[0].mentioned_by);

        // Manual link merges with note link.
        add_bookmark_link(&conn, a, b).unwrap();
        let merged_a = list_bookmark_links(&conn, a).unwrap();
        assert_eq!(merged_a.len(), 1);
        assert!(merged_a[0].is_manual);
        assert!(merged_a[0].mentioned_by);

        // Clearing b's note removes the note-only edge while preserving the manual link.
        update_bookmark(
            &conn,
            b,
            &UpdateBookmarkInput {
                title: "Beta".to_string(),
                url: "https://b.example/".to_string(),
                folder_id: None,
                notes: Some(String::new()),
                icon_uri: None,
                thumbnail_uri: None,
            },
        )
        .unwrap();
        let after_clear = list_bookmark_links(&conn, a).unwrap();
        assert_eq!(after_clear.len(), 1);
        assert!(after_clear[0].is_manual);
        assert!(!after_clear[0].mentioned_by);

        // search_note_link_bookmarks includes already-linked bookmarks and supports None exclude ID.
        let note_search_from_a = search_note_link_bookmarks(&conn, Some(a), "", 10).unwrap();
        let ids_from_a: Vec<i64> = note_search_from_a.iter().map(|r| r.id).collect();
        assert!(!ids_from_a.contains(&a));
        assert!(ids_from_a.contains(&b));
        assert!(ids_from_a.contains(&c));

        let note_search_all = search_note_link_bookmarks(&conn, None, "", 10).unwrap();
        assert_eq!(note_search_all.len(), 3);

        // Adding a note link via update_bookmark, then trashing/restoring/permanently deleting target.
        update_bookmark(
            &conn,
            a,
            &UpdateBookmarkInput {
                title: "Alpha".to_string(),
                url: "https://a.example/".to_string(),
                folder_id: None,
                notes: Some(format!("See [Gamma](evermark://bookmark/{c})")),
                icon_uri: None,
                thumbnail_uri: None,
            },
        )
        .unwrap();
        delete_bookmark(&conn, c).unwrap();
        let with_trashed_c = list_bookmark_links(&conn, a).unwrap();
        assert!(!with_trashed_c.iter().any(|r| r.id == c));

        restore_bookmark(&conn, c).unwrap();
        let with_restored_c = list_bookmark_links(&conn, a).unwrap();
        assert!(with_restored_c.iter().any(|r| r.id == c && r.in_note));

        permanently_delete_bookmark(&conn, c).unwrap();
        let nl_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM bookmark_note_links", [], |r| r.get(0))
            .unwrap();
        assert_eq!(nl_count, 0);
    }

    #[test]
    fn bookmark_link_statuses_reports_active_trashed_and_missing() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let mk = |title: &str, url: &str| {
            create_bookmark(
                &conn,
                &CreateBookmarkInput {
                    title: title.to_string(),
                    url: url.to_string(),
                    folder_id: None,
                    notes: None,
                    icon_uri: None,
                    thumbnail_uri: None,
                    tags: vec![],
                },
            )
            .unwrap()
        };

        assert!(get_bookmark_link_statuses(&conn, &[]).unwrap().is_empty());

        let active = mk("Active", "https://active.example/");
        let trashed = mk("Trashed", "https://trashed.example/");
        let deleted = mk("Deleted", "https://deleted.example/");
        delete_bookmark(&conn, trashed).unwrap();
        permanently_delete_bookmark(&conn, deleted).unwrap();

        let statuses =
            get_bookmark_link_statuses(&conn, &[active, trashed, deleted, 999_999, active, -1, 0])
                .unwrap();
        assert_eq!(statuses.get(&active).map(String::as_str), Some("active"));
        assert_eq!(statuses.get(&trashed).map(String::as_str), Some("trashed"));
        assert_eq!(statuses.get(&deleted).map(String::as_str), Some("missing"));
        assert_eq!(statuses.get(&999_999).map(String::as_str), Some("missing"));
        assert_eq!(statuses.len(), 4);
    }

    #[test]
    fn link_counts_filters_suggestions_and_neighborhood_work() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();

        let mk = |title: &str, url: &str, notes: &str, tags: Vec<&str>| {
            create_bookmark(
                &conn,
                &CreateBookmarkInput {
                    title: title.to_string(),
                    url: url.to_string(),
                    folder_id: None,
                    notes: Some(notes.to_string()),
                    icon_uri: None,
                    thumbnail_uri: None,
                    tags: tags.into_iter().map(String::from).collect(),
                },
            )
            .unwrap()
        };

        let a = mk(
            "Rust Book",
            "https://doc.rust-lang.org/book/",
            "See Async Guide for futures.",
            vec!["rust", "docs"],
        );
        let b = mk(
            "Async Guide",
            "https://rust-lang.github.io/async-book/",
            "",
            vec!["rust"],
        );
        let c = mk(
            "Tokio Docs",
            "https://tokio.rs/",
            "Linked to [Rust Book](evermark://bookmark/1)",
            vec!["rust", "async"],
        );
        let d = mk("Unrelated", "https://example.org/", "", vec![]);
        let e = mk(
            "Broken Note",
            "https://broken.example/",
            "Dead [link](evermark://bookmark/9999)",
            vec![],
        );
        let trashed = mk("Trashed Hub", "https://trashed.example/", "", vec!["rust"]);

        add_bookmark_link(&conn, a, trashed).unwrap();
        delete_bookmark(&conn, trashed).unwrap();

        // Sync note link c -> a (in case id != 1)
        update_bookmark(
            &conn,
            c,
            &UpdateBookmarkInput {
                title: "Tokio Docs".to_string(),
                url: "https://tokio.rs/".to_string(),
                folder_id: None,
                notes: Some(format!("Linked to [Rust Book](evermark://bookmark/{a})")),
                icon_uri: None,
                thumbnail_uri: None,
            },
        )
        .unwrap();

        // Link count on a is 1 (from c; trashed is excluded)
        let all = query_bookmarks(&conn, &BookmarkFilter::default()).unwrap();
        let row_a = all.iter().find(|r| r.id == a).unwrap();
        assert_eq!(row_a.link_count, 1);
        assert_eq!(
            find_bookmark_by_id(&conn, a).unwrap().unwrap().link_count,
            1
        );
        assert_eq!(
            find_bookmark_by_url(&conn, "https://doc.rust-lang.org/book/")
                .unwrap()
                .unwrap()
                .link_count,
            1
        );
        assert_eq!(
            find_bookmark_by_id(&conn, trashed)
                .unwrap()
                .unwrap()
                .link_count,
            0
        );

        // is:linked / is:unlinked / has:broken-links
        let linked = query_bookmarks(
            &conn,
            &BookmarkFilter {
                query: "is:linked".to_string(),
                ..Default::default()
            },
        )
        .unwrap();
        let linked_ids: HashSet<i64> = linked.iter().map(|r| r.id).collect();
        assert!(linked_ids.contains(&a) && linked_ids.contains(&c));
        assert!(!linked_ids.contains(&d));

        let unlinked = query_bookmarks(
            &conn,
            &BookmarkFilter {
                query: "is:unlinked".to_string(),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(unlinked.iter().any(|r| r.id == d));
        assert!(!unlinked.iter().any(|r| r.id == a));

        let broken = query_bookmarks(
            &conn,
            &BookmarkFilter {
                query: "has:broken-links".to_string(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(broken.iter().map(|r| r.id).collect::<Vec<_>>(), vec![e]);

        // related_to filter
        let rel = query_bookmarks(
            &conn,
            &BookmarkFilter {
                related_to: Some(a),
                ..Default::default()
            },
        )
        .unwrap();
        let rel_ids: HashSet<i64> = rel.iter().map(|r| r.id).collect();
        assert_eq!(rel_ids, [a, c].into_iter().collect());

        // Suggestions for a: b should be top ("Mentioned in notes"), c excluded (already linked), trashed excluded
        let sugg = suggest_bookmark_links(&conn, a, 5).unwrap();
        assert_eq!(sugg.first().map(|s| s.id), Some(b));
        assert_eq!(
            sugg.first().map(|s| s.reason.as_str()),
            Some("Mentioned in notes")
        );
        assert!(
            !sugg
                .iter()
                .any(|s| s.id == c || s.id == trashed || s.id == d)
        );

        // Neighborhood graph: link b -> c so c is 1-hop from a and b is 2-hop from a
        add_bookmark_link(&conn, b, c).unwrap();
        let g1 = get_bookmark_neighborhood(&conn, a, 1, 20).unwrap();
        let g1_ids: HashSet<i64> = g1.nodes.iter().map(|n| n.id).collect();
        assert_eq!(g1_ids, [a, c].into_iter().collect());

        let g2 = get_bookmark_neighborhood(&conn, a, 2, 20).unwrap();
        let g2_ids: HashSet<i64> = g2.nodes.iter().map(|n| n.id).collect();
        assert_eq!(g2_ids, [a, c, b].into_iter().collect());
        assert_eq!(g2.edges.len(), 2);
        assert!(
            g2.edges
                .iter()
                .any(|edge| edge.source == c && edge.target == a && edge.in_note)
        );
        assert!(g2.edges.iter().any(|edge| edge.is_manual));
    }
}
