//! Reconcile autonomous OpenCode runs when ACP carries activity but no end marker.
use crate::{types::SessionRecord, AppState};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    sync::{atomic::Ordering, Arc},
    time::Duration,
};

#[derive(Debug, PartialEq, Eq)]
struct NativeTurn {
    busy_at: i64,
    idle_at: i64,
    outcome: Option<String>,
    has_inbox: bool,
}

impl NativeTurn {
    fn transition_at(&self) -> i64 {
        self.busy_at.max(self.idle_at)
    }

    fn settlement(&self, working_since: f64) -> Option<(&'static str, &'static str)> {
        if self.has_inbox || self.idle_at <= self.busy_at || (self.idle_at as f64) < working_since {
            return None;
        }
        match self.outcome.as_deref()? {
            "succeeded" => Some(("completed", "end_turn")),
            "interrupted" => Some(("idle", "cancelled")),
            "failed" => Some(("error", "error")),
            _ => None,
        }
    }
}

fn database_paths() -> Vec<PathBuf> {
    let directory = std::env::var_os("XDG_DATA_HOME")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
        .map(|base| base.join("opencode"));
    if let Some(path) = std::env::var_os("OPENCODE_DB") {
        if path == ":memory:" {
            return Vec::new();
        }
        let path = PathBuf::from(path);
        return if path.is_absolute() {
            vec![path]
        } else {
            directory.map(|base| base.join(path)).into_iter().collect()
        };
    }
    directory
        .and_then(|directory| directory.read_dir().ok())
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    name == "opencode.db" || name.starts_with("opencode-") && name.ends_with(".db")
                })
        })
        .collect()
}

fn open(path: &Path) -> Option<Connection> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    db.busy_timeout(Duration::from_millis(50)).ok()?;
    Some(db)
}

