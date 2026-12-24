mod acp;
mod attachments;
mod commands;
mod db;
mod diagnostics;
mod editors;
mod feature_flags;
#[cfg(test)]
mod live_tests;
#[cfg(test)]
mod live_plan_tests;
#[cfg(test)]
mod live_question_tests;
#[cfg(test)]
mod provider_contract_tests;
#[cfg(test)]
mod project_contract_tests;
mod model_config;
mod message_images;
pub mod adapters;
mod operations;
mod prompt_queue;
mod pull_requests;
mod providers;
mod projects;
mod project_delete;
mod project_tools;
mod project_agents;
mod project_attachments;
#[cfg(debug_assertions)]
mod project_agent_acceptance;
pub use project_tools::maybe_run as run_project_tools;
mod sessions;
mod shell_tabs;
mod subagents;
mod terminal;
mod titles;
mod tab_windows;
mod types;
mod workspaces;
mod worktrees;
#[cfg(target_os = "macos")]
mod window_chrome;
use acp::{Rpc, Sink};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex as StdMutex, OnceLock, Weak,
    },
    time::Duration,
};
use tauri::{Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::Mutex;
use types::*;

pub struct AppState {
    prompt_queues: prompt_queue::Coordinator,
    agent_bridge: project_agents::Bridge,
    db: db::Database,
    data: PathBuf,
    app: tauri::AppHandle,
    connections: Mutex<HashMap<String, Arc<Rpc>>>,
    relay_targets: StdMutex<HashMap<String, (String,String)>>,
    child_replays: StdMutex<HashMap<String, Vec<(String, Value)>>>,
    child_transports: StdMutex<HashMap<String, Arc<Rpc>>>,
    child_connections: Mutex<HashMap<String, Arc<Mutex<Option<subagents::Connection>>>>>,
    subagent_activity: StdMutex<subagents::Activity>,
    terminals: Mutex<HashMap<String, Arc<terminal::NativeTerminal>>>,
    tab_windows: tab_windows::TabWindows,
    discoveries: Mutex<HashMap<String, Arc<Mutex<Option<model_config::Discovery>>>>>,
    command_catalogs: commands::Catalogs,
    background_generator: titles::Generator,
    generations: StdMutex<HashMap<String, String>>,
    operations: operations::Operations,
    pull_requests: pull_requests::Cache,
    // Tasks whose conversation exists but whose worktree and agent are still starting.
    pending_sessions: StdMutex<HashMap<String, PendingSession>>,
    idle_workers: project_agents::IdleWorkers,
    quitting: AtomicBool,
}
struct PendingSession {
    workspace: Option<Workspace>,
    new_worktree: bool,
    branch: String,
    base: String,
}

fn session_accepts_turn(session: &SessionRecord, wire_id: &str) -> bool {
    !session.archived && session.mode == "gui" && session.acp_session_id.as_deref() == Some(wire_id)
}

impl AppState {
    fn emit(&self, id: &str, kind: &str, mut payload: Value) {
        if kind == "terminal/data" {
            let _ = self.app.emit(
                "terminal-data",
                json!({"sessionId":id,"bytes":payload["bytes"],"end":payload["end"]}),
            );
            return;
        }
        if kind == "session/update" {
            if let Ok(session)=self.db.get::<SessionRecord>("session",id) {
                if project_agents::is_agent(&session) {
                    if !project_agents::accepts_update(&self.db, &session, &payload) {
                        return;
                    }
                    project_agents::history_order(&self.db,id,&mut payload);
                }
            }
        }
        let mut payload = if kind == "session/update" {
            match self.db.get::<SessionRecord>("session", id)
                .ok().and_then(|session| adapters::resolve(&session.provider_id).ok()) {
                Some(adapter) => adapter.normalize_update(payload),
                None => payload,
            }
        } else {
            payload
        };
        if kind == "session/update" {
            if let Ok(session) = self.db.get::<SessionRecord>("session", id) {
                if let Ok(adapter)=adapters::resolve(&session.provider_id) {
                    if let Some(worker)=adapter.forwarded_worker(session.acp_session_id.as_deref().unwrap_or(""),&payload) {
                        let child=&worker.update.session_id;
                        if self.db.get::<SubagentRecord>("subagent",&worker_key(id,child)).is_err() {
                            self.emit(id,"session/update",serde_json::to_value(worker).unwrap());
                        }
                    }
                }
            }
        }
        if kind == "session/update" && payload["update"]["sessionUpdate"] == "agent_message_chunk" {
            let relay = self.relay_targets.lock().unwrap().get(id).cloned();
            if let Some((child,wire)) = relay {
                if payload["sessionId"] == wire {
                    self.emit(id,"parent_relay_chunk",json!({"childId":child,"text":payload["update"]["content"]["text"],"messageId":payload["update"]["messageId"]}));
                    return;
                }
            }
        }
        if kind == "session/update" && payload["update"]["sessionUpdate"] == "tool_call_update" {
            if let Ok(session) = self.db.get::<SessionRecord>("session",id) {
                if let Ok(adapter) = adapters::resolve(&session.provider_id) {
                    let has_worker_notifications = adapter.runtime().worker_notifications.is_some_and(|notifications| {
                        session.capabilities.raw["agentCapabilities"]["_meta"][notifications.capability] == true
                    });
                    // A legacy tool receipt can report "running" after a lifecycle notification ends the worker.
                    if !has_worker_notifications {
                        for announcement in adapter.worker_announcements(kind, &payload) {
                            self.emit(id, "session/update", serde_json::to_value(announcement).unwrap());
                        }
                    }
                }
            }
        }
        let mut subagent = None;
        if payload["update"]["sessionUpdate"] == "subagent_update" {
            let u = &payload["update"];
            if let (Some(child), Some(parent)) =
                (u["sessionId"].as_str(), payload["sessionId"].as_str())
            {
                let key = format!("{id}:{child}");
                let mut record =
                    self.db
                        .get::<SubagentRecord>("subagent", &key)
                        .unwrap_or(SubagentRecord {
                            session_id: child.into(),
                            parent_id: parent.into(),
                            title: "Subagent".into(),
                            description: None,
                            state: json!({"type":"unknown"}),
                            capabilities: json!({}),
                        });
                if record.parent_id == parent && child != parent {
                    // A legacy receipt can omit the title even though OpenCode has
                    // already saved it on the child session.
                    let recovered_title = if u["title"].is_null()
                        && record.title == "Subagent"
                        && self.db.get::<SessionRecord>("session", id)
                            .is_ok_and(|session| session.provider_id == "opencode")
                    {
                        adapters::opencode::activity::worker_title(parent, child)
                    } else {
                        None
                    };
                    if let Some(title) = u["title"].as_str().or(recovered_title.as_deref()) {
                        record.title = title.into()
                    }
                    if let Some(task) = u["description"].as_str() {
                        record.description = Some(task.into())
                    }
                    if let Some(state) = u.get("state") {
                        record.state = state.clone()
                    }
                    if let Some(caps) = u.get("capabilities") {
                        record.capabilities = caps.clone()
                    }
                    let _ = self.db.put("subagent", &key, &record);
                    subagent = Some(record);
                    if let Some(title) = recovered_title {
                        payload["update"]["title"] = Value::String(title);
                    }
                }
            }
        }
        match self.db.event(id, kind, payload) {
            Ok(event) => {
                if kind == "child_status" && event.payload["state"] == "working" {
                    if let Some(child) = event.payload["childId"].as_str() {
                        subagent = self.db.get("subagent", &worker_key(id, child)).ok();
                    }
                }
                if subagent.is_some() || matches!(kind, "child_status" | "child_disconnected" | "disconnected") {
                    let mut activity = self.subagent_activity.lock().unwrap();
                    if let Some(workers) = activity.observe(id, kind, &event.payload, subagent.as_ref()) {
                        let _ = self.app.emit("subagent-activity-changed", json!({"sessionId":id,"workers":workers}));
                    }
                }
                let _ = self.app.emit("session-event", event);

            }
            Err(e) => {
                let _ = self.app.emit("storage-error", e);
            }
        }
    }
    /// `session/prompt` is only the turns Harbor starts. An agent can keep
    /// executing after that response, and the updates are ordinary session
    /// traffic. Follow those for every provider.
    fn note_external_turn(&self, id: &str, payload: &Value, rpc: &Rpc) -> bool {
        let Some(turn) = sessions::external_turn(&payload["update"], rpc.runtime.turn_status_metadata) else {
            return false;
        };
        let Some(wire_id) = payload["sessionId"].as_str() else {
            return false;
        };
        let Ok(session) = self.db.get::<SessionRecord>("session", id) else {
            return false;
        };
        if !session_accepts_turn(&session, wire_id)
            || sessions::external_turn_status(&session.status, turn, rpc.busy.load(Ordering::SeqCst)).is_none()
        {
            return false;
        }
        let mut transitioned = None;
        if self
            .update(id, |session| {
                if session_accepts_turn(session, wire_id) {
                    let own_prompt = rpc.busy.load(Ordering::SeqCst);
                    transitioned = sessions::external_turn_status(&session.status, turn, own_prompt);
                    if let Some(status) = transitioned {
                        session.status = status.into();
                    }
                }
            })
            .is_err()
        {
            return false;
        }
        if transitioned == Some("completed") {
            self.emit(id, "turn_complete", json!({"stopReason":"end_turn"}));
            self.notify("Agent finished", &session.title);
            return true;
        }
        false
    }
    fn update(
        &self,
        id: &str,
        f: impl FnOnce(&mut SessionRecord),
    ) -> Result<SessionRecord, String> {
        let s = self.db.update_session(id, f)?;
        let _ = self.app.emit("session-changed", &s);
        Ok(s)
    }
    pub(crate) fn emit_pull_request(&self, snapshot: &pull_requests::PullRequestSnapshot) {
        let _ = self.app.emit("pull-request-changed", snapshot);
    }
    fn notify(&self, title: &str, body: &str) {
        let enabled = self
            .db
            .get::<Value>("settings", "app")
            .ok()
            .and_then(|s| s["notifications"].as_bool())
            .unwrap_or(false);
        if enabled {
            let _ = self
                .app
                .notification()
                .builder()
                .title(title)
                .body(body)
                .show();
        }
    }
    fn provider(&self, id: &str) -> Result<ProviderDefinition, String> {
        require_provider(id)?;
        self.db.get("provider", id)
    }
    async fn connection(&self, id: &str) -> Result<Arc<Rpc>, String> {
        self.connections
            .lock()
            .await
            .get(id)
            .filter(|r| r.alive.load(Ordering::SeqCst))
            .cloned()
            .ok_or("This agent is disconnected. Reconnect to continue.".into())
    }
    async fn stop(&self, id: &str) {
        self.idle_workers.cancel(id);
        self.agent_bridge.revoke(id);
        self.prompt_queues.pause_session(self, id);
        self.background_generator.cancel(id).await;
        self.relay_targets.lock().unwrap().remove(id);
        let transports = {
            let mut children = self.child_transports.lock().unwrap();
            let keys: Vec<_> = children.keys().filter(|key| key.starts_with(&format!("{id}:"))).cloned().collect();
            keys.into_iter().filter_map(|key| children.remove(&key)).collect::<Vec<_>>()
        };
        for rpc in transports { rpc.stop().await; }
        let slots = {
            let mut children = self.child_connections.lock().await;
            let keys: Vec<_> = children.keys().filter(|key| key.starts_with(&format!("{id}:"))).cloned().collect();
            keys.into_iter().filter_map(|key| children.remove(&key)).collect::<Vec<_>>()
        };
        for slot in slots {
            if let Some(connection) = slot.lock().await.take() { connection.rpc.stop().await; }
        }
        if let Some(t) = self.terminals.lock().await.remove(id) {
            t.stop()
        }
        let rpc = self.connections.lock().await.remove(id);
        if let Some(r) = rpc {
            r.stop().await;
        }
    }
    async fn shutdown(&self) {
        self.idle_workers.cancel_all();
        self.background_generator.stop().await;
        self.command_catalogs.stop().await;
        let terms = {
            let mut terminals = self.terminals.lock().await;
            for (id, terminal) in terminals.iter() {
                let _ = shell_tabs::remember_cwd(&self.db, id, &terminal.status());
            }
            std::mem::take(&mut *terminals)
        };
        for (_, t) in terms {
            t.stop()
        }
        let discoveries = std::mem::take(&mut *self.discoveries.lock().await);
        for (id, slot) in discoveries {
            // An in-flight discovery is stopped by the connections loop below.
            if let Ok(mut slot) = slot.try_lock() {
                if let Some(discovery) = slot.take() {
                    discovery.stop().await;
                    self.connections
                        .lock()
                        .await
                        .remove(&format!("config:{id}"));
                }
            }
        }
        let transports = std::mem::take(&mut *self.child_transports.lock().unwrap());
        for (_,rpc) in transports { rpc.stop().await; }
        let children = std::mem::take(&mut *self.child_connections.lock().await);
        for (_,slot) in children { if let Some(c) = slot.lock().await.take() { c.rpc.stop().await; } }
        let connections = std::mem::take(&mut *self.connections.lock().await);
        for (id, r) in connections {
            r.stop().await;
            let _ = self.update(&id, |s| {
                sessions::mark_disconnected(s);
                s.mode = "gui".into()
            });
        }
    }
}
fn installed_provider_ids(providers: &[ProviderDefinition]) -> Vec<String> {
    providers
        .iter()
        .filter(|provider| acp::resolve_executable(&provider.command).is_some())
        .map(|provider| provider.id.clone())
        .collect()
}

#[tauri::command]
async fn list_installed_providers(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Vec<String>, String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let providers = state.db.list::<ProviderDefinition>("provider")?;
        Ok(installed_provider_ids(&providers))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn bootstrap(state: tauri::State<'_, Arc<AppState>>) -> Result<Bootstrap, String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let providers = state.db.list::<ProviderDefinition>("provider")?;
        let active_subagents = state.subagent_activity.lock().unwrap().sessions.clone();
        Ok(Bootstrap {
            projects: state.db.list("project")?,
            workspaces: state
                .db
                .list::<Workspace>("workspace")?
                .into_iter()
                .map(workspaces::inspect)
                .collect(),
            installed_provider_ids: Some(installed_provider_ids(&providers)),
            providers,
            active_subagents: Some(active_subagents),
            sessions: state
                .db
                .list::<SessionRecord>("session")?
                .into_iter()
                .map(|mut s| {
                    s.is_git = workspaces::git_directory(&s.cwd);
                    s
                })
                .collect(),
            worktrees: state.db.list("worktree")?,
            archives: state.db.list("archive")?,
            settings: state
                .db
                .get("settings", "app")
                .unwrap_or(json!({"theme":"dark","notifications":false})),
            linear_connected: pull_requests::linear_connected(&state.db),
            feature_flags: Some(feature_flags::load(&state.data)),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn save_project(
    state: tauri::State<'_, Arc<AppState>>,
    project_id: Option<String>,
    name: String,
    icon: String,
    workspace_path: String,
    instructions: Option<String>,
) -> Result<Project, String> {
    let _project_guard = if let Some(id) = &project_id { Some(state.operations.project(id).await) } else { None };
    let active = project_id.as_ref().and_then(|id| state.db.get::<Project>("project", id).ok()).and_then(|p| p.active_orchestrator_session_id);
    let _session_guard = if let Some(id) = &active { Some(state.operations.session(id).await) } else { None };
    let db = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let mut project = db.db.save_project(project_id.as_deref(), &name, &icon, &workspace_path)?;
        if let Some(instructions) = instructions {
            project.instructions = Some(instructions.trim().to_owned());
            db.db.put("project", &project.id, &project)?;
        }
        Ok(project)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn save_workspace(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<Workspace, String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || state.db.save_workspace(&path))
        .await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn save_provider(
    state: tauri::State<'_, Arc<AppState>>,
    provider: ProviderDefinition,
) -> Result<(), String> {
    require_provider(&provider.id)?;
    let _guard = state.operations.provider(&provider.id).await;
    if provider.command.trim().is_empty() { return Err("Provider executable is required".into()); }
    let mut saved = providers().into_iter().find(|p| p.id == provider.id).unwrap();
    saved.command = provider.command.trim().into();
    saved.args = provider.args;
    saved.native_command = provider.native_command.trim().into();
    state.db.put("provider", &saved.id, &saved)?;
    // Stop active background probes immediately; their old results cannot persist preferences.
    let stale = {
        let connections = state.connections.lock().await;
        connections.iter().filter(|(key,_)| *key == &format!("config:{}",saved.id) || key.starts_with(&format!("probe:{}:",saved.id)))
            .map(|(_,rpc)| rpc.clone()).collect::<Vec<_>>()
    };
    for rpc in stale { rpc.stop().await; }
    if let Some(slot) = state.discoveries.lock().await.remove(&saved.id) {
        if let Some(discovery) = slot.lock().await.take() { discovery.stop().await; }
    }
    state.connections.lock().await.remove(&format!("config:{}",saved.id));
    state.command_catalogs.invalidate(&saved.id).await;
    Ok(())
}
#[tauri::command]
fn save_settings(state: tauri::State<'_, Arc<AppState>>, settings: Value) -> Result<(), String> {
    state.db.put("settings", "app", &settings)
}
#[tauri::command]
fn save_feature_flags(
    state: tauri::State<'_, Arc<AppState>>,
    flags: feature_flags::FeatureFlags,
) -> Result<feature_flags::FeatureFlagsState, String> {
    let saved = feature_flags::save(&state.data, flags)?;
    let _ = state.app.emit("feature-flags-changed", &saved);
    Ok(saved)
}
#[tauri::command]
async fn probe_provider(
    state: tauri::State<'_, Arc<AppState>>,
    provider_id: String,
) -> Result<ProviderProbe, String> {
    let _guard = state.operations.provider(&provider_id).await;
    let provider = state.provider(&provider_id)?;
    let mut result = diagnostics::installation(&provider).await;
    if result.status == ProbeStatus::MissingExecutable { return Ok(result); }
    let scratch = tempfile::Builder::new().prefix("harbor-check-").tempdir().map_err(|e| e.to_string())?;
    let cwd = scratch.path().to_string_lossy();
    let key = format!("probe:{provider_id}:{}",id());
    let rpc = {
        let mut connections = state.connections.lock().await;
        if state.quitting.load(Ordering::SeqCst) { return Err("Harbor is quitting".into()); }
        match Rpc::start_discovery(&provider,&cwd).await {
            Ok(rpc) => { connections.insert(key.clone(),rpc.clone()); rpc },
            Err(error) => { result.message=error; return Ok(result); }
        }
    };
    diagnostics::inspect(&rpc,&cwd,&mut result).await;
    rpc.stop().await;
    state.connections.lock().await.remove(&key);
    if state.provider(&provider_id)?.command != provider.command || state.provider(&provider_id)?.args != provider.args {
        return Err("Connection settings changed during the check. Check again.".into());
    }
    Ok(result)
}
fn capability(init: &Value) -> AgentCapabilities {
    AgentCapabilities{load_session:init["agentCapabilities"]["loadSession"]==true,resume_session:init["agentCapabilities"]["sessionCapabilities"]["resume"].is_object(),config_options:false,native_handoff:false,native_handoff_reason:"Same-conversation round trip has not been verified for this installed provider/version.".into(),raw:init.clone()}
}
#[tauri::command]
fn set_active_session(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: Option<String>,
) -> Result<(), String> {
    state
        .idle_workers
        .set_active(state.inner().clone(), session_id);
    Ok(())
}

pub(crate) enum ConnectError {
    Retryable(String),
    Fatal(String),
}
impl ConnectError {
    pub(crate) fn message(self) -> String {
        match self {
            Self::Retryable(message) | Self::Fatal(message) => message,
        }
    }
    pub(crate) fn is_retryable(&self) -> bool {
        matches!(self, Self::Retryable(_))
    }
}

async fn connect(
    state: &Arc<AppState>,
    session: &SessionRecord,
    load: bool,
) -> Result<SessionRecord, String> {
    match connect_once(state, session, load).await {
        Ok(connected) => Ok(connected),
        Err(error) => {
            let message = error.message();
            let _ = state.update(&session.id, |s| {
                s.status = "error".into();
                s.error = Some(message.clone());
            });
            Err(message)
        }
    }
}

async fn connect_once(
    state: &Arc<AppState>,
    session: &SessionRecord,
    load: bool,
) -> Result<SessionRecord, ConnectError> {
    let provider = state
        .provider(&session.provider_id)
        .map_err(ConnectError::Fatal)?;
    if project_agents::is_agent(session) {
        let support = projects::support(&provider)
            .await
            .map_err(ConnectError::Fatal)?;
        if support["available"] != true {
            return Err(ConnectError::Fatal(
                support["reason"]
                    .as_str()
                    .unwrap_or("Project agent is unavailable")
                    .into(),
            ));
        }
    }
    let session_id = session.id.clone();
    let generation = id();
    state
        .generations
        .lock()
        .unwrap()
        .insert(session_id.clone(), generation.clone());
    let weak = Arc::downgrade(state);
    let replay = Arc::new(AtomicBool::new(true));
    let buffer = Arc::new(StdMutex::new(Vec::<(String, Value)>::new()));
    let replay_cb = replay.clone();
    let buffer_cb = buffer.clone();
    // Read prompt ownership from the connection delivering the update.
    let live_rpc = Arc::new(OnceLock::<Weak<Rpc>>::new());
    let live_rpc_cb = live_rpc.clone();
    let sink: Sink = Arc::new(move |kind, payload| {
        if let Some(state) = weak.upgrade() {
            if state.generations.lock().unwrap().get(&session_id) != Some(&generation) {
                return;
            }
            if kind == "session/update" {
                let mut pending = buffer_cb.lock().unwrap();
                if replay_cb.load(Ordering::SeqCst) {
                    pending.push((kind.into(), payload));
                    return;
                }
            }
            if kind == "session/update" {
                if let Some(child) = payload["sessionId"].as_str() {
                    let mut replays = state.child_replays.lock().unwrap();
                    if let Some(buffer) = replays.get_mut(&worker_key(&session_id, child)) {
                        buffer.push((kind.into(), payload));
                        return;
                    }
                }
            }
            let wire_id = if kind == "request" { payload["params"]["sessionId"].as_str() } else if kind == "session/update" { payload["sessionId"].as_str() } else { None };
            if payload["update"]["sessionUpdate"] != "subagent_update"
                && wire_id.is_some_and(|child| {
                    state.child_transports.lock().unwrap().get(&worker_key(&session_id, child))
                        .is_some_and(|transport| transport.alive.load(Ordering::SeqCst))
                })
            {
                return;
            }
            state.emit(&session_id, kind, payload.clone());
            if kind == "session/update" {
                if let Some(rpc) = live_rpc_cb.get().and_then(Weak::upgrade) {
                    if state.note_external_turn(&session_id, &payload, &rpc) {
                        state
                            .idle_workers
                            .schedule(state.clone(), session_id.clone());
                    }
                }
            }
            if kind == "request" {
                let _ = state.update(&session_id, |s| s.status = "needs_input".into());
                state.notify(
                    "Your agent needs you",
                    payload["params"]["toolCall"]["title"]
                        .as_str()
                        .unwrap_or("Open Harbor to respond."),
                );
            }
            if kind == "disconnected" {
                let _ = state.update(&session_id, |s| {
                    if s.mode == "gui" && !s.archived {
                        sessions::mark_disconnected(s);
                    }
                });
            }
            if kind == "session/update"
                && matches!(
                    payload["update"]["sessionUpdate"].as_str(),
                    Some("config_option_update" | "current_mode_update")
                )
            {
                let _ = state.update(&session_id, |s| {
                    if s.acp_session_id.as_deref() == payload["sessionId"].as_str() {
                        providers::apply_configuration_update(s, &payload["update"]);
                    }
                });
            }
        }
    });
    let agent_server=if project_agents::is_agent(session) {Some(state.agent_bridge.server(state,session).await.map_err(ConnectError::Fatal)?)} else {None};
    let started = if let Some((server, _))=&agent_server { Rpc::start_project_server(&provider,&session.cwd,sink,server,session.is_orchestrator).await } else { Rpc::start(&provider, &session.cwd, sink).await };
    let rpc = match started {
        Ok(r) => r,
        Err(e) => {
            state.agent_bridge.revoke(&session.id);
            return Err(ConnectError::Fatal(e));
        }
    };
    let _ = live_rpc.set(Arc::downgrade(&rpc));
    state
        .connections
        .lock()
        .await
        .insert(session.id.clone(), rpc.clone());
    let classify_request = |method: &str, error: String| {
        if acp::is_request_timeout(&error, method) {
            ConnectError::Retryable(error)
        } else {
            ConnectError::Fatal(error)
        }
    };
    let result:Result<SessionRecord,ConnectError>=async {
  let init=rpc.request("initialize",json!({"protocolVersion":1,"clientCapabilities":adapters::client_capabilities(crate::types::require_provider(&provider.id).map_err(ConnectError::Fatal)?),"clientInfo":{"name":"harbor","title":"Harbor","version":"0.1.0"}}),Some(Duration::from_secs(30))).await.map_err(|e|classify_request("initialize",e))?;
  if init["protocolVersion"]!=1{return Err(ConnectError::Fatal("Agent did not negotiate ACP v1".into()))}
  let mut caps=capability(&init);state.emit(&session.id,"initialized",init.clone());
  let handoff=adapters::handoff_compatibility(&provider,&init).await.map_err(ConnectError::Fatal)?;
  caps.native_handoff=handoff.available;caps.native_handoff_reason=handoff.reason;
  state.update(&session.id,|s|s.capabilities=caps.clone()).map_err(ConnectError::Fatal)?;
  // Existing CLI login is reused. Explicit authentication choices remain available on errors.
  let (method,mut params)=sessions::request(session,&caps,load).map_err(ConnectError::Fatal)?;
  if let Some((server, _)) = &agent_server {
      let instructions = projects::instruction(&state.db, session).map_err(ConnectError::Fatal)?.ok_or_else(|| ConnectError::Fatal("Missing project role".into()))?;
      projects::configure_session(&adapters::resolve(&provider.id).map_err(ConnectError::Fatal)?.project_orchestration(),
          &mut params, &init["agentCapabilities"], &instructions, session.is_orchestrator, server).map_err(ConnectError::Fatal)?;
  }
  let mut response=rpc.request(method,params,Some(Duration::from_secs(90))).await.map_err(|e|classify_request(method,e))?;
  let acp_id=sessions::identity(&response,session.acp_session_id.as_deref(),load).map_err(ConnectError::Fatal)?;
  if let Some((_, ready)) = agent_server {
      tokio::time::timeout(Duration::from_secs(15), ready).await
          .map_err(|_| ConnectError::Retryable(format!("{} did not load Harbor project tools. Check MCP settings and retry.", provider.name)))?
          .map_err(|_| ConnectError::Retryable("Project connection closed during tool discovery".into()))?;
  }
  caps.config_options=response["configOptions"].is_array();
  if load && rpc.plan_protocol.is_supported() && !response["modes"]["currentModeId"].is_string() {
    if let Some(mode)=session.modes["currentModeId"].as_str() {
      let mut config=model_config::from_response(&response);
      model_config::apply(&rpc,&acp_id,&mut config,&json!({"__legacy_mode":mode}),true).await.map_err(ConnectError::Fatal)?;
      response["modes"]=config.modes.unwrap_or(Value::Null);
    }
  }
  if !load {if let Ok(saved)=state.db.get::<Value>("preference",&format!("{}:{}",if session.parent_session_id.is_some() {session.id.as_str()} else {session.project_id.as_deref().or(session.workspace_id.as_deref()).unwrap_or("__freeform__")},session.provider_id)) {
   // Use the same mode routing and model-first ordering as the live selector.
   let mut config=model_config::from_response(&response);
   let selected=if saved.is_array(){model_config::selections(&ProviderConfiguration{agent_info:None,config_options:saved,models:Value::Null,modes:None})}else{saved};
   if let Err(e)=model_config::apply(&rpc,&acp_id,&mut config,&selected,false).await{state.emit(&session.id,"diagnostic",json!({"message":format!("Remembered setting could not be applied: {e}")}));}
   response["configOptions"]=config.config_options;response["models"]=config.models;response["modes"]=config.modes.unwrap_or(Value::Null);
  }}
  if load&&method=="session/load"{state.emit(&session.id,"history_reset",json!({"preserveAuthored":project_agents::is_agent(session),"preserveSubagents":session.parent_session_id.is_some()}));}
  rpc.restore_async_questions(&acp_id, &state.db.answered_request_ids(&session.id).map_err(ConnectError::Fatal)?).await.map_err(ConnectError::Fatal)?;
  let has_requests = !rpc.inbound.lock().await.is_empty();
  state.update(&session.id,|s|{s.acp_session_id=Some(acp_id.clone());s.native_session_id=if caps.native_handoff{Some(acp_id.clone())}else{None};s.status=if has_requests {"needs_input"} else {"idle"}.into();s.mode="gui".into();s.error=None;s.capabilities=caps;s.config_options=response.get("configOptions").cloned().unwrap_or(json!([]));s.models=response["models"].clone();s.modes=response["modes"].clone();}).map_err(ConnectError::Fatal)?;
  {let mut pending=buffer.lock().unwrap();
   let buffered = pending.drain(..).collect::<Vec<_>>();
   for(k,v)in buffered {state.emit(&session.id,&k,v);}replay.store(false,Ordering::SeqCst);}
  state.emit(&session.id,"connected",json!({"agentInfo":init["agentInfo"],"sessionId":acp_id}));state.db.get("session", &session.id).map_err(ConnectError::Fatal)
 }.await;
    if result.is_err() {
        state.generations.lock().unwrap().remove(&session.id);
        state.stop(&session.id).await;
    }
    result
}
#[tauri::command]
async fn discover_commands(
    state: tauri::State<'_, Arc<AppState>>,
    provider_id: String,
    cwd: Option<String>,
) -> Result<Vec<AvailableCommand>, String> {
    let provider = state.provider(&provider_id)?;
    state.command_catalogs.get(&provider, cwd.as_deref()).await
}

#[tauri::command]
async fn discover_provider_config(
    state: tauri::State<'_, Arc<AppState>>,
    provider_id: String,
    selections: Value,
) -> Result<ProviderConfiguration, String> {
    if state.quitting.load(Ordering::SeqCst) {
        return Err("Harbor is quitting".into());
    }
    let _guard = state.operations.provider(&provider_id).await;
    let provider = state.provider(&provider_id)?;
    let slot = state
        .discoveries
        .lock()
        .await
        .entry(provider_id.clone())
        .or_default()
        .clone();
    let mut discovery = slot.lock().await;
    let key = format!("config:{provider_id}");
    let signature =
        serde_json::to_string(&(&provider.command, &provider.args)).map_err(|e| e.to_string())?;
    if discovery
        .as_ref()
        .is_some_and(|d| d.signature != signature || !d.rpc.alive.load(Ordering::SeqCst))
    {
        if let Some(old) = discovery.take() {
            old.stop().await;
        }
        state.connections.lock().await.remove(&key);
    }
    if discovery.is_none() {
        let scratch = tempfile::Builder::new()
            .prefix("harbor-models-")
            .tempdir()
            .map_err(|e| e.to_string())?;
        let mut connections = state.connections.lock().await;
        if state.quitting.load(Ordering::SeqCst) {
            return Err("Harbor is quitting".into());
        }
        let rpc = Rpc::start_discovery(&provider, &scratch.path().to_string_lossy()).await?;
        connections.insert(key.clone(), rpc.clone());
        *discovery = Some(model_config::Discovery::new(signature, rpc, scratch));
    }
    let preference = format!("provider:{provider_id}");
    let mut selected = state
        .db
        .get::<Value>("preference", &preference)
        .unwrap_or(json!({}));
    if let Some(overrides) = selections.as_object() {
        if !overrides.is_empty() {
            if let Some(base) = selected.as_object_mut() {
                for (k, v) in overrides {
                    base.insert(k.clone(), v.clone());
                }
            } else {
                selected = selections;
            }
        }
    }
    let result = tokio::time::timeout(
        Duration::from_secs(120),
        discovery.as_mut().unwrap().configure(&selected),
    )
    .await
    .map_err(|_| "Model discovery timed out".to_string())
    .and_then(|r| r);
    if result.is_err() {
        if let Some(failed) = discovery.take() {
            failed.stop().await;
        }
        state.connections.lock().await.remove(&key);
    }
    let current = state.provider(&provider_id)?;
    if current.command != provider.command || current.args != provider.args {
        return Err("Connection settings changed during discovery. Retry with the current executable.".into());
    }
    if let Ok(config) = &result {
        state
            .db
            .put("preference", &preference, &model_config::selections(config))?;
    }
    result
}
// ACP requires a cwd even for a freeform chat. Keep it outside repositories and
// retain it with the archived conversation so reconnect and restore preserve files.
fn freeform_directory(data: &Path, session_id: &str) -> Result<String, String> {
    let path = data.join("conversations").join(session_id);
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}
async fn task_workspace(
    db: &db::Database,
    data: &Path,
    session_id: &str,
    workspace: Option<&Workspace>,
    new_worktree: bool,
    branch: String,
    base: String,
) -> Result<(String, Option<WorktreeRecord>), String> {
    if let Some(w) = workspace {
        workspaces::canonical_folder(&w.path)?;
    }
    let tree = if let Some(workspace) = workspace {
        if new_worktree {
            let path = workspace.path.clone();
            if !workspaces::git_root(&path) {
                return Err(
                    "New worktrees require a Git checkout root. Use the workspace folder instead."
                        .into(),
                );
            }
            let t = tokio::task::spawn_blocking(move || {
                worktrees::create(None, &path, &branch, &base)
            })
            .await
            .map_err(|e| e.to_string())??;
            db.put("worktree", &t.id, &t)?;
            Some(t)
        } else {
            db.list::<WorktreeRecord>("worktree")?
                .into_iter()
                .find(|t| {
                    workspaces::same_folder(&t.path, &workspace.path)
                        && t.owned
                        && t.state == "active"
                })
        }
    } else {
        None
    };
    let cwd = if let Some(workspace) = workspace {
        tree.as_ref()
            .map(|t| t.path.clone())
            .unwrap_or_else(|| workspace.path.clone())
    } else {
        freeform_directory(data, session_id)?
    };
    Ok((cwd, tree))
}
#[tauri::command]
async fn create_session(
    state: tauri::State<'_, Arc<AppState>>,
    workspace_id: Option<String>,
    provider_id: String,
    title: String,
    new_worktree: bool,
    branch: String,
    base: String,
    initial_config: Option<Value>,
) -> Result<SessionRecord, String> {
    create_session_impl(state.inner(), workspace_id, provider_id, title, new_worktree, branch, base, initial_config, None, false).await
}
/// Records a new task's conversation right away so the UI can open it while
/// `start_session` creates the worktree and connects the agent.
#[tauri::command]
async fn prepare_session(
    state: tauri::State<'_, Arc<AppState>>,
    workspace_id: Option<String>,
    provider_id: String,
    title: String,
    new_worktree: bool,
    branch: String,
    base: String,
) -> Result<SessionRecord, String> {
    let (session, pending) = begin_session(state.inner(), workspace_id, provider_id, title, new_worktree, branch, base, None, false).await?;
    state.pending_sessions.lock().unwrap().insert(session.id.clone(), pending);
    Ok(session)
}
#[tauri::command]
async fn start_session(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    initial_config: Option<Value>,
) -> Result<SessionRecord, String> {
    let _guard = state.operations.session(&session_id).await;
    let pending = state
        .pending_sessions
        .lock()
        .unwrap()
        .remove(&session_id)
        .ok_or("This task has already started")?;
    let session: SessionRecord = state.db.get("session", &session_id)?;
    if session.archived {
        return Err("This task was archived before it started".into());
    }
    finish_session(state.inner(), session, pending, initial_config).await
}
async fn create_session_impl(
    state: &Arc<AppState>, workspace_id: Option<String>, provider_id: String,
    title: String, new_worktree: bool, branch: String, base: String,
    initial_config: Option<Value>, project_id: Option<String>, is_orchestrator: bool,
) -> Result<SessionRecord, String> {
    let (session, pending) = begin_session(state, workspace_id, provider_id, title, new_worktree, branch, base, project_id, is_orchestrator).await?;
    let _guard = state.operations.session(&session.id).await;
    finish_session(state, session, pending, initial_config).await
}
/// Validates the request and saves the conversation in its connecting state.
/// Fast: the worktree and agent are left to `finish_session`.
async fn begin_session(
    state: &Arc<AppState>, workspace_id: Option<String>, provider_id: String,
    title: String, new_worktree: bool, branch: String, base: String,
    project_id: Option<String>, is_orchestrator: bool,
) -> Result<(SessionRecord, PendingSession), String> {
    if state.quitting.load(Ordering::SeqCst) { return Err("Harbor is quitting".into()); }
    state.provider(&provider_id)?;
    let session_id = id();
    let workspace_id = workspace_id.filter(|id| !id.trim().is_empty());
    let workspace = workspace_id
        .as_ref()
        .map(|id| state.db.get::<Workspace>("workspace", id))
        .transpose()?;
    if let Some(workspace) = &workspace {
        workspaces::canonical_folder(&workspace.path)?;
        if new_worktree && !workspaces::git_root(&workspace.path) {
            return Err("New worktrees require a Git checkout root. Use the workspace folder instead.".into());
        }
    }
    // The workspace folder stands in until the worktree exists.
    let cwd = match &workspace {
        Some(workspace) => workspace.path.clone(),
        None => freeform_directory(&state.data, &session_id)?,
    };
    let session = SessionRecord {
        parent_session_id: None,
        is_orchestrator,
        id: session_id,
        title: titles::fallback(&title),
        workspace_id,
        is_git: workspaces::git_directory(&cwd),
        project_id,
        provider_id,
        cwd,
        acp_session_id: None,
        native_session_id: None,
        worktree_id: None,
        status: "connecting".into(),
        mode: "gui".into(),
        created_at: now(),
        updated_at: now(),
        last_activity_at: now(),
        config_options: json!([]),
        modes: Value::Null,
        models: Value::Null,
        capabilities: AgentCapabilities::default(),
        error: None,
        draft: String::new(),
        scroll_top: 0.,
        review_open: false,
        sidebar_section: "changes".into(),
        archived: false,
    };
    state.db.put("session", &session.id, &session)?;
    if let Some(workspace_id) = &session.workspace_id {
        state.db.touch_workspace(workspace_id)?;
    }
    let _ = state.app.emit("session-changed", &session);
    Ok((session, PendingSession { workspace, new_worktree, branch, base }))
}
/// Creates or finds the task's worktree, then connects the agent. Callers hold
/// the session's operation lock. A worktree failure removes the conversation:
/// it never had an agent, and its folder would point at the main checkout.
async fn finish_session(
    state: &Arc<AppState>, session: SessionRecord, pending: PendingSession,
    initial_config: Option<Value>,
) -> Result<SessionRecord, String> {
    let session = if let Some(workspace) = &pending.workspace {
        // Protect this checkout from archival while creating/registering its chat.
        let _workspace_guard = state.operations.workspace(&workspace.path).await;
        match task_workspace(&state.db, &state.data, &session.id, Some(workspace), pending.new_worktree, pending.branch, pending.base).await {
            Ok((cwd, tree)) => state.update(&session.id, |s| {
                s.is_git = workspaces::git_directory(&cwd);
                s.cwd = cwd;
                s.worktree_id = tree.map(|t| t.id);
            })?,
            Err(e) => {
                let _ = state.db.delete("session", &session.id);
                return Err(e);
            }
        }
    } else {
        session
    };
    initialize_session(state, &session, initial_config).await
}
async fn initialize_session(state:&Arc<AppState>,session:&SessionRecord,initial_config:Option<Value>)->Result<SessionRecord,String> {
    match connect(state, &session, false).await {
        Ok(s) => {
            if let Some(selected) = initial_config {
                let rpc = state.connection(&s.id).await?;
                let mut config = ProviderConfiguration {
                    agent_info: None,
                    config_options: s.config_options.clone(),
                    models: s.models.clone(),
                    modes: Some(s.modes.clone()),
                };
                let result = model_config::apply(
                    &rpc,
                    s.acp_session_id
                        .as_deref()
                        .ok_or("Missing ACP session ID")?,
                    &mut config,
                    &selected,
                    true,
                )
                .await;
                return state.update(&s.id, |s| {
                    s.config_options = config.config_options;
                    s.models = config.models;
                    s.modes = config.modes.unwrap_or(Value::Null);
                    s.error = result.err();
                });
            }
            Ok(s)
        }
        Err(_) => state.db.get("session", &session.id),
    }
}
#[tauri::command]
async fn reconnect(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<SessionRecord, String> {
    let _guard = state.operations.session(&session_id).await;
    if state.quitting.load(Ordering::SeqCst) {
        return Err("Harbor is quitting".into());
    }
    let s: SessionRecord = state.db.get("session", &session_id)?;
    if s.mode == "gui"
        && matches!(
            s.status.as_str(),
            "idle" | "working" | "needs_input" | "completed"
        )
        && state.connection(&session_id).await.is_ok()
    {
        return Ok(s);
    }
    if s.archived {
        return Err("Restore this conversation before reconnecting".into());
    }
    if s.mode == "terminal"
        && state
            .terminals
            .lock()
            .await
            .get(&session_id)
            .is_some_and(|t| t.alive.load(Ordering::SeqCst))
    {
        return Err("Finish or cancel the native turn, then exit the CLI with /exit before returning to Chat. This preserves the latest messages.".into());
    }
    let had_acp_session = s.acp_session_id.is_some();
    state.stop(&session_id).await;
    state.update(&session_id, |s| {
        s.status = "connecting".into();
        s.mode = "gui".into()
    })?;
    let connected = connect(state.inner(), &s, had_acp_session).await?;
    project_agents::after_reconnect(state.inner(), &connected, had_acp_session);
    Ok(connected)
}
#[tauri::command]
async fn authenticate(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    method_id: String,
) -> Result<SessionRecord, String> {
    let _guard = state.operations.session(&session_id).await;
    let rpc = state.connection(&session_id).await?;
    rpc.request(
        "authenticate",
        json!({"methodId":method_id}),
        Some(Duration::from_secs(300)),
    )
    .await?;
    let s: SessionRecord = state.db.get("session", &session_id)?;
    let load = s.acp_session_id.is_some();
    let (method, params) = sessions::request(&s, &s.capabilities, load)?;
    let response = rpc
        .request(method, params, Some(Duration::from_secs(90)))
        .await?;
    let id = sessions::identity(&response, s.acp_session_id.as_deref(), load)?;
    state.update(&session_id, |s| {
        s.acp_session_id = Some(id.clone());
        s.native_session_id = if s.capabilities.native_handoff {
            Some(id)
        } else {
            None
        };
        s.status = "idle".into();
        s.error = None;
        s.config_options = response["configOptions"].clone();
        s.models = response["models"].clone();
        s.modes = response["modes"].clone();
    })
}
#[tauri::command]
async fn set_config(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    config_id: String,
    value: Value,
) -> Result<SessionRecord, String> {
    let _session_guard = state.operations.session(&session_id).await;
    let r = state.connection(&session_id).await?;
    let _configuration_guard = r.configuration_lock.lock().await;
    let s: SessionRecord = state.db.get("session", &session_id)?;
    if r.busy.load(Ordering::SeqCst) || !r.inbound.lock().await.is_empty() || s.archived || s.mode != "gui" {
        return Err("Wait for the current turn to finish before changing configuration".into());
    }
    let mut config = ProviderConfiguration {
        agent_info: None,
        config_options: s.config_options.clone(),
        models: s.models.clone(),
        modes: Some(s.modes.clone()),
    };
    let wire = s.acp_session_id.as_deref().ok_or("No connected conversation")?;
    model_config::apply(&r, wire, &mut config, &json!({config_id:value}), true).await?;
    let preference = model_config::selections(&config);
    let updated = state.update(&session_id, |s| {
        s.error = None;
        s.config_options = config.config_options;
        s.models = config.models;
        s.modes = config.modes.unwrap_or(Value::Null);
    })?;
    state.db.put(
        "preference",
        &format!(
            "{}:{}",
            if s.parent_session_id.is_some() {s.id.as_str()} else {s.project_id.as_deref().or(s.workspace_id.as_deref()).unwrap_or("__freeform__")},
            s.provider_id
        ),
        &preference,
    )?;
    Ok(updated)
}
fn worker_key(session_id: &str, child_id: &str) -> String { format!("{session_id}:{child_id}") }

fn worker_payload(kind: &str, mut payload: Value, child_id: &str, wire_id: &str) -> Value {
    if kind == "session/update" && payload["sessionId"] == wire_id {
        payload["sessionId"] = json!(child_id);
    }
    if kind == "request" {
        payload["params"]["sessionId"] = json!(child_id);
        payload["params"]["_harborChildId"] = json!(child_id);
        payload["params"]["_harborRequestId"] = payload["id"].clone();
    }
    if matches!(kind, "request" | "answered") {
        payload["id"] = json!(format!("{child_id}:{}", payload["id"]));
    }
    payload
}

#[tauri::command]
async fn open_subagent(state: tauri::State<'_, Arc<AppState>>, session_id: String, child_id: String) -> Result<(), String> {
    let _guard = state.operations.session(&session_id).await;
    state.connection(&session_id).await?;
    let session: SessionRecord = state.db.get("session", &session_id)?;
    if session.mode != "gui" { return Err("Return to Chat first".into()); }
    let _child_record: SubagentRecord = state.db.get("subagent", &worker_key(&session_id, &child_id))
        .map_err(|_| "This worker does not belong to this conversation")?;
    let slot = state.child_connections.lock().await.entry(worker_key(&session_id, &child_id))
        .or_insert_with(|| Arc::new(Mutex::new(None))).clone();
    let mut slot = slot.lock().await;
    let parent_rpc = state.connection(&session_id).await?;
    if slot.as_ref().is_some_and(|c|c.rpc.alive.load(Ordering::SeqCst)) {return Ok(());}
    if let Some(old)=slot.take(){if !old.via_parent {old.rpc.stop().await;}}
    let provider = state.provider(&session.provider_id)?;
    let weak = Arc::downgrade(state.inner());
    let root = session_id.clone(); let child_cb = child_id.clone();
    let generation = state.generations.lock().unwrap().get(&root).cloned();
    let generation_cb = generation.clone();
    let wire = Arc::new(StdMutex::new(None::<String>)); let wire_cb = wire.clone();
    let buffer = Arc::new(StdMutex::new(Vec::<(String,Value)>::new())); let buffer_cb = buffer.clone();
    let sink: Sink = Arc::new(move |kind,payload| {
        if let Some(state) = weak.upgrade() {
            if state.generations.lock().unwrap().get(&root).cloned() != generation_cb { return; }
            let wire = wire_cb.lock().unwrap();
            let Some(wire) = wire.as_ref() else {
                if matches!(kind, "request" | "answered") {
                    state.emit(&root, kind, worker_payload(kind,payload,&child_cb,""));
                } else { buffer_cb.lock().unwrap().push((kind.into(),payload)); }
                return;
            };
            let payload = worker_payload(kind,payload,&child_cb,wire);
            if kind == "disconnected" {
                state.emit(&root,"child_disconnected",json!({"childId":child_cb}));
            } else if !matches!(kind,"initialized" | "connected") {
                state.emit(&root,kind,payload);
            }
        }
    });
    let started_state = state.inner().clone();
    let started_key = worker_key(&session_id,&child_id);
    let connection = match adapters::resolve(&session.provider_id)?.descriptor().workers {
        adapters::WorkerStrategy::ParentRelay {..} => {
        let capabilities = session.capabilities.raw.clone();
        subagents::Connection {rpc:parent_rpc,wire_id:session.acp_session_id.clone().ok_or("Missing parent session ID")?,via_parent:true,capabilities}
    }, adapters::WorkerStrategy::DirectAttachment => { match subagents::attach(&provider,&session.cwd,&child_id,sink,move |rpc| {
        started_state.child_transports.lock().unwrap().insert(started_key,rpc);
    }).await {
        Ok(connection) => connection,
        Err(error) => {
            state.child_transports.lock().unwrap().remove(&worker_key(&session_id,&child_id));
            return Err(error);
        }
    }}, adapters::WorkerStrategy::Unsupported{reason}=>return Err(reason),
    };
    if state.generations.lock().unwrap().get(&session_id).cloned() != generation || state.connection(&session_id).await.is_err() {
        connection.rpc.stop().await;
        state.child_transports.lock().unwrap().remove(&worker_key(&session_id,&child_id));
        return Err("The parent connection changed while opening the worker".into());
    }
    if !connection.via_parent { state.emit(&session_id,"child_history_reset",json!({"childId":child_id})); }
    {
        let mut wire_guard = wire.lock().unwrap();
        for (kind,payload) in buffer.lock().unwrap().drain(..) {
            if kind == "session/update" {
                state.emit(&session_id,&kind,worker_payload(&kind,payload,&child_id,&connection.wire_id));
            }
        }
        *wire_guard = Some(connection.wire_id.clone());
    }
    state.emit(&session_id,"child_connected",json!({"childId":child_id,"viaParent":connection.via_parent,"historyLoaded":connection.capabilities["harborHistoryLoaded"],"configOptions":connection.capabilities["harborConfigOptions"]}));
    *slot = Some(connection);
    Ok(())
}

#[tauri::command]
async fn send_subagent_prompt(state: tauri::State<'_, Arc<AppState>>, session_id: String, child_id: String, text: String, attachments: Option<Vec<PromptAttachment>>) -> Result<(), String> {
    send_subagent_prompt_impl(state.inner(), session_id, child_id, text, attachments).await
}
async fn send_subagent_prompt_impl(state: &Arc<AppState>, session_id: String, child_id: String, text: String, attachments: Option<Vec<PromptAttachment>>) -> Result<(), String> {
    let guard = state.operations.session(&session_id).await;
    send_subagent_prompt_locked(state,session_id,child_id,text,attachments,guard).await
}
async fn send_subagent_prompt_locked(state: &Arc<AppState>, session_id: String, child_id: String, text: String, attachments: Option<Vec<PromptAttachment>>, guard: tokio::sync::OwnedMutexGuard<()>) -> Result<(),String> {
    let files = attachments.unwrap_or_default();
    if text.trim().is_empty() && files.is_empty() { return Err("Write a message or attach a file first".into()); }
    state.connection(&session_id).await?;
    let previous: SessionRecord = state.db.get("session", &session_id)?;
    if previous.is_orchestrator {return Err("Project agents are ordinary chats; open their own session to send a message".into());}
    let child: SubagentRecord = state.db.get("subagent", &worker_key(&session_id,&child_id))?;
    let activity = child.state["type"].as_str().or_else(|| child.state["state"].as_str()).unwrap_or("");
    let slot = state.child_connections.lock().await.get(&worker_key(&session_id,&child_id)).cloned().ok_or("Open this worker before messaging it")?;
    if previous.mode != "gui" || previous.archived { return Err("Return to the active chat before messaging its worker".into()); }
    let (rpc,wire_id,via_parent,capabilities) = {
        let slot = slot.lock().await; let c = slot.as_ref().ok_or("The worker is disconnected")?;
        if !c.rpc.alive.load(Ordering::SeqCst) { return Err("The worker is disconnected".into()); }
        if c.rpc.busy.load(Ordering::SeqCst) { return Err("This worker is already working".into()); }
        (c.rpc.clone(),c.wire_id.clone(),c.via_parent,c.capabilities.clone())
    };
    if matches!(activity,"working" | "running" | "queued" | "needs_input" | "requires_action") { return Err("Wait for this worker's current turn to finish".into()); }
    let (mut content, file_metadata, paths) = attachments::prepare(&state.data, &text, &files, &capabilities).await?;
    if rpc.busy.swap(true,Ordering::SeqCst) { return Err("This worker is already working".into()); }
    let turn_generation=rpc.turn_generation.fetch_add(1,Ordering::SeqCst)+1;
    rpc.grant_attachment_reads(&paths).await;
    let prompt = if via_parent {
        if let Err(error) = state.update(&session_id,|s| s.status="working".into()) {
            rpc.busy.store(false,Ordering::SeqCst); return Err(error);
        }
        state.relay_targets.lock().unwrap().insert(session_id.clone(),(child_id.clone(),wire_id.clone()));
        let forwarded = if paths.is_empty() { text.clone() } else {
            format!("{}\n\nAttached files (forward these paths to the worker):\n{}", text, paths.iter().map(|p| p.display().to_string()).collect::<Vec<_>>().join("\n"))
        };
        subagents::relay_prompt(require_provider(&previous.provider_id)?,&child,&forwarded)?
    } else { text.clone() };
    if via_parent {
        if !text.trim().is_empty() { content[0] = json!({"type":"text","text":prompt}); }
        else { content.insert(0, json!({"type":"text","text":prompt})); }
    }
    state.emit(&session_id,"user_message",json!({"text":text,"childId":child_id,"attachments":file_metadata}));
    state.emit(&session_id,"child_status",json!({"childId":child_id,"state":"working"}));
    drop(guard);
    let mut result = rpc.request("session/prompt",json!({"sessionId":wire_id,"prompt":content}),None).await;
    if via_parent && result.is_ok() {
        if let Err(error) = subagents::wait_for_children(&rpc,|| {
            Ok(state.db.subagents(&session_id)?.iter().any(|c| subagents::same_worker(&c.session_id,&child_id) && subagents::is_working(&c.state)))
        }).await { result=Err(error); }
    }
    if rpc.turn_generation.load(Ordering::SeqCst) != turn_generation {return Ok(());}
    rpc.busy.store(false,Ordering::SeqCst);
    rpc.cancel_requests().await;
    let active = if via_parent { state.connections.lock().await.get(&session_id).is_some_and(|active| Arc::ptr_eq(active,&rpc)) }
        else { state.child_transports.lock().unwrap().get(&worker_key(&session_id,&child_id)).is_some_and(|active| Arc::ptr_eq(active,&rpc)) };
    if !active {
        return Err("The worker connection changed during this turn".into());
    }
    if via_parent {
        // Some adapters finish the prompt before delivering a worker's deferred
        // completion. Keep its destination until another user turn takes over.
        let _ = state.update(&session_id,|s| {if s.status == "working" || s.status == "needs_input" {s.status=previous.status.clone();}});
    }
    match result {
        Ok(response) => {
            state.emit(&session_id,"turn_complete",json!({"childId":child_id,"stopReason":response["stopReason"]}));
            state.emit(&session_id,"child_status",json!({"childId":child_id,"state":"idle"}));
            Ok(())
        },
        Err(error) => {
            state.emit(&session_id,"child_status",json!({"childId":child_id,"state":"error","error":error}));
            Err(error)
        }
    }
}

#[tauri::command]
async fn submit_prompt(state: tauri::State<'_, Arc<AppState>>, session_id: String, child_id: Option<String>, text: String, attachments: Option<Vec<PromptAttachment>>, intent: prompt_queue::SubmissionIntent) -> Result<prompt_queue::QueueSnapshot, String> {
    let _guard = state.operations.session(&session_id).await;
    let files=attachments.unwrap_or_default();
    if text.trim().is_empty() && files.is_empty() {return Err("Write a message or attach a file first".into());}
    attachments::validate(&files)?;
    let shared_parent=prompt_queue::validate(state.inner(), &session_id, &child_id, &intent).await?;
    let steering=intent==prompt_queue::SubmissionIntent::Steer;
    if !steering { prompt_queue::revise_pending_plan(state.inner(), &session_id, &child_id).await?; }
    state.prompt_queues.submit(state.inner(), &session_id, &child_id, text, files, intent, shared_parent);
    if steering {state.prompt_queues.steer(state.inner(), &session_id, &child_id).await;}
    Ok(state.prompt_queues.snapshot(&session_id,&child_id))
}
#[tauri::command]
fn get_prompt_queue(state: tauri::State<'_, Arc<AppState>>, session_id: String, child_id: Option<String>) -> prompt_queue::QueueSnapshot {if child_id.is_none(){let _=state.prompt_queues.recover_agent_messages(state.inner(),&session_id);} state.prompt_queues.snapshot(&session_id,&child_id)}
#[tauri::command]
fn remove_queued_prompt(state: tauri::State<'_, Arc<AppState>>, session_id: String, child_id: Option<String>, id: String) -> prompt_queue::QueueSnapshot {state.prompt_queues.remove(state.inner(),&session_id,&child_id,&id)}
#[tauri::command]
fn reorder_queued_prompt(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    child_id: Option<String>,
    id: String,
    anchor_id: String,
    after: bool,
) -> Result<prompt_queue::QueueSnapshot, String> {
    state.prompt_queues.reorder(state.inner(), &session_id, &child_id, &id, &anchor_id, after)
}
#[tauri::command]
async fn begin_queued_edit(state: tauri::State<'_, Arc<AppState>>, window: tauri::WebviewWindow, session_id: String, child_id: Option<String>, id: String) -> Result<prompt_queue::QueuedEdit,String> {
    let _guard = state.operations.session(&session_id).await;
    state.prompt_queues.begin_edit(state.inner(), &session_id, &child_id, &id, window.label())
}
#[tauri::command]
async fn end_queued_edit(state: tauri::State<'_, Arc<AppState>>, window: tauri::WebviewWindow, session_id: String, child_id: Option<String>, id: String, text: Option<String>, attachments: Option<Vec<PromptAttachment>>, steer: bool) -> Result<prompt_queue::QueueSnapshot,String> {
    let _guard = state.operations.session(&session_id).await;
    let update = if let Some(text) = text {
        let files = attachments.unwrap_or_default();
        if text.trim().is_empty() && files.is_empty() { return Err("Write a message or attach a file first".into()); }
        attachments::validate(&files)?;
        Some((text, files))
    } else { None };
    let shared = if steer { Some(prompt_queue::validate(state.inner(), &session_id, &child_id, &prompt_queue::SubmissionIntent::Steer).await?) } else { None };
    let snapshot = state.prompt_queues.end_edit(state.inner(), &session_id, &child_id, &id, window.label(), update, shared)?;
    if steer { state.prompt_queues.steer(state.inner(), &session_id, &child_id).await; return Ok(state.prompt_queues.snapshot(&session_id, &child_id)); }
    Ok(snapshot)
}
#[tauri::command]
async fn steer_queued_prompt(state: tauri::State<'_, Arc<AppState>>, session_id: String, child_id: Option<String>, id: String) -> Result<prompt_queue::QueueSnapshot,String> {
    let _guard = state.operations.session(&session_id).await;
    let shared = prompt_queue::validate(state.inner(), &session_id, &child_id, &prompt_queue::SubmissionIntent::Steer).await?;
    state.prompt_queues.steer_queued(state.inner(), &session_id, &child_id, &id, shared)?;
    state.prompt_queues.steer(state.inner(), &session_id, &child_id).await;
    Ok(state.prompt_queues.snapshot(&session_id, &child_id))
}
#[tauri::command]
async fn resume_prompt_queue(state: tauri::State<'_, Arc<AppState>>, session_id: String, child_id: Option<String>) -> Result<prompt_queue::QueueSnapshot,String> {
    prompt_queue::validate(state.inner(),&session_id,&child_id,&prompt_queue::SubmissionIntent::Send).await?;
    Ok(state.prompt_queues.resume(state.inner(),&session_id,&child_id))
}
#[tauri::command]
fn hold_prompt_queue(state: tauri::State<'_, Arc<AppState>>, window: tauri::WebviewWindow, session_id: String, blocked: bool) {state.prompt_queues.configuration(&session_id,window.label(),blocked);}
#[tauri::command]
async fn send_prompt(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    text: String,
    attachments: Option<Vec<PromptAttachment>>,
) -> Result<(), String> {
    send_prompt_impl(state.inner(), session_id, text, attachments, None).await
}
async fn send_prompt_impl(
    state: &Arc<AppState>,
    session_id: String,
    text: String,
    attachments: Option<Vec<PromptAttachment>>,
    question_answer: Option<(Value, Value)>,
) -> Result<(), String> {
    let guard = state.operations.session(&session_id).await;
    send_prompt_locked(state,session_id,text,attachments,question_answer,guard).await
}
async fn send_prompt_locked(state: &Arc<AppState>, session_id: String, text: String, attachments: Option<Vec<PromptAttachment>>, question_answer: Option<(Value, Value)>, guard: tokio::sync::OwnedMutexGuard<()>) -> Result<(),String> {
    send_prompt_locked_with_origin(state,session_id,text,attachments,question_answer,guard,false,None).await
}
async fn send_prompt_locked_with_origin(state: &Arc<AppState>, session_id: String, text: String, attachments: Option<Vec<PromptAttachment>>, question_answer: Option<(Value, Value)>, guard: tokio::sync::OwnedMutexGuard<()>, project_start: bool, agent_message: Option<&project_agents::Message>) -> Result<(),String> {
    let files = attachments.unwrap_or_default();
    let rpc = state.connection(&session_id).await?;
    let configuration_guard = rpc.configuration_lock.lock().await;
    let s: SessionRecord = state.db.get("session", &session_id)?;
    if s.mode != "gui" {
        rpc.busy.store(false, Ordering::SeqCst);
        return Err("Return to GUI mode first".into());
    }
    if rpc.busy.load(Ordering::SeqCst) { return Err("This agent is already working".into()); }
    let first_prompt = !state.db.has_user_message(&session_id)?;
    let (mut content, file_metadata, paths) = attachments::prepare(&state.data, &text, &files, &s.capabilities.raw).await?;
    let mut project_instructions = projects::instruction(&state.db, &s)?;
    if let Some(instructions) = &mut project_instructions {
        if !file_metadata.is_empty() {
            instructions.push_str(&format!("\n[Harbor attachment references]\n{}\nForward the relevant original files using attachments:[{{\"reference\":\"harbor-attachment:…\"}}] on create_agent or send_message. Use the exact reference above; attachments:[{{\"reference\":\"latest\"}}] forwards this chat's most recently received attachments. Preserve the actual image rather than substituting a description.\n[End Harbor attachment references]", serde_json::to_string(&file_metadata).map_err(|e|e.to_string())?));
        }
    }
    if let Some(message)=agent_message {
        if content.first().is_some_and(|b|b["type"]=="text" && b["text"]==text) {content.remove(0);}
        content.insert(0,json!({"type":"resource","resource":{"uri":format!("harbor-agent-message://{}/{}",message.sender_id,message.id),"mimeType":"text/plain","text":message.text}}));
    }
    if let Some(instructions) = &project_instructions {
        content.push(json!({"type":"text","text":instructions}));
    }
    if rpc.busy.swap(true, Ordering::SeqCst) {
        return Err("This agent is already working".into());
    }
    if let Some((id, result)) = question_answer {
        if let Err(error) = rpc.record_async_answer(id, result).await {
            rpc.busy.store(false, Ordering::SeqCst);
            return Err(error);
        }
    }
    rpc.grant_attachment_reads(&paths).await;
    let turn_generation = rpc.turn_generation.fetch_add(1, Ordering::SeqCst) + 1;
    state.idle_workers.cancel(&session_id);
    state.relay_targets.lock().unwrap().remove(&session_id);
    if let Err(e) = state.update(&session_id, |s| {
        s.status = "working".into();
        s.draft.clear();
        s.error = None;
    }) {
        rpc.busy.store(false, Ordering::SeqCst);
        return Err(e);
    }
    if let Some(message)=agent_message {
        let payload = json!({"messageId":message.id,"senderId":message.sender_id,"senderTitle":message.sender_title,"label":message.sender_title,"text":text,"attachments":file_metadata,"projectInstructionText":project_instructions,"projectInstructionVersion":projects::INSTRUCTION_VERSION});
        if let Err(error) = project_agents::record_input(state, message, payload) {
            rpc.busy.store(false, Ordering::SeqCst);
            state.update(&session_id, |s| { s.status="error".into(); s.error=Some(error.clone()); })?;
            return Err(error);
        }
    } else {
        state.emit(&session_id, if project_start {"project_start"} else {"user_message"}, json!({"text":text,"attachments":file_metadata,"projectInstructionText":project_instructions,"projectInstructionVersion":if project_agents::is_agent(&s) {Some(projects::INSTRUCTION_VERSION)} else {None}}));
    }
    if first_prompt && !project_agents::is_agent(&s) && !project_start && !text.trim().is_empty() {
        let state = state.clone();
        let session = s.clone();
        // Harbor owns chat titles. Provider title updates may arrive at any point
        // in the conversation, so only this first-message job can rename the chat.
        tauri::async_runtime::spawn(async move {
            if state.quitting.load(Ordering::SeqCst) {
                return;
            }
            let Ok(provider) = state.provider(&session.provider_id) else { return; };
            match state.background_generator.generate_for_chat(&state.db, &session, &provider, &text).await {
                Ok(Some(session)) => { let _ = state.app.emit("session-changed", session); }
                Err(error) => { let _ = state.app.emit("storage-error", error); }
                _ => {}
            }
        });
    }
    drop(configuration_guard);
    drop(guard);
    let result = rpc
        .request(
            "session/prompt",
            json!({"sessionId":s.acp_session_id,"prompt":content}),
            None,
        )
        .await;
    if let Some(message) = agent_message {
        if let Err(error) = project_agents::delivery_status(&state.db, &message.id, if result.is_ok() {"delivered"} else {"interrupted"}) {
            rpc.busy.store(false, Ordering::SeqCst);
            state.update(&session_id, |s| { s.status="error".into(); s.error=Some(error.clone()); })?;
            return Err(error);
        }
    }
    if rpc.turn_generation.load(Ordering::SeqCst) != turn_generation { return Ok(()); }
    rpc.busy.store(false, Ordering::SeqCst);
    rpc.cancel_finished_turn_requests(s.acp_session_id.as_deref().unwrap_or("")).await;
    if !state
        .connections
        .lock()
        .await
        .get(&session_id)
        .is_some_and(|active| Arc::ptr_eq(active, &rpc))
    {
        return Err("The previous turn was interrupted by a session change".into());
    }
    match result {
        Ok(response) => {
            state.emit(&session_id, "turn_complete", response.clone());
            let has_questions = !rpc.inbound.lock().await.is_empty();
            state.update(&session_id, |s| {
                s.status = if has_questions {
                    "needs_input"
                } else if response["stopReason"] == "cancelled" {
                    "idle"
                } else {
                    "completed"
                }
                .into()
            })?;
            if !has_questions {
                state.notify("Agent finished", &s.title);
                state.idle_workers.schedule(state.clone(), session_id);
            }
            Ok(())
        }
        Err(e) => {
            state.update(&session_id, |s| {
                s.status = "error".into();
                s.error = Some(e.clone());
            })?;
            state.notify("Agent interrupted", &s.title);
            Err(e)
        }
    }
}
#[tauri::command]
async fn cancel_turn(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    child_id: Option<String>,
) -> Result<(), String> {
    let _guard = state.operations.session(&session_id).await;
    prompt_queue::validate(state.inner(), &session_id, &child_id, &prompt_queue::SubmissionIntent::Steer).await?;
    state.prompt_queues.pause(state.inner(), &session_id, &child_id, None);
    cancel_turn_impl(state.inner(), session_id, child_id).await
}
async fn cancel_turn_impl(state: &Arc<AppState>, session_id: String, child_id: Option<String>) -> Result<(), String> {
    let rpc = state.connection(&session_id).await?;
    let s: SessionRecord = state.db.get("session", &session_id)?;
    if let Some(child) = child_id {
        let slot = state.child_connections.lock().await.get(&worker_key(&session_id,&child)).cloned();
        if let Some(slot) = slot {
            let slot = slot.lock().await;
            if let Some(c) = slot.as_ref() {
                c.rpc.cancel_requests().await;
                return c.rpc.notify("session/cancel",json!({"sessionId":c.wire_id})).await;
            }
        }
        let record: SubagentRecord = state.db.get("subagent", &format!("{session_id}:{child}"))?;
        if record
            .capabilities
            .get("cancel")
            .is_none_or(|v| v == false || v.is_null())
        {
            return Err(
                "This provider does not advertise individual cancellation for this worker".into(),
            );
        }
        return rpc
            .notify("session/cancel", json!({"sessionId":child}))
            .await;
    }
    rpc.cancel_requests().await;
    rpc.notify("session/cancel", json!({"sessionId":s.acp_session_id}))
        .await?;
    let generation = rpc.turn_generation.load(Ordering::SeqCst);
    let weak = Arc::downgrade(state);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(8)).await;
        if rpc.busy.load(Ordering::SeqCst)
            && rpc.turn_generation.load(Ordering::SeqCst) == generation
        {
            if let Some(state) = weak.upgrade() {
                let _guard = state.operations.session(&session_id).await;
                let current = state
                    .connections
                    .lock()
                    .await
                    .get(&session_id)
                    .is_some_and(|r| Arc::ptr_eq(r, &rpc));
                if current
                    && rpc.busy.load(Ordering::SeqCst)
                    && rpc.turn_generation.load(Ordering::SeqCst) == generation
                {
                    state.stop(&session_id).await;
                    let _=state.update(&session_id,|s|{s.status="disconnected".into();s.error=Some("The agent did not acknowledge cancellation. Its process was stopped; reconnect to continue.".into())});
                }
            }
        }
    });
    Ok(())
}
// ACP steering can race a completed turn and start a native background turn.
// Observe its real completion instead of leaving Harbor permanently busy.
async fn monitor_question_continuation(state: Arc<AppState>, session_id: String, rpc: Arc<Rpc>, thread: String, previous_turn: String, generation: u64) {
    let Some(protocol) = rpc.runtime.async_questions else { return; };
    loop {
        if !rpc.alive.load(Ordering::SeqCst) || rpc.turn_generation.load(Ordering::SeqCst) != generation { return; }
        let Some(session) = state.db.get::<SessionRecord>("session", &session_id).ok() else { return; };
        let native_thread = thread.clone(); let cwd = std::path::PathBuf::from(&session.cwd);
        let observed = tokio::task::spawn_blocking(move || (protocol.latest_turn)(&native_thread, &cwd)).await;
        if let Ok(Ok(Some((turn, Some(reason))))) = observed {
            if turn != previous_turn {
                let _ = rpc.restore_async_questions(&thread, &[]).await;
                if rpc.turn_generation.load(Ordering::SeqCst) != generation { return; }
                rpc.busy.store(false, Ordering::SeqCst);
                rpc.cancel_finished_turn_requests(&thread).await;
                let pending = !rpc.inbound.lock().await.is_empty();
                state.emit(&session_id, "turn_complete", json!({"stopReason":reason}));
                let _ = state.update(&session_id, |s| s.status = if pending {"needs_input"} else if reason == "cancelled" {"idle"} else {"completed"}.into());
                if !pending {
                    state.idle_workers.schedule(state.clone(), session_id);
                }
                return;
            }
        }
        let _ = rpc.restore_async_questions(&thread, &[]).await;
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}
#[tauri::command]
async fn answer_request(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    request_id: Value,
    result: Value,
) -> Result<(), String> {
    if let (Some(child), Some(id)) = (request_id["childId"].as_str(), request_id.get("requestId")) {
        let rpc = state.child_transports.lock().unwrap().get(&worker_key(&session_id,child)).cloned().ok_or("Worker is disconnected")?;
        return rpc.answer(id.clone(),result).await;
    }
    let rpc = state.connection(&session_id).await?;
    if let Some(text) = rpc.async_question_answer(&request_id, &result).await? {
        let protocol = rpc.runtime.async_questions.ok_or("This agent cannot continue an asynchronous question")?;
        if rpc.busy.load(Ordering::SeqCst) {
            let _guard = state.operations.session(&session_id).await;
            let session: SessionRecord = state.db.get("session", &session_id)?;
            if !(protocol.supports_steering)(&session.capabilities.raw) {
                return Err("Wait for this agent's current turn to finish before answering".into());
            }
            let thread = session.acp_session_id.clone().ok_or("Missing conversation ID")?;
            let native_thread = thread.clone(); let cwd = std::path::PathBuf::from(&session.cwd);
            let previous_turn = tokio::task::spawn_blocking(move || (protocol.latest_turn)(&native_thread, &cwd)).await.map_err(|e|e.to_string())??
                .map(|(id,_)| id).ok_or("Could not identify the agent's current turn")?;
            let mut content = vec![json!({"type":"text","text":text})];
            let project_instructions = projects::instruction(&state.db, &session)?;
            if let Some(instructions) = &project_instructions { content.push(json!({"type":"text","text":instructions})); }
            state.emit(&session_id, "user_message", json!({"text":text,"projectInstructionText":project_instructions,"projectInstructionVersion":if session.is_orchestrator {Some(projects::INSTRUCTION_VERSION)} else {None}}));
            let steered = rpc.request(protocol.steering_method, json!({"sessionId":thread,"prompt":content}), Some(Duration::from_secs(30))).await?;
            rpc.record_async_answer(request_id, result).await?;
            if (protocol.starts_new_turn)(&steered) {
                let generation = rpc.turn_generation.fetch_add(1, Ordering::SeqCst) + 1;
                rpc.busy.store(true, Ordering::SeqCst);
                state.update(&session_id, |s| s.status = "working".into())?;
                let state = state.inner().clone();
                tauri::async_runtime::spawn(async move { monitor_question_continuation(state, session_id, rpc, thread, previous_turn, generation).await; });
            } else if rpc.busy.load(Ordering::SeqCst) {
                let pending = !rpc.inbound.lock().await.is_empty();
                state.update(&session_id, |s| s.status = if pending {"needs_input"} else {"working"}.into())?;
            }
            return Ok(());
        }
        return send_prompt_impl(state.inner(), session_id, text, None, Some((request_id, result))).await;
    }
    rpc.answer(request_id, result).await?;
    if rpc.inbound.lock().await.is_empty() {
        state.update(&session_id, |s| {
            s.status = if rpc.busy.load(Ordering::SeqCst) {
                "working"
            } else {
                "idle"
            }
            .into()
        })?;
    }
    Ok(())
}
#[tauri::command]
async fn suggest_followup(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    provider_id: SupportedProviderId,
    transcript: Vec<FollowupMessage>,
) -> Result<Option<String>, String> {
    state.db.get::<SessionRecord>("session", &session_id)?;
    let provider = state.provider(provider_id.as_str())?;
    let settings: Value = state.db.get("settings", "app").unwrap_or(Value::Null);
    let model = if settings["defaultProvider"] == provider_id.as_str() {
        let model = &settings["defaultModel"];
        model["optionId"].as_str().zip(model["value"].as_str())
    } else {
        None
    };
    state
        .background_generator
        .suggest_followup(&state.db, &session_id, &provider, &transcript, model)
        .await
}

#[tauri::command]
async fn export_transcript(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<String, String> {
    let dir = state.data.join("exports");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{}-{}.jsonl", session_id, id()));
    state.db.export(&session_id, &path)?;
    tokio::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(&path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into())
}
#[tauri::command]
async fn get_project_task_events(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<Vec<SessionEvent>, String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || state.db.project_task_events(&session_id))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn get_recent_events(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<RecentEvents, String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || state.db.recent_events(&session_id))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn get_events(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    after: f64,
    limit: Option<u32>,
) -> Result<Vec<SessionEvent>, String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || state.db.events(&session_id, after, limit.unwrap_or(5000)))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn save_session_ui(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    draft: String,
    scroll_top: f64,
    review_open: bool,
    sidebar_section: Option<String>,
) -> Result<(), String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        state.update(&session_id, |s| {
            s.draft = draft;
            s.scroll_top = scroll_top;
            s.review_open = review_open;
            if let Some(section) = sidebar_section.as_deref().and_then(sidebar_section_name) {
                s.sidebar_section = section.into();
            }
        })?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
fn sidebar_section_name(value: &str) -> Option<&'static str> {
    match value {
        "context" => Some("context"),
        "changes" => Some("changes"),
        "pull_request" => Some("pull_request"),
        "agents" => Some("agents"),
        "processes" => Some("processes"),
        _ => None,
    }
}
#[tauri::command]
async fn session_has_uncommitted_changes(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<bool, String> {
    let session: SessionRecord = state.db.get("session", &session_id)?;
    let Some(tree_id) = session.worktree_id else {
        return Ok(false);
    };
    let tree: WorktreeRecord = state.db.get("worktree", &tree_id)?;
    tokio::task::spawn_blocking(move || worktrees::has_uncommitted_changes(&tree.path))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn delete_session(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<(), String> {
    let _guard = state.operations.session(&session_id).await;
    archive_session_locked(state.inner(), &session_id, true).await
}
async fn archive_session_locked(state: &Arc<AppState>, session_id: &str, remove_worktree: bool) -> Result<(), String> {
    let s: SessionRecord = state.db.get("session", &session_id)?;
    let _workspace_guard = state.operations.workspace(&s.cwd).await;
    let prefix = format!("shell:{session_id}:");
    state.prompt_queues.clear(state, &session_id);
    state.tab_windows.close_session(&state.app, &session_id);
    let shells = {
        let mut terminals = state.terminals.lock().await;
        shell_tabs::remove_session(&state.db, &session_id)?;
        let ids: Vec<_> = terminals.keys().filter(|id| id.starts_with(&prefix)).cloned().collect();
        ids.into_iter().filter_map(|id| terminals.remove(&id)).collect::<Vec<_>>()
    };
    for terminal in shells { terminal.stop(); }
    state.stop(&session_id).await;
    if let Some(tree_id) = s.worktree_id.as_ref().filter(|_| remove_worktree) {
        let sessions: Vec<SessionRecord> = state.db.list("session")?;
        let shared = sessions.iter().any(|other| {
            other.id != s.id
                && !other.archived
                && (workspaces::same_folder(&other.cwd, &s.cwd)
                    || other.worktree_id.as_ref() == Some(tree_id))
        });
        if !shared {
            let mut tree: WorktreeRecord = state.db.get("worktree", tree_id)?;
            if tree.owned && tree.state != "archived" {
                state.update(&session_id, |s| s.status = "archiving".into())?;
                let tree_copy = tree.clone();
                let id_copy = session_id.to_owned();
                let dest = state.data.join("archives");
                let result = tokio::task::spawn_blocking(move || {
                    worktrees::archive_if_present(&tree_copy, &id_copy, &dest)
                })
                .await
                .map_err(|e| e.to_string())?;
                let archive = match result {
                    Ok(a) => a,
                    Err(e) => {
                        state.update(&session_id, |s| {
                            s.status = "cleanup_pending".into();
                            s.error = Some(e.clone())
                        })?;
                        return Err(e);
                    }
                };
                // Keep the worktree record when its folder may be on an offline volume.
                if let Some(archive) = archive {
                    state.db.put("archive", &archive.id, &archive)?;
                    if let Err(e) =
                        tokio::task::spawn_blocking(move || worktrees::remove_verified(&archive))
                            .await
                            .map_err(|e| e.to_string())?
                    {
                        state.update(&session_id, |s| {
                            s.status = "cleanup_pending".into();
                            s.error = Some(e.clone())
                        })?;
                        return Err(e);
                    }
                    tree.state = "archived".into();
                    state.db.put("worktree", tree_id, &tree)?;
                }
            }
        }
    }
    state.update(&session_id, |s| {
        s.archived = true;
        s.status = "archived".into();
        s.error = None;
    })?;
    Ok(())
}
#[tauri::command]
async fn restore_archive(
    state: tauri::State<'_, Arc<AppState>>,
    archive_id: String,
) -> Result<SessionRecord, String> {
    let session_id = state
        .db
        .get::<ArchiveRecord>("archive", &archive_id)?
        .session_id;
    let _guard = state.operations.session(&session_id).await;
    let mut a: ArchiveRecord = state.db.get("archive", &archive_id)?;
    let _workspace_guard = state.operations.workspace(&a.worktree.path).await;
    if a.restored {
        return Err("This archive has already been restored".into());
    }
    let copy = a.clone();
    let tree = tokio::task::spawn_blocking(move || worktrees::restore(&copy))
        .await
        .map_err(|e| e.to_string())??;
    state.db.put("worktree", &tree.id, &tree)?;
    a.restored = true;
    state.db.put("archive", &a.id, &a)?;
    state.update(&a.session_id, |s| {
        s.archived = false;
        s.status = "disconnected".into();
        s.cwd = tree.path.clone();
        s.worktree_id = Some(tree.id.clone());
        s.error = None;
    })
}
#[tauri::command]
async fn restore_chat(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<SessionRecord, String> {
    let _guard = state.operations.session(&session_id).await;
    let s: SessionRecord = state.db.get("session", &session_id)?;
    let _workspace_guard = state.operations.workspace(&s.cwd).await;
    check_chat_restore(&state.db, &session_id, Path::new(&s.cwd))?;
    state.update(&session_id, |s| {
        s.archived = false;
        s.status = "disconnected".into()
    })
}

fn check_chat_restore(db: &db::Database, session_id: &str, cwd: &Path) -> Result<(), String> {
    if !cwd.is_dir()
        && db
            .list::<ArchiveRecord>("archive")?
            .iter()
            .any(|archive| archive.session_id == session_id && !archive.restored)
    {
        return Err("Restore the worktree archive first".into());
    }
    Ok(())
}

#[tauri::command]
async fn list_branches(
    state: tauri::State<'_, Arc<AppState>>,
    workspace_id: String,
) -> Result<Vec<String>, String> {
    let workspace: Workspace = state.db.get("workspace", &workspace_id)?;
    tokio::task::spawn_blocking(move || worktrees::branches(&workspace.path))
        .await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn list_worktrees(
    state: tauri::State<'_, Arc<AppState>>,
    workspace_id: String,
) -> Result<Value, String> {
    let w: Workspace = state.db.get("workspace", &workspace_id)?;
    tokio::task::spawn_blocking(move || {
        if !workspaces::git_root(&w.path) {
            return Ok(json!([]));
        }
        worktrees::list(&w.path)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn get_review(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<Value, String> {
    let s: SessionRecord = state.db.get("session", &session_id)?;
    if !workspaces::git_directory(&s.cwd) {
        return Ok(json!({"files":[],"status":"","diff":""}));
    }
    tokio::task::spawn_blocking(move || worktrees::review(&s.cwd))
        .await
        .map_err(|e| e.to_string())?
}
fn session_file_dir(session: &SessionRecord, child_id: Option<&str>) -> Option<PathBuf> {
    let native_id = child_id
        .or(session.native_session_id.as_deref())
        .or(session.acp_session_id.as_deref())?;
    let files = adapters::resolve(&session.provider_id).ok()?.runtime().session_files?;
    let home = std::env::var_os("HOME")?;
    files(Path::new(&home), Path::new(&session.cwd), native_id)
}

#[tauri::command]
async fn read_message_image(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    child_id: Option<String>,
    source: String,
) -> Result<String, String> {
    let session: SessionRecord = state.db.get("session", &session_id)?;
    if let Some(child) = &child_id {
        let _: SubagentRecord = state.db.get("subagent", &worker_key(&session_id, child))?;
    }
    let images = session_file_dir(&session, child_id.as_deref());
    let attachment_root = state.data.join("attachments");
    tokio::task::spawn_blocking(move || {
        let path = if let Some(relative) = source.strip_prefix("harbor-attachment:") {
            message_images::resolve(&attachment_root, None, relative)?
        } else {
            message_images::resolve(Path::new(&session.cwd), images.as_deref(), &source)?
        };
        message_images::read(&path)
    }).await.map_err(|e| e.to_string())?
}

fn open_system_file(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "gif" | "webp" | "pdf" | "mp4" | "mov" | "webm"
            )
        })
}

fn is_macos_package_dir(path: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        path.extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "app"
                        | "appex"
                        | "action"
                        | "bundle"
                        | "framework"
                        | "kext"
                        | "mdimporter"
                        | "mpkg"
                        | "pkg"
                        | "plugin"
                        | "prefpane"
                        | "qlgenerator"
                        | "saver"
                        | "scptd"
                        | "wdgt"
                        | "workflow"
                        | "xpc"
                )
            })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        false
    }
}

fn resolve_openable_file(
    cwd: &Path,
    session_dir: Option<&Path>,
    source: &str,
) -> Result<(PathBuf, bool), String> {
    let in_conversation = |candidate: &str| {
        message_images::resolve_in_conversation(cwd, session_dir, candidate)
            .filter(|path| path.is_file() || path.is_dir())
            .map(|path| (path, false))
    };
    let in_conversation_file = |candidate: &str| {
        message_images::resolve_in_conversation(cwd, session_dir, candidate)
            .filter(|path| path.is_file())
            .map(|path| (path, false))
    };
    if let Some(found) = in_conversation(source)
        .or_else(|| strip_line_suffix(source).and_then(in_conversation_file))
    {
        return Ok(found);
    }
    // Outside the workspace and session folder, only verified raster screenshots
    // under temp directories may be opened — never arbitrary temp files or scripts.
    if let Some(path) = message_images::resolve_temp_file(source)
        .filter(|path| message_images::is_supported_image(path))
    {
        return Ok((path, true));
    }
    Err("File or folder is missing or outside this conversation".into())
}

fn strip_line_suffix(source: &str) -> Option<&str> {
    let bytes = source.as_bytes();
    let mut end = bytes.len();
    for _ in 0..2 {
        let sep = bytes[..end].iter().rposition(|&b| b == b':' || b == b'-')?;
        let tail = &bytes[sep + 1..end];
        if tail.is_empty() || !tail.iter().all(u8::is_ascii_digit) {
            return None;
        }
        if bytes[sep] == b':' {
            let prefix = &source[..sep];
            if prefix.is_empty() {
                return None;
            }
            // Check for another `:line` before `:col` (e.g. `file.ts:10:5`).
            if let Some(earlier) = strip_single_colon_line(prefix) {
                return Some(earlier);
            }
            return Some(prefix);
        }
        // Found `-end`, keep scanning backwards for `:start`.
        end = sep;
    }
    None
}

fn strip_single_colon_line(source: &str) -> Option<&str> {
    let sep = source.rfind(':')?;
    let tail = &source.as_bytes()[sep + 1..];
    (!tail.is_empty() && tail.iter().all(u8::is_ascii_digit) && sep > 0).then_some(&source[..sep])
}

#[tauri::command]
async fn open_message_file(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    child_id: Option<String>,
    source: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let session: SessionRecord = state.db.get("session", &session_id)?;
    if let Some(child) = &child_id {
        let _: SubagentRecord = state.db.get("subagent", &worker_key(&session_id, child))?;
    }
    let session_dir = session_file_dir(&session, child_id.as_deref());
    let settings: Value = state.db.get("settings", "app").unwrap_or(json!({}));
    let editor = settings["editor"].as_str().unwrap_or("code").to_owned();
    tokio::task::spawn_blocking(move || {
        let (path, is_temp_image) =
            resolve_openable_file(Path::new(&session.cwd), session_dir.as_deref(), &source)?;
        if path.is_dir() {
            if is_macos_package_dir(&path) {
                app.opener()
                    .reveal_item_in_dir(&path)
                    .map_err(|e| e.to_string())
            } else {
                app.opener()
                    .open_path(path.to_string_lossy().as_ref(), None::<&str>)
                    .map_err(|e| e.to_string())
            }
        } else if is_temp_image || open_system_file(&path) {
            app.opener()
                .open_path(path.to_string_lossy().as_ref(), None::<&str>)
                .map_err(|e| e.to_string())
        } else {
            editors::open(&editor, &path)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn read_file(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    path: String,
) -> Result<String, String> {
    let s: SessionRecord = state.db.get("session", &session_id)?;
    let p = acp::workspace_path(
        Path::new(&s.cwd),
        &Path::new(&s.cwd).join(path).to_string_lossy(),
        false,
    )?;
    if tokio::fs::metadata(&p)
        .await
        .map_err(|e| e.to_string())?
        .len()
        > 2_097_152
    {
        return Err("Preview is limited to 2 MiB; open this file in your editor".into());
    }
    tokio::fs::read_to_string(p)
        .await
        .map_err(|e| e.to_string())
}
#[tauri::command]
async fn open_in_editor(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    path: String,
) -> Result<(), String> {
    let s: SessionRecord = state.db.get("session", &session_id)?;
    let p = acp::workspace_path(
        Path::new(&s.cwd),
        &Path::new(&s.cwd).join(path).to_string_lossy(),
        false,
    )?;
    let settings: Value = state.db.get("settings", "app").unwrap_or(json!({}));
    let editor = settings["editor"].as_str().unwrap_or("code").to_owned();
    tokio::task::spawn_blocking(move || editors::open(&editor, &p))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_editors(state: tauri::State<'_, Arc<AppState>>) -> Result<Vec<EditorChoice>, String> {
    let settings: Value = state.db.get("settings", "app").unwrap_or(json!({}));
    tokio::task::spawn_blocking(move || editors::discover(settings["editor"].as_str()))
        .await
        .map_err(|e| e.to_string())?
}
// Native handoff stays closed unless the installation has a matching verified compatibility receipt.
#[tauri::command]
async fn enter_terminal(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<(), String> {
    let _guard = state.operations.session(&session_id).await;
    let s: SessionRecord = state.db.get("session", &session_id)?;
    if !s.capabilities.native_handoff {
        return Err(s.capabilities.native_handoff_reason);
    }
    let rpc = state.connection(&session_id).await?;
    if rpc.busy.load(Ordering::SeqCst) || !rpc.inbound.lock().await.is_empty() {
        return Err("Finish or stop the current turn and answer pending requests first".into());
    }
    let workers = state.child_transports.lock().unwrap().iter()
        .filter(|(key,_)| key.starts_with(&format!("{session_id}:")))
        .map(|(_,rpc)| rpc.clone()).collect::<Vec<_>>();
    for worker in workers {
        if worker.busy.load(Ordering::SeqCst) || !worker.inbound.lock().await.is_empty() {
            return Err("Finish or stop worker turns and answer their pending requests before entering terminal".into());
        }
    }
    if state.db.subagents(&session_id)?.iter().any(|worker| subagents::is_working(&worker.state)) {
        return Err("Wait for this conversation's workers to finish before entering terminal".into());
    }
    let native_id = s
        .native_session_id
        .ok_or("No verified native session identity")?;
    let provider = state.provider(&s.provider_id)?;
    if !adapters::handoff_compatibility(&provider, &s.capabilities.raw).await?.available {
        return Err("The installed provider version changed. Reconnect to check compatibility before switching.".into());
    }
    let args = adapters::native_resume_args(require_provider(&provider.id)?, &native_id)?;
    state.prompt_queues.pause_session(state.inner(), &session_id);
    state.update(&session_id, |s| s.mode = "handoff".into())?;
    state.stop(&session_id).await;
    let sid = session_id.clone();
    let weak = Arc::downgrade(state.inner());
    let sink: Sink = Arc::new(move |kind, v| {
        if let Some(s) = weak.upgrade() {
            s.emit(&sid, kind, v);
        }
    });
    match terminal::NativeTerminal::start(&provider.native_command, &args, &s.cwd, sink) {
        Ok(term) => {
            state
                .terminals
                .lock()
                .await
                .insert(session_id.clone(), term);
            state.update(&session_id, |s| {
                s.mode = "terminal".into();
                s.status = "terminal".into()
            })?;
            Ok(())
        }
        Err(e) => {
            state.update(&session_id, |s| {
                s.mode = "gui".into();
                s.status = "error".into();
                s.error = Some(e.clone())
            })?;
            Err(e)
        }
    }
}
#[tauri::command]
async fn create_shell_terminal(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<Value, String> {
    let _guard = state.operations.session(&session_id).await;
    if state.quitting.load(Ordering::SeqCst) { return Err("Harbor is quitting".into()); }
    let session: SessionRecord = state.db.get("session", &session_id)?;
    if session.archived { return Err("This conversation is archived".into()); }
    let id = format!("shell:{session_id}:{:020}:{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis(), uuid::Uuid::new_v4());
    let term = shell_tabs::start(state.inner(), &id, &session.cwd)?;
    let mut status = term.status();
    status["id"] = json!(id);
    let mut terminals = state.terminals.lock().await;
    if state.quitting.load(Ordering::SeqCst) { term.stop(); return Err("Harbor is quitting".into()); }
    if let Err(error) = shell_tabs::save(&state.db, &id, &session_id, &session.cwd) {
        term.stop();
        return Err(error);
    }
    terminals.insert(id, term);
    Ok(status)
}
// Only expose processes belonging to this chat, including attached workers.
async fn process_transports(state: &AppState, session_id: &str) -> Vec<Arc<Rpc>> {
    let mut rpcs = Vec::new();
    if let Some(rpc) = state.connections.lock().await.get(session_id).cloned() { rpcs.push(rpc); }
    for (key, rpc) in state.child_transports.lock().unwrap().iter() {
        if key.starts_with(&format!("{session_id}:")) && !rpcs.iter().any(|r| Arc::ptr_eq(r, rpc)) {
            rpcs.push(rpc.clone());
        }
    }
    rpcs
}
#[tauri::command]
async fn list_tool_processes(state: tauri::State<'_, Arc<AppState>>, session_id: String) -> Result<Vec<Value>, String> {
    let _: SessionRecord = state.db.get("session", &session_id)?;
    let mut result = Vec::new();
    for rpc in process_transports(&state, &session_id).await { result.extend(rpc.tool_processes().await); }
    result.sort_by_key(|p| p["startedAt"].as_u64().unwrap_or_default());
    Ok(result)
}
#[tauri::command]
async fn stop_tool_process(state: tauri::State<'_, Arc<AppState>>, session_id: String, process_id: String) -> Result<(), String> {
    let _guard = state.operations.session(&session_id).await;
    let _: SessionRecord = state.db.get("session", &session_id)?;
    for rpc in process_transports(&state, &session_id).await {
        if rpc.tool_processes().await.iter().any(|p| p["id"] == process_id && p["exitCode"].is_null()) {
            return rpc.stop_tool_terminal(&process_id).await;
        }
    }
    Err("This process has already exited or is no longer connected".into())
}
#[tauri::command]
async fn list_shell_terminals(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<Vec<Value>, String> {
    let _guard = state.operations.session(&session_id).await;
    if state.quitting.load(Ordering::SeqCst) { return Err("Harbor is quitting".into()); }
    let session: SessionRecord = state.db.get("session", &session_id)?;
    if session.archived { return Ok(vec![]); }
    let mut terminals = state.terminals.lock().await;
    if state.quitting.load(Ordering::SeqCst) { return Err("Harbor is quitting".into()); }
    let mut unavailable = Vec::new();
    for tab in shell_tabs::list(&state.db, &session_id)? {
        if !terminals.contains_key(&tab.id) {
            let cwd = if Path::new(&tab.cwd).is_dir() { &tab.cwd } else { &session.cwd };
            match shell_tabs::start(state.inner(), &tab.id, cwd) {
                Ok(terminal) => { terminals.insert(tab.id, terminal); }
                Err(error) => unavailable.push(json!({"id":tab.id,"title":format!("Terminal unavailable: {error}"),"alive":false})),
            }
        }
    }
    let prefix = format!("shell:{session_id}:");
    let mut ids: Vec<_> = terminals.keys().filter(|id| id.starts_with(&prefix)).collect();
    ids.sort();
    let mut result: Vec<_> = ids.into_iter().map(|id| {
        let mut status = terminals[id].status();
        status["id"] = json!(id);
        status
    }).collect();
    result.extend(unavailable);
    result.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    Ok(result)
}
#[tauri::command]
async fn close_shell_terminal(
    state: tauri::State<'_, Arc<AppState>>,
    terminal_id: String,
) -> Result<(), String> {
    if !terminal_id.starts_with("shell:") { return Err("Not a shell terminal".into()); }
    let terminal = {
        let mut terminals = state.terminals.lock().await;
        state.db.delete("shell-tab", &terminal_id)?;
        terminals.remove(&terminal_id)
    };
    if let Some(terminal) = terminal {
        tokio::task::spawn_blocking(move || terminal.stop()).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[tauri::command]
async fn terminal_status(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<Value, String> {
    let terminals = state.terminals.lock().await;
    let status = terminals.get(&session_id).ok_or("Terminal is not running")?.status();
    shell_tabs::remember_cwd(&state.db, &session_id, &status)?;
    Ok(status)
}
#[tauri::command]
async fn terminal_snapshot(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<Value, String> {
    Ok(state
        .terminals
        .lock()
        .await
        .get(&session_id)
        .map(|t| t.snapshot())
        .unwrap_or(json!({"bytes":[],"end":0})))
}
#[tauri::command]
async fn terminal_input(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    state
        .terminals
        .lock()
        .await
        .get(&session_id)
        .ok_or("Terminal is not running")?
        .write(&data)
}
#[tauri::command]
async fn terminal_resize(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    state
        .terminals
        .lock()
        .await
        .get(&session_id)
        .ok_or("Terminal is not running")?
        .resize(rows, cols)
}
#[tauri::command]
async fn set_sidebar_collapsed(window: tauri::WebviewWindow, collapsed: bool, animate: bool) {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        window_chrome::set_sidebar_collapsed(&window, collapsed, animate, tx);
        let _ = rx.await;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, collapsed, animate);
}
fn setup_path() {
    if let Ok(home) = std::env::var("HOME") {
        let mut paths = vec![
            PathBuf::from(format!("{home}/.local/bin")),
            PathBuf::from(format!("{home}/.cargo/bin")),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ];
        paths.splice(1..1,adapters::IDS.iter().flat_map(|id| adapters::get(*id).extra_path_entries(Path::new(&home))));
        if let Ok(entries) = std::fs::read_dir(format!("{home}/.nvm/versions/node")) {
            let mut versions: Vec<_> = entries.flatten().map(|e| e.path().join("bin")).collect();
            versions.sort();
            versions.reverse();
            paths.extend(versions);
        }
        paths.extend(std::env::split_paths(
            &std::env::var_os("PATH").unwrap_or_default(),
        ));
        if let Ok(path) = std::env::join_paths(paths) {
            std::env::set_var("PATH", path);
        }
    }
}
fn keep_in_background(settings: &Value) -> bool {
    settings["keepInBackground"].as_bool().unwrap_or(true)
}

fn show_main_window(window: &tauri::WebviewWindow) {
    let _ = window.show();
    let _ = window.unminimize();
    #[cfg(target_os = "macos")]
    window_chrome::restore_main_size(window);
    let _ = window.set_focus();
}

// The default macOS File and Window menus both bind Cmd+W to Close Window,
// which consumes the shortcut before it can reach the active tab.
#[cfg(target_os = "macos")]
fn macos_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{
        AboutMetadata, Menu, MenuItem, SubmenuBuilder, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
    };
    let info = app.package_info();
    let application = SubmenuBuilder::new(app, &info.name)
        .about(Some(AboutMetadata {
            name: Some(info.name.clone()),
            version: Some(info.version.to_string()),
            copyright: app.config().bundle.copyright.clone(),
            ..Default::default()
        }))
        .separator()
        .services()
        .separator()
        .hide_others()
        .separator()
        .quit()
        .build()?;
    let close = MenuItem::with_id(app, "close-tab", "Close Tab", true, Some("Cmd+W"))?;
    let file = SubmenuBuilder::new(app, "File").item(&close).build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view = SubmenuBuilder::new(app, "View").fullscreen().build()?;
    let window = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "Window")
        .minimize()
        .maximize()
        .build()?;
    let help = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, "Help").build()?;
    Menu::with_items(app, &[&application, &file, &edit, &view, &window, &help])
}

pub fn run() {
    setup_path();
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(macos_menu).on_menu_event(|app, event| {
        if event.id.as_ref() != "close-tab" {
            return;
        }
        if let Some(window) = app
            .webview_windows()
            .into_values()
            .find(|w| w.is_focused().unwrap_or(false))
        {
            if window.label() == "main" {
                let _ = window.emit_to("main", "close-active-tab", ());
            } else if window.label().starts_with("tab-") {
                let _ = window.close();
            }
        }
    });
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            #[cfg(debug_assertions)]
            let data = std::env::var_os("HARBOR_TEST_DATA_DIR")
                .map(PathBuf::from)
                .unwrap_or(data);
            std::fs::create_dir_all(&data)?;
            let db =
                db::Database::open(&data.join("harbor.sqlite")).map_err(std::io::Error::other)?;
            for provider in types::providers() {
                if db
                    .get::<ProviderDefinition>("provider", &provider.id)
                    .is_err()
                {
                    db.put("provider", &provider.id, &provider)
                        .map_err(std::io::Error::other)?;
                }
            }
            for mut s in db
                .list::<SessionRecord>("session")
                .map_err(std::io::Error::other)?
            {
                // Chats from before activity tracking start from their last
                // update, once, so opening them later doesn't reorder the sidebar.
                if s.last_activity_at == 0. {
                    s.last_activity_at = s.updated_at;
                    db.put("session", &s.id, &s).map_err(std::io::Error::other)?;
                }
                if !s.archived && s.status != "cleanup_pending" {
                    // Requests belong to the previous process and cannot be answered
                    // after restart, even when the saved conversation can be loaded.
                    db.event(
                        &s.id,
                        "disconnected",
                        json!({"reason":"application_restart"}),
                    )
                    .map_err(std::io::Error::other)?;
                    db.update_session(&s.id, |s| {
                        sessions::mark_disconnected(s);
                        s.mode = "gui".into();
                    })
                    .map_err(std::io::Error::other)?;
                }
            }
            for mut message in db.list::<project_agents::Message>("project-message").map_err(std::io::Error::other)? {
                if matches!(message.status.as_str(),"queued"|"dispatching") {message.status="interrupted".into();db.put("project-message",&message.id,&message).map_err(std::io::Error::other)?;}
            }
            let state = Arc::new(AppState {
                prompt_queues: prompt_queue::Coordinator::default(),
                agent_bridge: project_agents::Bridge::default(),
                db,
                data,
                app: app.handle().clone(),
                connections: Mutex::new(HashMap::new()),
                child_connections: Mutex::new(HashMap::new()),
                subagent_activity: StdMutex::new(subagents::Activity::default()),
                child_replays: StdMutex::new(HashMap::new()),
                child_transports: StdMutex::new(HashMap::new()),
                relay_targets: StdMutex::new(HashMap::new()),
                terminals: Mutex::new(HashMap::new()),
                tab_windows: tab_windows::TabWindows::default(),
                discoveries: Mutex::new(HashMap::new()),
                command_catalogs: commands::Catalogs::default(),
                background_generator: titles::Generator::default(),
                generations: StdMutex::new(HashMap::new()),
                operations: operations::Operations::default(),
                pull_requests: pull_requests::Cache::default(),
                pending_sessions: StdMutex::new(HashMap::new()),
                idle_workers: project_agents::IdleWorkers::default(),
                quitting: AtomicBool::new(false),
            });
            app.manage(state.clone());
            pull_requests::start_refresh(state.clone());
            adapters::opencode::activity::watch_external_turns(state.clone());
            #[cfg(debug_assertions)]
            project_agent_acceptance::start(state).map_err(std::io::Error::other)?;
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                window_chrome::install(&window);
            }
            let show =
                tauri::menu::MenuItem::with_id(app, "show", "Open Harbor", true, None::<&str>)?;
            let quit =
                tauri::menu::MenuItem::with_id(app, "quit", "Quit Harbor", true, None::<&str>)?;
            let menu = tauri::menu::Menu::with_items(app, &[&show, &quit])?;
            let mut tray = tauri::tray::TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Harbor");
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.on_menu_event(|app, event| match event.id.as_ref() {
                "show" => {
                    if let Some(window) = app.get_webview_window("main") {
                        show_main_window(&window);
                    }
                }
                "quit" => {
                    let app = app.clone();
                    let state = app.state::<Arc<AppState>>().inner().clone();
                    state.quitting.store(true, Ordering::SeqCst);
                    tauri::async_runtime::spawn(async move {
                        state.shutdown().await;
                        app.exit(0);
                    });
                }
                _ => {}
            })
            .build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                let state=window.state::<Arc<AppState>>();
                state.prompt_queues.release_owner(state.inner(),window.label());
            }
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window_chrome::remove(window);
            }
            if window.label().starts_with("tab-") {
                let state = window.state::<Arc<AppState>>().inner().clone();
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    // Closing the view preserves its tab, shell, and unsent UI state.
                    // Task deletion removes the registry entry first; quitting sets
                    // the flag, so those paths still destroy their windows.
                    if !state.quitting.load(Ordering::SeqCst) && state.tab_windows.contains(window.label()) {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    tab_windows::destroyed(state, window.label());
                }
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let state = window.state::<Arc<AppState>>().inner().clone();
                if state.quitting.load(Ordering::SeqCst) {
                    return;
                }
                let settings = state
                    .db
                    .get::<Value>("settings", "app")
                    .unwrap_or(json!({}));
                if keep_in_background(&settings) {
                    #[cfg(target_os = "macos")]
                    if window_chrome::hide_after_fullscreen_exit(window) {
                        return;
                    }
                    let _ = window.hide();
                } else if !state.quitting.swap(true, Ordering::SeqCst) {
                    let app = window.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        state.shutdown().await;
                        app.exit(0);
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            discover_provider_config,
            discover_commands,
            suggest_followup,
            bootstrap,
            list_installed_providers,
            save_project,
            project_delete::project_deletion_summary,
            project_delete::delete_project,
            projects::initialize_project_context,
            projects::project_documents,
            projects::read_project_document,
            projects::open_project_document,
            projects::open_project_orchestrator,
            projects::create_project_orchestrator,
            projects::start_project,
            projects::project_provider_support,
            save_workspace,
            save_provider,
            save_settings,
            save_feature_flags,
            pull_requests::github_account,
            pull_requests::linear_account,
            pull_requests::save_linear_key,
            pull_requests::disconnect_linear,
            pull_requests::pull_request_for_session,
            pull_requests::merge_pull_request,
            set_sidebar_collapsed,
            set_active_session,
            list_editors,
            probe_provider,
            create_session,
            prepare_session,
            start_session,
            reconnect,
            authenticate,
            set_config,
            submit_prompt,
            get_prompt_queue,
            remove_queued_prompt,
            reorder_queued_prompt,
            begin_queued_edit,
            end_queued_edit,
            steer_queued_prompt,
            resume_prompt_queue,
            hold_prompt_queue,
            send_prompt,
            open_subagent,
            send_subagent_prompt,
            cancel_turn,
            answer_request,
            get_events,
            get_recent_events,
            get_project_task_events,
            save_session_ui,
            delete_session,
            session_has_uncommitted_changes,
            restore_archive,
            restore_chat,
            list_branches,
            list_worktrees,
            get_review,
            read_file,
            read_message_image,
            open_message_file,
            open_in_editor,
            enter_terminal,
            tab_windows::list_detached_tabs,
            tab_windows::get_detached_tab,
            tab_windows::detach_task_tab,
            tab_windows::focus_task_tab,
            create_shell_terminal,
            list_shell_terminals,
            list_tool_processes,
            stop_tool_process,
            close_shell_terminal,
            terminal_status,
            terminal_input,
            terminal_resize,
            terminal_snapshot,
            export_transcript
        ])
        .build(tauri::generate_context!())
        .expect("Harbor could not start");
    app.run(|handle, event| {
        // Closing to the menu bar leaves the main window hidden. macOS can
        // still report visible windows when a detached tab is open.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            if let Some(window) = handle.get_webview_window("main") {
                if window_chrome::take_pending_hide()
                    || !window.is_visible().unwrap_or(false)
                    || window.is_minimized().unwrap_or(false)
                {
                    show_main_window(&window);
                }
            }
        }
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            let state = handle.state::<Arc<AppState>>().inner().clone();
            if !state.quitting.swap(true, Ordering::SeqCst) {
                api.prevent_exit();
                let app = handle.clone();
                tauri::async_runtime::spawn(async move {
                    state.shutdown().await;
                    app.exit(0);
                });
            }
        }
    });
}

#[cfg(test)]
mod chat_restore_tests {
    use super::*;

    #[test]
    fn missing_folder_requires_restoring_only_an_existing_backup() {
        let data = tempfile::tempdir().unwrap();
        let db = db::Database::open(&data.path().join("db.sqlite")).unwrap();
        let cwd = data.path().join("missing-worktree");
        check_chat_restore(&db, "chat", &cwd).unwrap();

        let mut archive = json!({
            "id": "backup", "sessionId": "chat", "restored": false, "createdAt": 0,
            "bundle": "", "snapshot": "", "index": "", "head": "",
            "worktree": {
                "id": "tree", "projectId": null, "repo": "", "path": cwd,
                "branch": "topic", "owned": true, "state": "archived"
            }
        });
        db.put("archive", "backup", &archive).unwrap();
        assert_eq!(
            check_chat_restore(&db, "chat", &cwd).unwrap_err(),
            "Restore the worktree archive first"
        );
        check_chat_restore(&db, "other-chat", &cwd).unwrap();

        archive["restored"] = json!(true);
        db.put("archive", "backup", &archive).unwrap();
        check_chat_restore(&db, "chat", &cwd).unwrap();
    }
}

#[cfg(test)]
mod freeform_tests {
    use super::*;
    #[test]
    fn background_setting_defaults_on_and_respects_explicit_off() {
        assert!(keep_in_background(&json!({})));
        assert!(keep_in_background(&json!({"keepInBackground":true})));
        assert!(!keep_in_background(&json!({"keepInBackground":false})));
    }
    #[tokio::test]
    async fn folder_chats_reuse_workspace_without_git_and_keep_saved_cwd_after_edits() {
        let data = tempfile::tempdir().unwrap();
        let db = db::Database::open(&data.path().join("db.sqlite")).unwrap();
        let folder = data.path().join("notes");
        std::fs::create_dir(&folder).unwrap();
        let project = db
            .save_project(None, "Notes", "📖", folder.to_str().unwrap())
            .unwrap();
        let workspace = db.get::<Workspace>("workspace", &project.workspace_id).unwrap();
        let (cwd, tree) = task_workspace(
            &db,
            data.path(),
            "folder-chat",
            Some(&workspace),
            false,
            String::new(),
            String::new(),
        )
        .await
        .unwrap();
        assert_eq!(
            cwd,
            workspaces::canonical_folder(folder.to_str().unwrap()).unwrap()
        );
        assert!(tree.is_none());
        assert!(!workspaces::git_directory(&cwd));
        assert!(task_workspace(
            &db,
            data.path(),
            "bad-tree",
            Some(&workspace),
            true,
            "branch".into(),
            "HEAD".into()
        )
        .await
        .unwrap_err()
        .contains("Git checkout root"));
        let session = json!({"id":"folder-chat", "projectId":project.id, "workspaceId":project.workspace_id, "cwd":cwd});
        db.put("session", "folder-chat", &session).unwrap();
        let next = data.path().join("next");
        std::fs::create_dir(&next).unwrap();
        let edited = db
            .save_project(
                Some(&project.id),
                "Notes",
                "📖",
                next.to_str().unwrap(),
            )
            .unwrap();
        assert_eq!(
            db.get::<Value>("session", "folder-chat").unwrap()["cwd"],
            session["cwd"]
        );
        let (new_cwd, _) = task_workspace(
            &db,
            data.path(),
            "new-chat",
            Some(&db.get::<Workspace>("workspace", &edited.workspace_id).unwrap()),
            false,
            String::new(),
            String::new(),
        )
        .await
        .unwrap();
        assert_eq!(
            new_cwd,
            workspaces::canonical_folder(next.to_str().unwrap()).unwrap()
        );
        std::fs::remove_dir(&folder).unwrap();
        assert!(task_workspace(
            &db,
            data.path(),
            "missing",
            Some(&workspace),
            false,
            String::new(),
            String::new()
        )
        .await
        .unwrap_err()
        .contains("unavailable"));
    }
    #[tokio::test]
    async fn standalone_workspace_launches_without_a_project() {
        let data = tempfile::tempdir().unwrap();
        let db = db::Database::open(&data.path().join("db.sqlite")).unwrap();
        let workspace = db.save_workspace(data.path().to_str().unwrap()).unwrap();
        let (cwd, tree) = task_workspace(&db, data.path(), "standalone", Some(&workspace),
            false, String::new(), String::new()).await.unwrap();
        assert_eq!(cwd, workspace.path);
        assert!(tree.is_none());
        assert!(db.list::<Project>("project").unwrap().is_empty());
    }
    #[tokio::test]
    async fn freeform_ignores_worktree_flags_and_retains_its_directory() {
        let data = tempfile::tempdir().unwrap();
        let db = db::Database::open(&data.path().join("test.sqlite")).unwrap();
        // Deliberately pass a worktree flag and invalid branch: no repository or
        // Worktrunk operation may be attempted for a projectless conversation.
        let (cwd, tree) = task_workspace(
            &db,
            data.path(),
            "chat-one",
            None,
            true,
            "invalid branch".into(),
            "missing-ref".into(),
        )
        .await
        .unwrap();
        assert!(tree.is_none());
        assert!(db.list::<WorktreeRecord>("worktree").unwrap().is_empty());
        assert!(!Path::new(&cwd).join(".git").exists());
        std::fs::write(Path::new(&cwd).join("notes.txt"), "keep me").unwrap();
        let (restored, _) = task_workspace(
            &db,
            data.path(),
            "chat-one",
            None,
            false,
            String::new(),
            String::new(),
        )
        .await
        .unwrap();
        assert_eq!(cwd, restored);
        assert_eq!(
            std::fs::read_to_string(Path::new(&restored).join("notes.txt")).unwrap(),
            "keep me"
        );
        let (other, _) = task_workspace(
            &db,
            data.path(),
            "chat-two",
            None,
            false,
            String::new(),
            String::new(),
        )
        .await
        .unwrap();
        assert_ne!(cwd, other);
    }
    #[test]
    fn strips_colon_line_and_range_suffixes_without_touching_plain_paths() {
        assert_eq!(strip_line_suffix("notes.md:10"), Some("notes.md"));
        assert_eq!(strip_line_suffix("src/Chat.tsx:42:5"), Some("src/Chat.tsx"));
        assert_eq!(strip_line_suffix("src/Chat.tsx:10-20"), Some("src/Chat.tsx"));
        assert_eq!(strip_line_suffix("image.png"), None);
        assert_eq!(strip_line_suffix("dir/file-1.png"), None);
    }

    #[test]
    fn openable_files_allow_conversation_folders_and_restrict_temp_paths() {
        let root_dir = std::env::current_dir()
            .unwrap()
            .join(format!(".harbor-openable-test-{}", std::process::id()));
        let workspace_dir = root_dir.join("workspace");
        let session_dir = root_dir.join("session");
        let mockups_dir = session_dir.join("scratch/mockups");
        let nested_dir = workspace_dir.join("src/components");
        let outside_dir = root_dir.join("outside");
        std::fs::create_dir_all(&nested_dir).unwrap();
        std::fs::create_dir_all(&mockups_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();
        let workspace = workspace_dir.canonicalize().unwrap();
        let session_root = session_dir.canonicalize().unwrap();
        let mockups = mockups_dir.canonicalize().unwrap();
        let nested = nested_dir.canonicalize().unwrap();
        let code = workspace.join("notes.md");
        std::fs::write(&code, "# Notes\n").unwrap();

        let temp = tempfile::tempdir().unwrap();
        let temp_png = temp.path().join("shot.png");
        let temp_script = temp.path().join("run.sh");
        let temp_fake_png = temp.path().join("fake.png");
        let temp_sub = temp.path().join("folder");
        std::fs::create_dir_all(&temp_sub).unwrap();
        std::fs::write(&temp_png, b"\x89PNG\r\n\x1a\n").unwrap();
        std::fs::write(&temp_script, b"#!/bin/sh\necho hi\n").unwrap();
        std::fs::write(&temp_fake_png, b"#!/bin/sh\necho nope\n").unwrap();

        let result = std::panic::catch_unwind(|| {
            assert_eq!(
                resolve_openable_file(&workspace, Some(&session_root), "notes.md:10").unwrap(),
                (code.clone(), false)
            );
            assert_eq!(
                resolve_openable_file(&workspace, Some(&session_root), "src/components/").unwrap(),
                (nested.clone(), false)
            );
            assert_eq!(
                resolve_openable_file(&workspace, Some(&session_root), "src/components").unwrap(),
                (nested.clone(), false)
            );
            assert_eq!(
                resolve_openable_file(
                    &workspace,
                    Some(&session_root),
                    &format!("{}/", mockups.display()),
                )
                .unwrap(),
                (mockups.clone(), false)
            );
            assert!(
                resolve_openable_file(&workspace, Some(&session_root), "src/components:10")
                    .is_err()
            );
            assert!(
                resolve_openable_file(
                    &workspace,
                    Some(&session_root),
                    outside_dir.to_str().unwrap(),
                )
                .is_err()
            );
            assert!(
                resolve_openable_file(&workspace, Some(&session_root), temp_sub.to_str().unwrap())
                    .is_err()
            );
            #[cfg(unix)]
            {
                let escaped = session_root.join("escape-dir");
                std::os::unix::fs::symlink(&outside_dir, &escaped).unwrap();
                assert!(
                    resolve_openable_file(
                        &workspace,
                        Some(&session_root),
                        escaped.to_str().unwrap(),
                    )
                    .is_err()
                );
            }
            assert_eq!(
                resolve_openable_file(&workspace, None, temp_png.to_str().unwrap()).unwrap(),
                (temp_png.canonicalize().unwrap(), true)
            );
            assert!(
                resolve_openable_file(&workspace, None, temp_script.to_str().unwrap()).is_err()
            );
            assert!(
                resolve_openable_file(&workspace, None, temp_fake_png.to_str().unwrap()).is_err()
            );
            #[cfg(target_os = "macos")]
            {
                assert!(is_macos_package_dir(Path::new("/Applications/Foo.app")));
                assert!(!is_macos_package_dir(&mockups));
            }
        });
        std::fs::remove_dir_all(&root_dir).ok();
        result.unwrap();
    }
}
