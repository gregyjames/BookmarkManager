use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use zeroize::Zeroizing;

use crate::crypto;
use crate::gui::DbSession;

const FLUSH_COALESCE_DELAY: Duration = Duration::from_millis(250);
const FLUSH_RETRY_INITIAL_DELAY: Duration = Duration::from_secs(1);
const FLUSH_RETRY_MAX_DELAY: Duration = Duration::from_secs(30);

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

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct FlushStatusEvent {
    pub(crate) seq: u64,
    pub(crate) error: Option<String>,
    pub(crate) recovered: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum ClearFailureOutcome {
    NonePending,
    Cleared,
    NewerFailureRemains,
}

struct FlushErrorState {
    next_seq: u64,
    failed_seq: Option<u64>,
}

#[derive(Clone)]
pub(crate) struct FlushCoordinator {
    io_state: Arc<Mutex<FlushWriteState>>,
    signal: Arc<FlushSignal>,
    error_state: Arc<Mutex<FlushErrorState>>,
    worker: Arc<Mutex<Option<thread::JoinHandle<()>>>>,
}

impl FlushCoordinator {
    pub(crate) fn new() -> Self {
        Self {
            io_state: Arc::new(Mutex::new(FlushWriteState::new())),
            signal: Arc::new(FlushSignal::new()),
            error_state: Arc::new(Mutex::new(FlushErrorState {
                next_seq: 1,
                failed_seq: None,
            })),
            worker: Arc::new(Mutex::new(None)),
        }
    }

    fn begin_attempt(&self) -> u64 {
        let Ok(mut guard) = self.error_state.lock() else {
            return 0;
        };
        let seq = guard.next_seq;
        guard.next_seq += 1;
        seq
    }

    fn record_failure_at(&self, seq: u64) {
        if let Ok(mut guard) = self.error_state.lock() {
            guard.failed_seq = Some(guard.failed_seq.map_or(seq, |prev| prev.max(seq)));
        }
    }

    fn try_clear_failure(&self, attempt_seq: u64) -> ClearFailureOutcome {
        let Ok(mut guard) = self.error_state.lock() else {
            return ClearFailureOutcome::NonePending;
        };
        match guard.failed_seq {
            None => ClearFailureOutcome::NonePending,
            Some(failed) if attempt_seq > failed => {
                guard.failed_seq = None;
                ClearFailureOutcome::Cleared
            }
            Some(_) => ClearFailureOutcome::NewerFailureRemains,
        }
    }

    pub(crate) fn record_flush_error(&self) -> u64 {
        let seq = self.begin_attempt();
        self.record_failure_at(seq);
        self.signal.notify_dirty();
        seq
    }

    pub(crate) fn clear_recorded_failure(&self) -> u64 {
        let Ok(mut guard) = self.error_state.lock() else {
            return 0;
        };
        let seq = guard.next_seq;
        guard.next_seq += 1;
        guard.failed_seq = None;
        seq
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
        let seq = self.begin_attempt();
        self.flush_now_attempt(session, force, seq)
    }

    fn flush_now_attempt(
        &self,
        session: &Arc<Mutex<DbSession>>,
        force: bool,
        attempt_seq: u64,
    ) -> Result<(), String> {
        let snap = {
            let mut guard = session.lock().map_err(|_| "database lock poisoned")?;
            match guard.take_flush_snapshot(force) {
                Ok(snap) => snap,
                Err(err) => {
                    self.record_failure_at(attempt_seq);
                    return Err(err);
                }
            }
        };
        let Some(snap) = snap else {
            return Ok(());
        };
        let path = snap.path.clone();
        let generation = snap.generation;
        if let Err(err) = write_flush_snapshot(&self.io_state, snap) {
            self.record_failure_at(attempt_seq);
            return Err(err);
        }
        if let Ok(mut guard) = session.lock() {
            guard.mark_flushed(&path, generation);
        }
        Ok(())
    }

    pub(crate) fn spawn_worker<F>(&self, session: Arc<Mutex<DbSession>>, on_error: F)
    where
        F: FnMut(FlushStatusEvent) + Send + 'static,
    {
        self.spawn_worker_with_delays(
            session,
            FLUSH_COALESCE_DELAY,
            FLUSH_RETRY_INITIAL_DELAY,
            FLUSH_RETRY_MAX_DELAY,
            on_error,
        );
    }

    fn spawn_worker_with_delays<F>(
        &self,
        session: Arc<Mutex<DbSession>>,
        coalesce_delay: Duration,
        initial_retry_delay: Duration,
        max_retry_delay: Duration,
        mut on_error: F,
    ) where
        F: FnMut(FlushStatusEvent) + Send + 'static,
    {
        let flusher = self.clone();
        let handle = thread::spawn(move || {
            let mut retry_delay: Option<Duration> = None;

            loop {
                let (should_shutdown, was_pending) = {
                    let Ok(mut guard) = flusher.signal.state.lock() else {
                        break;
                    };
                    while !guard.pending && !guard.shutdown {
                        if let Some(delay) = retry_delay {
                            let (g, res) = match flusher.signal.cv.wait_timeout(guard, delay) {
                                Ok(pair) => pair,
                                Err(_) => return,
                            };
                            guard = g;
                            if res.timed_out() {
                                break;
                            }
                        } else {
                            guard = match flusher.signal.cv.wait(guard) {
                                Ok(g) => g,
                                Err(_) => return,
                            };
                        }
                    }
                    (guard.shutdown, guard.pending)
                };

                if was_pending && !should_shutdown {
                    let Ok(guard) = flusher.signal.state.lock() else {
                        break;
                    };
                    if !guard.shutdown {
                        let _ = flusher.signal.cv.wait_timeout(guard, coalesce_delay);
                    }
                }

                let pending_now = if let Ok(mut guard) = flusher.signal.state.lock() {
                    let p = guard.pending;
                    guard.pending = false;
                    p
                } else {
                    false
                };

                let should_retry = retry_delay.is_some();
                if pending_now || should_retry {
                    let attempt_seq = flusher.begin_attempt();
                    match flusher.flush_now_attempt(&session, false, attempt_seq) {
                        Ok(()) => match flusher.try_clear_failure(attempt_seq) {
                            ClearFailureOutcome::NonePending => {
                                retry_delay = None;
                            }
                            ClearFailureOutcome::Cleared => {
                                retry_delay = None;
                                on_error(FlushStatusEvent {
                                    seq: attempt_seq,
                                    error: None,
                                    recovered: true,
                                });
                            }
                            ClearFailureOutcome::NewerFailureRemains => {
                                if !should_shutdown {
                                    retry_delay = Some(initial_retry_delay);
                                }
                            }
                        },
                        Err(err) => {
                            eprintln!("encrypted vault flush failed: {err}");
                            on_error(FlushStatusEvent {
                                seq: attempt_seq,
                                error: Some(err),
                                recovered: false,
                            });
                            if !should_shutdown {
                                retry_delay = Some(retry_delay.map_or(
                                    initial_retry_delay,
                                    |d| (d * 2).min(max_retry_delay),
                                ));
                            }
                        }
                    }
                }

                if should_shutdown {
                    break;
                }
            }
        });
        if let Ok(mut guard) = self.worker.lock() {
            *guard = Some(handle);
        }
    }

    pub(crate) fn flush_until_clean(&self, session: &Arc<Mutex<DbSession>>) -> Result<(), String> {
        loop {
            self.flush_now(session, false)?;
            let pending = session
                .lock()
                .map_err(|_| "database lock poisoned")?
                .has_pending_flush();
            if !pending {
                return Ok(());
            }
        }
    }

    pub(crate) fn shutdown(&self, wait_for_worker: bool) {
        self.signal.notify_shutdown();
        if !wait_for_worker {
            return;
        }
        if let Ok(mut guard) = self.worker.lock()
            && let Some(handle) = guard.take()
        {
            let _ = handle.join();
        }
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

    #[test]
    fn worker_retries_failed_flush_and_reports_recovery() {
        use std::sync::mpsc;

        let base_dir = std::env::temp_dir().join(format!(
            "bookmarks_flush_retry_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base_dir);
        let db_path = base_dir.join("vault.db");
        let path_str = db_path.to_string_lossy().into_owned();

        let flusher = FlushCoordinator::new();
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::db::init_db(&conn).unwrap();
        let derived_key = crypto::DerivedKey::derive_new("retry-test-pass").unwrap();
        let session = Arc::new(Mutex::new(DbSession::new_encrypted_for_test(
            path_str,
            conn,
            "retry-test-pass",
            derived_key,
            flusher.signal(),
        )));

        let (tx, rx) = mpsc::channel();
        flusher.spawn_worker_with_delays(
            Arc::clone(&session),
            Duration::from_millis(10),
            Duration::from_millis(20),
            Duration::from_millis(80),
            move |status| {
                let _ = tx.send(status);
            },
        );

        session.lock().unwrap().schedule_flush_if_encrypted();

        // First attempt fails because base_dir does not exist.
        let first = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(first.error.is_some(), "expected flush error callback");

        // Create parent dir without calling notify_dirty() again; retry must recover.
        fs::create_dir_all(&base_dir).unwrap();
        let recovery = loop {
            let ev = rx.recv_timeout(Duration::from_secs(2)).unwrap();
            if ev.error.is_none() {
                break ev;
            }
        };
        assert!(
            recovery.seq > first.seq,
            "expected recovery seq > failure seq"
        );

        let raw = fs::read(&db_path).unwrap();
        let _ = crypto::decrypt_bytes_with_key(&raw, "retry-test-pass").unwrap();

        flusher.shutdown(true);
        let _ = fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn synchronous_flush_error_is_cleared_when_worker_recovers() {
        use std::sync::mpsc;

        let base_dir = std::env::temp_dir().join(format!(
            "bookmarks_sync_flush_recovery_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base_dir);
        let db_path = base_dir.join("vault.db");
        let path_str = db_path.to_string_lossy().into_owned();

        let flusher = FlushCoordinator::new();
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::db::init_db(&conn).unwrap();
        let derived_key = crypto::DerivedKey::derive_new("sync-recovery-pass").unwrap();
        let session = Arc::new(Mutex::new(DbSession::new_encrypted_for_test(
            path_str,
            conn,
            "sync-recovery-pass",
            derived_key,
            flusher.signal(),
        )));

        session.lock().unwrap().schedule_flush_if_encrypted();
        // Synchronous flush fails before worker starts.
        assert!(flusher.flush_now(&session, false).is_err());
        let recorded_seq = flusher.record_flush_error();

        // Storage recovers before the worker's first attempt.
        fs::create_dir_all(&base_dir).unwrap();
        let (tx, rx) = mpsc::channel();
        flusher.spawn_worker_with_delays(
            Arc::clone(&session),
            Duration::from_millis(10),
            Duration::from_millis(20),
            Duration::from_millis(80),
            move |status| {
                let _ = tx.send(status);
            },
        );

        let status = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(
            status.error.is_none(),
            "expected recovery event after sync error"
        );
        assert!(
            status.seq > recorded_seq,
            "expected recovery seq > recorded error seq"
        );

        let raw = fs::read(&db_path).unwrap();
        let _ = crypto::decrypt_bytes_with_key(&raw, "sync-recovery-pass").unwrap();

        flusher.shutdown(true);
        let _ = fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn forced_snapshot_advances_generation_when_already_dirty() {
        let flusher = FlushCoordinator::new();
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::db::init_db(&conn).unwrap();
        let derived_key = crypto::DerivedKey::derive_new("forced-gen-pass").unwrap();
        let mut session = DbSession::new_encrypted_for_test(
            "/tmp/forced_gen_test.db".to_string(),
            conn,
            "forced-gen-pass",
            derived_key,
            flusher.signal(),
        );

        session.schedule_flush_if_encrypted();
        let snap1 = session.take_flush_snapshot(false).unwrap().unwrap();
        let snap2 = session.take_flush_snapshot(true).unwrap().unwrap();
        assert!(snap2.generation > snap1.generation);
    }

    #[test]
    fn earlier_success_does_not_clear_later_failure() {
        let flusher = FlushCoordinator::new();
        let s1 = flusher.begin_attempt();
        let s2 = flusher.begin_attempt();
        flusher.record_failure_at(s2);

        // Earlier attempt completing after s2 failed must not emit recovery.
        assert_eq!(
            flusher.try_clear_failure(s1),
            ClearFailureOutcome::NewerFailureRemains
        );

        // A subsequent successful attempt resolves the recorded failure once.
        let s3 = flusher.begin_attempt();
        assert_eq!(
            flusher.try_clear_failure(s3),
            ClearFailureOutcome::Cleared
        );
        assert_eq!(
            flusher.try_clear_failure(flusher.begin_attempt()),
            ClearFailureOutcome::NonePending
        );
    }

    #[test]
    fn clear_recorded_failure_prevents_stale_recovery_after_vault_switch() {
        let flusher = FlushCoordinator::new();
        let failed_seq = flusher.begin_attempt();
        flusher.record_failure_at(failed_seq);

        let clear_seq = flusher.clear_recorded_failure();
        assert!(clear_seq > failed_seq);
        assert_eq!(
            flusher.try_clear_failure(flusher.begin_attempt()),
            ClearFailureOutcome::NonePending
        );
    }

    #[test]
    fn worker_schedules_followup_when_newer_failure_remains() {
        use std::sync::mpsc;
        use std::time::Instant;

        let base_dir = std::env::temp_dir().join(format!(
            "bookmarks_flush_followup_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base_dir);
        fs::create_dir_all(&base_dir).unwrap();
        let db_path = base_dir.join("vault.db");
        let path_str = db_path.to_string_lossy().into_owned();

        let flusher = FlushCoordinator::new();
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::db::init_db(&conn).unwrap();
        let derived_key = crypto::DerivedKey::derive_new("followup-test-pass").unwrap();
        let session = Arc::new(Mutex::new(DbSession::new_encrypted_for_test(
            path_str,
            conn,
            "followup-test-pass",
            derived_key,
            flusher.signal(),
        )));

        let (tx, rx) = mpsc::channel();
        flusher.spawn_worker_with_delays(
            Arc::clone(&session),
            Duration::from_millis(5),
            Duration::from_millis(20),
            Duration::from_millis(80),
            move |status| {
                let _ = tx.send(status);
            },
        );

        let newer_seq = {
            let mut guard = session.lock().unwrap();
            guard.schedule_flush_if_encrypted();

            // Wait until the worker has started attempt 1 and is blocked on session lock.
            let deadline = Instant::now() + Duration::from_secs(2);
            loop {
                if flusher.error_state.lock().unwrap().next_seq >= 2 {
                    break;
                }
                assert!(
                    Instant::now() < deadline,
                    "timed out waiting for worker to begin attempt 1"
                );
                thread::sleep(Duration::from_millis(2));
            }

            // Record a newer failure without calling notify_dirty().
            let newer_seq = flusher.begin_attempt();
            flusher.record_failure_at(newer_seq);
            newer_seq
        };

        // Worker's attempt 1 succeeds while newer_seq is recorded, so it must
        // schedule a follow-up attempt and emit recovery without another notification.
        let status = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(
            status.error.is_none(),
            "expected recovery callback from follow-up attempt"
        );
        assert!(
            status.seq > newer_seq,
            "expected recovery seq > newer failure seq"
        );

        let raw = fs::read(&db_path).unwrap();
        let _ = crypto::decrypt_bytes_with_key(&raw, "followup-test-pass").unwrap();

        flusher.shutdown(true);
        let _ = fs::remove_dir_all(&base_dir);
    }
}
