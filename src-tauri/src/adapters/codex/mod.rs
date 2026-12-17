pub(crate) mod questions;
use super::contract::*;
use crate::types::SupportedProviderId;
use serde_json::{json, Value};
mod updates;
fn text_generation_config() -> Result<Value, String> {
    let mut configs = Vec::new();
    #[cfg(unix)]
    configs.push(std::path::PathBuf::from("/etc/codex/config.toml"));
    if let Some(dir) = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::home_dir().map(|dir| dir.join(".codex")))
    {
        configs.push(dir.join("config.toml"));
    }
    // Codex merges config tables. An empty map would leave inherited servers enabled.
    let mut servers = serde_json::Map::new();
    for path in configs {
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err("Could not read Codex tool settings for text generation".into()),
        };
        let config: toml::Table = toml::from_str(&text)
            .map_err(|_| "Could not parse Codex tool settings for text generation")?;
        if let Some(configured) = config.get("mcp_servers").and_then(toml::Value::as_table) {
            for name in configured.keys() {
                servers.insert(name.clone(), json!({"enabled": false}));
            }
        }
    }
    Ok(json!({
        "hooks": {},
        "mcp_servers": servers,
        "project_doc_max_bytes": 0,
        "tools": {
            "update_plan": {"enabled": false},
            "experimental_request_user_input": {"enabled": false}
        },
        "web_search": "disabled",
        "features": {
            "shell_tool": false,
            "apps": false,
            "plugins": false,
            "browser_use": false,
            "browser_use_external": false,
            "code_mode": false,
            "code_mode_only": false,
            "hooks": false,
            "image_generation": false,
            "view_image": false,
            "multi_agent": false,
            "multi_agent_v2": false,
            "multi_agent_v2_dynamic_tools": false,
            "skill_mcp_dependency_install": false,
            "skill_search": false,
            "sleep_tool": false,
            "tool_suggest": false,
            "default_mode_request_user_input": false
        },
        "suppress_unstable_features_warning": true
    }))
}

/// Keep project delegation on Harbor's tools for the lead. A project agent
/// inherits the same native subagent settings as an ordinary chat.
pub(crate) fn project_codex_config(existing: Option<&str>, server: Option<Value>) -> Result<Value, String> {
    let env = server.as_ref().and_then(|s| s["env"].as_array()).into_iter().flatten()
        .filter_map(|entry| Some((entry["name"].as_str()?.to_owned(), entry["value"].clone())))
        .collect::<serde_json::Map<_, _>>();
    let mut config: Value = existing
        .map(serde_json::from_str)
        .transpose()
        .map_err(|error| error.to_string())?
        .unwrap_or(json!({}));
    let object = config.as_object_mut().ok_or("CODEX_CONFIG must be an object")?;
    let features = object
        .entry("features")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("CODEX_CONFIG features must be an object")?;
    features.insert("default_mode_request_user_input".into(), json!(false));
    if env.get("HARBOR_AGENT_ROLE").and_then(Value::as_str) != Some("worker") {
        for key in ["multi_agent", "multi_agent_v2", "multi_agent_v2_dynamic_tools"] {
            features.insert(key.into(), json!(false));
        }
    }
    object.entry("suppress_unstable_features_warning").or_insert(json!(true));
    if let Some(server) = server {
        config["mcp_servers"]["harbor_project"] = serde_json::json!({
            "command": server["command"], "args": server["args"], "env": env, "tool_timeout_sec": 86400
        });
    }
    Ok(config)
}
fn project_environment(server: Option<Value>) -> Result<(&'static str, String), String> {
    let config = project_codex_config(std::env::var("CODEX_CONFIG").ok().as_deref(), server)?;
    Ok(("CODEX_CONFIG", config.to_string()))
}

static ASYNC_QUESTIONS: AsyncQuestions = AsyncQuestions {
    supports: |result| result["agentInfo"]["name"] == "@agentclientprotocol/codex-acp"
        && matches!(result["agentInfo"]["version"].as_str(), Some("2.1.1" | "2.3.0")),
    is_request: questions::is_async,
    load: questions::load,
    latest_turn: questions::latest_turn,
    answer_text: questions::answer_text,
    steering_method: "_session/steering",
    supports_steering: |initialize| initialize["_meta"]["steering"]["supported"] == true,
    starts_new_turn: |response| response["outcome"] == "startedNewTurn",
};

