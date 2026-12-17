//! Attach a worker's existing conversation; never create a replacement worker.
use crate::{
    acp::{Rpc, Sink},
    adapters,
    types::*,
};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Arc, time::Duration};

#[derive(Default)]
pub struct Activity {
    pub sessions: HashMap<String, Vec<ActiveSubagent>>,
}

impl Activity {
    // Keep the live roster independent of transcript loading and eviction.
    pub fn observe(
        &mut self,
        session: &str,
        kind: &str,
        payload: &Value,
        record: Option<&SubagentRecord>,
    ) -> Option<&[ActiveSubagent]> {
        if kind == "disconnected" {
            return self.sessions.remove(session).map(|_| &[][..]);
        }
        let (child, status, reported) = match kind {
            "session/update" => {
                let update = &payload["update"];
                let state = &update["state"];
                (
                    update["sessionId"].as_str()?,
                    state["type"].as_str().or_else(|| state["state"].as_str()),
                    true,
                )
            }
            "child_status" => (
                payload["childId"].as_str()?,
                payload["state"].as_str(),
                false,
            ),
            "child_disconnected" => (payload["childId"].as_str()?, Some("idle"), false),
            _ => return None,
        };
        if child.is_empty() {
            return None;
        }
        let matches_child = |worker: &ActiveSubagent| {
            same_worker(&worker.session_id, child) || same_worker(child, &worker.session_id)
        };
        let old = self
            .sessions
            .get(session)
            .and_then(|list| list.iter().find(|w| matches_child(w)));
        // An attachment can close or fail while the parent still reports work.
        if !reported && old.is_some_and(|w| w.reported) {
            return None;
        }
        // A title-only announcement can rename a running worker, but cannot
        // turn a local follow-up into parent-reported activity.
        let reported = if status.is_some() {
            reported
        } else {
            old?.reported
        };
        let status = status.or_else(|| old.map(|w| w.status.as_str()))?;
        if worker_status_is_active(status) {
            let worker = ActiveSubagent {
                session_id: old.map_or(child, |w| &w.session_id).into(),
                parent_id: record.map_or_else(|| session.into(), |r| r.parent_id.clone()),
                title: record.map_or_else(|| "Subagent".into(), |r| r.title.clone()),
                description: record.and_then(|r| r.description.clone()),
                status: status.into(),
                reported,
            };
            if old == Some(&worker) {
                return None;
            }
            let workers = self.sessions.entry(session.into()).or_default();
            if let Some(current) = workers.iter_mut().find(|w| matches_child(w)) {
                *current = worker;
            } else {
                workers.push(worker);
            }
            return Some(workers);
        }
        if !matches!(
            status,
            "idle" | "completed" | "error" | "failed" | "cancelled" | "interrupted"
        ) {
            return None;
        }
        old?;
        let workers = self.sessions.get_mut(session)?;
        workers.retain(|w| !matches_child(w));
        if workers.is_empty() {
            self.sessions.remove(session);
        }
        Some(self.sessions.get(session).map_or(&[], Vec::as_slice))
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

    fn update(activity: &mut Activity, id: &str, state: &str) -> Vec<String> {
        let payload = json!({"update":{"sessionId":id,"state":{"type":state}}});
        activity
            .observe("chat", "session/update", &payload, None)
            .unwrap()
            .iter()
            .map(|w| w.session_id.clone())
            .collect()
    }

    #[test]
    fn publishes_every_change_until_the_last_worker_finishes() {
        let mut activity = Activity::default();
        assert_eq!(update(&mut activity, "first", "working"), ["first"]);
        assert_eq!(
            update(&mut activity, "second", "running"),
            ["first", "second"]
        );
        assert!(activity
            .observe("chat", "turn_complete", &json!({}), None)
            .is_none());
        assert_eq!(
            update(&mut activity, "first:generation:2", "idle"),
            ["second"]
        );
        assert_eq!(
            update(&mut activity, "second", "requires_action"),
            ["second"]
        );
        assert_eq!(activity.sessions["chat"][0].status, "requires_action");
        assert!(update(&mut activity, "second", "completed").is_empty());
        assert!(activity.sessions.is_empty());

        update(&mut activity, "third", "working");
        assert!(activity
            .observe("chat", "disconnected", &json!({}), None)
            .unwrap()
            .is_empty());
        assert!(activity.sessions.is_empty());
    }

    #[test]
    fn local_failures_do_not_end_reported_activity() {
        let mut activity = Activity::default();
        update(&mut activity, "worker", "working");
        for status in ["working", "error", "idle"] {
            let payload = json!({"childId":"worker","state":status});
            assert!(activity
                .observe("chat", "child_status", &payload, None)
                .is_none());
        }
        let disconnect = json!({"childId":"worker"});
        assert!(activity
            .observe("chat", "child_disconnected", &disconnect, None)
            .is_none());
        assert_eq!(activity.sessions["chat"].len(), 1);
        assert!(update(&mut activity, "worker", "completed").is_empty());
    }

    #[test]
    fn losing_an_attachment_ends_its_local_followup() {
        let mut activity = Activity::default();
        let payload = json!({"childId":"worker","state":"working"});
        let worker = SubagentRecord {
            session_id: "worker".into(),
            parent_id: "parent".into(),
            title: "Review".into(),
            description: None,
            state: json!({}),
            capabilities: json!({}),
        };
        let workers = activity
            .observe("chat", "child_status", &payload, Some(&worker))
            .unwrap();
        assert_eq!(workers[0].title, "Review");
        assert_eq!(workers[0].parent_id, "parent");
        let rename = json!({"update":{"sessionId":"worker"}});
        let renamed = SubagentRecord {
            title: "Check API".into(),
            ..worker
        };
        let workers = activity
            .observe("chat", "session/update", &rename, Some(&renamed))
            .unwrap();
        assert_eq!(workers[0].title, "Check API");
        assert!(activity
            .observe("chat", "session/update", &rename, Some(&renamed))
            .is_none());
        assert!(activity
            .observe("chat", "child_disconnected", &payload, None)
            .unwrap()
            .is_empty());
        assert!(activity.sessions.is_empty());
    }
}
