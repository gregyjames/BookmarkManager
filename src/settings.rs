use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

const VALID_THEMES: &[&str] = &["system", "light", "dark"];
const VALID_AUTO_LOCK_MINUTES: &[u64] = &[0, 5, 15, 30, 60];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct AppSettings {
    pub theme: String,
    pub auto_lock_minutes: u64,
    pub lock_on_sleep: bool,
    pub keep_running_in_tray: bool,
    pub hide_dock_when_closed: bool,
    pub tray_click_opens_menu: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "system".to_string(),
            auto_lock_minutes: 15,
            lock_on_sleep: true,
            keep_running_in_tray: true,
            hide_dock_when_closed: true,
            tray_click_opens_menu: true,
        }
    }
}

impl AppSettings {
    pub(crate) fn normalize(mut self) -> Self {
        if !VALID_THEMES.contains(&self.theme.as_str()) {
            self.theme = "system".to_string();
        }
        if !VALID_AUTO_LOCK_MINUTES.contains(&self.auto_lock_minutes) {
            self.auto_lock_minutes = 15;
        }
        self
    }
}

pub(crate) fn load_from_path(path: &Path) -> AppSettings {
    let Ok(raw) = fs::read_to_string(path) else {
        return AppSettings::default();
    };
    serde_json::from_str::<AppSettings>(&raw)
        .map(AppSettings::normalize)
        .unwrap_or_default()
}

pub(crate) fn load_existing_from_path(path: &Path) -> Option<AppSettings> {
    if !path.exists() {
        return None;
    }
    Some(load_from_path(path))
}

pub(crate) fn save_to_path(path: &Path, settings: &AppSettings) -> Result<(), String> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent).map_err(|e| format!("failed to create settings dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("failed to serialize settings: {e}"))?;
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("settings.json");
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".{file_name}.{}.{}.tmp", std::process::id(), seq));
    let write_res = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp_path)
        .and_then(|mut file| {
            file.write_all(json.as_bytes())?;
            file.sync_all()
        });
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed to write temp settings: {err}"));
    }
    if let Err(rename_err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed to save settings file: {rename_err}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_expected_values() {
        let s = AppSettings::default();
        assert_eq!(s.theme, "system");
        assert_eq!(s.auto_lock_minutes, 15);
        assert!(s.lock_on_sleep);
        assert!(s.keep_running_in_tray);
        assert!(s.hide_dock_when_closed);
        assert!(s.tray_click_opens_menu);
    }

    #[test]
    fn save_and_load_round_trip() {
        let base_dir = std::env::temp_dir().join(format!(
            "evermark_settings_roundtrip_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base_dir);
        let path = base_dir.join("settings.json");

        let custom = AppSettings {
            theme: "dark".to_string(),
            auto_lock_minutes: 30,
            lock_on_sleep: false,
            keep_running_in_tray: false,
            hide_dock_when_closed: false,
            tray_click_opens_menu: false,
        };
        save_to_path(&path, &custom).unwrap();
        let loaded = load_from_path(&path);
        assert_eq!(loaded, custom);

        let _ = fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn load_partial_json_uses_defaults_for_missing_fields() {
        let base_dir = std::env::temp_dir().join(format!(
            "evermark_settings_partial_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base_dir);
        fs::create_dir_all(&base_dir).unwrap();
        let path = base_dir.join("settings.json");
        fs::write(&path, r#"{"theme":"light","autoLockMinutes":5}"#).unwrap();

        let loaded = load_from_path(&path);
        assert_eq!(loaded.theme, "light");
        assert_eq!(loaded.auto_lock_minutes, 5);
        assert!(loaded.lock_on_sleep);
        assert!(loaded.keep_running_in_tray);
        assert!(loaded.hide_dock_when_closed);
        assert!(loaded.tray_click_opens_menu);

        let _ = fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn normalize_clamps_invalid_values() {
        let invalid = AppSettings {
            theme: "neon".to_string(),
            auto_lock_minutes: 42,
            ..AppSettings::default()
        };
        let normalized = invalid.normalize();
        assert_eq!(normalized.theme, "system");
        assert_eq!(normalized.auto_lock_minutes, 15);
    }

    #[test]
    fn load_existing_from_path_distinguishes_missing_and_saved_file() {
        let base_dir = std::env::temp_dir().join(format!(
            "evermark_settings_existing_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base_dir);
        let path = base_dir.join("settings.json");

        assert!(load_existing_from_path(&path).is_none());
        let custom = AppSettings {
            theme: "dark".to_string(),
            auto_lock_minutes: 5,
            ..AppSettings::default()
        };
        save_to_path(&path, &custom).unwrap();
        assert_eq!(load_existing_from_path(&path), Some(custom));

        let _ = fs::remove_dir_all(&base_dir);
    }
}
