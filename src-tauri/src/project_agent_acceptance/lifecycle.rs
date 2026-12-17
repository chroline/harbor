//! Live project lifecycle in a disposable database. The two phases must run in
//! different processes so recovery exercises the actual startup code.
use super::*;
use crate::{
    project_agents::{acceptance_request as call, Message},
    project_delete, projects,
};
const RESUME: &str = "RECOVERY-KEEP: reply briefly here only, without sending a parent report.";
const REMOVE: &str = "RECOVERY-DROP";

fn saved(state: &AppState, sid: &str) -> Result<SessionRecord, String> {
    state.db.get("session", sid)
}
fn events(state: &AppState, sid: &str) -> Result<Vec<SessionEvent>, String> {
    state.db.events(sid, 0., 5000)
}
fn complete(state: &AppState, sid: &str) -> Result<bool, String> {
    let s = saved(state, sid)?;
    if s.status == "error" {
        return Err(s.error.unwrap_or("Agent failed".into()));
    }
    Ok(matches!(s.status.as_str(), "idle" | "completed"))
}
fn check(ok: bool, error: &str) -> Result<(), String> {
    if ok {
        Ok(())
    } else {
        Err(error.into())
    }
}
async fn turn(
    state: &Arc<AppState>,
    sid: &str,
    text: &str,
    skip: Option<&str>,
) -> Result<(), String> {
    let request = prompt(state, sid, text, vec![]);
    tokio::pin!(request);
    loop {
        tokio::select! {
            result=&mut request=>return result,
            _=tokio::time::sleep(Duration::from_millis(100))=>service_requests_except(state,skip).await?,
        }
    }
}
async fn open(
    state: &Arc<AppState>,
    project: &Project,
    provider: &str,
    fresh: bool,
) -> Result<SessionRecord, String> {
    projects::start_project(
        state.app.state(),
        project.id.clone(),
        provider.into(),
        std::env::var("HARBOR_SMOKE_MODEL")
            .ok()
            .map(|model| json!({"model":model})),
        fresh,
        project.active_orchestrator_session_id.clone(),
    )
    .await
}
async fn introduce(state: &Arc<AppState>, root: &str) -> Result<(), String> {
    until(state, || {
        Ok(complete(state, root)?
            && state.db.get::<Value>("project-start", root)?["status"] == "completed")
    })
    .await?;
    let history = events(state, root)?;
    let greeting = history
        .iter()
        .filter(|e| {
            e.kind == "session/update"
                && e.payload["update"]["sessionUpdate"] == "agent_message_chunk"
        })
        .filter_map(|e| e.payload["update"]["content"]["text"].as_str())
        .collect::<String>();
    check(
        history.iter().filter(|e| e.kind == "project_start").count() == 1
            && !history.iter().any(|e| e.kind == "user_message")
            && greeting.to_lowercase().contains("orchid"),
        "Expected one project introduction with the saved focus and no human prompt",
    )
}
pub(super) async fn start(state: &Arc<AppState>) -> Result<Value, String> {
    let provider = acceptance_provider(state)?;
    let folder = state.data.join("workspace");
    std::fs::create_dir(&folder).map_err(|e| e.to_string())?;
    let project=crate::save_project(state.app.state(),None,"Disposable project".into(),"📁".into(),folder.to_string_lossy().into_owned(),
        Some("Coordinate the Orchid release. Mention Orchid in your short introduction. Never edit files in this disposable test.".into())).await?;
    let lead = open(state, &project, &provider.id, false).await?;
    introduce(state, &lead.id).await?;
    let project = state.db.get::<Project>("project", &project.id)?;
    let reopened = open(state, &project, &provider.id, false).await?;
    check(
        reopened.id == lead.id && reopened.acp_session_id == lead.acp_session_id,
        "Reopen changed the lead",
    )?;
    introduce(state, &lead.id).await?;
    let dir = projects::directory(&lead.cwd, &project.id, false)?;
    let docs =
        projects::project_documents(state.app.state(), project.id.clone(), Some(lead.id.clone()))
            .await?;
    check(
        [
            "index.md",
            "decisions.md",
            "current-state.md",
            "orchestrator.md",
            "worker.md",
        ]
        .iter()
        .all(|name| docs.iter().any(|d| d == name)),
        "Missing context documents",
    )?;
    let marker = id();
    std::fs::write(
        dir.join("index.md"),
        format!("Orchid release. Shared marker {marker}"),
    )
    .map_err(|e| e.to_string())?;
    turn(state,&lead.id,"Use harbor_project.ask_user to ask 'What is the lead marker?' as free text. Repeat the answer exactly in chat. Do not create workers or edit files.",None).await?;
    let history = events(state, &lead.id)?;
    let response = history
        .iter()
        .filter(|e| e.payload["update"]["sessionUpdate"] == "agent_message_chunk")
        .filter_map(|e| e.payload["update"]["content"]["text"].as_str())
        .collect::<String>();
    check(
        history.iter().any(|e| {
            e.kind == "user_message"
                && e.payload["projectInstructionText"]
                    .as_str()
                    .is_some_and(|t| t.contains(&marker))
        }) && history
            .iter()
            .any(|e| e.kind == "request" && e.payload["method"] == "elicitation/create")
            && response.contains("HARBOR-ANSWER-42"),
        "Lead form, answer or refreshed context missing",
    )?;
    let request = id();
    let args = json!({"title":"Stop check","assignment":"Immediately call harbor_project.ask_user with a free text question 'Which stop marker?' and wait for the user. Do not send a report or edit files."});
    let receipt = call(state, &lead.id, "create_agent", args.clone(), &request).await?;
    check(
        call(state, &lead.id, "create_agent", args, &request).await? == receipt,
        "Repeated creation changed the receipt",
    )?;
    let child = receipt["sessionId"].as_str().ok_or("No child")?;
    let mut held = None;
    for _ in 0..1800 {
        let worker = saved(state, child)?;
        if let Some(error) = worker.error {
            return Err(error);
        }
        if let Some(wire) = worker.acp_session_id {
            service_requests_except(state, Some(&wire)).await?;
            if state
                .connection(child)
                .await?
                .inbound
                .lock()
                .await
                .values()
                .any(|r| r["method"] == "elicitation/create" && r["params"]["sessionId"] == wire)
            {
                held = Some(wire);
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let wire = held.ok_or("Worker did not wait for a question")?;
    let worker = saved(state, child)?;
    let model =
        |s: &SessionRecord| crate::model_config::model_selection(&s.config_options, &s.models);
    check(
        model(&worker) == model(&lead)
            && model(&worker) != json!({})
            && worker.cwd == lead.cwd
            && events(state, child)?.iter().any(|e| {
                e.kind == "agent_message"
                    && e.payload["projectInstructionText"]
                        .as_str()
                        .is_some_and(|t| t.contains(&marker))
            }),
        "Worker did not inherit model, workspace or context",
    )?;
    check(
        open(state, &project, &provider.id, true).await.is_err(),
        "Fresh start accepted a busy worker",
    )?;
    for method in ["create_agent", "stop_agent"] {
        let attempt = call(state, child, method, json!({"sessionId":lead.id}), &id()).await;
        check(
            attempt.is_err_and(|error| error.contains("Only the orchestrator")),
            "Wrong role check",
        )?;
    }
    let roster = call(state, child, "list_agents", json!({}), &id()).await?;
    check(
        roster.as_array().is_some_and(|items| {
            items.len() == 2
                && items.iter().any(|s| s["sessionId"] == lead.id)
                && items.iter().any(|s| s["sessionId"] == child)
        }),
        "Wrong roster or duplicate worker",
    )?;
    turn(state,&lead.id,"This is a cancellation test. First call harbor_project.list_agents. Find the worker titled Stop check in that result. Call harbor_project.stop_agent on that worker now, even if it is waiting on a question. Do not send any messages or create another worker. Finish immediately after stopping it.",Some(&wire)).await?;
    let receipts = state.db.list::<Value>("agent-request")?;
    check(
        receipts
            .iter()
            .any(|r| r["status"] == "cancellation_requested" && r["sessionId"] == child)
            && receipts
                .iter()
                .filter(|r| {
                    r.as_array().is_some_and(|items| {
                        items.iter().any(|s| s["sessionId"] == child)
                            && items.iter().any(|s| s["sessionId"] == lead.id)
                    })
                })
                .count()
                >= 2,
        "Missing list or stop tool receipt",
    )?;
    until(state, || {
        Ok(!matches!(
            saved(state, child)?.status.as_str(),
            "working" | "needs_input" | "connecting"
        ))
    })
    .await?;
    check(
        events(state, child)?
            .iter()
            .any(|e| e.kind == "answered" && e.payload["result"]["action"] == "cancel"),
        "Pending form was not cancelled",
    )?;
    state.prompt_queues.configuration(child, "acceptance", true);
    for text in [RESUME, REMOVE] {
        let key = id();
        let args = json!({"sessionId":child,"message":text});
        let a = call(state, &lead.id, "send_message", args.clone(), &key).await?;
        check(
            call(state, &lead.id, "send_message", args, &key).await? == a,
            "Repeated message changed receipt",
        )?;
    }
    until(state, || {
        Ok(state.prompt_queues.snapshot(child, &None).items.len() == 2)
    })
    .await?;
    Ok(
        json!({"provider":provider.id,"installation":projects::support(&provider).await?,"project":project.id,"lead":lead.id,"worker":child,"marker":marker,"model":model(&worker),"introductionOnce":true,"contextRefreshed":true,"leadAnswered":true,"workerInherited":true,"busyFreshRejected":true,"roleEnforced":true,"listedBothRoles":true,"workerStopped":true,"createAndSendIdempotent":true,"held":2}),
    )
}

pub(super) async fn recover(state: &Arc<AppState>) -> Result<Value, String> {
    let path = state.data.join("acceptance-lifecycle.json");
    let previous: Value = serde_json::from_slice(&std::fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let proof = &previous["evidence"];
    let provider = acceptance_provider(state)?;
    check(
        previous["passed"] == true && proof["provider"] == provider.id,
        "Missing lifecycle evidence for this provider",
    )?;
    let field = |name: &str| {
        proof[name]
            .as_str()
            .ok_or_else(|| format!("Missing {name}"))
    };
    let pid = field("project")?;
    let child = field("worker")?;
    let lead = field("lead")?;
    let marker = field("marker")?;
    let project: Project = state.db.get("project", pid)?;
    let original = state
        .data
        .join("workspace")
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let base = state.data.canonicalize().map_err(|e| e.to_string())?;
    let sessions = state.db.list::<SessionRecord>("session")?;
    check(
        original == base.join("workspace")
            && project.active_orchestrator_session_id.as_deref() == Some(lead)
            && sessions.len() == 2
            && sessions.iter().all(|s| {
                std::path::Path::new(&s.cwd) == original
                    && s.project_id.as_deref() == Some(pid)
                    && s.provider_id == provider.id
                    && s.worktree_id.is_none()
            })
            && state.db.list::<WorktreeRecord>("worktree")?.is_empty(),
        "Recovery requires a dedicated two-chat acceptance workspace",
    )?;
    let queue = || crate::get_prompt_queue(state.app.state(), child.into(), None);
    let held = queue();
    check(
        held.paused && held.items.len() == 2 && queue().items.len() == 2,
        "Interrupted deliveries not recovered once in a paused queue",
    )?;
    for sid in [lead, child] {
        let s = saved(state, sid)?;
        crate::connect(state, &s, true).await?;
    }
    let remove = held
        .items
        .iter()
        .find(|i| i.text == REMOVE)
        .ok_or("No removable item")?;
    let keep = held
        .items
        .iter()
        .find(|i| i.text == RESUME)
        .ok_or("No resumable item")?;
    let single =
        crate::remove_queued_prompt(state.app.state(), child.into(), None, remove.id.clone());
    check(
        single.paused
            && single.items.len() == 1
            && single.items[0].id == keep.id
            && state
                .db
                .get::<Message>("project-message", &remove.id)?
                .status
                == "cancelled",
        "Queue removal was not durable",
    )?;
    crate::resume_prompt_queue(state.app.state(), child.into(), None).await?;
    until(state, || {
        Ok(
            state.db.get::<Message>("project-message", &keep.id)?.status == "delivered"
                && complete(state, child)?
                && complete(state, lead)?,
        )
    })
    .await?;
    let history = events(state, child)?;
    check(
        history
            .iter()
            .filter(|e| {
                e.kind == "agent_message"
                    && e.payload["messageId"] == keep.id
                    && e.payload["senderId"] == lead
                    && e.payload["text"] == RESUME
            })
            .count()
            == 1
            && !history
                .iter()
                .any(|e| e.kind == "agent_message" && e.payload["messageId"] == remove.id)
            && queue().items.is_empty(),
        "Incorrect delivery after explicit recovery",
    )?;
    let worker = saved(state, child)?;
    crate::delete_session(state.app.state(), child.into()).await?;
    check(
        saved(state, child)?.archived
            && call(state, lead, "list_agents", json!({}), &id())
                .await?
                .as_array()
                .is_some_and(|r| r.len() == 1),
        "Archived child still active",
    )?;
    let restored = crate::restore_chat(state.app.state(), child.into()).await?;
    let connected = crate::connect(state, &restored, true).await?;
    check(
        worker.acp_session_id == connected.acp_session_id
            && connected.parent_session_id.as_deref() == Some(lead),
        "Restoring changed the worker identity",
    )?;

    let fresh = open(state, &project, &provider.id, true).await?;
    introduce(state, &fresh.id).await?;
    check(
        fresh.id != lead
            && !saved(state, lead)?.archived
            && !events(state, lead)?.is_empty()
            && projects::open_project_orchestrator(state.app.state(), pid.into())
                .await?
                .is_some_and(|s| s.id == fresh.id),
        "Fresh conversation lost history or did not become active",
    )?;
    check(
        call(state, child, "list_agents", json!({}), &id())
            .await
            .is_err()
            && call(
                state,
                &fresh.id,
                "send_message",
                json!({"sessionId":child,"message":"stale"}),
                &id(),
            )
            .await
            .is_err(),
        "Previous family retained access",
    )?;
    check(
        open(state, &project, &provider.id, true).await.is_err(),
        "Stale fresh request succeeded",
    )?;
    let moved_path = base.join("moved");
    std::fs::create_dir(&moved_path).map_err(|e| e.to_string())?;
    let moved = crate::save_project(
        state.app.state(),
        Some(pid.into()),
        "Renamed project".into(),
        "🚀".into(),
        moved_path.to_string_lossy().into_owned(),
        None,
    )
    .await?;
    check(
        moved.name == "Renamed project"
            && moved.instructions == project.instructions
            && moved.active_orchestrator_session_id.is_none()
            && moved.workspace_id != project.workspace_id,
        "Workspace move lost instructions or retained active pointer",
    )?;
    for owner in [None, Some(child.into())] {
        let index = projects::read_project_document(
            state.app.state(),
            pid.into(),
            "index.md".into(),
            owner,
        )
        .await?;
        check(
            index.contains(marker),
            "Old or new project lost the context marker",
        )?;
    }
    let summary = project_delete::project_deletion_summary(state.app.state(), pid.into()).await?;
    check(
        summary["conversations"] == 3
            && summary["agents"] == 1
            && summary["worktrees"] == json!([]),
        "Unexpected deletion inventory",
    )?;
    let other = state
        .db
        .save_project(None, "Preserve", "📁", moved_path.to_str().unwrap())?;
    let preserved = projects::initialize(moved_path.to_str().unwrap(), &other)?;
    project_delete::delete_project(state.app.state(), pid.into()).await?;
    check(
        state.db.get::<Project>("project", pid).is_err()
            && state.db.list::<SessionRecord>("session")?.is_empty()
            && state.db.list::<Message>("project-message")?.is_empty()
            && events(state, child)?.is_empty()
            && preserved.join("index.md").is_file()
            && original.is_dir()
            && moved_path.is_dir()
            && [original, moved_path]
                .iter()
                .all(|p| !p.join(".harbor/projects").join(pid).exists()),
        "Deletion missed owned records or removed shared data",
    )?;
    Ok(
        json!({"provider":provider.id,"installation":projects::support(&provider).await?,"project":pid,"worker":child,"lead":lead,
        "interrupted":held.items.len(),"cancelled":1,"resumedCopies":1,"restoredWorker":true,"freshPreservedHistory":true,
        "staleFamilyDenied":true,"staleReplacementDenied":true,"workspaceMove":true,"deletedConversations":summary["conversations"],"sharedWorkspacePreserved":true}),
    )
}

/// Exercise sibling delivery and two active projects sharing the same folder.
pub(super) async fn peers(
    state: &Arc<AppState>,
    provider: &ProviderDefinition,
    lead: &SessionRecord,
) -> Result<Value, String> {
    let other = state
        .db
        .save_project(None, "Independent project", "📁", &lead.cwd)?;
    let foreign = projects::create_project_orchestrator(
        state.app.state(),
        other.id.clone(),
        provider.id.clone(),
        other.name,
        std::env::var("HARBOR_SMOKE_MODEL")
            .ok()
            .map(|model| json!({"model":model})),
        false,
        None,
    )
    .await?;
    let first=call(state,&lead.id,"create_agent",json!({"title":"Recipient","assignment":"First use harbor_project.update_task with status 'Checking delivery' and a plan of one step titled 'Verify code' with status 'in_progress'. Then reply here with READY. If a sibling messages you, reply here only. Do not send reports or edit files."}),&id()).await?;
    let recipient = first["sessionId"].as_str().ok_or("Missing recipient")?;
    let second=call(state,&lead.id,"create_agent",json!({"title":"Sender","assignment":format!("Call harbor_project.ask_user once. Ask 'Which delivery code?' with options exactly [\"CODE-ALPHA\",\"CODE-BRAVO\"] in that order. Then call harbor_project.send_message once with the selected code alone as the literal message to your sibling sessionId {recipient}. Finish immediately without editing files or sending a parent report.")}),&id()).await?;
    let sender = second["sessionId"].as_str().ok_or("Missing sender")?;
    let roster = call(state, &lead.id, "list_agents", json!({}), &id()).await?;
    check(
        roster.as_array().is_some_and(|items| {
            items.len() == 3
                && [lead.id.as_str(), sender, recipient]
                    .iter()
                    .all(|sid| items.iter().any(|item| item["sessionId"] == *sid))
        }),
        "Incorrect roster for shared workspace",
    )?;
    until(state, || {
        Ok(complete(state, sender)?
            && complete(state, recipient)?
            && state
                .db
                .list::<Message>("project-message")?
                .iter()
                .any(|m| {
                    m.sender_id == sender && m.recipient_id == recipient && m.status == "delivered"
                }))
    })
    .await?;
    for (from, to) in [
        (sender, foreign.id.as_str()),
        (foreign.id.as_str(), recipient),
        (lead.id.as_str(), lead.id.as_str()),
    ] {
        let result = call(
            state,
            from,
            "send_message",
            json!({"sessionId":to,"message":"FORBIDDEN"}),
            &id(),
        )
        .await;
        check(
            result.is_err_and(|e| {
                e.contains("not an active agent in this project") || e.contains("itself")
            }),
            "Expected recipient rejection",
        )?;
    }
    let history = events(state, sender)?;
    check(
        history.iter().any(|event| {
            event.kind == "request"
                && event.payload["params"]["requestedSchema"]["properties"]["answer"]["enum"]
                    == json!(["CODE-ALPHA", "CODE-BRAVO"])
        }) && history.iter().any(|event| {
            event.kind == "answered" && event.payload["result"]["content"]["answer"] == "CODE-BRAVO"
        }),
        "Missing multiple-choice question or answer",
    )?;
    check(
        events(state, recipient)?.iter().any(|e| {
            e.kind == "project_task"
                && e.payload["status"] == "Checking delivery"
                && e.payload["plan"][0]["title"] == "Verify code"
                && e.payload["plan"][0]["status"] == "in_progress"
        }),
        "Worker did not publish its own status and plan",
    )?;
    let copies = events(state, recipient)?
        .iter()
        .filter(|e| {
            e.kind == "agent_message"
                && e.payload["senderId"] == sender
                && e.payload["text"] == "CODE-BRAVO"
        })
        .count();
    check(
        copies == 1
            && !state
                .db
                .list::<Message>("project-message")?
                .iter()
                .any(|m| m.text == "FORBIDDEN"),
        "Incorrect sibling delivery or cross-project leak",
    )?;
    Ok(
        json!({"provider":provider.id,"installation":projects::support(provider).await?,
        "workerStatusAndPlan":true,"siblingCopies":copies,"multipleChoice":true,"sharedFolderIsolation":true,"selfDeliveryDenied":true}),
    )
}
