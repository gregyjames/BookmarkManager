use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use zeroize::Zeroizing;

use crate::crypto;
use crate::gui::DbSession;

const FLUSH_COALESCE_DELAY: Duration = Duration::from_millis(250);

struct FlushSignalState {
    pending: bool,
    shutdown: bool,
}

pub(crate) struct FlushSignal {
    state: Mutex<FlushSignalState>,
    cv: Condvar,
}

impl FlushSignal {
    pub(crate) fn new() -> Self {
        Self {
            state: Mutex::new(FlushSignalState {
                pending: false,
                shutdown: false,
            }),
            cv: Condvar::new(),
        }
    }

    pub(crate) fn notify_dirty(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.pending = true;
            self.cv.notify_one();
        }
    }

    pub(crate) fn notify_shutdown(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.shutdown = true;
            self.cv.notify_one();
        }
    }
}

pub(crate) struct FlushSnapshot {
    pub(crate) path: String,
    pub(crate) plaintext: Zeroizing<Vec<u8>>,
    pub(crate) derived_key: crypto::DerivedKey,
    pub(crate) generation: u64,
    pub(crate) epoch: u64,
}

pub(crate) struct FlushWriteState {
    last_path: String,
    last_generation: u64,
    min_epoch: u64,
}

impl FlushWriteState {
    pub(crate) fn new() -> Self {
        Self {
            last_path: String::new(),
            last_generation: 0,
            min_epoch: 1,
        }
    }

    pub(crate) fn fence_epoch(&mut self, new_epoch: u64) {
        self.min_epoch = new_epoch;
    }

    pub(crate) fn record_direct_write(&mut self, path: String, generation: u64, new_epoch: u64) {
        self.min_epoch = new_epoch;
        self.last_path = path;
        self.last_generation = generation;
    }
}

fn write_flush_snapshot_locked(
    guard: &mut FlushWriteState,
    snap: FlushSnapshot,
    encrypted: &[u8],
) -> Result<(), String> {
    if snap.epoch < guard.min_epoch {
        return Ok(());
    }
    if guard.last_path == snap.path && snap.generation <= guard.last_generation {
        return Ok(());
    }
    crypto::atomic_write(Path::new(&snap.path), encrypted).map_err(|e| e.to_string())?;
    guard.last_path = snap.path;
    guard.last_generation = snap.generation;
    Ok(())
}

fn write_flush_snapshot(
    io_state: &Mutex<FlushWriteState>,
    snap: FlushSnapshot,
) -> Result<(), String> {
    let encrypted = crypto::encrypt_bytes_with_key(snap.plaintext.as_slice(), &snap.derived_key)
        .map_err(|e| e.to_string())?;
    let mut guard = io_state.lock().map_err(|_| "flush lock poisoned")?;
    write_flush_snapshot_locked(&mut guard, snap, &encrypted)
}

#[derive(Clone)]
pub(crate) struct FlushCoordinator {
    io_state: Arc<Mutex<FlushWriteState>>,
    signal: Arc<FlushSignal>,
}

impl FlushCoordinator {
    pub(crate) fn new() -> Self {
        Self {
            io_state: Arc::new(Mutex::new(FlushWriteState::new())),
            signal: Arc::new(FlushSignal::new()),
        }
    }

    pub(crate) fn signal(&self) -> Arc<FlushSignal> {
        Arc::clone(&self.signal)
    }

