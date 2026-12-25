use super::is_worker;
use crate::{types::*, AppState};
use std::{
    collections::HashMap,
    sync::{atomic::Ordering, Arc, Mutex as StdMutex},
    time::Duration,
};

pub fn is_idle_disconnectable_worker(session: &SessionRecord) -> bool {
    !session.archived
        && is_worker(session)
        && session.mode == "gui"
        && matches!(session.status.as_str(), "completed" | "idle")
        && crate::sessions::can_resume(session)
}

const IDLE_WORKER_GRACE: Duration = Duration::from_secs(30);

#[derive(Default)]
struct IdleWorkerState {
    active_session: Option<String>,
    next_token: u64,
    timers: HashMap<String, (u64, tauri::async_runtime::JoinHandle<()>)>,
}

/// Stops finished project workers after an idle grace window so completed
/// background agents do not keep piling up child processes and SQLite handles.
#[derive(Default)]
pub struct IdleWorkers(StdMutex<IdleWorkerState>);

impl IdleWorkers {
    pub fn cancel(&self, session_id: &str) {
        if let Some((_, handle)) = self.0.lock().unwrap().timers.remove(session_id) {
            handle.abort();
        }
    }

    pub fn cancel_all(&self) {
        let handles: Vec<_> = self
            .0
            .lock()
            .unwrap()
            .timers
            .drain()
            .map(|(_, (_, handle))| handle)
            .collect();
        for handle in handles {
            handle.abort();
        }
    }

    pub fn set_active(&self, state: Arc<AppState>, session_id: Option<String>) {
        let previous = {
            let mut inner = self.0.lock().unwrap();
            if let Some(id) = session_id.as_deref() {
                if let Some((_, handle)) = inner.timers.remove(id) {
                    handle.abort();
                }
            }
            std::mem::replace(&mut inner.active_session, session_id.clone())
        };
        if let Some(prev) = previous.filter(|prev| Some(prev.as_str()) != session_id.as_deref()) {
            self.schedule(state, prev);
        }
    }

    pub fn schedule(&self, state: Arc<AppState>, session_id: String) {
        self.schedule_after(state, session_id, IDLE_WORKER_GRACE);
    }

    fn schedule_after(&self, state: Arc<AppState>, session_id: String, delay: Duration) {
        if !state
            .db
            .get::<SessionRecord>("session", &session_id)
            .ok()
            .is_some_and(|s| is_idle_disconnectable_worker(&s))
        {
            self.cancel(&session_id);
            return;
        }
        let mut inner = self.0.lock().unwrap();
        if inner.active_session.as_deref() == Some(session_id.as_str()) {
            if let Some((_, handle)) = inner.timers.remove(&session_id) {
                handle.abort();
            }
            return;
        }
        inner.next_token += 1;
        let token = inner.next_token;
        let task_state = state.clone();
        let task_id = session_id.clone();
        let handle = tauri::async_runtime::spawn(async move {
            tokio::time::sleep(delay).await;
            disconnect_if_idle(&task_state, &task_id, token).await;
        });
        if let Some((_, previous)) = inner.timers.insert(session_id, (token, handle)) {
            previous.abort();
        }
    }

    fn take_if_current(&self, session_id: &str, token: u64) -> bool {
        let mut inner = self.0.lock().unwrap();
        if inner.timers.get(session_id).is_some_and(|(t, _)| *t == token) {
            inner.timers.remove(session_id);
            true
        } else {
            false
        }
    }

    fn is_active(&self, session_id: &str) -> bool {
        self.0.lock().unwrap().active_session.as_deref() == Some(session_id)
    }
}

