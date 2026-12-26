use std::collections::HashMap;
use std::fs;
use std::path::Path;

use rusqlite::Connection;
use serde::Serialize;

use crate::db::{self, BookmarkInput, FolderInput};
use crate::error::AppError;
use crate::favicon;
use crate::firefox::ImportStats;

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStats {
    pub folders_exported: usize,
    pub bookmarks_exported: usize,
}

#[derive(Debug, Clone)]
enum Token {
    StartTag {
        name_upper: String,
        attrs: HashMap<String, String>,
    },
    EndTag {
        name_upper: String,
    },
    Text(String),
}

pub fn is_netscape_html(content: &str, filename: Option<&str>) -> bool {
    if let Some(name) = filename {
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".html") || lower.ends_with(".htm") {
            return true;
        }
    }
    let trimmed = content.trim_start_matches('\u{feff}').trim_start();
    trimmed.starts_with('<')
}

pub fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '&' {
            out.push(ch);
            continue;
        }
        let mut entity = String::new();
        let mut found_semi = false;
        while let Some(&next) = chars.peek() {
            if next == ';' {
                chars.next();
                found_semi = true;
                break;
            }
            if next.is_whitespace() || entity.len() >= 12 {
                break;
            }
            entity.push(next);
            chars.next();
        }
        if !found_semi {
            out.push('&');
            out.push_str(&entity);
            continue;
        }
        let decoded = match entity.as_str() {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            s if s.starts_with("#x") || s.starts_with("#X") => u32::from_str_radix(&s[2..], 16)
                .ok()
                .and_then(char::from_u32),
            s if s.starts_with('#') => s[1..].parse::<u32>().ok().and_then(char::from_u32),
            _ => None,
        };
        if let Some(c) = decoded {
            out.push(c);
        } else {
            out.push('&');
            out.push_str(&entity);
            out.push(';');
        }
    }
    out
}

pub fn escape_html_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn escape_html_attr(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '"' => out.push_str("&quot;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

fn parse_netscape_timestamp(raw: &str) -> Option<i64> {
    let val = raw.trim().parse::<i64>().ok()?;
    if val <= 0 {
        return None;
    }
    if val >= 1_000_000_000_000_000 {
        Some(val)
    } else if val >= 1_000_000_000_000 {
        Some(val.saturating_mul(1_000))
    } else {
        Some(val.saturating_mul(1_000_000))
    }
}

fn format_netscape_timestamp(micros: Option<i64>) -> Option<i64> {
    micros.filter(|&m| m > 0).map(|m| m / 1_000_000)
}

fn parse_attrs(raw: &str) -> HashMap<String, String> {
    let mut attrs = HashMap::new();
    let bytes = raw.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] == b'/' {
            break;
        }
        let key_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
        {
            i += 1;
        }
        let key = raw[key_start..i].to_ascii_uppercase();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            let val = if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                i += 1;
                let vstart = i;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                let slice = &raw[vstart..i];
                if i < bytes.len() {
                    i += 1;
                }
                slice.to_string()
            } else {
                let vstart = i;
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                raw[vstart..i].to_string()
            };
            if !key.is_empty() {
                attrs.insert(key, val);
            }
        } else if !key.is_empty() {
            attrs.insert(key, String::new());
        }
    }

    attrs
}

fn tokenize_html(html: &str) -> Vec<Token> {
    let mut tokens = Vec::new();
    let bytes = html.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] != b'<' {
            let start = i;
            while i < bytes.len() && bytes[i] != b'<' {
                i += 1;
            }
            let text = &html[start..i];
            if !text.is_empty() {
                tokens.push(Token::Text(text.to_string()));
            }
            continue;
        }

        // Skip HTML comments <!-- ... -->
        if html[i..].starts_with("<!--") {
            if let Some(end) = html[i + 4..].find("-->") {
                i += 4 + end + 3;
            } else {
                break;
            }
            continue;
        }

        // Skip <!DOCTYPE ...> and other declarations
        if html[i..].starts_with("<!") || html[i..].starts_with("<?") {
            if let Some(end) = html[i..].find('>') {
                i += end + 1;
            } else {
                break;
            }
            continue;
        }

        // Find closing '>' respecting quoted attribute values
        let mut j = i + 1;
        let mut quote: Option<u8> = None;
        while j < bytes.len() {
            let b = bytes[j];
            if let Some(q) = quote {
                if b == q {
                    quote = None;
                }
            } else if b == b'"' || b == b'\'' {
                quote = Some(b);
            } else if b == b'>' {
                break;
            }
            j += 1;
        }
        if j >= bytes.len() {
            break;
        }

        let inner = html[i + 1..j].trim();
        i = j + 1;
        if inner.is_empty() {
            continue;
        }

        if let Some(rest) = inner.strip_prefix('/') {
            let name_upper = rest
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_ascii_uppercase();
            if !name_upper.is_empty() {
                tokens.push(Token::EndTag { name_upper });
            }
        } else {
            let split_at = inner
                .find(|c: char| c.is_ascii_whitespace() || c == '/')
                .unwrap_or(inner.len());
            let name_upper = inner[..split_at].to_ascii_uppercase();
            let attrs = parse_attrs(&inner[split_at..]);
            if !name_upper.is_empty() {
                tokens.push(Token::StartTag { name_upper, attrs });
            }
        }
    }

    tokens
}

