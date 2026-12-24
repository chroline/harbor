//! ACP session identity must survive reconnects without creating replacement chats.
use crate::{
    adapters::{self, contract::TurnStatusMetadata},
    types::{AgentCapabilities, SessionRecord},
};
use serde_json::{json, Value};

pub fn mark_disconnected(session: &mut SessionRecord) {
    if session.status != "error" {
        session.status = "disconnected".into();
    }
}

pub fn can_resume_with(acp_session_id: Option<&str>, caps: &AgentCapabilities) -> bool {
    acp_session_id.is_some_and(|id| !id.is_empty()) && (caps.load_session || caps.resume_session)
}

pub fn can_resume(session: &SessionRecord) -> bool {
    can_resume_with(session.acp_session_id.as_deref(), &session.capabilities)
}

pub fn request(
    session: &SessionRecord,
    caps: &AgentCapabilities,
    load: bool,
) -> Result<(&'static str, Value), String> {
    let mut params = json!({"cwd":session.cwd,"mcpServers":[]});
    if let Some(notifications) = adapters::resolve(&session.provider_id).ok()
        .and_then(|adapter| adapter.runtime().turn_notifications)
    {
        (notifications.configure_session)(&mut params);
    }
    if !load {
        return Ok(("session/new", params));
    }
    let id = session
        .acp_session_id
        .as_ref()
        .filter(|id| !id.is_empty())
        .ok_or("No saved ACP session ID")?;
    if !can_resume_with(Some(id), caps) {
        return Err(
            "This provider cannot reopen saved sessions. The transcript is preserved.".into(),
        );
    }
    let method = if caps.load_session {
        "session/load"
    } else {
        "session/resume"
    };
    params["sessionId"] = json!(id);
    Ok((method, params))
}
pub fn identity(response: &Value, saved: Option<&str>, load: bool) -> Result<String, String> {
    let returned = response
        .get("sessionId")
        .map(|value| {
            value
                .as_str()
                .filter(|id| !id.is_empty())
                .ok_or_else(|| "Agent returned an invalid conversation identity".to_string())
        })
        .transpose()?;
    if load {
        let saved = saved
            .filter(|id| !id.is_empty())
            .ok_or("No saved ACP session ID")?;
        if returned.is_some_and(|id| id != saved) {
            return Err("Agent returned a different conversation; reconnect was refused.".into());
        }
        Ok(saved.into())
    } else {
        returned
            .map(str::to_owned)
            .ok_or("Agent returned no session ID".into())
    }
}

/// A turn the agent is running with no Harbor `session/prompt` in flight.
/// Start is ordinary turn content, or an agent reporting `busy` on
/// `session_info_update` meta (`turn` or `<name>/turn`). End is that same meta
/// reporting `idle`. ACP has no other turn boundary once the prompt has returned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExternalTurn {
    Start,
    End,
}

pub fn external_turn(update: &Value, metadata: TurnStatusMetadata) -> Option<ExternalTurn> {
    let kind = update.get("sessionUpdate").and_then(|v| v.as_str())?;
    if kind == "session_info_update" {
        let meta = update.get("_meta").and_then(|v| v.as_object())?;
        for (key, value) in meta {
            let matches = match metadata {
                TurnStatusMetadata::BareOrNamespaced => key == "turn" || key.ends_with("/turn"),
            };
            if matches {
                return match value.as_str() {
                    Some("busy") => Some(ExternalTurn::Start),
                    Some("idle") => Some(ExternalTurn::End),
                    _ => None,
                };
            }
        }
        return None;
    }
    match kind {
        "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk" | "tool_call" => {
            Some(ExternalTurn::Start)
        }
        "tool_call_update"
            if matches!(update.get("status").and_then(|v| v.as_str()), Some("pending" | "in_progress")) =>
        {
            Some(ExternalTurn::Start)
        }
        _ => None,
    }
}

