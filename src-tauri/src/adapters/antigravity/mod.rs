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
use std::path::{Path, PathBuf};
pub struct Antigravity;
pub(crate) const ACP_ARGS: &[&str] = &["acp"];

/// Session artifact/scratch root (`~/.gemini/antigravity-cli/brain/<session-id>`).
/// Only valid session identifiers are accepted so path segments cannot escape.
pub(crate) fn brain_dir(home: &Path, sid: &str) -> Option<PathBuf> {
    if sid.is_empty()
        || !sid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return None;
    }
    Some(home.join(".gemini/antigravity-cli/brain").join(sid))
}
impl Adapter for Antigravity {
    fn configure_text_generation(
        &self,
        command: &mut tokio::process::Command,
        args: &[String],
    ) -> Result<(), String> {
        command.args(args).args(["--sandbox", "--include-default-customizations=false"]);
        Ok(())
    }
    fn project_orchestration(&self) -> ProjectOrchestration {
        ProjectOrchestration {
            tested_versions: ("1.5.29", "1.5.29"),
            setup: ProjectSetup::Session {
                configure: project_session,
                command: Some(project_agent),
            },
            questions: ProjectQuestions::Harbor,
            execution_mode: "default",
        }
    }
    fn runtime(&self) -> RuntimeContract {
        RuntimeContract {
            native_runtime: NativeRuntime::Direct,
            turn_status_metadata: TurnStatusMetadata::BareOrNamespaced,
            turn_notifications: None,
            worker_notifications: None,
            normalize_initialize: None,
            async_questions: None,
            native_questions: None,
            terminal_without_args: None,
            session_files: Some(|home, _, id| brain_dir(home, id)),
        }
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
            scheduled_wait: ScheduledWaitContract::BlockingTimer {
                tool_name: "schedule".into(),
                seconds_field: "DurationSeconds".into(),
            },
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::message_images;

    #[test]
    fn resolves_session_brain_images_without_allowing_escapes() {
        let root_dir = std::env::current_dir()
            .unwrap()
            .join(format!(".harbor-antigravity-image-test-{}", std::process::id()));
        std::fs::create_dir_all(&root_dir).unwrap();
        let home = root_dir.canonicalize().unwrap();
        let workspace = home.join("workspace");
        let sid = "1177300d-67c0-4fb8-93fa-89c4ab8c8b46";
        let brain = brain_dir(&home, sid).unwrap();
        let shots = brain.join("scratch/shots");
        std::fs::create_dir_all(&workspace).unwrap();
        std::fs::create_dir_all(&shots).unwrap();
        let shot = shots.join("before-dark-01-changes.png");
        std::fs::write(&shot, b"\x89PNG\r\n\x1a\n").unwrap();

        let other = brain_dir(&home, "other-session").unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let other_shot = other.join("secret.png");
        std::fs::write(&other_shot, b"\x89PNG\r\n\x1a\n").unwrap();

        let result = std::panic::catch_unwind(|| {
            assert_eq!(
                message_images::resolve(&workspace, Some(&brain), shot.to_str().unwrap()).unwrap(),
                shot
            );
            assert_eq!(
                message_images::resolve(
                    &workspace,
                    Some(&brain),
                    &format!("../.gemini/antigravity-cli/brain/{sid}/scratch/shots/before-dark-01-changes.png"),
                )
                .unwrap(),
                shot
            );
            assert!(
                message_images::resolve(&workspace, Some(&brain), other_shot.to_str().unwrap())
                    .is_err()
            );
            assert!(
                message_images::resolve(
                    &workspace,
                    Some(&brain),
                    "../.gemini/antigravity-cli/brain/other-session/secret.png",
                )
                .is_err()
            );
            assert!(brain_dir(&home, "").is_none());
            assert!(brain_dir(&home, "../other").is_none());
            assert!(brain_dir(&home, "a/b").is_none());

            #[cfg(unix)]
            {
                let escape = shots.join("escape.png");
                std::os::unix::fs::symlink(&other_shot, &escape).unwrap();
                assert!(
                    message_images::resolve(&workspace, Some(&brain), escape.to_str().unwrap())
                        .is_err()
                );
                // A symlinked parent directory (e.g. ~/.gemini -> external drive) still works.
                let linked_home = home.join("linked-home");
                std::fs::create_dir_all(&linked_home).unwrap();
                std::os::unix::fs::symlink(home.join(".gemini"), linked_home.join(".gemini"))
                    .unwrap();
                let linked_brain = brain_dir(&linked_home, sid).unwrap();
                assert_eq!(
                    message_images::resolve(&workspace, Some(&linked_brain), shot.to_str().unwrap())
                        .unwrap(),
                    shot
                );
                // A symlinked session leaf directory is skipped without blocking temp screenshots.
                let temp = tempfile::tempdir().unwrap();
                let temp_shot = temp.path().join("temp.png");
                std::fs::write(&temp_shot, b"\x89PNG\r\n\x1a\n").unwrap();
                let linked_session = home.join("symlinked-session");
                std::os::unix::fs::symlink(&other, &linked_session).unwrap();
                assert!(message_images::resolve(
                    &workspace,
                    Some(&linked_session),
                    other_shot.to_str().unwrap()
                )
                .is_err());
                assert_eq!(
                    message_images::resolve(
                        &workspace,
                        Some(&linked_session),
                        temp_shot.to_str().unwrap()
                    )
                    .unwrap(),
                    temp_shot.canonicalize().unwrap()
                );
            }
        });
        std::fs::remove_dir_all(&root_dir).ok();
        result.unwrap();
    }
}

fn project_session(
    params: &mut Value,
    capabilities: &Value,
    instructions: &str,
) -> Result<(), String> {
    if capabilities["_meta"]["antigravity"]["systemPrompt"]["append"] != true {
        return Err("Update Antigravity to a version that supports appending project instructions.".into());
    }
    params["_meta"]["antigravity"]["systemPrompt"]["append"] = Value::from(instructions);
    params["_meta"]["antigravity"]["eagerMcpServers"] = serde_json::json!(["harbor_project"]);
    Ok(())
}

// An isolated additional directory supplies a main agent with an explicit
// tool list so native subagent tools stay disabled. Never edit the user's
// .agents directory or global permissions.
fn project_agent(
    command: &mut tokio::process::Command,
    lead: bool,
) -> Result<tempfile::TempDir, String> {
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let agents = dir.path().join(".agents/agents");
    std::fs::create_dir_all(&agents).map_err(|e| e.to_string())?;
    let (name, description) = if lead {
        ("harbor-project-lead", "Harbor project lead")
    } else {
        ("harbor-project-worker", "Harbor project worker")
    };
    let definition = format!(
        "---\nname: {name}\ndescription: {description}\nmainAgent: true\nsubagent: false\nexcludeDefaultComponents: true\ntools: [read_file, edit_file, write_file, run_command, manage_task, search_web]\n---\n{}\n",
        crate::projects::role(lead)
    );
    std::fs::write(agents.join(format!("{name}.md")), definition).map_err(|e| e.to_string())?;
    command.arg("--add-dir").arg(dir.path()).args(["--agent", name]);
    Ok(dir)
}
