use super::contract::*;
use crate::types::SupportedProviderId;
use serde_json::Value;
pub(crate) mod turns;
const HANDOFF_REASON:&str="Claude Code native handoff is unverified: the tested CLI did not complete the ACP-to-terminal-to-ACP acceptance check. Continue in Chat or use a separate shell tab.";
pub struct ClaudeCode;
impl Adapter for ClaudeCode {
    fn text_generation_metadata(&self) -> Option<Value> {
        Some(serde_json::json!({
            "disableBuiltInTools": true,
            "claudeCode": {"options": {
                "tools": [], "settingSources": [], "strictMcpConfig": true,
                "allowDangerouslySkipPermissions": false
            }}
        }))
    }
    fn project_orchestration(&self) -> ProjectOrchestration {
        ProjectOrchestration {
            tested_versions: ("0.97.0", "2.1.310 (Claude Code)"),
            setup: ProjectSetup::Session {
                configure: project_session,
                lead_command: None,
            },
            questions: ProjectQuestions::Mcp,
            execution_mode: "default",
        }
    }
    fn runtime(&self) -> RuntimeContract {
        RuntimeContract {
            native_runtime: NativeRuntime::Bundled {
                override_variable: "CLAUDE_CODE_EXECUTABLE",
                executable: cfg!(all(target_os = "macos", target_arch = "aarch64"))
                    .then_some("@anthropic-ai/claude-agent-sdk-darwin-arm64/claude"),
            },
            turn_status_metadata: TurnStatusMetadata::BareOrNamespaced,
            turn_notifications: Some(TurnNotifications {
                configure_session: turns::configure_session,
                method: turns::SDK_MESSAGE,
                update: turns::turn_end_update,
            }),
            worker_notifications: None,
            normalize_initialize: None,
            async_questions: None,
            native_questions: None,
            terminal_without_args: None,
            session_files: None,
        }
    }
    fn descriptor(&self) -> AdapterDescriptor {
        AdapterDescriptor {
            id: SupportedProviderId::Claude,
            name: "Claude Code".into(),
            command: "claude-agent-acp".into(),
            args: vec![],
            native_command: "claude".into(),
            install_hint: "npm install -g @agentclientprotocol/claude-agent-acp@0.97.0".into(),
            color: "peach".into(),
            transport: Transport::AcpV1,
            scheduled_wait: ScheduledWaitContract::WakeupReceipt {
                tool_name: "ScheduleWakeup".into(),
                seconds_field: "delaySeconds".into(),
            },
            workers: WorkerStrategy::ParentRelay {
                instructions: "Use Claude SendMessage or Agent resume with the existing worker ID."
                    .into(),
            },
            plan_approval: PlanApprovalContract::Implemented {
                implement_option_id: "exit-plan-default".into(),
                revise_option_id: "reject".into(),
            },
            control_labels: vec![],
            native_plan_extension: FeatureSupport::Unsupported {
                reason:
                    "Uses advertised ACP modes and approvals; no native plan extension required"
                        .into(),
            },
            native_handoff: FeatureSupport::Unsupported {
                reason: HANDOFF_REASON.into(),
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
            terminal_output: false,
            native_worker_sessions: false,
        }
    }
    fn plan_protocol(&self) -> Capability<&'static dyn PlanProtocol> {
        Capability::Unsupported {
            reason: "Claude Code uses ACP mode/permission messages".into(),
        }
    }
    fn fork_protocol(&self) -> Capability<&'static dyn ForkProtocol> {
        Capability::Supported(&ACP_FORK)
    }
    fn native_resume_args(&self, session: &str) -> Capability<Vec<String>> {
        Capability::Supported(vec!["--resume".into(), session.into()])
    }
    fn handoff(&self, _: &HandoffContext<'_>) -> HandoffAssessment {
        HandoffAssessment {
            available: false,
            reason: HANDOFF_REASON.into(),
        }
    }
    fn normalize_update(&self, payload: Value) -> Value {
        payload
    }
    fn forwarded_worker(&self, _: &str, _: &Value) -> Option<WorkerAnnouncement> {
        None
    }
    fn worker_announcements(&self, _: &str, _: &Value) -> Vec<WorkerAnnouncement> {
        vec![]
    }
}

fn project_session(
    params: &mut Value,
    capabilities: &Value,
    instructions: &str,
    lead: bool,
) -> Result<(), String> {
    crate::projects::acp_role(params, capabilities, instructions)?;
    if lead {
        params["_meta"]["claudeCode"]["options"]["disallowedTools"] =
            serde_json::json!(["Agent", "Task", "TeamCreate", "SendMessage"]);
    }
    Ok(())
}
