//! Google Antigravity speaks ACP natively through `agy acp`.
//!
//! Verified against Google Antigravity CLI 1.5.23 (`agy acp`):
//! - Advertises `model`, `thought_level`, and `mode` (`default`, `accept-edits`,
//!   `auto`, `plan`) along with matching ACP modes and `session/fork`.
//! - Writes a plan artifact in Plan mode with no `switch_mode` permission
//!   request, so plan approval is not a provider contract.
//! - Questions use standard `elicitation/create` forms with `q<N>` / `q<N>_other`
//!   fields.
//! - Native subagents (`invoke_subagent`) do not publish structured child
//!   session identities over ACP, so worker continuation is unsupported.
use super::contract::*;
use crate::types::SupportedProviderId;
use serde_json::Value;
pub struct Antigravity;
pub(crate) const ACP_ARGS: &[&str] = &["acp"];
impl Adapter for Antigravity {
    fn project_orchestration(&self) -> ProjectOrchestration {
        crate::projects::communication(SupportedProviderId::Antigravity)
    }
    fn descriptor(&self) -> AdapterDescriptor {
        AdapterDescriptor {
            id: SupportedProviderId::Antigravity,
            name: "Google Antigravity".into(),
            command: "agy".into(),
            args: ACP_ARGS.iter().map(|arg| (*arg).into()).collect(),
            native_command: "agy".into(),
            install_hint: "Install the Google Antigravity CLI (agy) from https://antigravity.google, then run agy acp --login".into(),
            color: "mint".into(),
            transport: Transport::AcpV1,
            workers: WorkerStrategy::Unsupported {
                reason: "Google Antigravity does not publish structured worker session identities over ACP".into(),
            },
            plan_approval: PlanApprovalContract::Unsupported {
                reason: "Google Antigravity leaves Plan by switching the advertised Mode; it sends no plan approval request".into(),
            },
            control_labels: vec![],
            native_plan_extension: FeatureSupport::Unsupported {
                reason: "Uses advertised ACP modes; no native plan extension required".into(),
            },
            native_handoff: FeatureSupport::Unverified {
                reason: "Only exact provider/version round trips in this adapter may enable handoff".into(),
            },
        }
    }
    fn extra_path_entries(&self, _: &std::path::Path) -> Vec<std::path::PathBuf> {
        // agy installs into ~/.local/bin, which setup_path already prepends.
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
            reason: "Google Antigravity uses advertised ACP modes".into(),
        }
    }
    fn fork_protocol(&self) -> Capability<&'static dyn ForkProtocol> {
        Capability::Supported(&ACP_FORK)
    }
    fn native_resume_args(&self, session: &str) -> Capability<Vec<String>> {
        Capability::Supported(vec!["--resume".into(), session.into()])
    }
    fn handoff(&self, c: &HandoffContext<'_>) -> HandoffAssessment {
        // Not yet verified with a live ACP-to-terminal-to-ACP round trip.
        super::handoff_result(c, false)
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
