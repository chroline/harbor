//! Grok's fork is `x.ai/session/fork`, not ACP `session/fork`.
//! Wire schema: xai-org/grok-build, `session/fork.rs`.
//! The call copies the saved session and returns `newSessionId`. It does not
//! start that session, so the caller opens it through the normal load path.
use super::super::contract::*;
use serde_json::{json, Value};

#[derive(Debug)]
pub struct GrokFork;
pub static GROK_FORK: GrokFork = GrokFork;

impl ForkProtocol for GrokFork {
    fn method(&self) -> &'static str {
        "x.ai/session/fork"
    }
    fn request(&self, fork: &ForkRequest) -> Result<Value, String> {
        if fork.session_id.is_empty() || fork.cwd.is_empty() {
            return Err("A fork needs the source session and its working directory".into());
        }
        if !fork.mcp_servers.is_empty() {
            return Err(
                "Grok's session fork copies the saved session and has no MCP server field".into(),
            );
        }
        Ok(json!({
            "sourceSessionId": fork.session_id,
            "sourceCwd": fork.cwd,
            "newCwd": fork.cwd,
            "sessionKind": "fork",
        }))
    }
    fn forked_session(&self, response: &Value) -> Result<ForkedSession, String> {
        response["newSessionId"]
            .as_str()
            .filter(|id| !id.is_empty())
            .map(|session_id| ForkedSession {
                session_id: session_id.to_owned(),
                state: ForkedSessionState::Inactive,
            })
            .ok_or_else(|| "Fork response is missing newSessionId".into())
    }
}