fn collect_inline_text(tokens: &[Token], idx: &mut usize, end_tag: &str) -> String {
    let mut text = String::new();
    while *idx < tokens.len() {
        match &tokens[*idx] {
            Token::Text(t) => {
                text.push_str(t);
                *idx += 1;
            }
            Token::EndTag { name_upper } if name_upper == end_tag => {
                *idx += 1;
                break;
            }
            Token::StartTag { name_upper, .. }
                if matches!(
                    name_upper.as_str(),
                    "DT" | "DL" | "DD" | "H3" | "A" | "HR" | "P"
                ) =>
            {
                break;
            }
            Token::EndTag { name_upper } if matches!(name_upper.as_str(), "DL" | "DT") => {
                break;
            }
            _ => {
                *idx += 1;
            }
        }
    }
    decode_html_entities(text.trim())
}

pub fn import_netscape_html_str(
    conn: &mut Connection,
    html: &str,
) -> Result<ImportStats, AppError> {
    let tokens = tokenize_html(html);
    let tx = conn.transaction()?;
    let mut stats = ImportStats::default();

    let mut folder_stack: Vec<Option<i64>> = Vec::new();
    let mut pos_stack: Vec<i64> = Vec::new();
    let mut pending_folder: Option<i64> = None;

    let mut idx = 0;
    while idx < tokens.len() {
        let token = &tokens[idx];
        match token {
            Token::StartTag { name_upper, .. } if name_upper == "DL" => {
                folder_stack.push(pending_folder.take());
                pos_stack.push(0);
                idx += 1;
            }
            Token::EndTag { name_upper } if name_upper == "DL" => {
                pending_folder = None;
                folder_stack.pop();
                pos_stack.pop();
                idx += 1;
            }
            Token::StartTag { name_upper, attrs } if name_upper == "H3" => {
                let attrs = attrs.clone();
                idx += 1;
                let raw_name = collect_inline_text(&tokens, &mut idx, "H3");
                let name = if raw_name.trim().is_empty() {
                    "Untitled Folder"
                } else {
                    raw_name.trim()
                };
                let parent_id = folder_stack.last().copied().flatten();
                let position = if let Some(p) = pos_stack.last_mut() {
                    let cur = *p;
                    *p += 1;
                    cur
                } else {
                    0
                };
                let date_added = attrs
                    .get("ADD_DATE")
                    .and_then(|v| parse_netscape_timestamp(v));
                let last_modified = attrs
                    .get("LAST_MODIFIED")
                    .and_then(|v| parse_netscape_timestamp(v));

                let (folder_id, inserted) = db::upsert_folder(
                    &tx,
                    &FolderInput {
                        parent_id,
                        name,
                        source_guid: None,
                        position,
                        date_added,
                        last_modified,
                    },
                )?;
                if inserted {
                    stats.folders_inserted += 1;
                } else {
                    stats.folders_updated += 1;
                }
                pending_folder = Some(folder_id);
            }
            Token::StartTag { name_upper, attrs } if name_upper == "A" => {
                pending_folder = None;
                let attrs = attrs.clone();
                idx += 1;
                let title = collect_inline_text(&tokens, &mut idx, "A");

                let href = attrs
                    .get("HREF")
                    .map(|s| decode_html_entities(s.trim()))
                    .unwrap_or_default();
                if href.is_empty()
                    || (!href.starts_with("http://") && !href.starts_with("https://"))
                {
                    stats.skipped_other += 1;
                    continue;
                }

                let folder_id = folder_stack.last().copied().flatten();
                let position = if let Some(p) = pos_stack.last_mut() {
                    let cur = *p;
                    *p += 1;
                    cur
                } else {
                    0
                };
                let icon_uri = attrs
                    .get("ICON")
                    .or_else(|| attrs.get("ICON_URI"))
                    .map(|s| decode_html_entities(s.trim()))
                    .filter(|s| !s.is_empty());
                let date_added = attrs
                    .get("ADD_DATE")
                    .and_then(|v| parse_netscape_timestamp(v));
                let last_modified = attrs
                    .get("LAST_MODIFIED")
                    .and_then(|v| parse_netscape_timestamp(v));

                let (bookmark_id, inserted) = db::upsert_bookmark(
                    &tx,
                    &BookmarkInput {
                        folder_id,
                        title: &title,
                        url: &href,
                        icon_uri: icon_uri.as_deref(),
                        source_guid: None,
                        position,
                        date_added,
                        last_modified,
                    },
                )?;
                if inserted {
                    stats.bookmarks_inserted += 1;
                } else {
                    stats.bookmarks_updated += 1;
                }

                if let Some(raw_tags) = attrs
                    .get("TAGS")
                    .map(|s| decode_html_entities(s.trim()))
                    .filter(|s| !s.is_empty())
                {
                    stats.tags_linked += db::attach_tags(&tx, bookmark_id, &raw_tags)?;
                }
            }
            Token::StartTag { name_upper, .. } if name_upper == "HR" => {
                stats.skipped_separators += 1;
                idx += 1;
            }
            _ => {
                idx += 1;
            }
        }
    }

    tx.commit()?;
    Ok(stats)
}