async fn disconnect_if_idle(state: &Arc<AppState>, session_id: &str, token: u64) -> bool {
    if state.quitting.load(Ordering::SeqCst) {
        return false;
    }
    let _guard = state.operations.session(session_id).await;
    if !state.idle_workers.take_if_current(session_id, token) {
        return false;
    }
    if state.idle_workers.is_active(session_id)
        || !state.tab_windows.list(session_id).is_empty()
        || !state
            .prompt_queues
            .snapshot(session_id, &None)
            .items
            .is_empty()
        || !state
            .subagent_activity
            .lock()
            .unwrap()
            .sessions
            .get(session_id)
            .is_none_or(|workers| workers.is_empty())
    {
        return false;
    }
    let live = state
        .connections
        .lock()
        .await
        .get(session_id)
        .filter(|rpc| rpc.alive.load(Ordering::SeqCst))
        .cloned();
    let Some(rpc) = live else {
        return false;
    };
    if rpc.busy.load(Ordering::SeqCst) || !rpc.inbound.lock().await.is_empty() {
        return false;
    }
    let Ok(session) = state.db.get::<SessionRecord>("session", session_id) else {
        return false;
    };
    if !is_idle_disconnectable_worker(&session) {
        return false;
    }
    state.stop(session_id).await;
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn worker_session(project: &Project) -> SessionRecord {
        let mut s: SessionRecord = serde_json::from_value(json!({
            "id": "worker",
            "title": "Agent",
            "projectId": project.id,
            "parentSessionId": "lead",
            "isOrchestrator": false,
            "providerId": "codex",
            "cwd": "/tmp",
            "status": "completed",
            "mode": "gui",
            "createdAt": 0,
            "updatedAt": 0,
            "configOptions": [],
            "modes": null,
            "models": null,
            "capabilities": AgentCapabilities::default(),
            "error": null,
            "draft": "",
            "scrollTop": 0,
            "reviewOpen": false,
            "archived": false
        }))
        .unwrap();
        s.acp_session_id = Some("acp-1".into());
        s.capabilities.load_session = true;
        s
    }

    #[test]
    fn idle_disconnectable_worker_requires_resumable_finished_project_worker() {
        let project = Project {
            id: "proj".into(),
            name: "Proj".into(),
            icon: "📁".into(),
            workspace_id: "ws".into(),
            active_orchestrator_session_id: Some("lead".into()),
            instructions: None,
        };

        assert!(is_idle_disconnectable_worker(&worker_session(&project)));

        let mut idle = worker_session(&project);
        idle.status = "idle".into();
        assert!(is_idle_disconnectable_worker(&idle));

        let mut resume_only = worker_session(&project);
        resume_only.capabilities.load_session = false;
        resume_only.capabilities.resume_session = true;
        assert!(is_idle_disconnectable_worker(&resume_only));

        let mut no_resume = worker_session(&project);
        no_resume.capabilities.load_session = false;
        assert!(!is_idle_disconnectable_worker(&no_resume));

        let mut lead = worker_session(&project);
        lead.is_orchestrator = true;
        lead.parent_session_id = None;
        assert!(!is_idle_disconnectable_worker(&lead));

        let mut standalone = worker_session(&project);
        standalone.parent_session_id = None;
        assert!(!is_idle_disconnectable_worker(&standalone));

        for status in ["working", "connecting", "needs_input", "error", "disconnected"] {
            let mut s = worker_session(&project);
            s.status = status.into();
            assert!(!is_idle_disconnectable_worker(&s), "status {status}");
        }

        let mut no_acp = worker_session(&project);
        no_acp.acp_session_id = None;
        assert!(!is_idle_disconnectable_worker(&no_acp));

        let mut terminal = worker_session(&project);
        terminal.mode = "terminal".into();
        assert!(!is_idle_disconnectable_worker(&terminal));

        let mut archived = worker_session(&project);
        archived.archived = true;
        assert!(!is_idle_disconnectable_worker(&archived));
    }

    #[tokio::test]
    async fn idle_worker_timers_cancel_and_replace_cleanly() {
        let idle = IdleWorkers::default();
        let first = tauri::async_runtime::spawn(tokio::time::sleep(Duration::from_secs(60)));
        let second = tauri::async_runtime::spawn(tokio::time::sleep(Duration::from_secs(60)));
        {
            let mut inner = idle.0.lock().unwrap();
            inner.timers.insert("w1".into(), (1, first));
            let replaced = inner.timers.insert("w1".into(), (2, second));
            if let Some((_, old)) = replaced {
                old.abort();
            }
        }
        assert!(!idle.take_if_current("w1", 1));
        assert!(idle.take_if_current("w1", 2));
        assert!(!idle.take_if_current("w1", 2));

        let third = tauri::async_runtime::spawn(tokio::time::sleep(Duration::from_secs(60)));
        idle.0.lock().unwrap().timers.insert("w2".into(), (3, third));
        idle.cancel_all();
        assert!(idle.0.lock().unwrap().timers.is_empty());
    }
}
