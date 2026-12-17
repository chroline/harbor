//! Opt-in packaged-app acceptance. Never available in release builds or a normal database.
use crate::{types::*, AppState};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tauri::Manager;
mod lifecycle;

pub fn start(state: Arc<AppState>) -> Result<(), String> {
    let Ok(phase) = std::env::var("HARBOR_AGENT_ACCEPTANCE") else {
        return Ok(());
    };
    let isolated = std::env::var_os("HARBOR_TEST_DATA_DIR").map(std::path::PathBuf::from);
    if isolated.as_ref() != Some(&state.data)
        || !state
            .data
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with("harbor-owned-acceptance-"))
    {
        return Err(
            "Agent acceptance requires a dedicated harbor-owned-acceptance-* data directory".into(),
        );
    }
    tauri::async_runtime::spawn(async move {
        let result = tokio::time::timeout(Duration::from_secs(540), run(&state, &phase))
            .await
            .map_err(|_| "Packaged agent acceptance timed out".to_owned())
            .and_then(|r| r);
        let report = match &result {
            Ok(value) => json!({"passed":true,"phase":phase,"evidence":value}),
            Err(error) => json!({"passed":false,"phase":phase,"error":error}),
        };
        let _ = std::fs::write(
            state.data.join(format!("acceptance-{phase}.json")),
            serde_json::to_vec_pretty(&report).unwrap(),
        );
        eprintln!("Harbor agent acceptance: {report}");
        for session in state
            .db
            .list::<SessionRecord>("session")
            .unwrap_or_default()
        {
            state.stop(&session.id).await;
        }
        state.app.exit(if result.is_ok() { 0 } else { 1 });
    });
    Ok(())
}
async fn prompt(
    state: &Arc<AppState>,
    session: &str,
    text: &str,
    files: Vec<PromptAttachment>,
) -> Result<(), String> {
    let guard = state.operations.session(session).await;
    crate::send_prompt_locked_with_origin(
        state,
        session.into(),
        text.into(),
        Some(files),
        None,
        guard,
        false,
        None,
    )
    .await
}
async fn service_requests(state: &Arc<AppState>) -> Result<(), String> {
    service_requests_except(state, None).await
}
// OpenCode can ask to read the disposable note outside its working directory.
// Restrict this exception to that exact fixture and a single approval.
fn fixture_note(data: &std::path::Path, tool: &Value) -> bool {
    let Some(path) = tool["rawInput"]["filepath"]
        .as_str()
        .map(std::path::Path::new)
    else {
        return false;
    };
    let Some(folder) = path.parent() else {
        return false;
    };
    let root = data.join("attachments");
    tool["kind"] == "other"
        && tool["title"] == tool["rawInput"]["parentDir"]
        && tool["title"].as_str() == folder.to_str()
        && folder.parent() == Some(root.as_path())
        && folder
            .file_name()
            .and_then(|v| v.to_str())
            .is_some_and(|v| uuid::Uuid::parse_str(v).is_ok())
        && path.file_name() == Some(std::ffi::OsStr::new("0-acceptance.txt"))
        && !root.is_symlink()
        && !folder.is_symlink()
        && !path.is_symlink()
        && std::fs::read(path).is_ok_and(|bytes| bytes == b"Harbor attachment 42")
}