/// Harbor's in-flight session/prompt settles through its own response.
pub fn external_turn_status(
    current: &str,
    turn: ExternalTurn,
    own_prompt: bool,
) -> Option<&'static str> {
    if own_prompt {
        return None;
    }
    match turn {
        ExternalTurn::Start => matches!(current, "idle" | "completed").then_some("working"),
        ExternalTurn::End => (current == "working").then_some("completed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn disconnect_keeps_failed_chats_marked_as_errors() {
        let mut session: SessionRecord = serde_json::from_value(json!({
            "id":"chat","title":"Saved","providerId":"opencode","cwd":"/tmp",
            "status":"error","mode":"gui","createdAt":0,"updatedAt":0,
            "configOptions":[],"models":null,"modes":null,"capabilities":AgentCapabilities::default(),
            "draft":"","scrollTop":0,"reviewOpen":false,"archived":false,
            "error":"Internal service failure (-32603)"
        })).unwrap();
        mark_disconnected(&mut session);
        assert_eq!(session.status, "error");

        session.status = "disconnected".into();
        session.error = Some("Cancellation timed out; reconnect to continue.".into());
        mark_disconnected(&mut session);
        assert_eq!(session.status, "disconnected");

        session.status = "idle".into();
        session.error = Some("Selected model unavailable".into());
        mark_disconnected(&mut session);
        assert_eq!(session.status, "disconnected");
    }

    #[test]
    fn resume_never_replaces_identity() {
        assert_eq!(identity(&json!({}), Some("saved"), true).unwrap(), "saved");
        assert_eq!(
            identity(&json!({"sessionId":"saved"}), Some("saved"), true).unwrap(),
            "saved"
        );
        assert!(identity(&json!({"sessionId":"other"}), Some("saved"), true).is_err());
        assert!(identity(&json!({}), None, false).is_err());
        assert!(identity(&json!({}), None, true).is_err());
        for value in [json!(null), json!(42), json!("")] {
            assert!(identity(&json!({"sessionId":value}), Some("saved"), true).is_err());
        }
    }
    #[test]
    fn new_load_and_resume_use_advertised_methods_without_replacement() {
        let mut session: SessionRecord = serde_json::from_value(json!({
            "id":"chat","title":"Saved","providerId":"claude","cwd":"/tmp",
            "status":"disconnected","mode":"gui","createdAt":0,"updatedAt":0,
            "configOptions":[],"models":null,"modes":null,"capabilities":AgentCapabilities::default(),
            "draft":"Keep","scrollTop":0,"reviewOpen":false,"archived":false,"acpSessionId":"saved"
        })).unwrap();
        let mut caps = AgentCapabilities::default();
        let (method, params) = request(&session, &caps, false).unwrap();
        assert_eq!(method, "session/new");
        let filters = json!(crate::adapters::claude_code::turns::sdk_message_filters());
        assert_eq!(params["_meta"]["claudeCode"]["emitRawSDKMessages"], filters);
        assert!(request(&session, &caps, true).is_err());
        caps.resume_session = true;
        let (method, params) = request(&session, &caps, true).unwrap();
        assert_eq!(method, "session/resume");
        assert_eq!(params["sessionId"], "saved");
        assert_eq!(params["_meta"]["claudeCode"]["emitRawSDKMessages"], filters);
        caps.load_session = true;
        let (method, params) = request(&session, &caps, true).unwrap();
        assert_eq!(method, "session/load");
        assert_eq!(params["_meta"]["claudeCode"]["emitRawSDKMessages"], filters);
        session.provider_id = "codex".into();
        assert!(request(&session, &caps, true).unwrap().1.get("_meta").is_none());
        session.acp_session_id = Some(String::new());
        assert!(request(&session, &caps, true).is_err());
    }

    #[test]
    fn live_turn_content_is_work_and_a_turn_marker_ends_it() {
        assert_eq!(
            external_turn(&json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hi"}}), TurnStatusMetadata::BareOrNamespaced),
            Some(ExternalTurn::Start)
        );
        assert_eq!(
            external_turn(&json!({"sessionUpdate":"tool_call_update","status":"in_progress"}), TurnStatusMetadata::BareOrNamespaced),
            Some(ExternalTurn::Start)
        );
        assert_eq!(
            external_turn(&json!({"sessionUpdate":"tool_call_update","status":"completed"}), TurnStatusMetadata::BareOrNamespaced),
            None
        );
        assert_eq!(
            external_turn(&json!({"sessionUpdate":"session_info_update","_meta":{"opencode/turn":"idle"}}), TurnStatusMetadata::BareOrNamespaced),
            Some(ExternalTurn::End)
        );
        assert_eq!(
            external_turn(&json!({"sessionUpdate":"session_info_update","title":"Rename"}), TurnStatusMetadata::BareOrNamespaced),
            None
        );
        assert_eq!(
            external_turn(&json!({"sessionUpdate":"usage_update","used":1,"size":2}), TurnStatusMetadata::BareOrNamespaced),
            None
        );
        assert_eq!(external_turn_status("completed", ExternalTurn::Start, false), Some("working"));
        assert_eq!(external_turn_status("idle", ExternalTurn::Start, true), None);
        assert_eq!(external_turn_status("needs_input", ExternalTurn::Start, false), None);
        assert_eq!(external_turn_status("working", ExternalTurn::End, false), Some("completed"));
        assert_eq!(external_turn_status("working", ExternalTurn::End, true), None);
        assert_eq!(external_turn_status("needs_input", ExternalTurn::End, false), None);
    }
}