pub struct Codex;
impl Adapter for Codex {
    fn configure_text_generation(
        &self,
        command: &mut tokio::process::Command,
        args: &[String],
    ) -> Result<(), String> {
        command
            .args(args)
            .env("CODEX_CONFIG", text_generation_config()?.to_string())
            .env("INITIAL_AGENT_MODE", "read-only")
            .env_remove("DEFAULT_AUTH_REQUEST");
        Ok(())
    }
    fn project_orchestration(&self) -> ProjectOrchestration {
        ProjectOrchestration {
            tested_versions: ("@agentclientprotocol/codex-acp 2.3.0", "codex-cli 0.164.0"),
            setup: ProjectSetup::Environment(project_environment),
            questions: ProjectQuestions::Mcp,
            execution_mode: "default",
        }
    }
    fn runtime(&self) -> RuntimeContract {
        RuntimeContract {
            native_runtime: NativeRuntime::Bundled { override_variable: "CODEX_PATH", executable: Some("@openai/codex/bin/codex.js") },
            turn_status_metadata: TurnStatusMetadata::BareOrNamespaced,
            turn_notifications: None,
            worker_notifications: None,
            normalize_initialize: None,
            async_questions: Some(&ASYNC_QUESTIONS),
            native_questions: None,
            terminal_without_args: None,
            session_files: None,
        }
    }
    fn descriptor(&self) -> AdapterDescriptor {
        AdapterDescriptor {
            id: SupportedProviderId::Codex,
            name: "OpenAI Codex".into(),
            command: "codex-acp".into(),
            args: vec![],
            native_command: "codex".into(),
            install_hint: "npm install -g @agentclientprotocol/codex-acp@2.3.0".into(),
            color: "mint".into(),
            transport: Transport::AcpV1,
            scheduled_wait: ScheduledWaitContract::Unverified {
                reason: "Scheduled waits have not been verified over Codex ACP.".into(),
            },
            workers: WorkerStrategy::ParentRelay {
                instructions: "Use Codex send_message/followup_task with the existing worker ID."
                    .into(),
            },
            plan_approval: PlanApprovalContract::Implemented {
                implement_option_id: "implement_plan".into(),
                revise_option_id: "revise_plan".into(),
            },
            control_labels: vec![ControlLabel {
                id: "mode".into(),
                label: "Permissions".into(),
            }],
            native_plan_extension: FeatureSupport::Unsupported {
                reason:
                    "Uses advertised ACP modes and approvals; no native plan extension required"
                        .into(),
            },
            native_handoff: FeatureSupport::Unverified {
                reason:
                    "Only exact provider/version round trips in this adapter may enable handoff"
                        .into(),
            },
        }
    }
    fn extra_path_entries(&self, _: &std::path::Path) -> Vec<std::path::PathBuf> {
        vec![]
    }
    fn version_args(&self) -> &'static [&'static str] {
        &["--version"]
    }
    fn client_extensions(&self) -> ClientExtensions {
        ClientExtensions {
            text_file_reads: true,
            terminal_output: true,
            native_worker_sessions: true,
        }
    }
    fn plan_protocol(&self) -> Capability<&'static dyn PlanProtocol> {
        Capability::Unsupported {
            reason: "Codex uses ACP collaboration mode and permission messages".into(),
        }
    }
    fn fork_protocol(&self) -> Capability<&'static dyn ForkProtocol> {
        Capability::Supported(&ACP_FORK)
    }
    fn native_resume_args(&self, session: &str) -> Capability<Vec<String>> {
        Capability::Supported(vec!["resume".into(), session.into()])
    }
    fn handoff(&self, c: &HandoffContext<'_>) -> HandoffAssessment {
        if c.adapter_version == Some("@agentclientprotocol/codex-acp 2.3.0")
            && c.native_version == Some("codex-cli 0.164.0")
        {
            return HandoffAssessment{available:false,reason:"Codex ACP 2.3.0 / CLI 0.164.0 refused ACP reconnection with a session ownership lock after native exit in the round-trip test. Handoff is disabled for this pair; continue in Chat or use a separate shell tab.".into()};
        }
        super::handoff_result(
            c,
            c.provider.args.is_empty()
                && c.agent_name == Some("@agentclientprotocol/codex-acp")
                && c.agent_version == Some("2.1.1")
                && c.adapter_version == Some("@agentclientprotocol/codex-acp 2.1.1")
                && c.native_version == Some("codex-cli 0.154.0"),
        )
    }
    fn normalize_update(&self, payload: Value) -> Value {
        updates::normalize_update(payload)
    }
    fn forwarded_worker(&self, _: &str, _: &Value) -> Option<WorkerAnnouncement> {
        None
    }
    fn worker_announcements(&self, _: &str, _: &Value) -> Vec<WorkerAnnouncement> {
        vec![]
    }
}
