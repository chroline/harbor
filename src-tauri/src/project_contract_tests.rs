//! Exercise the same launch and session policies as connect, without accounts.
use crate::{
    acp,
    adapters::{self, contract::ProjectQuestions, SupportedProviderId::*},
    projects,
};
use serde_json::{json, Value};
use tokio::process::Command;

fn env(command: &Command, name: &str) -> Option<Value> {
    command
        .as_std()
        .get_envs()
        .find(|(key, _)| *key == name)
        .map(|(_, value)| serde_json::from_str(value.unwrap().to_str().unwrap()).unwrap())
}

#[test]
fn every_provider_installs_both_project_roles_on_create_and_reconnect() {
    for &id in adapters::IDS {
        let adapter = adapters::get(id);
        let provider = adapter.descriptor().provider();
        let mut caps = json!({"loadSession":true,"promptCapabilities":{"embeddedContext":true}});
        match id {
            Codex | Claude => caps["sessionCapabilities"]["systemPrompt"] = json!({}),
            Antigravity => caps["_meta"]["antigravity"]["systemPrompt"]["append"] = json!(true),
            OpenCode | Grok => {}
        }
        let policy = adapter.project_orchestration();
        assert_eq!(
            policy.execution_mode,
            if id == OpenCode { "build" } else { "default" }
        );
        assert_eq!(
            matches!(policy.questions, ProjectQuestions::Mcp),
            matches!(id, Codex | Claude)
        );
        for lead in [true, false] {
            let role = projects::role(lead);
            let server = json!({"name":"harbor_project","command":"harbor","args":["--harbor-project-tools"],"env":[
                {"name":"HARBOR_AGENT_ROLE","value":if lead {"orchestrator"} else {"worker"}},
                {"name":"HARBOR_AGENT_TOKEN","value":"secret-test-token"}]});
            let mut command = Command::new(&provider.command);
            let rules = acp::configure_project_command(
                &mut command,
                &provider.args,
                adapter.project_orchestration().setup,
                &server,
                lead,
            )
            .unwrap();
            let args: Vec<_> = command
                .as_std()
                .get_args()
                .map(|a| a.to_str().unwrap())
                .collect();
            assert!(!args.join(" ").contains("secret-test-token"));
            match id {
                Codex => {
                    let config = env(&command, "CODEX_CONFIG").unwrap();
                    assert_eq!(
                        config["mcp_servers"]["harbor_project"]["env"]["HARBOR_AGENT_TOKEN"],
                        "secret-test-token"
                    );
                    if lead {
                        assert_eq!(config["features"]["multi_agent"], false);
                    }
                }
                Claude => assert!(args.is_empty()),
                Grok => {
                    assert_eq!(&args[..2], ["--rules", role]);
                    assert_eq!(args.contains(&"--no-subagents"), lead);
                    assert!(args.ends_with(&["agent", "stdio"]));
                }
                OpenCode => {
                    let config = env(&command, "OPENCODE_CONFIG_CONTENT").unwrap();
                    let path = config["instructions"]
                        .as_array()
                        .unwrap()
                        .last()
                        .unwrap()
                        .as_str()
                        .unwrap();
                    assert_eq!(std::fs::read_to_string(path).unwrap(), role);
                    let permissions = env(&command, "OPENCODE_PERMISSION");
                    if lead {
                        assert_eq!(permissions.unwrap()["task"], "deny");
                    } else {
                        assert!(permissions.is_none());
                    }
                }
                Antigravity => {
                    if lead {
                        let dir = rules.as_ref().unwrap().path();
                        assert_eq!(
                            args,
                            [
                                "acp",
                                "--add-dir",
                                dir.to_str().unwrap(),
                                "--agent",
                                "harbor-project-lead"
                            ]
                        );
                        let file = std::fs::read_to_string(
                            dir.join(".agents/agents/harbor-project-lead.md"),
                        )
                        .unwrap();
                        assert!(
                            file.contains("excludeDefaultComponents: true") && file.contains(role)
                        );
                        assert!(!file.contains("invoke_subagent"));
                    } else {
                        assert_eq!(args, ["acp"]);
                    }
                }
            }
            for load in [false, true] {
                let mut params = json!({"cwd":"/tmp","mcpServers":[],"_meta":{"keep":true}});
                if load {
                    params["sessionId"] = json!("saved");
                }
                projects::configure_session(&policy, &mut params, &caps, role, lead, &server)
                    .unwrap();
                assert_eq!(params["_meta"]["keep"], true);
                assert_eq!(params.get("sessionId").is_some(), load);
                assert_eq!(
                    params["mcpServers"],
                    if id == Codex {
                        json!([])
                    } else {
                        json!([server])
                    }
                );
                match id {
                    Claude | Codex => {
                        assert_eq!(params["systemPrompt"]["content"][0]["text"], role);
                        assert_eq!(params["systemPrompt"]["mode"], "append");
                        if id == Claude {
                            let denied =
                                &params["_meta"]["claudeCode"]["options"]["disallowedTools"];
                            assert_eq!(
                                denied
                                    .as_array()
                                    .is_some_and(|a| a.contains(&json!("Agent"))
                                        && a.contains(&json!("Task"))),
                                lead
                            );
                        }
                    }
                    Antigravity => assert_eq!(
                        params["_meta"]["antigravity"]["systemPrompt"]["append"],
                        role
                    ),
                    OpenCode | Grok => assert!(params.get("systemPrompt").is_none()),
                }
            }
            let path = rules.as_ref().map(|dir| dir.path().to_owned());
            drop(rules);
            assert!(path.is_none_or(|path| !path.exists()));
        }
    }
}