fn read_worker_title(db: &Connection, parent: &str, child: &str) -> Option<(i64, String)> {
    db.query_row(
        "SELECT time_updated, trim(title) FROM session_v2 WHERE id = ?1 AND parent_id = ?2
         AND trim(title) NOT IN ('', 'Subagent')",
        [child, parent],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .ok()
    .flatten()
}

pub(crate) fn worker_title(parent: &str, child: &str) -> Option<String> {
    database_paths()
        .iter()
        .filter_map(|path| open(path))
        .filter_map(|db| read_worker_title(&db, parent, child))
        .max_by_key(|(updated, _)| *updated)
        .map(|(_, title)| title)
}

fn read_turn(db: &Connection, id: &str) -> Option<NativeTurn> {
    db.query_row(
        "SELECT coalesce(time_busy, 0), coalesce(time_idle, 0), idle_outcome,
            EXISTS(SELECT 1 FROM session_inbox WHERE session_id = session_v2.id)
         FROM session_v2 WHERE id = ?1",
        [id],
        |row| {
            Ok(NativeTurn {
                busy_at: row.get(0)?,
                idle_at: row.get(1)?,
                outcome: row.get(2)?,
                has_inbox: row.get(3)?,
            })
        },
    )
    .optional()
    .ok()
    .flatten()
}

fn working(session: &SessionRecord) -> bool {
    session.provider_id == "opencode"
        && session.status == "working"
        && session.mode == "gui"
        && !session.archived
}

fn settlements(state: &AppState) -> Vec<(SessionRecord, &'static str, &'static str)> {
    let sessions = state
        .db
        .list::<SessionRecord>("session")
        .unwrap_or_default();
    let mut candidates = sessions.into_iter().filter(working).peekable();
    if candidates.peek().is_none() {
        return Vec::new();
    }
    let databases: Vec<_> = database_paths()
        .iter()
        .filter_map(|path| open(path))
        .collect();
    candidates
        .filter_map(|session| {
            let wire = session.acp_session_id.as_deref()?;
            let latest = databases
                .iter()
                .filter_map(|db| read_turn(db, wire))
                .max_by_key(|turn| (turn.transition_at(), turn.has_inbox, turn.busy_at))?;
            let (status, reason) = latest.settlement(session.last_activity_at)?;
            Some((session, status, reason))
        })
        .collect()
}

pub(crate) fn watch_external_turns(state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        while !state.quitting.load(Ordering::SeqCst) {
            let scan = state.clone();
            let completed = tokio::task::spawn_blocking(move || settlements(&scan))
                .await
                .unwrap_or_default();
            for (previous, status, reason) in completed {
                let _operation = state.operations.session(&previous.id).await;
                let rpc = state.connections.lock().await.get(&previous.id).cloned();
                let Some(rpc) = rpc else { continue };
                if !rpc.alive.load(Ordering::SeqCst)
                    || rpc.busy.load(Ordering::SeqCst)
                    || !rpc.inbound.lock().await.is_empty()
                    || state.quitting.load(Ordering::SeqCst)
                {
                    continue;
                }
                let mut settled = false;
                let result = state.update(&previous.id, |session| {
                    if working(session)
                        && session.acp_session_id == previous.acp_session_id
                        && session.last_activity_at == previous.last_activity_at
                        && !rpc.busy.load(Ordering::SeqCst)
                    {
                        session.status = status.into();
                        session.error =
                            (status == "error").then(|| "OpenCode reported a failed run.".into());
                        settled = true;
                    }
                });
                if settled && result.is_ok() {
                    state.emit(&previous.id, "turn_complete", json!({"stopReason": reason}));
                    if status == "completed" {
                        state.notify("Agent finished", &previous.title);
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reconciles_only_a_terminal_run_at_or_after_harbors_working_state() {
        let mut turn = NativeTurn {
            busy_at: 200,
            idle_at: 250,
            outcome: Some("succeeded".into()),
            has_inbox: false,
        };
        assert_eq!(turn.settlement(199.), Some(("completed", "end_turn")));
        assert_eq!(turn.settlement(251.), None);

        turn.has_inbox = true;
        assert_eq!(turn.settlement(199.), None);
        turn.has_inbox = false;
        turn.busy_at = 300;
        assert_eq!(turn.settlement(199.), None);

        turn.idle_at = 301;
        turn.outcome = Some("failed".into());
        assert_eq!(turn.settlement(299.), Some(("error", "error")));
        turn.outcome = Some("interrupted".into());
        assert_eq!(turn.settlement(299.), Some(("idle", "cancelled")));
    }

    #[test]
    fn reads_the_worker_title_only_under_its_own_parent() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE session_v2(id TEXT, parent_id TEXT, time_updated INTEGER, title TEXT);
             INSERT INTO session_v2 VALUES('worker', 'parent', 20, ' Review the logs ');
             INSERT INTO session_v2 VALUES('unnamed', 'parent', 21, 'Subagent');",
        )
        .unwrap();
        assert_eq!(
            read_worker_title(&db, "parent", "worker"),
            Some((20, "Review the logs".into()))
        );
        assert_eq!(read_worker_title(&db, "different-parent", "worker"), None);
        assert_eq!(read_worker_title(&db, "parent", "unnamed"), None);
    }

    #[test]
    fn reads_only_the_matching_native_session_and_honors_queued_input() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE session_v2(id TEXT, time_busy INTEGER, time_idle INTEGER, idle_outcome TEXT);
             CREATE TABLE session_inbox(session_id TEXT);
             INSERT INTO session_v2 VALUES('finished', 10, 20, 'succeeded'), ('other', 30, 20, 'succeeded');
             INSERT INTO session_inbox VALUES('finished');",
        ).unwrap();
        assert!(read_turn(&db, "finished").unwrap().has_inbox);
        assert_eq!(read_turn(&db, "other").unwrap().settlement(0.), None);
        assert_eq!(read_turn(&db, "missing"), None);
    }
}
