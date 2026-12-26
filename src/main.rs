#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod crypto;
mod db;
mod error;
mod favicon;
mod firefox;
mod flush;
mod gui;
mod netscape;
mod settings;

use std::path::Path;
use std::process::ExitCode;

use rusqlite::Connection;

use crate::error::AppError;

const DEFAULT_DB_PATH: &str = "bookmarks.db";

enum Command {
    Gui {
        db_path: Option<String>,
    },
    Import {
        input_path: String,
        db_path: String,
    },
    Export {
        output_path: String,
        db_path: String,
    },
    Help,
}

fn print_usage() {
    eprintln!("Usage:");
    eprintln!("  bookmarks [--db <db-path>]                              Launch desktop GUI");
    eprintln!(
        "  bookmarks import <json-or-html-path> [--db <db-path>]   Import Firefox JSON or Netscape HTML"
    );
    eprintln!(
        "  bookmarks export <netscape-html-path> [--db <db-path>]  Export Netscape Bookmarks HTML"
    );
    eprintln!();
    eprintln!("Options:");
    eprintln!("  --db <path>   Path to SQLite database (default: {DEFAULT_DB_PATH})");
    eprintln!("  -h, --help    Show this help message");
}

fn parse_args(args: Vec<String>) -> Result<Command, AppError> {
    let args: Vec<String> = args
        .into_iter()
        .filter(|a| !a.starts_with("-psn_"))
        .collect();

    if args.is_empty() {
        return Ok(Command::Gui { db_path: None });
    }

    if matches!(args[0].as_str(), "-h" | "--help") {
        return Ok(Command::Help);
    }

    if args[0] == "import" {
        let mut input_path: Option<String> = None;
        let mut db_path = DEFAULT_DB_PATH.to_string();
        let mut i = 1;

        while i < args.len() {
            match args[i].as_str() {
                "-h" | "--help" => return Ok(Command::Help),
                "--db" => {
                    i += 1;
                    let Some(val) = args.get(i) else {
                        return Err(AppError::InvalidInput("--db requires a path".to_string()));
                    };
                    db_path = val.clone();
                }
                arg if arg.starts_with('-') => {
                    return Err(AppError::InvalidInput(format!("unknown option '{arg}'")));
                }
                arg => {
                    if input_path.is_some() {
                        return Err(AppError::InvalidInput(format!(
                            "unexpected argument '{arg}'"
                        )));
                    }
                    input_path = Some(arg.to_string());
                }
            }
            i += 1;
        }

        let Some(input_path) = input_path else {
            return Err(AppError::InvalidInput(
                "missing <firefox-json-path>".to_string(),
            ));
        };

        return Ok(Command::Import {
            input_path,
            db_path,
        });
    }

    if args[0] == "export" {
        let mut output_path: Option<String> = None;
        let mut db_path = DEFAULT_DB_PATH.to_string();
        let mut i = 1;

        while i < args.len() {
            match args[i].as_str() {
                "-h" | "--help" => return Ok(Command::Help),
                "--db" => {
                    i += 1;
                    let Some(val) = args.get(i) else {
                        return Err(AppError::InvalidInput("--db requires a path".to_string()));
                    };
                    db_path = val.clone();
                }
                arg if arg.starts_with('-') => {
                    return Err(AppError::InvalidInput(format!("unknown option '{arg}'")));
                }
                arg => {
                    if output_path.is_some() {
                        return Err(AppError::InvalidInput(format!(
                            "unexpected argument '{arg}'"
                        )));
                    }
                    output_path = Some(arg.to_string());
                }
            }
            i += 1;
        }

        let Some(output_path) = output_path else {
            return Err(AppError::InvalidInput(
                "missing <netscape-html-path>".to_string(),
            ));
        };

        return Ok(Command::Export {
            output_path,
            db_path,
        });
    }

    // GUI mode with optional --db <path>
    let mut db_path: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => return Ok(Command::Help),
            "--db" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    return Err(AppError::InvalidInput("--db requires a path".to_string()));
                };
                db_path = Some(val.clone());
            }
            arg => {
                return Err(AppError::InvalidInput(format!("unknown argument '{arg}'")));
            }
        }
        i += 1;
    }

    Ok(Command::Gui { db_path })
}

fn run_import(input_path: &str, db_path: &str) -> Result<(), AppError> {
    let mut conn = Connection::open(db_path)?;
    db::init_db(&conn)?;
    let contents = std::fs::read_to_string(Path::new(input_path))?;
    let stats = if netscape::is_netscape_html(&contents, Some(input_path)) {
        netscape::import_netscape_html_str(&mut conn, &contents)?
    } else {
        firefox::import_firefox_json_str(&mut conn, &contents)?
    };

    println!(
        "Imported from {input_path} into {db_path}:\n\
         - folders: {} inserted, {} updated\n\
         - bookmarks: {} inserted, {} updated\n\
         - tags linked: {}\n\
         - skipped: {} separators, {} other",
        stats.folders_inserted,
        stats.folders_updated,
        stats.bookmarks_inserted,
        stats.bookmarks_updated,
        stats.tags_linked,
        stats.skipped_separators,
        stats.skipped_other
    );
    Ok(())
}

fn run_export(output_path: &str, db_path: &str) -> Result<(), AppError> {
    let conn = Connection::open(db_path)?;
    db::init_db(&conn)?;
    let stats = netscape::export_netscape_html_file(&conn, Path::new(output_path))?;
    println!(
        "Exported from {db_path} to {output_path}:\n\
         - folders: {}\n\
         - bookmarks: {}",
        stats.folders_exported, stats.bookmarks_exported
    );
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();

    match parse_args(args) {
        Ok(Command::Help) => {
            print_usage();
            ExitCode::SUCCESS
        }
        Ok(Command::Gui { db_path }) => {
            gui::launch_gui(db_path);
            ExitCode::SUCCESS
        }
        Ok(Command::Import {
            input_path,
            db_path,
        }) => match run_import(&input_path, &db_path) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("Error: {err}");
                ExitCode::from(1)
            }
        },
        Ok(Command::Export {
            output_path,
            db_path,
        }) => match run_export(&output_path, &db_path) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("Error: {err}");
                ExitCode::from(1)
            }
        },
        Err(err) => {
            eprintln!("Error: {err}");
            eprintln!();
            print_usage();
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_args_ignores_macos_psn_and_supports_db_flag() {
        let cmd = parse_args(vec!["-psn_0_12345".to_string()]).unwrap();
        match cmd {
            Command::Gui { db_path } => assert_eq!(db_path, None),
            _ => panic!("expected Gui command"),
        }

        let cmd = parse_args(vec!["--db".to_string(), "custom.db".to_string()]).unwrap();
        match cmd {
            Command::Gui { db_path } => assert_eq!(db_path.as_deref(), Some("custom.db")),
            _ => panic!("expected Gui command"),
        }
    }

    #[test]
    fn parse_args_supports_export_command() {
        let cmd = parse_args(vec![
            "export".to_string(),
            "out.html".to_string(),
            "--db".to_string(),
            "vault.db".to_string(),
        ])
        .unwrap();
        match cmd {
            Command::Export {
                output_path,
                db_path,
            } => {
                assert_eq!(output_path, "out.html");
                assert_eq!(db_path, "vault.db");
            }
            _ => panic!("expected Export command"),
        }
    }
}