#[test]
fn project_connections_refuse_missing_delivery_recovery_or_role_support() {
    for &id in adapters::IDS {
        let policy = adapters::get(id).project_orchestration();
        let configure = |caps: Value| {
            projects::configure_session(
                &policy,
                &mut json!({}),
                &caps,
                projects::ORCHESTRATOR,
                true,
                &json!({}),
            )
        };
        assert!(configure(json!({"loadSession":true}))
            .unwrap_err()
            .contains("attributed"));
        assert!(
            configure(json!({"promptCapabilities":{"embeddedContext":true}}))
                .unwrap_err()
                .contains("reopen")
        );
        let result = configure(
            json!({"promptCapabilities":{"embeddedContext":true},"sessionCapabilities":{"resume":{}}}),
        );
        assert_eq!(result.is_err(), matches!(id, Claude | Codex | Antigravity));
    }
}

#[test]
fn every_registered_provider_has_matching_live_project_evidence() {
    let reports: Vec<Value> =
        serde_json::from_str(include_str!("../../docs/project-acceptance.json")).unwrap();
    assert_eq!(reports.len(), adapters::IDS.len());
    for &id in adapters::IDS {
        let proof = reports
            .iter()
            .find(|row| row["provider"] == id.as_str())
            .unwrap_or_else(|| panic!("Missing live project evidence for {id:?}"));
        let (adapter, runtime) = adapters::get(id).project_orchestration().tested_versions;
        assert_eq!(proof["adapterVersion"], adapter);
        assert_eq!(proof["nativeVersion"], runtime);
        assert_eq!(proof["instructionVersion"], projects::INSTRUCTION_VERSION);
        for field in ["toolsDiscovered", "ordinaryChild"] {
            assert_eq!(proof[field], true, "{id:?} {field}");
        }
        for direction in ["workerToLead", "leadToWorker"] {
            for field in [
                "questionCancelledBySteer",
                "steeredBeforeQueuedHuman",
                "senderReturnedWithoutWaiting",
            ] {
                assert_eq!(proof[direction][field], true, "{id:?} {direction} {field}");
            }
            for field in ["agentCopies", "humanCopies"] {
                assert_eq!(proof[direction][field], 1, "{id:?} {direction} {field}");
            }
        }
        for field in [
            "introductionOnce",
            "contextRefreshed",
            "leadAnswered",
            "workerInherited",
            "busyFreshRejected",
            "roleEnforced",
            "listedBothRoles",
            "workerStopped",
            "createAndSendIdempotent",
        ] {
            assert_eq!(proof["project"][field], true, "{id:?} {field}");
        }
        for field in [
            "restoredWorker",
            "freshPreservedHistory",
            "staleFamilyDenied",
            "staleReplacementDenied",
            "workspaceMove",
            "sharedWorkspacePreserved",
        ] {
            assert_eq!(proof["recovery"][field], true, "{id:?} {field}");
        }
        assert_eq!(proof["recovery"]["interrupted"], 2);
        assert_eq!(proof["recovery"]["cancelled"], 1);
        assert_eq!(proof["recovery"]["resumedCopies"], 1);
        assert_eq!(proof["recovery"]["deletedConversations"], 3);
        for field in [
            "exactImageBytesPreserved",
            "childPreviewPersisted",
            "returnedImageBytesPreserved",
            "parentPreviewPersisted",
            "describedBackgroundAndShape",
        ] {
            assert_eq!(proof["image"][field], true, "{id:?} {field}");
        }
        for section in ["project", "image"] {
            assert!(proof[section]["model"]
                .as_str()
                .is_some_and(|model| !model.is_empty()));
        }
        assert!(proof["image"]["extraTextMessages"].is_u64());
        assert_eq!(proof["peers"]["siblingCopies"], 1);
        for field in [
            "workerStatusAndPlan",
            "multipleChoice",
            "sharedFolderIsolation",
            "selfDeliveryDenied",
        ] {
            assert_eq!(proof["peers"][field], true, "{id:?} {field}");
        }
        assert_eq!(proof["nativeSubagents"], 0);
        assert_eq!(proof["questionAnswer"], "HARBOR-ANSWER-42");
        assert!(proof["childModelSwitch"].is_string());
        assert_eq!(proof["redispatched"], false);
        assert!(proof["messagesAfterRestart"].as_u64().unwrap() >= 5);
        for field in [
            "assignmentReply",
            "followup",
            "humanAttachment",
            "restoredHumanAttachment",
        ] {
            assert_eq!(proof["copies"][field], 1, "{id:?} {field}");
        }
    }
}