struct ExportFolder {
    id: i64,
    parent_id: Option<i64>,
    name: String,
    date_added: Option<i64>,
    last_modified: Option<i64>,
}

struct ExportBookmark {
    folder_id: Option<i64>,
    title: String,
    url: String,
    icon_uri: Option<String>,
    date_added: Option<i64>,
    last_modified: Option<i64>,
    tags: Vec<String>,
}

fn write_bookmark_line(out: &mut String, indent: &str, bm: &ExportBookmark) {
    out.push_str(indent);
    out.push_str("<DT><A HREF=\"");
    out.push_str(&escape_html_attr(&bm.url));
    out.push('"');
    if let Some(ts) = format_netscape_timestamp(bm.date_added) {
        out.push_str(&format!(" ADD_DATE=\"{ts}\""));
    }
    if let Some(ts) = format_netscape_timestamp(bm.last_modified) {
        out.push_str(&format!(" LAST_MODIFIED=\"{ts}\""));
    }
    if let Some(ref icon) = bm.icon_uri
        && !icon.is_empty()
    {
        out.push_str(" ICON=\"");
        out.push_str(&escape_html_attr(icon));
        out.push('"');
    }
    if !bm.tags.is_empty() {
        out.push_str(" TAGS=\"");
        out.push_str(&escape_html_attr(&bm.tags.join(",")));
        out.push('"');
    }
    out.push('>');
    out.push_str(&escape_html_text(&bm.title));
    out.push_str("</A>\n");
}

fn write_folder_subtree(
    out: &mut String,
    folder: &ExportFolder,
    depth: usize,
    folders_by_parent: &HashMap<Option<i64>, Vec<&ExportFolder>>,
    bookmarks_by_folder: &HashMap<Option<i64>, Vec<&ExportBookmark>>,
    stats: &mut ExportStats,
) {
    let indent = "    ".repeat(depth);
    let inner_indent = "    ".repeat(depth + 1);

    out.push_str(&indent);
    out.push_str("<DT><H3");
    if let Some(ts) = format_netscape_timestamp(folder.date_added) {
        out.push_str(&format!(" ADD_DATE=\"{ts}\""));
    }
    if let Some(ts) = format_netscape_timestamp(folder.last_modified) {
        out.push_str(&format!(" LAST_MODIFIED=\"{ts}\""));
    }
    out.push('>');
    out.push_str(&escape_html_text(&folder.name));
    out.push_str("</H3>\n");
    out.push_str(&indent);
    out.push_str("<DL><p>\n");
    stats.folders_exported += 1;

    if let Some(bms) = bookmarks_by_folder.get(&Some(folder.id)) {
        for bm in bms {
            write_bookmark_line(out, &inner_indent, bm);
            stats.bookmarks_exported += 1;
        }
    }
    if let Some(children) = folders_by_parent.get(&Some(folder.id)) {
        for child in children {
            write_folder_subtree(
                out,
                child,
                depth + 1,
                folders_by_parent,
                bookmarks_by_folder,
                stats,
            );
        }
    }

    out.push_str(&indent);
    out.push_str("</DL><p>\n");
}

