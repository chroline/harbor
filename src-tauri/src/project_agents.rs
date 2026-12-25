//! Harbor-owned project chats and authenticated, asynchronous local agent tools.
use crate::{types::*, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{
        atomic::Ordering,
        Arc, Mutex as StdMutex,
    },
    time::Duration,
};
use tauri::Emitter;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    sync::Mutex,
};
mod idle;
pub use idle::*;

pub fn is_agent(s: &SessionRecord) -> bool {
    s.is_orchestrator || s.parent_session_id.is_some()
}
pub fn is_worker(s: &SessionRecord) -> bool {
    !s.is_orchestrator && s.parent_session_id.is_some()
}

pub fn after_reconnect(state: &Arc<AppState>, session: &SessionRecord, had_acp_session: bool) {
    if !is_agent(session) {
        return;
    }
    let _ = state
        .prompt_queues
        .recover_agent_messages(state, &session.id);
    if !had_acp_session
        && !state
            .prompt_queues
            .snapshot(&session.id, &None)
            .items
            .is_empty()
    {
        state.prompt_queues.resume(state, &session.id, &None);
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub project_id: String,
    pub sender_id: String,
    pub sender_title: String,
    pub recipient_id: String,
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<PromptAttachment>,
    pub status: String,
    #[serde(default)]
    pub created_at: f64,
}
struct Credential {
    session: String,
    ready: Option<tokio::sync::oneshot::Sender<()>>,
}

#[derive(Default)]
pub struct Bridge {
    address: Mutex<Option<String>>,
    tokens: StdMutex<HashMap<String, Credential>>,
}
impl Bridge {
    pub fn revoke(&self, session: &str) {
        self.tokens.lock().unwrap().retain(|_, entry| entry.session != session);
    }
    pub async fn server(
        &self,
        state: &Arc<AppState>,
        session: &SessionRecord,
    ) -> Result<(Value, tokio::sync::oneshot::Receiver<()>), String> {
        let mut address = self.address.lock().await;
        if address.is_none() {
            let listener = TcpListener::bind("127.0.0.1:0")
                .await
                .map_err(|e| e.to_string())?;
            *address = Some(
                listener
                    .local_addr()
                    .map_err(|e| e.to_string())?
                    .to_string(),
            );
            let weak = Arc::downgrade(state);
            tauri::async_runtime::spawn(async move {
                while let Ok((stream, peer)) = listener.accept().await {
                    if !peer.ip().is_loopback() {
                        continue;
                    }
                    let Some(state) = weak.upgrade() else { break };
                    tauri::async_runtime::spawn(async move {
                        let (input, mut output) = stream.into_split();
                        let mut line = String::new();
                        let read = tokio::time::timeout(
                            Duration::from_secs(10),
                            BufReader::new(input)
                                .take(16 * 1024 * 1024)
                                .read_line(&mut line),
                        )
                        .await;
                        let response = if matches!(read,Ok(Ok(n)) if n>0) {
                            match serde_json::from_str::<Value>(&line) {
                                Ok(request) => match route(&state, &request).await {
                                    Ok(result) => json!({"result":result}),
                                    Err(error) => json!({"error":error}),
                                },
                                Err(_) => json!({"error":"Invalid agent request"}),
                            }
                        } else {
                            json!({"error":"Agent request timed out or exceeded its size limit"})
                        };
                        let _ = output.write_all(format!("{response}\n").as_bytes()).await;
                    });
                }
            });
        }
        let policy = crate::adapters::resolve(&session.provider_id)?.project_orchestration();
        let questions = match policy.questions {
            crate::adapters::contract::ProjectQuestions::Mcp => "mcp",
            crate::adapters::contract::ProjectQuestions::Harbor => "harbor",
        };
        let token = format!("{}{}", id(), id());
        let (ready, receiver) = tokio::sync::oneshot::channel();
        self.tokens
            .lock()
            .unwrap()
            .insert(token.clone(), Credential { session: session.id.clone(), ready: Some(ready) });
        Ok((
            json!({"name":"harbor_project","command":std::env::current_exe().map_err(|e|e.to_string())?,"args":["--harbor-project-tools"],"env":[{"name":"HARBOR_AGENT_ENDPOINT","value":address.as_ref().unwrap()},{"name":"HARBOR_AGENT_TOKEN","value":token},{"name":"HARBOR_AGENT_QUESTIONS","value":questions},{"name":"HARBOR_AGENT_ROLE","value":if session.is_orchestrator {"orchestrator"} else {"worker"}}]}),
            receiver,
        ))
    }
}
const MAX_AGENT_DEPTH: usize = 32;

/// Resolve the validated lineage `[session.id, parent.id, ..., root.id]` to the root orchestrator.
fn resolve_lineage<F>(
    session: &SessionRecord,
    mut lookup: F,
) -> Result<(SessionRecord, Vec<String>), String>
where
    F: FnMut(&str) -> Result<SessionRecord, String>,
{
    let mut current = session.clone();
    let mut chain = vec![current.id.clone()];
    while let Some(parent_id) = current.parent_session_id.clone() {
        if chain.contains(&parent_id) {
            return Err("Invalid project parent".into());
        }
        if chain.len() > MAX_AGENT_DEPTH {
            return Err("Project agent nesting limit reached".into());
        }
        let parent = lookup(&parent_id)?;
        if parent.project_id != session.project_id {
            return Err("Invalid project parent".into());
        }
        chain.push(parent_id);
        current = parent;
    }
    if !current.is_orchestrator {
        return Err("Invalid project parent".into());
    }
    Ok((current, chain))
}

pub(crate) fn conversation_root(
    db: &crate::db::Database,
    session: &SessionRecord,
) -> Result<SessionRecord, String> {
    let (root, _) = resolve_lineage(session, |id| db.get::<SessionRecord>("session", id))?;
    Ok(root)
}

pub(crate) fn active_family(
    sessions: Vec<SessionRecord>,
    project_id: Option<&str>,
    root_id: &str,
) -> Vec<SessionRecord> {
    let by_id: HashMap<String, SessionRecord> = sessions
        .into_iter()
        .filter(|s| s.project_id.as_deref() == project_id)
        .map(|s| (s.id.clone(), s))
        .collect();
    let mut items: Vec<_> = by_id
        .values()
        .filter(|s| {
            !s.archived
                && resolve_lineage(s, |id| {
                    by_id
                        .get(id)
                        .cloned()
                        .ok_or_else(|| "Missing project parent".to_owned())
                })
                .is_ok_and(|(root, _)| root.id == root_id)
        })
        .cloned()
        .collect();
    items.sort_by(|a, b| {
        a.created_at
            .total_cmp(&b.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    items
}

fn is_ancestor_in_lineage(ancestor_id: &str, lineage: &[String]) -> bool {
    lineage[1..].iter().any(|id| id == ancestor_id)
}

fn authorize(
    db: &crate::db::Database,
    caller_id: &str,
) -> Result<(SessionRecord, Vec<String>), String> {
    let caller = db.get::<SessionRecord>("session", caller_id)?;
    if !is_agent(&caller) || caller.archived {
        return Err("This project agent is not active".into());
    }
    let project = db.get::<Project>(
        "project",
        caller.project_id.as_deref().ok_or("Agent has no project")?,
    )?;
    let (root, lineage) = resolve_lineage(&caller, |id| db.get::<SessionRecord>("session", id))?;
    if root.archived || project.active_orchestrator_session_id.as_deref() != Some(root.id.as_str()) {
        return Err("This agent belongs to a previous project conversation".into());
    }
    Ok((caller, lineage))
}
fn target(
    db: &crate::db::Database,
    caller: &SessionRecord,
    caller_lineage: &[String],
    recipient: &str,
) -> Result<(SessionRecord, Vec<String>), String> {
    let s = db.get::<SessionRecord>("session", recipient)?;
    if s.archived || !is_agent(&s) || s.project_id != caller.project_id {
        return Err("The recipient is not an active agent in this project".into());
    }
    let (_, target_lineage) = resolve_lineage(&s, |id| db.get::<SessionRecord>("session", id))?;
    if caller_lineage.last() != target_lineage.last() {
        return Err("The recipient belongs to a previous project conversation".into());
    }
    if s.id == caller.id {
        return Err("An agent cannot send messages to itself".into());
    }
    Ok((s, target_lineage))
}
// Called after target() verifies active project and conversation ownership.
// Vertical messages between an ancestor and descendant interrupt a turn; peers queue.
fn should_steer(
    sender_id: &str,
    sender_lineage: &[String],
    recipient_id: &str,
    recipient_lineage: &[String],
) -> bool {
    is_ancestor_in_lineage(sender_id, recipient_lineage)
        || is_ancestor_in_lineage(recipient_id, sender_lineage)
}

fn task_update(args: &Value) -> Result<Value, String> {
    if args.get("plan").is_some() {
        return Err("Task plans are not supported; provide status only".into());
    }
    let status = args["status"]
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty() && text.chars().count() <= 240)
        .map(str::to_owned)
        .ok_or_else(|| "Provide status (1–240 characters)".to_owned())?;
    Ok(json!({"status":status}))
}

async fn route(state: &Arc<AppState>, request: &Value) -> Result<Value, String> {
    let token = request["token"]
        .as_str()
        .ok_or("Agent authentication required")?;
    let caller_id = {
        let mut tokens = state.agent_bridge.tokens.lock().unwrap();
        let entry = tokens.get_mut(token).ok_or("Invalid agent credentials")?;
        // Tool discovery happens during connection, before the new lead is active.
        // This acknowledges only the transport. No project access is granted.
        if request["method"] == "tools_ready" {
            if let Some(ready) = entry.ready.take() {
                let _ = ready.send(());
            }
            return Ok(json!({}));
        }
        entry.session.clone()
    };
    let (caller, _) = authorize(&state.db, &caller_id)?;
    if request["method"] == "ask_user" {
        let form = crate::project_tools::form(&request["arguments"])?;
        let wire = caller.acp_session_id.ok_or("No active project conversation")?;
        return state.connection(&caller.id).await?.project_question(&wire, form).await;
    }
    let _project_guard = state
        .operations
        .project(caller.project_id.as_deref().ok_or("Agent has no project")?)
        .await;
    let (caller, caller_lineage) = authorize(&state.db, &caller_id)?;
    let args = &request["arguments"];
    let method = request["method"].as_str().ok_or("Missing agent method")?;
    let request_id = request["requestId"]
        .as_str()
        .filter(|s| uuid::Uuid::parse_str(s).is_ok())
        .ok_or("Invalid request identity")?;
    let _operation = state.operations.lock_agent_request(request_id).await;
    let receipt_key = format!("{}:{request_id}", caller.id);
    if let Ok(saved) = state.db.get::<Value>("agent-request", &receipt_key) {
        return Ok(saved);
    }
    let result=match method {
        "update_task" => {
            if caller.parent_session_id.is_none() || caller.is_orchestrator {
                return Err("Only a project worker can update its own task".into());
            }
            let event = state.db.event(&caller.id, "project_task", task_update(args)?)?;
            let _ = state.app.emit("session-event", &event);
            json!({"updated":true})
        },
        "list_agents"=>{
            let caller_root = caller_lineage.last().ok_or("Invalid project parent")?;
            let items = active_family(
                state.db.list::<SessionRecord>("session")?,
                caller.project_id.as_deref(),
                caller_root,
            );
            json!(items.into_iter().map(|s|json!({"sessionId":s.id,"parentSessionId":s.parent_session_id,"title":s.title,"status":s.status,"providerId":s.provider_id,"model":crate::model_config::selections(&ProviderConfiguration{agent_info:None,config_options:s.config_options,models:s.models,modes:Some(s.modes)})})).collect::<Vec<_>>())
        },
        "create_agent"=>{
            if caller_lineage.len() - 1 >= MAX_AGENT_DEPTH {
                return Err("Project agent nesting limit reached".into());
            }
            let title=required(args,"title",256)?;
            let assignment=required(args,"assignment",262144)?;
            let attachments = crate::project_attachments::resolve(&state.db, &state.data, &caller.id, args)?;
            let mut child=caller.clone();child.id=id();child.title=title;child.parent_session_id=Some(caller.id.clone());child.is_orchestrator=false;
            child.acp_session_id=None;child.native_session_id=None;child.worktree_id=None;
            child.status="connecting".into();child.error=None;child.draft=String::new();child.scroll_top=0.;child.review_open=false;child.created_at=now();child.updated_at=now();child.last_activity_at=now();
            if let Some(workspace)=child.workspace_id.as_deref().and_then(|i|state.db.get::<Workspace>("workspace",i).ok()) {child.cwd=workspace.path;}
            let selected=args.get("model").cloned().unwrap_or_else(||crate::model_config::selections(&ProviderConfiguration{agent_info:None,config_options:caller.config_options.clone(),models:caller.models.clone(),modes:Some(caller.modes.clone())}));
            child.config_options=json!([]);child.models=Value::Null;child.modes=Value::Null;child.capabilities=AgentCapabilities::default();
            let message=Message{id:id(),project_id:caller.project_id.clone().unwrap(),sender_id:caller.id.clone(),sender_title:caller.title.clone(),recipient_id:child.id.clone(),text:assignment,attachments,status:"queued".into(),created_at:now()};
            let result=json!({"sessionId":child.id,"messageId":message.id,"status":"queued"});
            let preference_key=format!("{}:{}",child.id,child.provider_id);
            // Persist creation and its assignment together before acknowledging the tool.
            {let mut c=state.db.0.lock().map_err(|e|e.to_string())?;let tx=c.transaction().map_err(|e|e.to_string())?;
             for (kind,key,value) in [("session",child.id.as_str(),serde_json::to_value(&child).unwrap()),("project-message",message.id.as_str(),serde_json::to_value(&message).unwrap()),("agent-request",receipt_key.as_str(),result.clone()),("preference",preference_key.as_str(),selected.clone())] {tx.execute("INSERT INTO records VALUES(?1,?2,?3)",rusqlite::params![kind,key,value.to_string()]).map_err(|e|e.to_string())?;}
             tx.commit().map_err(|e|e.to_string())?;}
            let _=state.app.emit("session-changed",&child);
            dispatch(state.clone(),message,Some(selected),false);
            return Ok(result);
        },
        "send_message"=>{
            let recipient=required(args,"sessionId",128)?;
            let (target_record, target_lineage) = target(&state.db, &caller, &caller_lineage, &recipient)?;
            let steer = should_steer(&caller.id, &caller_lineage, &target_record.id, &target_lineage);
            let text=required(args,"message",262144)?;
            let attachments=crate::project_attachments::resolve(&state.db, &state.data, &caller.id, args)?;
            let message=Message{id:id(),project_id:caller.project_id.clone().unwrap(),sender_id:caller.id.clone(),sender_title:caller.title.clone(),recipient_id:recipient,text,attachments,status:"queued".into(),created_at:now()};
            let result=json!({"messageId":message.id,"sessionId":message.recipient_id,"status":if steer {"steering"} else {"queued"}});
            {let mut c=state.db.0.lock().map_err(|e|e.to_string())?;let tx=c.transaction().map_err(|e|e.to_string())?;
             tx.execute("INSERT INTO records VALUES('project-message',?1,?2)",rusqlite::params![message.id,serde_json::to_string(&message).unwrap()]).map_err(|e|e.to_string())?;
             tx.execute("INSERT INTO records VALUES('agent-request',?1,?2)",rusqlite::params![receipt_key,result.to_string()]).map_err(|e|e.to_string())?;tx.commit().map_err(|e|e.to_string())?;}
            dispatch(state.clone(),message,None,steer);return Ok(result);
        },
        "stop_agent"=>{
            let recipient=required(args,"sessionId",128)?;
            let (_, target_lineage) = target(&state.db, &caller, &caller_lineage, &recipient)?;
            if !is_ancestor_in_lineage(&caller.id, &target_lineage) {
                return Err("An agent may only stop child agents it created".into());
            }
            let guard=state.operations.session(&recipient).await;
            state.connection(&recipient).await?;
            state.prompt_queues.pause_session(state,&recipient);
            crate::cancel_turn_impl(state, recipient.clone(), None).await?;drop(guard);
            json!({"sessionId":recipient,"status":"cancellation_requested"})
        },_=>return Err("Unknown Harbor agent tool".into()),
    };
    state.db.put("agent-request", &receipt_key, &result)?;
    Ok(result)
}
fn required(args: &Value, key: &str, max: usize) -> Result<String, String> {
    args[key]
        .as_str()
        .filter(|v| !v.trim().is_empty() && v.len() <= max)
        .map(str::to_owned)
        .ok_or_else(|| format!("Provide {key} (1–{max} bytes)"))
}
const STARTUP_RETRY_DELAY: Duration = Duration::from_secs(2);

fn dispatch(state: Arc<AppState>, message: Message, selected: Option<Value>, steer: bool) {
    tauri::async_runtime::spawn(async move {
        let result: Result<(), String> = async {
            let mut attempt = 0;
            loop {
                attempt += 1;
                let guard = state.operations.session(&message.recipient_id).await;
                let saved = state
                    .db
                    .get::<SessionRecord>("session", &message.recipient_id)?;
                if saved.archived {
                    return Err("Recipient was archived".into());
                }
                if state.connection(&saved.id).await.is_err() {
                    let load = saved.acp_session_id.is_some();
                    let connected = match crate::connect_once(&state, &saved, load).await {
                        Ok(connected) => connected,
                        Err(error)
                            if attempt == 1
                                && error.is_retryable()
                                && !state.quitting.load(Ordering::SeqCst) =>
                        {
                            drop(guard);
                            tokio::time::sleep(STARTUP_RETRY_DELAY).await;
                            continue;
                        }
                        Err(error) => return Err(error.message()),
                    };
                    if let Some(selected) = selected.as_ref() {
                        let rpc = state.connection(&saved.id).await?;
                        let mut config = ProviderConfiguration {
                            agent_info: None,
                            config_options: connected.config_options,
                            models: connected.models,
                            modes: Some(connected.modes),
                        };
                        crate::model_config::apply(
                            &rpc,
                            connected
                                .acp_session_id
                                .as_deref()
                                .ok_or("Missing session identity")?,
                            &mut config,
                            selected,
                            true,
                        )
                        .await?;
                        state.update(&saved.id, |s| {
                            s.config_options = config.config_options;
                            s.models = config.models;
                            s.modes = config.modes.unwrap_or(Value::Null);
                        })?;
                    }
                }
                state.prompt_queues.submit_agent(&state, &message, steer).await?;
                return Ok(());
            }
        }
        .await;
        if let Err(error) = result {
            let _ = delivery_status(&state.db, &message.id, "interrupted");
            let _ = state
                .prompt_queues
                .recover_agent_messages(&state, &message.recipient_id);
            let _ = state.update(&message.recipient_id, |s| {
                s.status = "error".into();
                s.error = Some(error);
            });
        }
    });
}

pub fn delivery_status(db: &crate::db::Database, id: &str, status: &str) -> Result<(), String> {
    db.0.lock().map_err(|e|e.to_string())?.execute("UPDATE records SET data=json_set(data,'$.status',?2) WHERE kind='project-message' AND id=?1", rusqlite::params![id,status]).map_err(|e|e.to_string())?;
    Ok(())
}

/// The visible input and its deduplication marker commit together, before transport submission.
pub fn record_input(state: &AppState, message: &Message, payload: Value) -> Result<(), String> {
    if let Some(event) = record_input_db(&state.db, message, payload)? {
        let _ = state.app.emit("session-event", event);
    }
    Ok(())
}
fn record_input_db(
    db: &crate::db::Database,
    message: &Message,
    payload: Value,
) -> Result<Option<SessionEvent>, String> {
    let mut connection = db.0.lock().map_err(|e| e.to_string())?;
    let tx = connection.transaction().map_err(|e| e.to_string())?;
    let mut saved = message.clone();
    saved.status = "dispatching".into();
    let updated = tx
        .execute(
            "UPDATE records SET data=?2 WHERE kind='project-message' AND id=?1",
            rusqlite::params![
                saved.id,
                serde_json::to_string(&saved).map_err(|e| e.to_string())?
            ],
        )
        .map_err(|e| e.to_string())?;
    if updated != 1 {
        return Err("This agent delivery was removed".into());
    }
    let inserted = tx
        .execute(
            "INSERT OR IGNORE INTO records VALUES('agent-message-shown',?1,'true')",
            [&saved.id],
        )
        .map_err(|e| e.to_string())?;
    let event = if inserted == 1 {
        let timestamp = now();
        tx.execute("INSERT INTO events(session_id,kind,payload,timestamp) VALUES(?1,'agent_message',?2,?3)", rusqlite::params![saved.recipient_id,payload.to_string(),timestamp]).map_err(|e|e.to_string())?;
        Some(SessionEvent {
            sequence: tx.last_insert_rowid() as f64,
            session_id: saved.recipient_id,
            kind: "agent_message".into(),
            payload,
            timestamp,
        })
    } else {
        None
    };
    tx.commit().map_err(|e| e.to_string())?;
    Ok(event)
}

/// Project chats already store authored inputs. Only native subagents of a
/// project worker can contribute a separate stream of provider messages.
pub fn accepts_update(db: &crate::db::Database, session: &SessionRecord, payload: &Value) -> bool {
    let update = payload["update"]["sessionUpdate"].as_str().unwrap_or("");
    let worker = is_worker(session);
    if let (Some(wire), Some(root)) = (payload["sessionId"].as_str(), session.acp_session_id.as_deref()) {
        if wire != root {
            if !worker {
                return false;
            }
            let known = |id| db.get::<SubagentRecord>("subagent", &crate::worker_key(&session.id, id)).is_ok();
            return known(wire) || wire.rsplit_once(":generation:").is_some_and(|(id, generation)| {
                generation.parse::<u64>().is_ok() && known(id)
            });
        }
    }
    update != "user_message_chunk" && (worker || !update.starts_with("subagent_"))
}

pub fn history_order(db: &crate::db::Database, session: &str, payload: &mut Value) {
    let u = &payload["update"];
    let (field, key) = if let Some(id) = u["messageId"].as_str() {
        ("messageId", id)
    } else if let Some(id) = u["toolCallId"].as_str() {
        ("toolCallId", id)
    } else {
        return;
    };
    let wire = payload["sessionId"].as_str().unwrap_or("");
    let found=db.0.lock().ok().and_then(|c|c.query_row(&format!("SELECT sequence,timestamp FROM events WHERE session_id=?1 AND kind='session/update' AND json_extract(payload,'$.sessionId')=?2 AND json_extract(payload,'$.update.{field}')=?3 ORDER BY sequence LIMIT 1"),rusqlite::params![session,wire,key],|r|Ok((r.get::<_,f64>(0)?,r.get::<_,f64>(1)?))).ok());
    if let Some((sequence, time)) = found {
        if !payload["update"]["_meta"].is_object() {
            payload["update"]["_meta"] = json!({});
        }
        if !payload["update"]["_meta"]["harbor"].is_object() {
            payload["update"]["_meta"]["harbor"] = json!({});
        }
        payload["update"]["_meta"]["harbor"]["originalSequence"] = json!(sequence);
        payload["update"]["_meta"]["harbor"]["originalTimestamp"] = json!(time);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn session(project: &Project, id: &str, parent: Option<&str>) -> SessionRecord {
        serde_json::from_value(json!({"id":id,"title":"Agent","projectId":project.id,"parentSessionId":parent,"isOrchestrator":parent.is_none(),"providerId":"codex","cwd":"/tmp","status":"idle","mode":"gui","createdAt":0,"updatedAt":0,"configOptions":[],"modes":null,"models":null,"capabilities":AgentCapabilities::default(),"error":null,"draft":"","scrollTop":0,"reviewOpen":false,"archived":false})).unwrap()
    }
    #[test]
    fn task_updates_are_bounded_status_only_and_reject_plans() {
        assert_eq!(task_update(&json!({"status":" Testing ", "sessionId":"other"})).unwrap(),
            json!({"status":"Testing"}));
        for invalid in [
            json!({"status":" "}),
            json!({"status":"a".repeat(241)}),
            json!({"status":"Done","plan":[]}),
            json!({"status":"Working","plan":[{"title":"Test","status":"in_progress"}]}),
        ] {
            assert!(task_update(&invalid).is_err());
        }
    }

    #[test]
    fn only_the_owning_project_agent_receives_native_subagent_updates() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Database::open(&dir.path().join("test.sqlite")).unwrap();
        let project = db.save_project(None, "A", "📁", dir.path().to_str().unwrap()).unwrap();
        let mut lead = session(&project, "lead", None);
        let mut agent = session(&project, "agent", Some("lead"));
        let mut peer = session(&project, "peer", Some("lead"));
        for chat in [&mut lead, &mut agent, &mut peer] {
            chat.acp_session_id = Some("root".into());
        }
        let update = |wire: &str, kind: &str| json!({"sessionId":wire,"update":{"sessionUpdate":kind}});
        for kind in ["subagent_spawned", "subagent_update", "subagent_state_update"] {
            assert!(accepts_update(&db, &agent, &update("root", kind)));
            assert!(!accepts_update(&db, &lead, &update("root", kind)));
        }
        assert!(!accepts_update(&db, &agent, &update("root", "user_message_chunk")));
        assert!(accepts_update(&db, &agent, &update("root", "agent_message_chunk")));
        let native = SubagentRecord {
            session_id: "native".into(), parent_id: "root".into(), title: "Check types".into(),
            description: None, state: json!({"type":"working"}), capabilities: json!({}),
        };
        db.put("subagent", "agent:native", &native).unwrap();
        for wire in ["native", "native:generation:2"] {
            for kind in ["user_message_chunk", "agent_message_chunk", "subagent_update"] {
                assert!(accepts_update(&db, &agent, &update(wire, kind)));
                assert!(!accepts_update(&db, &peer, &update(wire, kind)));
                assert!(!accepts_update(&db, &lead, &update(wire, kind)));
            }
        }
        assert!(!accepts_update(&db, &agent, &update("unknown", "agent_message_chunk")));
    }

    #[test]
    fn regular_session_ownership_scopes_messages_to_current_project_and_original_parent() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Database::open(&dir.path().join("test.sqlite")).unwrap();
        let mut a = db
            .save_project(None, "A", "📁", dir.path().to_str().unwrap())
            .unwrap();
        a.active_orchestrator_session_id = Some("root".into());
        db.put("project", &a.id, &a).unwrap();
        let b = db
            .save_project(None, "B", "📁", dir.path().to_str().unwrap())
            .unwrap();
        for s in [
            session(&a, "root", None),
            session(&a, "child", Some("root")),
            session(&a, "grandchild", Some("child")),
            session(&a, "great-grandchild", Some("grandchild")),
            session(&a, "peer", Some("root")),
            session(&a, "previous", None),
            session(&a, "old", Some("previous")),
            session(&a, "old-grandchild", Some("old")),
            session(&b, "foreign-root", None),
            session(&b, "foreign", Some("foreign-root")),
        ] {
            db.put("session", &s.id, &s).unwrap();
        }
        let (child, child_lineage) = authorize(&db, "child").unwrap();
        let (grandchild, grandchild_lineage) = authorize(&db, "grandchild").unwrap();
        let (great_grandchild, great_lineage) = authorize(&db, "great-grandchild").unwrap();
        assert!(!child.is_orchestrator);
        assert!(!grandchild.is_orchestrator);
        assert!(!great_grandchild.is_orchestrator);
        assert!(child.acp_session_id.is_none());
        let (lead, lead_lineage) = target(&db, &grandchild, &grandchild_lineage, "root").unwrap();
        let (peer, peer_lineage) = target(&db, &grandchild, &grandchild_lineage, "peer").unwrap();
        let _ = target(&db, &peer, &peer_lineage, "great-grandchild").unwrap();
        assert!(should_steer(&child.id, &child_lineage, &lead.id, &lead_lineage));
        assert!(should_steer(&lead.id, &lead_lineage, &child.id, &child_lineage));
        assert!(should_steer(&child.id, &child_lineage, &grandchild.id, &grandchild_lineage));
        assert!(should_steer(&grandchild.id, &grandchild_lineage, &child.id, &child_lineage));
        assert!(should_steer(&lead.id, &lead_lineage, &great_grandchild.id, &great_lineage));
        assert!(!should_steer(&child.id, &child_lineage, &peer.id, &peer_lineage));
        assert!(!should_steer(&grandchild.id, &grandchild_lineage, &peer.id, &peer_lineage));
        assert!(is_ancestor_in_lineage("root", &great_lineage));
        assert!(is_ancestor_in_lineage("child", &great_lineage));
        assert!(!is_ancestor_in_lineage("child", &lead_lineage));
        assert!(!is_ancestor_in_lineage("child", &peer_lineage));
        assert!(target(&db, &child, &child_lineage, "foreign").is_err());
        assert!(target(&db, &child, &child_lineage, "child").is_err());
        assert!(target(&db, &child, &child_lineage, "old").is_err());
        assert!(target(&db, &grandchild, &grandchild_lineage, "old-grandchild").is_err());
        assert!(authorize(&db, "old").is_err());
        assert!(authorize(&db, "old-grandchild").is_err());
        let mut archived = child.clone();
        archived.archived = true;
        db.put("session", "child", &archived).unwrap();
        assert!(authorize(&db, "child").is_err());
        assert_eq!(conversation_root(&db, &grandchild).unwrap().id, "root");
        let mut ordinary = child;
        ordinary.parent_session_id = None;
        ordinary.is_orchestrator = false;
        db.put("session", "ordinary", &ordinary).unwrap();
        assert!(!is_agent(&ordinary));
    }
    #[test]
    fn authored_input_and_deduplication_marker_are_atomic_and_repeatable() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Database::open(&dir.path().join("test.sqlite")).unwrap();
        let message = Message {
            id: "delivery".into(),
            project_id: "project".into(),
            sender_id: "root".into(),
            sender_title: "Root".into(),
            recipient_id: "child".into(),
            text: "Hello".into(),
            attachments: vec![],
            status: "queued".into(),
            created_at: 0.,
        };
        db.put("project-message", &message.id, &message).unwrap();
        db.0.lock().unwrap().execute_batch("CREATE TRIGGER fail_input BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'disk unavailable'); END;").unwrap();
        assert!(record_input_db(&db, &message, json!({"text":"Hello"})).is_err());
        assert!(db.get::<Value>("agent-message-shown", "delivery").is_err());
        assert_eq!(
            db.get::<Message>("project-message", "delivery")
                .unwrap()
                .status,
            "queued"
        );
        db.0.lock()
            .unwrap()
            .execute_batch("DROP TRIGGER fail_input;")
            .unwrap();
        assert!(record_input_db(&db, &message, json!({"text":"Hello"}))
            .unwrap()
            .is_some());
        assert!(record_input_db(&db, &message, json!({"text":"Hello"}))
            .unwrap()
            .is_none());
        assert_eq!(db.events("child", 0., 10).unwrap().len(), 1);
        db.delete("project-message", "delivery").unwrap();
        delivery_status(&db, "delivery", "delivered").unwrap();
        assert!(db.get::<Message>("project-message", "delivery").is_err());
        assert!(record_input_db(&db, &message, json!({"text":"Hello"})).is_err());
        assert_eq!(db.events("child", 0., 10).unwrap().len(), 1);
    }
    #[test]
    fn original_history_order_is_derived_from_saved_receipt_not_replay_time() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Database::open(&dir.path().join("test.sqlite")).unwrap();
        let mut payload = json!({"sessionId":"wire","update":{"sessionUpdate":"agent_message_chunk","messageId":"answer","content":{"type":"text","text":"Hello"}}});
        let original = db.event("chat", "session/update", payload.clone()).unwrap();
        history_order(&db, "chat", &mut payload);
        assert_eq!(
            payload["update"]["_meta"]["harbor"]["originalSequence"],
            original.sequence
        );
        assert_eq!(
            payload["update"]["_meta"]["harbor"]["originalTimestamp"],
            original.timestamp
        );
        payload["sessionId"] = json!("different-wire");
        payload["update"]["_meta"] = json!({});
        history_order(&db, "chat", &mut payload);
        assert!(payload["update"]["_meta"]["harbor"].is_null());
    }
}

// Exercise authenticated requests that a well-behaved model should never make,
// and replay the exact request identity for idempotency checks.
#[cfg(debug_assertions)]
pub(crate) async fn acceptance_request(
    state: &Arc<AppState>,
    session: &str,
    method: &str,
    arguments: Value,
    request_id: &str,
) -> Result<Value, String> {
    let token = state.agent_bridge.tokens.lock().unwrap().iter()
        .find_map(|(token, entry)| (entry.session == session).then(|| token.clone()))
        .ok_or("No project credential")?;
    route(state, &json!({"token":token,"method":method,"arguments":arguments,"requestId":request_id})).await
}
