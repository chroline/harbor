//! Native steering: input joins the agent's running turn instead of cancelling it.
use crate::{adapters::contract::AsyncQuestions, project_agents, types::*, AppState, Rpc};
use serde_json::{json, Value};
use std::{
    sync::{atomic::Ordering, Arc},
    time::Duration,
};

/// Whether this chat steers natively: root chats whose agent advertises it.
pub fn supported(protocol: Option<&AsyncQuestions>, initialize: &Value, child: Option<&str>) -> bool {
    if child.is_some() {
        return false;
    }
    protocol.is_some_and(|protocol| (protocol.supports_steering)(initialize))
}

/// Delivers a steer, or a question answer, with the same recorded input as a prompt.
pub async fn deliver(
    state: &Arc<AppState>,
    session_id: String,
    text: String,
    files: Vec<PromptAttachment>,
    agent_message: Option<&project_agents::Message>,
    guard: tokio::sync::OwnedMutexGuard<()>,
    answer: Option<(Value, Value)>,
) -> Result<(), String> {
    let rpc = state.connection(&session_id).await?;
    let configuration_guard = rpc.configuration_lock.lock().await;
    let s: SessionRecord = state.db.get("session", &session_id)?;
    if s.mode != "gui" {
        return Err("Return to GUI mode first".into());
    }
    let prepared = crate::prepare_prompt(state, &s, &text, &files, agent_message).await?;
    rpc.grant_attachment_reads(&prepared.paths).await;
    state.idle_workers.cancel(&session_id);
    // A finished worker relay must not capture this chat's reply. While a
    // relayed turn runs, steering the root is refused before delivery.
    if !rpc.busy.load(Ordering::SeqCst) {
        state.relay_targets.lock().unwrap().remove(&session_id);
    }
    let previous_status = s.status.clone();
    crate::record_prompt(state, &s, &text, &prepared, false, agent_message)?;
    drop(configuration_guard);
    drop(guard);
    let result = send(state, &s, rpc.clone(), prepared.content, answer).await;
    // A failed steer keeps the chat's earlier status. A running Harbor prompt,
    // including a turn the steer started, owns its own status.
    if result.is_err() && !rpc.busy.load(Ordering::SeqCst) {
        state.update(&session_id, |s| if s.status == "working" { s.status = previous_status.clone(); })?;
    }
    if let Some(message) = agent_message {
        project_agents::delivery_status(&state.db, &message.id, if result.is_ok() {"delivered"} else {"interrupted"})?;
    }
    result
}

/// Steers `content` into the running turn. When none is running the agent
/// starts one with no prompt response, so Harbor follows it to completion.
/// An answered question is recorded before the chat's status is settled.
async fn send(state: &Arc<AppState>, session: &SessionRecord, rpc: Arc<Rpc>, content: Vec<Value>, answer: Option<(Value, Value)>) -> Result<(), String> {
    let protocol = rpc.runtime.async_questions.ok_or("This agent cannot steer")?;
    let thread = session.acp_session_id.clone().ok_or("Missing conversation ID")?;
    let previous_turn = latest_turn(protocol, &thread, &session.cwd).await?.map(|(id, _)| id);
    let steered = rpc.request(protocol.steering_method, json!({"sessionId":thread,"prompt":content}), Some(Duration::from_secs(30))).await?;
    // The steer was accepted, so settle its turn even if the answer can't be recorded.
    let recorded = match answer {
        Some((id, result)) => rpc.record_async_answer(id, result).await,
        None => Ok(()),
    };
    if (protocol.starts_new_turn)(&steered) {
        let generation = rpc.turn_generation.fetch_add(1, Ordering::SeqCst) + 1;
        rpc.busy.store(true, Ordering::SeqCst);
        state.update(&session.id, |s| s.status = "working".into())?;
        let (state, session_id) = (state.clone(), session.id.clone());
        tauri::async_runtime::spawn(async move { follow_turn(state, session_id, rpc, thread, previous_turn, generation).await; });
    } else if rpc.busy.load(Ordering::SeqCst) {
        // Joined Harbor's prompt. A self-started turn already reads working,
        // and its end may have landed while this request was in flight.
        let pending = !rpc.inbound.lock().await.is_empty();
        state.update(&session.id, |s| s.status = if pending {"needs_input"} else {"working"}.into())?;
    }
    recorded
}

async fn latest_turn(protocol: &'static AsyncQuestions, thread: &str, cwd: &str) -> Result<Option<(String, Option<String>)>, String> {
    let (thread, cwd) = (thread.to_owned(), std::path::PathBuf::from(cwd));
    tokio::task::spawn_blocking(move || (protocol.latest_turn)(&thread, &cwd)).await.map_err(|e| e.to_string())?
}

// Steering can race a completed turn and start a native background turn.
// Observe its real completion instead of leaving Harbor permanently busy.
async fn follow_turn(state: Arc<AppState>, session_id: String, rpc: Arc<Rpc>, thread: String, previous_turn: Option<String>, generation: u64) {
    let Some(protocol) = rpc.runtime.async_questions else { return; };
    loop {
        if !rpc.alive.load(Ordering::SeqCst) || rpc.turn_generation.load(Ordering::SeqCst) != generation { return; }
        let Some(session) = state.db.get::<SessionRecord>("session", &session_id).ok() else { return; };
        if let Ok(Some((turn, Some(reason)))) = latest_turn(protocol, &thread, &session.cwd).await {
            if previous_turn.as_deref() != Some(turn.as_str()) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::{get, SupportedProviderId};
    #[test]
    fn only_root_chats_whose_agent_advertises_steering_steer_natively() {
        let codex = get(SupportedProviderId::Codex).runtime().async_questions;
        let claude = get(SupportedProviderId::Claude).runtime().async_questions;
        let advertised = json!({"_meta":{"steering":{"supported":true}}});
        assert!(supported(codex, &advertised, None));
        assert!(!supported(codex, &json!({}), None));
        assert!(!supported(codex, &advertised, Some("worker")));
        assert!(!supported(claude, &advertised, None));
    }
}
