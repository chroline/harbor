use serde_json::{json, Value};

pub(crate) const SDK_MESSAGE: &str = "_claude/sdkMessage";

// Claude Code uses these origins for cycles outside session/prompt.
const AUTONOMOUS_ORIGINS: &[&str] = &[
    "task-notification",
    "peer",
    "coordinator",
    "observer",
    "observer-activity",
];

pub(crate) fn configure_session(params: &mut Value) {
    params["_meta"]["claudeCode"]["emitRawSDKMessages"] = json!(sdk_message_filters());
}

pub(crate) fn sdk_message_filters() -> Vec<Value> {
    AUTONOMOUS_ORIGINS
        .iter()
        .map(|origin| json!({"type":"result","origin":origin}))
        .chain([json!({"type":"system","subtype":"session_state_changed"})])
        .collect()
}

pub(crate) fn turn_end_update(params: &Value) -> Option<Value> {
    let session_id = params["sessionId"].as_str().filter(|id| !id.is_empty())?;
    let message = &params["message"];
    let ended = match message["type"].as_str() {
        Some("result") => {
            let origin = message["origin"]["kind"].as_str()?;
            // Queued task notifications can produce zero-turn placeholders
            // before the actual follow-up starts.
            AUTONOMOUS_ORIGINS.contains(&origin)
                && (message["num_turns"].as_u64().is_some_and(|turns| turns > 0)
                    || message["is_error"] == true)
        }
        Some("system") => {
            message["subtype"] == "session_state_changed" && message["state"] == "idle"
        }
        _ => false,
    };
    ended.then(|| {
        json!({"sessionId":session_id,"update":{
            "sessionUpdate":"session_info_update","_meta":{"claude/turn":"idle"}
        }})
    })
}
