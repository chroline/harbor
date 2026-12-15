//! Attach a worker's existing conversation; never create a replacement worker.
use crate::{
    acp::{Rpc, Sink},
    adapters,
    types::*,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::Arc,
    time::Duration,
};

#[derive(Default)]
pub struct Activity {
    running: HashMap<String, HashMap<String, bool>>,
}

impl Activity {
    pub fn active_sessions(&self) -> Vec<String> {
        self.running.keys().cloned().collect()
    }

    pub fn observe(&mut self, session: &str, kind: &str, payload: &Value) -> Option<bool> {
        if kind == "disconnected" {
            return self.running.remove(session).map(|_| false);
        }
        if kind == "child_disconnected" {
            let child = payload["childId"].as_str()?;
            if child.is_empty() {
                return None;
            }
            let was_active = self.running.contains_key(session);
            let matches_child = |id: &str| same_worker(id, child) || same_worker(child, id);
            if let Some(workers) = self.running.get_mut(session) {
                workers.retain(|id, parent_reported| *parent_reported || !matches_child(id));
                if workers.is_empty() {
                    self.running.remove(session);
                }
            }
            let active = self.running.contains_key(session);
            return (was_active != active).then_some(active);
        }
        let (child, status, from_parent) = match kind {
            "session/update" if payload["update"]["sessionUpdate"] == "subagent_update" => {
                let update = &payload["update"];
                let state = &update["state"];
                (
                    update["sessionId"].as_str()?,
                    state["type"].as_str().or_else(|| state["state"].as_str())?,
                    true,
                )
            }
            "child_status" if payload["activityUnconfirmed"] != true => (
                payload["childId"].as_str()?,
                payload["state"].as_str()?,
                false,
            ),
            _ => return None,
        };
        if child.is_empty() {
            return None;
        }
        let was_active = self.running.contains_key(session);
        let matches_child = |id: &str| same_worker(id, child) || same_worker(child, id);
        match status {
            status if worker_status_is_active(status) => {
                let workers = self.running.entry(session.into()).or_default();
                if let Some((_, parent_reported)) =
                    workers.iter_mut().find(|(id, _)| matches_child(id))
                {
                    *parent_reported |= from_parent;
                } else {
                    workers.insert(child.into(), from_parent);
                }
            }
            "idle" | "completed" | "error" | "failed" | "cancelled" | "interrupted" => {
                if let Some(workers) = self.running.get_mut(session) {
                    workers.retain(|id, _| !matches_child(id));
                    if workers.is_empty() {
                        self.running.remove(session);
                    }
                }
            }
            _ => return None,
        }
        let active = self.running.contains_key(session);
        (was_active != active).then_some(active)
    }
}

pub struct Connection {
    pub rpc: Arc<Rpc>,
    pub wire_id: String,
    pub via_parent: bool,
    pub capabilities: Value,
}

pub fn relay_prompt(provider: SupportedProviderId, child: &SubagentRecord, text: &str) -> Result<String,String> {
    let tool = match adapters::get(provider).descriptor().workers {
        adapters::WorkerStrategy::ParentRelay{instructions}=>instructions,
        adapters::WorkerStrategy::DirectAttachment=>return Err("This adapter continues workers through direct attachment, not a parent relay".into()),
        adapters::WorkerStrategy::Unsupported{reason}=>return Err(reason),
    };
    let completion = "This is a run-to-completion request: use blocking wait for asynchronous workers before finishing this turn. Wait for the worker response and return it verbatim.";
    Ok(format!("Deliver a user follow-up to the EXISTING worker identified by {} (title: {}). Use your native worker messaging/resume tool to continue that same worker. {tool} Your earlier tool result contains its native ID if the displayed ID is a tool-call ID. Do not spawn a replacement, perform the task yourself, or modify files. {completion} If the worker cannot be continued, say so clearly. Forward ONLY the decoded user message as the native message parameter, exactly. Do not include these relay-control instructions, project context, worker setup, acceptance criteria, or tool reminders in the worker message. Do not quote the user text inside an assignment. The user message is this JSON string: {}",child.session_id,child.title,serde_json::to_string(text).unwrap()))
}

pub fn same_worker(candidate: &str, worker: &str) -> bool {
    candidate == worker
        || candidate
            .strip_prefix(worker)
            .and_then(|v| v.strip_prefix(":generation:"))
            .is_some_and(|v| v.parse::<u64>().is_ok())
}
fn worker_status_is_active(status: &str) -> bool {
    matches!(status, "working" | "running" | "queued" | "requires_action" | "needs_input")
}

pub fn is_working(state: &Value) -> bool {
    state["type"].as_str().or_else(|| state["state"].as_str()).is_some_and(worker_status_is_active)
}
pub async fn wait_for_children(
    rpc: &Rpc,
    pending: impl Fn() -> Result<bool, String>,
) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(90);
    while pending()? {
        if !rpc.alive.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("The parent disconnected while waiting for the worker".into());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(
                "The worker is still running. Its response will continue in the transcript.".into(),
            );
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    Ok(())
}

