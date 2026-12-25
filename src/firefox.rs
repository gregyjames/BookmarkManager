use std::fs;
use std::path::Path;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::db::{self, BookmarkInput, FolderInput};
use crate::error::AppError;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum NodeType {
    #[serde(rename = "text/x-moz-place")]
    Bookmark,
    #[serde(rename = "text/x-moz-place-container")]
    Folder,
    #[serde(rename = "text/x-moz-place-separator")]
    Separator,
    #[default]
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirefoxNode {
    pub guid: Option<String>,
    pub title: Option<String>,
    pub index: Option<i64>,
    pub date_added: Option<i64>,
    pub last_modified: Option<i64>,
    pub id: Option<i64>,
    pub type_code: Option<i64>,
    #[serde(rename = "type", default)]
    pub node_type: NodeType,
    pub root: Option<String>,
    pub uri: Option<String>,
    pub icon_uri: Option<String>,
    pub tags: Option<String>,
    #[serde(default)]
    pub children: Vec<FirefoxNode>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportStats {
    pub folders_inserted: usize,
    pub folders_updated: usize,
    pub bookmarks_inserted: usize,
    pub bookmarks_updated: usize,
    pub tags_linked: usize,
    pub skipped_separators: usize,
    pub skipped_other: usize,
}

pub fn import_firefox_json_file(
    conn: &mut Connection,
    path: &Path,
) -> Result<ImportStats, AppError> {
    let contents = fs::read_to_string(path)?;
    import_firefox_json_str(conn, &contents)
}

pub fn import_firefox_json_str(
    conn: &mut Connection,
    json: &str,
) -> Result<ImportStats, AppError> {
    let root: FirefoxNode = serde_json::from_str(json)?;
    import_firefox_tree(conn, &root)
}

pub fn import_firefox_tree(
    conn: &mut Connection,
    root: &FirefoxNode,
) -> Result<ImportStats, AppError> {
    let tx = conn.transaction()?;
    let mut stats = ImportStats::default();

    if root.root.as_deref() == Some("placesRoot") {
        for child in &root.children {
            import_node(&tx, child, None, &mut stats)?;
        }
    } else {
        import_node(&tx, root, None, &mut stats)?;
    }

    tx.commit()?;
    Ok(stats)
}

fn import_node(
    conn: &Connection,
    node: &FirefoxNode,
    parent_id: Option<i64>,
    stats: &mut ImportStats,
) -> Result<(), AppError> {
    match node.node_type {
        NodeType::Folder => {
            let name = node
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    node.root
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or("Untitled Folder");

            let (folder_id, inserted) = db::upsert_folder(
                conn,
                &FolderInput {
                    parent_id,
                    name,
                    source_guid: node.guid.as_deref(),
                    position: node.index.unwrap_or(0),
                    date_added: node.date_added,
                    last_modified: node.last_modified,
                },
            )?;

            if inserted {
                stats.folders_inserted += 1;
            } else {
                stats.folders_updated += 1;
            }

            for child in &node.children {
                import_node(conn, child, Some(folder_id), stats)?;
            }
        }
        NodeType::Bookmark => {
            let Some(url) = node
                .uri
                .as_deref()
                .and_then(|u| db::validate_bookmark_url(u).ok())
            else {
                stats.skipped_other += 1;
                return Ok(());
            };

            let title = node.title.as_deref().unwrap_or("");
            let (bookmark_id, inserted) = db::upsert_bookmark(
                conn,
                &BookmarkInput {
                    folder_id: parent_id,
                    title,
                    url: &url,
                    icon_uri: node.icon_uri.as_deref(),
                    source_guid: node.guid.as_deref(),
                    position: node.index.unwrap_or(0),
                    date_added: node.date_added,
                    last_modified: node.last_modified,
                },
            )?;

            if inserted {
                stats.bookmarks_inserted += 1;
            } else {
                stats.bookmarks_updated += 1;
            }

            if let Some(raw_tags) = node.tags.as_deref() {
                stats.tags_linked += db::attach_tags(conn, bookmark_id, raw_tags)?;
            }
        }
        NodeType::Separator => {
            stats.skipped_separators += 1;
        }
        NodeType::Unknown => {
            stats.skipped_other += 1;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_firefox_json() -> &'static str {
        r#"{
            "guid": "root________",
            "title": "",
            "index": 0,
            "dateAdded": 1700000000000000,
            "lastModified": 1700000001000000,
            "id": 1,
            "typeCode": 2,
            "type": "text/x-moz-place-container",
            "root": "placesRoot",
            "children": [
                {
                    "guid": "toolbar_____",
                    "title": "toolbar",
                    "index": 0,
                    "type": "text/x-moz-place-container",
                    "root": "toolbarFolder",
                    "children": [
                        {
                            "guid": "bm1_________",
                            "title": "Rust Lang",
                            "index": 0,
                            "dateAdded": 1700000002000000,
                            "lastModified": 1700000003000000,
                            "type": "text/x-moz-place",
                            "uri": "https://www.rust-lang.org/",
                            "iconUri": "https://www.rust-lang.org/favicon.ico?v=1",
                            "tags": "rust, programming, Rust"
                        },
                        {
                            "guid": "sep1________",
                            "index": 1,
                            "type": "text/x-moz-place-separator"
                        },
                        {
                            "guid": "place1______",
                            "title": "Most Visited",
                            "index": 2,
                            "type": "text/x-moz-place",
                            "uri": "place:sort=8&maxResults=10"
                        },
                        {
                            "guid": "unk1________",
                            "index": 3,
                            "type": "text/x-moz-something-new"
                        },
                        {
                            "guid": "sub1________",
                            "index": 4,
                            "type": "text/x-moz-place-container",
                            "children": [
                                {
                                    "guid": "bm2_________",
                                    "title": "SQLite",
                                    "index": 0,
                                    "type": "text/x-moz-place",
                                    "uri": "https://www.sqlite.org/",
                                    "iconUri": "fake-favicon-uri:https://www.sqlite.org/",
                                    "tags": "db, programming"
                                }
                            ]
                        }
                    ]
                }
            ]
        }"#
    }

    #[test]
    fn imports_nested_tree_tags_icons_and_skips_non_bookmarks() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();

        let stats = import_firefox_json_str(&mut conn, sample_firefox_json()).unwrap();
        assert_eq!(
            stats,
            ImportStats {
                folders_inserted: 2,
                folders_updated: 0,
                bookmarks_inserted: 2,
                bookmarks_updated: 0,
                tags_linked: 4, // rust, programming on bm1; db, programming on bm2
                skipped_separators: 1,
                skipped_other: 2, // place: URI + unknown node type
            }
        );

        let folder_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM folders", [], |r| r.get(0))
            .unwrap();
        let bookmark_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM bookmarks", [], |r| r.get(0))
            .unwrap();
        let tag_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0))
            .unwrap();
        let icon_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM icons", [], |r| r.get(0))
            .unwrap();
        assert_eq!(folder_count, 2);
        assert_eq!(bookmark_count, 2);
        assert_eq!(tag_count, 3); // rust, programming, db (case-insensitive dedup)
        assert_eq!(icon_count, 1); // fake-favicon-uri ignored

        let icon_uri: String = conn
            .query_row("SELECT url FROM icons LIMIT 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(icon_uri, "https://www.rust-lang.org/favicon.ico");
    }

    #[test]
    fn reimport_is_idempotent() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();

        import_firefox_json_str(&mut conn, sample_firefox_json()).unwrap();
        let second = import_firefox_json_str(&mut conn, sample_firefox_json()).unwrap();
        assert_eq!(
            second,
            ImportStats {
                folders_inserted: 0,
                folders_updated: 2,
                bookmarks_inserted: 0,
                bookmarks_updated: 2,
                tags_linked: 0,
                skipped_separators: 1,
                skipped_other: 2,
            }
        );
    }

    #[test]
    fn updates_existing_bookmark_and_folder_by_guid() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();

        import_firefox_json_str(&mut conn, sample_firefox_json()).unwrap();

        let updated_json = r#"{
            "guid": "root________",
            "title": "",
            "type": "text/x-moz-place-container",
            "root": "placesRoot",
            "children": [
                {
                    "guid": "toolbar_____",
                    "title": "Bookmarks Toolbar",
                    "index": 0,
                    "type": "text/x-moz-place-container",
                    "root": "toolbarFolder",
                    "children": [
                        {
                            "guid": "bm1_________",
                            "title": "The Rust Programming Language",
                            "index": 0,
                            "type": "text/x-moz-place",
                            "uri": "https://www.rust-lang.org/",
                            "tags": "rust, systems"
                        }
                    ]
                }
            ]
        }"#;

        let stats = import_firefox_json_str(&mut conn, updated_json).unwrap();
        assert_eq!(stats.folders_inserted, 0);
        assert_eq!(stats.folders_updated, 1);
        assert_eq!(stats.bookmarks_inserted, 0);
        assert_eq!(stats.bookmarks_updated, 1);
        assert_eq!(stats.tags_linked, 1); // "systems"

        let folder_name: String = conn
            .query_row(
                "SELECT name FROM folders WHERE source_guid = 'toolbar_____'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(folder_name, "Bookmarks Toolbar");

        let bm_title: String = conn
            .query_row(
                "SELECT title FROM bookmarks WHERE source_guid = 'bm1_________'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(bm_title, "The Rust Programming Language");
    }

    #[test]
    fn skips_non_http_bookmark_schemes() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();

        let json = r#"{
            "guid": "root________",
            "type": "text/x-moz-place-container",
            "children": [
                {
                    "guid": "js1_________",
                    "title": "Bookmarklet",
                    "type": "text/x-moz-place",
                    "uri": "javascript:alert(1)"
                },
                {
                    "guid": "file1_______",
                    "title": "Local file",
                    "type": "text/x-moz-place",
                    "uri": "file:///etc/passwd"
                },
                {
                    "guid": "ok1_________",
                    "title": "Example",
                    "type": "text/x-moz-place",
                    "uri": "https://example.com"
                }
            ]
        }"#;

        let stats = import_firefox_json_str(&mut conn, json).unwrap();
        assert_eq!(stats.bookmarks_inserted, 1);
        assert_eq!(stats.skipped_other, 2);
    }
}