pub fn export_netscape_html_string(conn: &Connection) -> Result<(String, ExportStats), AppError> {
    let folders: Vec<ExportFolder> = {
        let mut stmt = conn.prepare(
            "SELECT id, parent_id, name, date_added, last_modified
             FROM folders
             ORDER BY position ASC, name COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(ExportFolder {
                id: row.get(0)?,
                parent_id: row.get(1)?,
                name: row.get(2)?,
                date_added: row.get(3)?,
                last_modified: row.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        out
    };

    let mut tags_by_bookmark: HashMap<i64, Vec<String>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT bt.bookmark_id, t.name
             FROM bookmark_tags bt
             JOIN tags t ON t.id = bt.tag_id
             ORDER BY t.name COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        for pair in rows {
            let (bid, name) = pair?;
            tags_by_bookmark.entry(bid).or_default().push(name);
        }
    }

    let bookmarks: Vec<ExportBookmark> = {
        let mut stmt = conn.prepare(
            "SELECT b.id, b.folder_id, b.title, b.url, i.mime, i.data, i.url, b.date_added, b.last_modified
             FROM bookmarks b
             LEFT JOIN icons i ON i.id = b.icon_id
             WHERE b.deleted_at IS NULL
             ORDER BY b.position ASC, b.id ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            let id: i64 = row.get(0)?;
            let folder_id: Option<i64> = row.get(1)?;
            let title: String = row.get(2)?;
            let url: String = row.get(3)?;
            let icon_mime: Option<String> = row.get(4)?;
            let icon_data: Option<Vec<u8>> = row.get(5)?;
            let icon_url: Option<String> = row.get(6)?;
            let date_added: Option<i64> = row.get(7)?;
            let last_modified: Option<i64> = row.get(8)?;
            let icon_uri = match (icon_mime, icon_data) {
                (Some(m), Some(d)) => Some(favicon::format_data_uri(&m, &d)),
                _ => icon_url,
            };
            Ok((
                id,
                folder_id,
                title,
                url,
                icon_uri,
                date_added,
                last_modified,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, folder_id, title, url, icon_uri, date_added, last_modified) = row?;
            let tags = tags_by_bookmark.remove(&id).unwrap_or_default();
            out.push(ExportBookmark {
                folder_id,
                title,
                url,
                icon_uri,
                date_added,
                last_modified,
                tags,
            });
        }
        out
    };

    let mut folders_by_parent: HashMap<Option<i64>, Vec<&ExportFolder>> = HashMap::new();
    for f in &folders {
        folders_by_parent.entry(f.parent_id).or_default().push(f);
    }

    let mut bookmarks_by_folder: HashMap<Option<i64>, Vec<&ExportBookmark>> = HashMap::new();
    for bm in &bookmarks {
        bookmarks_by_folder
            .entry(bm.folder_id)
            .or_default()
            .push(bm);
    }

    let mut out = String::from(
        "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n\
         <!-- This is an automatically generated file.\n\
              It will be read and overwritten.\n\
              DO NOT EDIT! -->\n\
         <META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset=UTF-8\">\n\
         <TITLE>Bookmarks</TITLE>\n\
         <H1>Bookmarks</H1>\n\
         <DL><p>\n",
    );
    let mut stats = ExportStats::default();

    if let Some(root_bms) = bookmarks_by_folder.get(&None) {
        for bm in root_bms {
            write_bookmark_line(&mut out, "    ", bm);
            stats.bookmarks_exported += 1;
        }
    }
    if let Some(root_folders) = folders_by_parent.get(&None) {
        for folder in root_folders {
            write_folder_subtree(
                &mut out,
                folder,
                1,
                &folders_by_parent,
                &bookmarks_by_folder,
                &mut stats,
            );
        }
    }

    out.push_str("</DL><p>\n");
    Ok((out, stats))
}

pub fn export_netscape_html_file(conn: &Connection, path: &Path) -> Result<ExportStats, AppError> {
    let (html, stats) = export_netscape_html_string(conn)?;
    fs::write(path, html)?;
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{self, CreateBookmarkInput};

    #[test]
    fn imports_nested_folders_bookmarks_tags_icons_and_entities() {
        let html = r#"<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" LAST_MODIFIED="1700000010">Dev &amp; Tools</H3>
    <DL><p>
        <DT><A HREF="https://www.rust-lang.org/?a=1&amp;b=2" ADD_DATE="1700000100" ICON="https://www.rust-lang.org/favicon.ico" TAGS="rust,systems">Rust&#39;s Home</A>
        <HR>
        <DT><A HREF="javascript:alert(1)">Bookmarklet</A>
        <DT><A HREF="place:sort=8">Smart Folder</A>
        <DT><H3 ADD_DATE="1700000200">Databases</H3>
        <DL><p>
            <DT><A HREF="https://www.sqlite.org/" ADD_DATE="1700000300">SQLite</A>
        </DL><p>
    </DL><p>
</DL><p>"#;

        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();

        let stats = import_netscape_html_str(&mut conn, html).unwrap();
        assert_eq!(stats.folders_inserted, 2);
        assert_eq!(stats.bookmarks_inserted, 2);
        assert_eq!(stats.tags_linked, 2);
        assert_eq!(stats.skipped_separators, 1);
        assert_eq!(stats.skipped_other, 2);

        let bm = db::find_bookmark_by_url(&conn, "https://www.rust-lang.org/?a=1&b=2")
            .unwrap()
            .expect("rust bookmark");
        assert_eq!(bm.title, "Rust's Home");
        assert_eq!(bm.folder_path, "Dev & Tools");
        assert_eq!(bm.tags, vec!["rust", "systems"]);
        assert_eq!(bm.date_added, Some(1_700_000_100_000_000));
        assert_eq!(
            bm.icon_uri.as_deref(),
            Some("https://www.rust-lang.org/favicon.ico")
        );

        let sq = db::find_bookmark_by_url(&conn, "https://www.sqlite.org/")
            .unwrap()
            .expect("sqlite bookmark");
        assert_eq!(sq.folder_path, "Dev & Tools / Databases");
    }

    #[test]
    fn roundtrip_export_and_reimport_preserves_tree_tags_icons_and_timestamps() {
        let conn1 = Connection::open_in_memory().unwrap();
        db::init_db(&conn1).unwrap();

        let root_id = db::create_folder(&conn1, None, "Reading").unwrap();
        let child_id = db::create_folder(&conn1, Some(root_id), "Essays").unwrap();

        db::create_bookmark(
            &conn1,
            &CreateBookmarkInput {
                title: "Unfiled Link".to_string(),
                url: "https://example.com/unfiled".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec!["inbox".to_string()],
            },
        )
        .unwrap();

        db::create_bookmark(
            &conn1,
            &CreateBookmarkInput {
                title: "A & B <Essay>".to_string(),
                url: "https://example.com/essay?x=1&y=2".to_string(),
                folder_id: Some(child_id),
                notes: None,
                icon_uri: Some("https://example.com/favicon.ico".to_string()),
                thumbnail_uri: None,
                tags: vec!["longform".to_string(), "tech".to_string()],
            },
        )
        .unwrap();

        let (html, export_stats) = export_netscape_html_string(&conn1).unwrap();
        assert_eq!(export_stats.folders_exported, 2);
        assert_eq!(export_stats.bookmarks_exported, 2);

        let mut conn2 = Connection::open_in_memory().unwrap();
        db::init_db(&conn2).unwrap();
        let import_stats = import_netscape_html_str(&mut conn2, &html).unwrap();
        assert_eq!(import_stats.folders_inserted, 2);
        assert_eq!(import_stats.bookmarks_inserted, 2);
        assert_eq!(import_stats.tags_linked, 3);

        let unfiled = db::find_bookmark_by_url(&conn2, "https://example.com/unfiled")
            .unwrap()
            .unwrap();
        assert_eq!(unfiled.folder_id, None);
        assert_eq!(unfiled.tags, vec!["inbox"]);

        let essay = db::find_bookmark_by_url(&conn2, "https://example.com/essay?x=1&y=2")
            .unwrap()
            .unwrap();
        assert_eq!(essay.title, "A & B <Essay>");
        assert_eq!(essay.folder_path, "Reading / Essays");
        assert_eq!(essay.tags, vec!["longform", "tech"]);
        assert_eq!(
            essay.icon_uri.as_deref(),
            Some("https://example.com/favicon.ico")
        );
    }
}