    fn lock_io(&self) -> Result<MutexGuard<'_, FlushWriteState>, String> {
        self.io_state.lock().map_err(|_| "flush lock poisoned".to_string())
    }

    pub(crate) fn with_io_and_session<T, F>(
        &self,
        session: &Mutex<DbSession>,
        f: F,
    ) -> Result<T, String>
    where
        F: FnOnce(&mut FlushWriteState, &mut DbSession) -> Result<T, String>,
    {
        let mut io_guard = self.lock_io()?;
        let mut session_guard = session.lock().map_err(|_| "database lock poisoned")?;
        f(&mut io_guard, &mut session_guard)
    }

    pub(crate) fn flush_locked(
        io_guard: &mut FlushWriteState,
        session: &mut DbSession,
    ) -> Result<(), String> {
        let Some(snap) = session.take_flush_snapshot(false)? else {
            return Ok(());
        };
        let path = snap.path.clone();
        let generation = snap.generation;
        let encrypted =
            crypto::encrypt_bytes_with_key(snap.plaintext.as_slice(), &snap.derived_key)
                .map_err(|e| e.to_string())?;
        write_flush_snapshot_locked(io_guard, snap, &encrypted)?;
        session.mark_flushed(&path, generation);
        Ok(())
    }

    pub(crate) fn flush_now(
        &self,
        session: &Arc<Mutex<DbSession>>,
        force: bool,
    ) -> Result<(), String> {
        let snap = {
            let mut guard = session.lock().map_err(|_| "database lock poisoned")?;
            guard.take_flush_snapshot(force)?
        };
        let Some(snap) = snap else {
            return Ok(());
        };
        let path = snap.path.clone();
        let generation = snap.generation;
        write_flush_snapshot(&self.io_state, snap)?;
        if let Ok(mut guard) = session.lock() {
            guard.mark_flushed(&path, generation);
        }
        Ok(())
    }

    pub(crate) fn spawn_worker(&self, session: Arc<Mutex<DbSession>>) {
        let flusher = self.clone();
        thread::spawn(move || {
            loop {
                let should_shutdown = {
                    let Ok(mut guard) = flusher.signal.state.lock() else {
                        break;
                    };
                    while !guard.pending && !guard.shutdown {
                        guard = match flusher.signal.cv.wait(guard) {
                            Ok(g) => g,
                            Err(_) => return,
                        };
                    }
                    guard.shutdown
                };

                if !should_shutdown {
                    thread::sleep(FLUSH_COALESCE_DELAY);
                }

                let pending = if let Ok(mut guard) = flusher.signal.state.lock() {
                    let was_pending = guard.pending;
                    guard.pending = false;
                    was_pending
                } else {
                    false
                };

                if pending {
                    let _ = flusher.flush_now(&session, false);
                }

                if should_shutdown {
                    break;
                }
            }
        });
    }

    pub(crate) fn shutdown(&self) {
        self.signal.notify_shutdown();
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn write_flush_snapshot_skips_stale_generations() {
        let tmp = std::env::temp_dir().join(format!(
            "bookmarks_flush_snapshot_test_{}.db",
            std::process::id()
        ));
        let path_str = tmp.to_string_lossy().into_owned();
        let io_state = Mutex::new(FlushWriteState::new());
        let derived_key = crypto::DerivedKey::derive_new("flush-test-pass").unwrap();

        let snap_v2 = FlushSnapshot {
            path: path_str.clone(),
            plaintext: Zeroizing::new(b"version-2".to_vec()),
            derived_key: derived_key.clone(),
            generation: 2,
            epoch: 1,
        };
        let snap_v1 = FlushSnapshot {
            path: path_str,
            plaintext: Zeroizing::new(b"version-1".to_vec()),
            derived_key,
            generation: 1,
            epoch: 1,
        };

        write_flush_snapshot(&io_state, snap_v2).unwrap();
        write_flush_snapshot(&io_state, snap_v1).unwrap();

        let raw = fs::read(&tmp).unwrap();
        let (decrypted, _) = crypto::decrypt_bytes_with_key(&raw, "flush-test-pass").unwrap();
        assert_eq!(decrypted.as_slice(), b"version-2");

        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn write_flush_snapshot_persists_after_epoch_advance_and_rejects_old_epoch() {
        let tmp = std::env::temp_dir().join(format!(
            "bookmarks_flush_epoch_test_{}.db",
            std::process::id()
        ));
        let path_str = tmp.to_string_lossy().into_owned();
        let io_state = Mutex::new(FlushWriteState::new());
        let derived_key = crypto::DerivedKey::derive_new("epoch-test-pass").unwrap();

        write_flush_snapshot(
            &io_state,
            FlushSnapshot {
                path: path_str.clone(),
                plaintext: Zeroizing::new(b"epoch-1-gen-1".to_vec()),
                derived_key: derived_key.clone(),
                generation: 1,
                epoch: 1,
            },
        )
        .unwrap();

        // Simulate epoch advance (e.g. lock/reopen/rekey) without resetting generation.
        io_state.lock().unwrap().fence_epoch(2);

        write_flush_snapshot(
            &io_state,
            FlushSnapshot {
                path: path_str.clone(),
                plaintext: Zeroizing::new(b"epoch-2-gen-2".to_vec()),
                derived_key: derived_key.clone(),
                generation: 2,
                epoch: 2,
            },
        )
        .unwrap();

        // Late snapshot from epoch 1 with higher generation must be rejected.
        write_flush_snapshot(
            &io_state,
            FlushSnapshot {
                path: path_str,
                plaintext: Zeroizing::new(b"stale-epoch-1".to_vec()),
                derived_key,
                generation: 99,
                epoch: 1,
            },
        )
        .unwrap();

        let raw = fs::read(&tmp).unwrap();
        let (decrypted, _) = crypto::decrypt_bytes_with_key(&raw, "epoch-test-pass").unwrap();
        assert_eq!(decrypted.as_slice(), b"epoch-2-gen-2");

        let _ = fs::remove_file(&tmp);
    }
}