async fn service_requests_except(state: &Arc<AppState>, skip: Option<&str>) -> Result<(), String> {
    let connections = state
        .connections
        .lock()
        .await
        .values()
        .cloned()
        .collect::<Vec<_>>();
    for rpc in connections {
        let requests = rpc
            .inbound
            .lock()
            .await
            .values()
            .cloned()
            .collect::<Vec<_>>();
        for request in requests {
            if request["method"] == "elicitation/create"
                && skip.is_some_and(|id| request["params"]["sessionId"] == id)
            {
                continue;
            }
            let answer = match request["method"].as_str().unwrap_or("") {
                "session/request_permission" => {
                    let tool = request["params"]["toolCall"]["title"]
                        .as_str()
                        .unwrap_or_default();
                    let allowed = [
                        "mcp__harbor_project__",
                        "Run mcp_harbor_project_",
                        "mcp.harbor_project.",
                        "harbor_project_",
                    ]
                    .iter()
                    .filter_map(|prefix| tool.strip_prefix(prefix))
                    .any(|name| {
                        matches!(
                            name,
                            "create_agent"
                                | "send_message"
                                | "list_agents"
                                | "ask_user"
                                | "stop_agent"
                                | "update_task"
                        )
                    });
                    if !allowed && !fixture_note(&state.data, &request["params"]["toolCall"]) {
                        return Err(format!("Unexpected acceptance permission: {tool}"));
                    }
                    let choice = request["params"]["options"]
                        .as_array()
                        .and_then(|a| a.iter().find(|v| v["kind"] == "allow_once"))
                        .ok_or("No one-shot approval")?;
                    json!({"outcome":{"outcome":"selected","optionId":choice["optionId"]}})
                }
                "elicitation/create" => {
                    let fields = request["params"]["requestedSchema"]["properties"]
                        .as_object()
                        .ok_or("No question fields")?;
                    let content = fields
                        .iter()
                        .map(|(k, field)| {
                            let answer = field["enum"]
                                .as_array()
                                .and_then(|options| options.get(1))
                                .cloned()
                                .unwrap_or_else(|| json!("HARBOR-ANSWER-42"));
                            (k.clone(), answer)
                        })
                        .collect::<serde_json::Map<_, _>>();
                    json!({"action":"accept","content":content})
                }
                other => return Err(format!("Unexpected acceptance request: {other}")),
            };
            rpc.answer(request["id"].clone(), answer).await?;
        }
    }
    Ok(())
}
async fn until(
    state: &Arc<AppState>,
    check: impl Fn() -> Result<bool, String>,
) -> Result<(), String> {
    for _ in 0..1800 {
        service_requests(state).await?;
        if check()? {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err("Expected agent state was not reached".into())
}
fn acceptance_provider(state: &AppState) -> Result<ProviderDefinition, String> {
    let id = std::env::var("HARBOR_SMOKE_PROVIDER").unwrap_or_else(|_| "codex".into());
    let mut provider = state.provider(&id)?;
    provider.command = std::env::var("HARBOR_SMOKE_COMMAND")
        .map_err(|_| "Set HARBOR_SMOKE_COMMAND to an authenticated ACP executable")?;
    state.db.put("provider", &id, &provider)?;
    Ok(provider)
}

async fn run(state: &Arc<AppState>, phase: &str) -> Result<Value, String> {
    if phase == "lifecycle" {
        return lifecycle::start(state).await;
    }
    if phase == "recover" {
        return lifecycle::recover(state).await;
    }
    if phase == "image" {
        return image_forwarding(state).await;
    }
    if phase == "restart" || phase == "queue" {
        let receipt: Value = serde_json::from_slice(
            &std::fs::read(state.data.join("acceptance-create.json")).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        if receipt["passed"] != true
            || receipt["evidence"]["provider"]
                != std::env::var("HARBOR_SMOKE_PROVIDER").unwrap_or_else(|_| "codex".into())
        {
            return Err("Missing successful create evidence for this provider".into());
        }
        let root = receipt["evidence"]["root"]
            .as_str()
            .ok_or("Missing accepted root")?;
        let child = receipt["evidence"]["child"]
            .as_str()
            .ok_or("Missing accepted child")?;
        let messages = state
            .db
            .list::<crate::project_agents::Message>("project-message")?;
        for (id, native) in [(root, "nativeRoot"), (child, "nativeChild")] {
            let saved = state.db.get::<SessionRecord>("session", id)?;
            if saved.provider_id != receipt["evidence"]["provider"]
                || saved.acp_session_id.as_deref() != receipt["evidence"][native].as_str()
            {
                return Err("Saved project identity differs from create evidence".into());
            }
            crate::connect(state, &saved, true).await?;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
        if state
            .db
            .list::<crate::project_agents::Message>("project-message")?
            .len()
            != messages.len()
        {
            return Err("Reconnect redispatched a message".into());
        }
        let human=state.db.events(child,0.,5000)?.into_iter().filter(|e|e.kind=="user_message" && e.payload["text"]=="HUMAN-ATTACHMENT-42: Read the attached note and reply briefly. Do not send a parent report for this check.").count();
        if human != 1 {
            return Err(format!(
                "Expected one authored human input after restart, got {human}"
            ));
        }
        if phase == "queue" {
            return queued_delivery(state, root, child).await;
        }
        return Ok(
            json!({"root":root,"child":child,"messages":messages.len(),"redispatched":false,"humanCopies":human}),
        );
    }
    if !matches!(phase, "create" | "connect" | "peers") {
        return Err("Unknown acceptance phase".into());
    }
    let provider = acceptance_provider(state)?;
    let workspace = state.data.join("workspace");
    std::fs::create_dir_all(&workspace).map_err(|e| e.to_string())?;
    let project = state.db.save_project(
        None,
        "Harbor-owned acceptance",
        "📁",
        workspace.to_str().ok_or("Invalid workspace")?,
    )?;
    let root = crate::projects::create_project_orchestrator(
        state.app.state::<Arc<AppState>>(),
        project.id.clone(),
        provider.id.clone(),
        "Harbor-owned acceptance".into(),
        std::env::var("HARBOR_SMOKE_MODEL")
            .ok()
            .map(|model| json!({"model":model})),
        false,
        None,
    )
    .await?;
    if root.error.is_some() {
        return Err(format!("Root initialization: {:?}", root.error));
    }
    if phase == "peers" {
        return lifecycle::peers(state, &provider, &root).await;
    }
    if phase == "connect" {
        return Ok(
            json!({"provider":provider.id,"installation":crate::projects::support(&provider).await?,"toolsDiscovered":true}),
        );
    }
    let copy = state.clone();
    let rid = root.id.clone();
    let initial = tokio::spawn(async move {
        prompt(&copy,&rid,"Create exactly one ordinary Harbor agent titled Acceptance child. Its assignment is: Send your parent exactly HARBOR-CHILD-HELLO-42 using harbor_project.send_message, then finish. Do not modify files. After creating it, finish your turn promptly. When the report arrives acknowledge it briefly without sending another agent message or creating another child. This is a bounded disposable acceptance check.",vec![]).await
    });
    until(state, || {
        let messages = state
            .db
            .list::<crate::project_agents::Message>("project-message")?;
        Ok(messages.iter().any(|m| {
            m.recipient_id == root.id
                && m.text == "HARBOR-CHILD-HELLO-42"
                && m.status == "delivered"
        }) && state
            .db
            .list::<SessionRecord>("session")?
            .iter()
            .all(|s| matches!(s.status.as_str(), "idle" | "completed")))
    })
    .await?;
    initial.await.map_err(|e| e.to_string())??;
    let children = state
        .db
        .list::<SessionRecord>("session")?
        .into_iter()
        .filter(|s| s.parent_session_id.as_deref() == Some(&root.id))
        .collect::<Vec<_>>();
    if children.len() != 1 {
        return Err(format!(
            "Expected one ordinary child, got {}",
            children.len()
        ));
    }
    let child = &children[0];
    if child.is_orchestrator
        || child.project_id != root.project_id
        || child.cwd != root.cwd
        || child.acp_session_id == root.acp_session_id
        || child.provider_id != root.provider_id
        || child.worktree_id.is_some()
        || child.acp_session_id.is_none()
    {
        return Err("Child is not an independent ordinary session".into());
    }
    if !state.db.list::<SubagentRecord>("subagent")?.is_empty() {
        return Err("Unexpected native subagent during project acceptance".into());
    }
    let root_events = state.db.events(&root.id, 0., 5000)?;
    if !root_events.iter().any(|e| {
        e.kind == "session/update"
            && matches!(
                e.payload["update"]["sessionUpdate"].as_str(),
                Some("tool_call" | "tool_call_update")
            )
            && e.payload["update"].to_string().contains("create_agent")
    }) {
        return Err("Missing visible create_agent tool receipt".into());
    }
    let child_events = state.db.events(&child.id, 0., 5000)?;
    if !child_events.iter().any(|e| {
        e.kind == "session/update"
            && matches!(
                e.payload["update"]["sessionUpdate"].as_str(),
                Some("tool_call" | "tool_call_update")
            )
            && e.payload["update"].to_string().contains("send_message")
    }) {
        return Err("Missing visible send_message tool receipt".into());
    }
    let mut copies = 0;
    for e in &root_events {
        if e.kind == "agent_message" && e.payload["text"] == "HARBOR-CHILD-HELLO-42" {
            copies += 1;
        }
    }
    if copies != 1 {
        return Err(format!("Expected one genuine reply, got {copies}"));
    }
    let copy = state.clone();
    let cid = child.id.clone();
    let direct = tokio::spawn(async move {
        prompt(&copy,&cid,"HUMAN-ATTACHMENT-42: Read the attached note and reply briefly. Do not send a parent report for this check.",vec![PromptAttachment{name:"acceptance.txt".into(),mime_type:"text/plain".into(),data:"SGFyYm9yIGF0dGFjaG1lbnQgNDI=".into()}]).await
    });
    until(state, || Ok(direct.is_finished())).await?;
    direct.await.map_err(|e| e.to_string())??;
    let copy = state.clone();
    let cid = child.id.clone();
    let question = tokio::spawn(async move {
        prompt(&copy,&cid,"Call harbor_project.ask_user now with the question What is the acceptance marker? Use free text, no options. Then confirm the answer verbatim and finish without messaging the parent.",vec![]).await
    });
    until(state, || Ok(question.is_finished())).await?;
    question.await.map_err(|e| e.to_string())??;
    let child_events = state.db.events(&child.id, 0., 5000)?;
    if !child_events
        .iter()
        .any(|e| e.kind == "request" && e.payload["method"] == "elicitation/create")
    {
        return Err("Child did not own its question form".into());
    }
    let answer_text = child_events
        .iter()
        .filter(|e| {
            e.kind == "session/update"
                && e.payload["update"]["sessionUpdate"] == "agent_message_chunk"
        })
        .filter_map(|e| e.payload["update"]["content"]["text"].as_str())
        .collect::<String>();
    if !answer_text.contains("HARBOR-ANSWER-42") {
        return Err("Child did not receive the actual question answer".into());
    }
    let human = child_events
        .iter()
        .filter(|e| {
            e.kind == "user_message"
                && e.payload["text"]
                    .as_str()
                    .is_some_and(|s| s.starts_with("HUMAN-ATTACHMENT-42"))
        })
        .collect::<Vec<_>>();
    if human.len() != 1
        || human[0].payload["attachments"]
            .as_array()
            .is_none_or(|a| a.len() != 1)
        || human[0].payload.get("label").is_some()
    {
        return Err("Human attachment attribution was not preserved exactly once".into());
    }
    // Exercise the same model-control command used by the ordinary chat UI.
    let configured = state.db.get::<SessionRecord>("session", &child.id)?;
    let option = configured
        .config_options
        .as_array()
        .and_then(|a| {
            a.iter()
                .find(|o| o["category"] == "model" || o["id"] == "model")
        })
        .ok_or("No ordinary model control")?;
    let config_id = option["id"].as_str().ok_or("No model control ID")?;
    let original_model = option["currentValue"].clone();
    let choices = option["options"].as_array().ok_or("No model choices")?;
    let alternative = choices
        .iter()
        .flat_map(|v| {
            v["options"]
                .as_array()
                .map(|a| a.iter().collect::<Vec<_>>())
                .unwrap_or_else(|| vec![v])
        })
        .find(|v| v["value"] != original_model)
        .ok_or("No alternative model")?["value"]
        .clone();
    let parent_before = state
        .db
        .get::<SessionRecord>("session", &root.id)?
        .config_options;
    let changed = crate::set_config(
        state.app.state::<Arc<AppState>>(),
        child.id.clone(),
        config_id.into(),
        alternative.clone(),
    )
    .await?;
    if crate::model_config::model_selection(&changed.config_options, &changed.models)[config_id]
        != alternative
    {
        return Err("Agent did not confirm the child model change".into());
    }
    if state
        .db
        .get::<SessionRecord>("session", &root.id)?
        .config_options
        != parent_before
    {
        return Err("Child model change altered parent configuration".into());
    }
    crate::set_config(
        state.app.state::<Arc<AppState>>(),
        child.id.clone(),
        config_id.into(),
        original_model,
    )
    .await?;
    let copy = state.clone();
    let rid = root.id.clone();
    let cid = child.id.clone();
    let parent_message = tokio::spawn(async move {
        prompt(&copy,&rid,&format!("Use harbor_project.send_message to send agent {cid} exactly this literal message: PARENT-FOLLOWUP-42. Do not wrap it in setup or criteria. Finish after sending. If it replies, acknowledge without sending another message."),vec![]).await
    });
    until(state, || Ok(parent_message.is_finished())).await?;
    parent_message.await.map_err(|e| e.to_string())??;
    until(state, || {
        Ok(state
            .db
            .list::<crate::project_agents::Message>("project-message")?
            .iter()
            .any(|m| {
                m.recipient_id == child.id
                    && m.text == "PARENT-FOLLOWUP-42"
                    && m.status == "delivered"
            })
            && state
                .db
                .list::<SessionRecord>("session")?
                .iter()
                .all(|s| matches!(s.status.as_str(), "completed" | "idle")))
    })
    .await?;
    let child_followups = state
        .db
        .events(&child.id, 0., 5000)?
        .into_iter()
        .filter(|e| {
            e.kind == "agent_message"
                && e.payload["text"] == "PARENT-FOLLOWUP-42"
                && e.payload["senderId"] == root.id
        })
        .count();
    if child_followups != 1 {
        return Err("Parent literal message was not visible exactly once".into());
    }
    Ok(
        json!({"provider":provider.id,"installation":crate::projects::support(&provider).await?,"root":root.id,"child":child.id,"project":project.id,"nativeRoot":root.acp_session_id,"nativeChild":child.acp_session_id,"ordinaryChild":true,"modelChanged":alternative,"parentMessageCopies":child_followups,"replyCopies":copies,"questionAnswer":"HARBOR-ANSWER-42","humanAttachmentCopies":1,"nativeSubagents":state.db.list::<SubagentRecord>("subagent")?.len()}),
    )
}

async fn queued_delivery(state: &Arc<AppState>, root: &str, child: &str) -> Result<Value, String> {
    let report = verify_steering(
        state,
        child,
        root,
        "parent",
        "WORKER-REPORT-42",
        "HUMAN-TO-LEAD-42",
    )
    .await?;
    let direction = verify_steering(
        state,
        root,
        child,
        "worker",
        "PARENT-STEER-42",
        "HUMAN-TO-WORKER-42",
    )
    .await?;
    Ok(json!({"root":root,"child":child,"workerToLead":report,"leadToWorker":direction}))
}

async fn verify_steering(
    state: &Arc<AppState>,
    sender: &str,
    recipient: &str,
    relationship: &str,
    marker: &'static str,
    human_marker: &'static str,
) -> Result<Value, String> {
    let after = state
        .db
        .events(recipient, 0., 5000)?
        .last()
        .map(|e| e.sequence)
        .unwrap_or(0.);
    let rpc = state.connection(recipient).await?;
    let wire = state
        .db
        .get::<SessionRecord>("session", recipient)?
        .acp_session_id
        .ok_or("Missing recipient identity")?;
    let copy = state.clone();
    let target = recipient.to_owned();
    let question = tokio::spawn(async move {
        prompt(&copy, &target, "Use harbor_project.ask_user now to ask 'What is the steering marker?' with free text. Do not send messages, create workers, or edit files. If interrupted, acknowledge the new message here only and finish.", vec![]).await
    });
    let is_question = |request: &Value| {
        request["method"] == "elicitation/create" && request["params"]["sessionId"] == wire
    };
    for _ in 0..600 {
        service_requests_except(state, Some(&wire)).await?;
        if rpc.inbound.lock().await.values().any(is_question) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let question_id = rpc
        .inbound
        .lock()
        .await
        .values()
        .find(|request| is_question(request))
        .ok_or("Recipient did not block on its own question")?["id"]
        .to_string();
    crate::submit_prompt(
        state.app.state::<Arc<AppState>>(),
        recipient.into(),
        None,
        format!("{human_marker} Acknowledge briefly in this chat only. Do not message anyone or create workers."),
        None,
        crate::prompt_queue::SubmissionIntent::Send,
    )
    .await?;
    let copy = state.clone();
    let source = sender.to_owned();
    let instruction = format!("Use harbor_project.send_message once to send your {relationship} (sessionId {recipient}) exactly this literal message: {marker}. This is a steering test. Finish immediately after sending, without waiting, polling, creating workers or sending further messages.");
    let sending = tokio::spawn(async move { prompt(&copy, &source, &instruction, vec![]).await });
    for _ in 0..600 {
        service_requests_except(state, Some(&wire)).await?;
        if sending.is_finished() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    if !sending.is_finished() {
        return Err("Sender waited on the busy recipient".into());
    }
    sending.await.map_err(|e| e.to_string())??;
    if rpc.inbound.lock().await.contains_key(&question_id) {
        return Err("Steering left the recipient question open".into());
    }
    until(state, || {
        Ok(question.is_finished()
            && state
                .prompt_queues
                .snapshot(recipient, &None)
                .items
                .is_empty()
            && state
                .db
                .list::<SessionRecord>("session")?
                .iter()
                .all(|s| matches!(s.status.as_str(), "completed" | "idle")))
    })
    .await?;
    question.await.map_err(|e| e.to_string())??;
    let events = state.db.events(recipient, after, 5000)?;
    let agent_copies = events
        .iter()
        .filter(|e| {
            e.kind == "agent_message"
                && e.payload["text"] == marker
                && e.payload["senderId"] == sender
        })
        .count();
    let human_copies = events
        .iter()
        .filter(|e| {
            e.kind == "user_message"
                && e.payload["text"]
                    .as_str()
                    .is_some_and(|s| s.starts_with(human_marker))
                && e.payload.get("label").is_none()
        })
        .count();
    let index = |kind: &str, value: &str| {
        events.iter().position(|e| {
            e.kind == kind
                && e.payload["text"]
                    .as_str()
                    .is_some_and(|t| t.starts_with(value))
        })
    };
    if !events.iter().any(|e| {
        e.kind == "answered"
            && e.payload["id"].to_string() == question_id
            && e.payload["result"]["action"] == "cancel"
    }) || index("agent_message", marker) >= index("user_message", human_marker)
    {
        return Err("Steering must cancel the question and precede the waiting human input".into());
    }
    if agent_copies != 1 || human_copies != 1 {
        return Err("Queued message authorship or deduplication failed".into());
    }
    Ok(json!({
        "steeredBeforeQueuedHuman":true, "senderReturnedWithoutWaiting":true,
        "questionCancelledBySteer":true, "agentCopies":agent_copies, "humanCopies":human_copies
    }))
}

async fn image_forwarding(state: &Arc<AppState>) -> Result<Value, String> {
    use base64::Engine;
    let provider = acceptance_provider(state)?;
    let workspace = state.data.join("workspace");
    std::fs::create_dir_all(&workspace).map_err(|e| e.to_string())?;
    let project = state.db.save_project(
        None,
        "Image forwarding acceptance",
        "📁",
        workspace.to_str().unwrap(),
    )?;
    let root = crate::projects::create_project_orchestrator(
        state.app.state::<Arc<AppState>>(),
        project.id.clone(),
        provider.id.clone(),
        "Image forwarding acceptance".into(),
        std::env::var("HARBOR_SMOKE_MODEL")
            .ok()
            .map(|model| json!({"model":model})),
        false,
        None,
    )
    .await?;
    let image = PromptAttachment {
        name: "reference-image.png".into(),
        mime_type: "image/png".into(),
        data: base64::engine::general_purpose::STANDARD
            .encode(include_bytes!("../icons/128x128.png")),
    };
    let expected = image.data.clone();
    let copy = state.clone();
    let rid = root.id.clone();
    // Establish the source and sole return destination for provider review.
    let sessions = state.db.list::<SessionRecord>("session")?;
    if sessions.len() != 1
        || sessions[0].id != root.id
        || root.project_id.as_deref() != Some(&project.id)
    {
        return Err("Image test requires a fresh, isolated project".into());
    }
    let instructions = format!(
        "This isolated image round-trip test uses only Harbor's bundled app icon (src-tauri/icons/128x128.png), attached as reference-image.png. \
         Create exactly one Harbor child titled Image recipient and forward that original PNG through create_agent attachments. \
         Give the worker this exact assignment: Inspect reference-image.png, the bundled app icon. Use harbor_project.send_message once to return a brief description of the background color and central shape AND this same PNG by its exact received attachment reference to your originating parent session {rid} in this same disposable project. \
         Check that this ID matches your Harbor parent. Do not send any other files or contact anyone else. Finish without editing files. End of assignment. \
         As lead, immediately finish after creating the worker. Upon receipt respond in this chat only. Never call send_message or send acknowledgments. Do not edit files."
    );
    let turn = tokio::spawn(async move { prompt(&copy, &rid, &instructions, vec![image]).await });
    until(state, || {
        let messages = state
            .db
            .list::<crate::project_agents::Message>("project-message")?;
        Ok(turn.is_finished()
            && messages
                .iter()
                .any(|m| m.recipient_id == root.id && m.status == "delivered")
            && messages.iter().all(|m| m.status == "delivered")
            && state
                .db
                .list::<SessionRecord>("session")?
                .iter()
                .any(|s| s.parent_session_id.as_deref() == Some(&root.id))
            && state
                .db
                .list::<SessionRecord>("session")?
                .iter()
                .all(|s| matches!(s.status.as_str(), "completed" | "idle")))
    })
    .await?;
    turn.await.map_err(|e| e.to_string())??;
    let children: Vec<_> = state
        .db
        .list::<SessionRecord>("session")?
        .into_iter()
        .filter(|s| s.parent_session_id.as_deref() == Some(&root.id))
        .collect();
    let [child] = children.as_slice() else {
        return Err("Expected one image recipient".into());
    };
    let messages = state
        .db
        .list::<crate::project_agents::Message>("project-message")?;
    for (sender, recipient) in [(&root.id, &child.id), (&child.id, &root.id)] {
        let images: Vec<_> = messages
            .iter()
            .filter(|m| {
                &m.sender_id == sender && &m.recipient_id == recipient && !m.attachments.is_empty()
            })
            .collect();
        let [message] = images.as_slice() else {
            return Err(format!(
                "Expected one image message to {recipient}, got {}",
                images.len()
            ));
        };
        if message.status != "delivered"
            || message.attachments.len() != 1
            || message.attachments[0].data != expected
        {
            return Err("Image delivery did not preserve original bytes".into());
        }
        let events = state.db.events(recipient, 0., 5000)?;
        if events
            .iter()
            .filter(|e| {
                e.kind == "agent_message"
                    && e.payload["messageId"] == message.id
                    && e.payload["attachments"][0]["previewSource"].is_string()
            })
            .count()
            != 1
        {
            return Err("Expected one image preview for this delivery".into());
        }
    }
    let report = messages
        .iter()
        .find(|m| m.sender_id == child.id && !m.attachments.is_empty())
        .ok_or("Missing image report")?;
    Ok(json!({
        "provider":provider.id, "installation":crate::projects::support(&provider).await?,
        "model":crate::model_config::model_selection(&child.config_options, &child.models),
        "extraTextMessages":messages.iter().filter(|m|m.attachments.is_empty()).count(),
        "exactImageBytesPreserved":true, "childPreviewPersisted":true,
        "returnedImageBytesPreserved":true, "parentPreviewPersisted":true, "childReply":report.text
    }))
}