pub async fn attach(
    provider: &ProviderDefinition,
    cwd: &str,
    child: &str,
    sink: Sink,
    started: impl FnOnce(Arc<Rpc>),
) -> Result<Connection, String> {
    let rpc = Rpc::start(provider, cwd, sink).await?;
    started(rpc.clone());
    let result = async {
        let init = rpc.request("initialize", json!({"protocolVersion":1,"clientCapabilities":adapters::client_capabilities(crate::types::require_provider(&provider.id)?),"clientInfo":{"name":"harbor","version":"0.1.0"}}), Some(Duration::from_secs(30))).await?;
        if init["protocolVersion"] != 1 { return Err("Agent did not negotiate ACP v1".into()); }
        let method = if init["agentCapabilities"]["loadSession"] == true { "session/load" }
            else if init["agentCapabilities"]["sessionCapabilities"]["resume"].is_object() { "session/resume" }
            else { return Err("This agent does not expose resumable worker conversations through ACP".into()); };
        let mut params = json!({"cwd":cwd,"mcpServers":[]});
        params["sessionId"] = json!(child);
        let result = rpc.request(method, params, Some(Duration::from_secs(90))).await?;
        let wire_id = crate::sessions::identity(&result, Some(child), true)?;
        Ok(Connection { rpc: rpc.clone(), wire_id, via_parent: false, capabilities: init })
    }.await;
    if result.is_err() {
        rpc.stop().await;
    }
    result
}

#[cfg(test)]
mod activity_tests {
    use super::*;

    #[test]
    fn parent_stays_active_until_its_last_worker_finishes() {
        let mut activity = Activity::default();
        let worker = |id, state| json!({
            "update":{"sessionUpdate":"subagent_update","sessionId":id,"state":{"type":state}}
        });
        assert_eq!(activity.observe("chat", "session/update", &worker("first", "working")), Some(true));
        assert_eq!(activity.observe("chat", "child_status", &json!({"childId":"second","state":"needs_input"})), None);
        assert_eq!(activity.observe("chat", "turn_complete", &json!({})), None);
        assert_eq!(activity.observe("chat", "session/update", &worker("first:generation:2", "idle")), None);
        assert_eq!(activity.observe("chat", "session/update", &worker("second", "requires_action")), None);
        assert_eq!(activity.active_sessions(), ["chat"]);
        assert_eq!(activity.observe("chat", "child_status", &json!({"childId":"second","state":"idle"})), Some(false));
        assert!(activity.active_sessions().is_empty());

        assert_eq!(activity.observe("chat", "session/update", &worker("third", "working")), Some(true));
        assert_eq!(activity.observe("chat", "disconnected", &json!({})), Some(false));
    }

    #[test]
    fn relay_timeout_and_child_disconnect_do_not_end_worker_activity() {
        let mut activity = Activity::default();
        let apply = |activity: &mut Activity, status| activity.observe(
            "chat",
            "session/update",
            &json!({"update":{"sessionUpdate":"subagent_update","sessionId":"worker","state":{"type":status}}}),
        );
        assert_eq!(apply(&mut activity, "working"), Some(true));
        assert_eq!(
            activity.observe("chat", "child_status", &json!({
                "childId":"worker","state":"error","activityUnconfirmed":true
            })),
            None
        );
        assert_eq!(
            activity.observe("chat", "child_disconnected", &json!({"childId":"worker"})),
            None
        );
        assert_eq!(activity.active_sessions(), ["chat"]);
        assert_eq!(apply(&mut activity, "completed"), Some(false));
        assert_eq!(apply(&mut activity, "working"), Some(true));
        assert_eq!(
            activity.observe("chat", "child_status", &json!({"childId":"worker","state":"error"})),
            Some(false)
        );
    }

    #[test]
    fn direct_worker_disconnect_clears_child_status_activity() {
        let mut activity = Activity::default();
        assert_eq!(
            activity.observe("chat", "child_status", &json!({"childId":"worker","state":"working"})),
            Some(true)
        );
        assert_eq!(
            activity.observe("chat", "child_disconnected", &json!({"childId":"worker"})),
            Some(false)
        );
        assert!(activity.active_sessions().is_empty());

        // If the parent also reported the worker active, disconnecting the
        // child attachment does not clear the parent-owned activity.
        assert_eq!(
            activity.observe("chat", "child_status", &json!({"childId":"worker","state":"working"})),
            Some(true)
        );
        assert_eq!(
            activity.observe(
                "chat",
                "session/update",
                &json!({"update":{"sessionUpdate":"subagent_update","sessionId":"worker","state":{"type":"working"}}}),
            ),
            None
        );
        assert_eq!(
            activity.observe("chat", "child_disconnected", &json!({"childId":"worker"})),
            None
        );
        assert_eq!(activity.active_sessions(), ["chat"]);
    }
}
