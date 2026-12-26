# Project orchestrators and Harbor-owned agents

Projects are ongoing areas of work. Each project has an active orchestrator conversation and a library under `.harbor/projects/<project-id>/` in its workspace. Multiple projects can share a workspace. Project creation records the initial instructions and starts an introductory agent turn. Reopening a project restores its conversation without submitting another prompt.

## Ordinary chat sessions

Children are ordinary Harbor sessions, linked to their Harbor parent (the orchestrator or another project subagent, to any depth) by nullable `parentSessionId`. Project association and `isOrchestrator` are separate fields. Each child owns its ACP connection, configuration, transcript, questions, approvals, direct human input, and ordinary prompt queue. Its model initially inherits its parent's selection; later model changes use normal chat controls and do not overwrite the project's default.

The project row shows **Working** while a worker or nested subagent in the current conversation is active, even with the worker tab closed. Requests for input from the lead take priority. Archived workers and previous conversations do not count toward this indicator. Project agents and their native subagents stay out of Projects, Pinned, and Workspaces even while running. Each project agent starts in the project workspace. Worktrees are created only through existing explicit controls.

Each project worker opens in a background tab alongside the lead, in creation order. Closing a worker tab hides it without stopping or archiving the conversation. Select the worker in **Tasks** to reopen the same chat. The lead stays available while switching workers.

**Tasks** shows top-level project workers as cards and nests child subagents (sub-subagents, sub-sub-subagents, and deeper descendants) inside expandable accordions on their parent card. Human messages, the lead’s conversation, and plans never create tasks. The sidebar also shows open pull requests. Tasks group into **Needs you**, **Working**, **Open pull requests**, **Finished** and **Stopped**, rolling up active or waiting descendant state so a parent card stays visible while its subagents are running or waiting on input. Select an assignment or nested subagent to open its chat alongside the list. The current assignment is highlighted. Search also finds nested subagents and PR numbers. Filter by **Active** or **PRs** to focus the list; agents sharing a branch share one PR entry.

## Tools and delivery

The orchestrator receives `harbor_project.create_agent`, `send_message`, `list_agents`, `ask_user`, and `stop_agent`. Children receive `create_agent`, `stop_agent` (scoped to child agents they created), `send_message`, `list_agents`, `update_task`, and their own `ask_user` question interface. Harbor asks the provider to disable native subagent delegation for project agents so all delegation uses Harbor project chats.

The MCP stdio process calls an authenticated loopback IPC server. Credentials identify the calling session; the backend independently checks its active project and role. Tools cannot address another project's agents or a previous orchestrator's family. Session stop revokes its credentials. Credentials are transport configuration, never transcript content.

`create_agent` atomically saves the ordinary session, its assignment, and a delivery receipt, then returns immediately. `send_message` atomically saves the actual message and receipt. Request identities make repeated IPC requests idempotent. Messages retain their sender, recipient, literal text, attachments, and delivery ID. `send_message` between an ancestor and its descendant (such as the lead and a worker, or a worker and its child subagent) invokes Steer immediately in either direction. It cancels pending questions. When the recipient's agent advertises native steering (Codex), the message joins the running turn immediately, or starts a turn if none is running, so goal-mode and other self-started turns continue uninterrupted. Otherwise Steer requests cancellation of the current turn, waits for the provider to release the conversation, then delivers the message ahead of ordinary waiting messages. Queued human messages remain intact. Explicit recovery pauses and transport safeguards still apply. A stalled cancellation can require reconnecting. A report wakes an idle parent or lead. Initial assignments and messages between non-ancestor peers use normal delivery.

Workers use `harbor_project.update_task` to set their own plain-language progress description (for example, `{"status":"Checking billing rules"}`). Task plans are not accepted. Updates are stored with the authenticated worker and survive chat messages and restarts. They do not send a message to the parent. Workers are prompted to update at the start of substantive work, frequently during work, at blockers and on completion. Timing depends on the model. Until an update arrives the card uses the worker title. Chat text and shell commands never populate the description. Provider-native subagents keep the metadata their provider supplies.

Agent inputs use the provider's embedded-context channel with a `harbor-agent-message://<sender>/<delivery>` resource. Harbor displays its stored author and content. Human inputs retain their human authorship and appear once, including attachments. Tool calls remain visible through the standard tool renderer. There are no receipt-generated bubbles, encrypted-message placeholders, parent-relay prompts, or synthetic answer summaries.

## Context and instructions

The library contains `index.md`, `decisions.md`, `current-state.md`, `orchestrator.md`, and `worker.md`. Initialization is lazy and create-only. Users can edit documents. Context previews, relative links, and editor opening use checked paths; symlinks cannot cross or alias project directories. Harbor does not modify repository-wide agent instruction files or `.gitignore`.

Role setup uses the provider's hidden instruction channel. Each prompt also carries a labeled versioned project-context block, separately from the displayed message. Events retain its instruction text/version for debugging. The orchestrator consults context, delegates product work, and curates sourced memory. Children perform their assignments, ask questions in their own chats, and report useful progress/results. Shared memory ownership is a workflow convention.

Previous orchestrator conversations are available through **Conversation history…** in the project's right-click menu. They are not rendered as nested agent rows.

**Start fresh conversation** preserves history and files, creates the replacement successfully before changing the pointer, and requires active agents to finish or stop. Workspace changes preserve existing conversations' directories and require a fresh orchestrator.

## Recovery and cutover

Database v5 transactionally adds default-null parent IDs and removes project-native worker projections and child-only replay events. Project files, orchestrator history, and unrelated chats remain. The transcript-cache version invalidates stale child projections. Generic native-worker support for unrelated ordinary chats remains independent of project orchestration.

Queued or dispatching agent messages become `interrupted` after process restart. Reconnect restores session identities and transcript ordering; it does not create agents or redispatch assignments. Interrupted messages appear in a paused queue for explicit recovery. Removing a queued delivery marks it cancelled so it cannot return after restart. Previously delivered messages are deduplicated by delivery ID.

Project deletion uses the existing ownership-aware archive and cleanup path for all associated ordinary sessions and owned worktrees. Shared workspace folders and worktrees with other consumers remain protected.

## Project provider contract

With Projects enabled in Settings, choose an installed agent in the composer before starting a project. Existing conversations retain their provider. Start a fresh conversation to change providers.

Each adapter declares a private role channel, project tool transport, question route, execution mode and tested versions. Every new or reconnected lead and worker must support attributed messages and reopening conversations. Harbor waits for that connection’s authenticated tool server to report a tool listing before accepting it. A failed connection leaves the previous lead in place. The provider check reports `available` for identifiable installations and `verified` for the tested versions with standard arguments. Other versions still have to pass the connection checks.

| Provider tested on December 16, 2026 | Private setup and project delegation controls | Question route |
| --- | --- | --- |
| Codex ACP 2.3.0, CLI 0.164.0 | ACP system prompt and process configuration with multi-agent features disabled | MCP |
| Claude Agent ACP 0.97.0, Claude Code 2.1.310 | ACP system prompt and disabled Agent, Task, TeamCreate and SendMessage tools | MCP |
| Grok Build 1.0.77 (50ca579fa996) | Static role rules and `--no-subagents` before the stdio command | Harbor |
| OpenCode 1.19.6 | Temporary instruction file and denied task permission. Plan switches to Build on project startup | Harbor |
| Antigravity 1.5.29 | Private system prompt extension and a temporary agent definition with an explicit tool list | Harbor |

Harbor supplies the static role privately at startup. The refreshed project context travels separately with each prompt. Project agents get native delegation restrictions so delegation stays on Harbor chats. Temporary role files live outside the workspace. OpenCode did not advertise MCP elicitation. Grok and Antigravity cancelled the MCP question before it reached the chat in live tests. These providers use the authenticated local connection to display the same form and return its answer to the waiting tool. Cancellation and disconnect also release the waiting tool.

## Verification

The [redacted results](project-acceptance.json) record one passing set of eight phases for each of the five installations above. The debug app used disposable workspaces, local accounts and real provider connections. The runner supplies test answers and one-time permissions. It also calls the same app operations the UI uses, including authenticated requests to exercise retries and actions a model should never attempt.

| Scope | What the checks require on **each** provider |
| --- | --- |
| Live project startup | Save instructions, see the requested introduction once without a human message, reopen the same conversation, list all five context documents, include a new marker in lead and worker inputs. |
| Live delegation | Discover tools, create an independent worker with the same provider, model and directory, see real tool calls, change the worker model independently, receive the worker’s report, send a literal follow-up and preserve a human file attachment with its author. |
| Live questions and cancellation | Answer free-text forms in both chats, return a choice to the asking worker, list the team, stop a worker with a pending question and verify the form was cancelled. |
| Live messaging | Send the selected answer to a sibling once. Have a worker publish its own status. In each direction between lead and worker, queue human input while the recipient has a question open, then steer from the other chat. Verify cancellation, priority and exactly one copy of each input with the right author. |
| Live images | Forward the bundled PNG through worker creation and back through messaging. Compare both payloads byte for byte, check one saved preview for each delivery and look for the background color and central shape in the report. |
| Live reconnect and recovery | Reconnect both conversations with their saved identities. Check that delivered messages remain single. Restart again with two held messages, verify they stay paused, remove one and explicitly resume the other once. Archive, restore and reconnect a worker. |
| App checks with live connections | Replay create and send requests with the same IDs. Reject worker creation and stopping by a worker, self-delivery, cross-project delivery in a shared folder, and fresh starts while busy. Replace the lead, preserve history, reject stale access and a stale replacement request. |
| App storage checks | Rename and move a project, retain instructions and old and new context, check the deletion inventory, remove three conversations and owned context, preserve both workspaces and another project’s files. |
| Browser simulation for every provider | Select the only installed provider, start and reopen a project, check one task after a human follow-up, switch and close worker tabs, reopen through Tasks, check the selected card has no inset stripe, preview context and request the editor, start fresh, create a second project and handle a startup error. The test asserts the selected provider on all four chats. |

### Limits and provider differences

| Provider | Project model tested | Image model tested | Provider-native workers inside an assignment | Native plan approval |
| --- | --- | --- | --- | --- |
| Codex | `gpt-6-luna` | Same | Parent relay | Supported |
| Claude Code | `sonnet` | Same | Parent relay | Supported |
| Grok Build | `grok-4.20-0309-non-reasoning` | Same | Direct attachment | Supported |
| OpenCode | `opencode/big-pickle` | `xai/grok-4.20-0309-non-reasoning` | Direct attachment | No approval request. Switch to Build. |
| Antigravity | `gemini-4-neon` | Same | No structured worker IDs for tracking or continuation | No approval request. Switch modes. |

- The last two columns describe the adapters’ separate native capabilities. The live checks exercise Harbor-created project workers. A worker inherits its lead’s provider. Creating a mixed-provider team within one conversation is unsupported. The lead requests native delegation restrictions and the creation check observed zero native children. Harbor cannot ensure a provider obeys private instructions or exposes every internal action.
- Codex rejected the configured default model on this account. OpenCode used clean settings with default plugins disabled. OpenCode’s default model forwarded the PNG but reported that it could not inspect images. Vision depends on the selected model and account. The icon check cannot establish precise recognition or accurate direction. Some Grok and OpenCode trials sent extra acknowledgments or repeated a tool call. One Grok trial used a native question instead of the requested project tool. Several simultaneous starts required retries. Codex’s automatic review initially blocked an image return when its source and destination were unclear. The test passed with the bundled icon identified and the originating parent ID specified. Delivery deduplication covers retries with the same identity. A new tool call can send another message.
- The connection check covers required capabilities and tool discovery. A version match cannot certify a custom command, credentials, settings, every model, or later provider versions. Selecting a model and switching back checks the setting, without running inference on every alternate model. Context checks establish delivery of updated instructions. They cannot guarantee an agent follows them or curates accurate notes.
- Automated tests cover context path protection, preference cleanup, migration, worktree ownership, task grouping, plan rendering, search, filtering, pull request grouping and retry behavior. No live pull requests, merges, external editor launches, native terminal round trips, nested provider workers, or destructive Git worktree operations were exercised across all five. Native terminal access has a separate compatibility check. The browser uses simulated app responses. A signed desktop build and full manual UI walkthrough for each agent remain unverified.
- Restart tests use separate processes and saved state. They do not simulate every possible crash between provider execution and local persistence. Historical signed-app checks below apply only to the versions and scenarios they name.

### Repeating the checks

Run `cargo test --manifest-path src-tauri/Cargo.toml` for the provider registry, both roles, missing capabilities, shared storage behavior and recorded results. Run `npm test` for the frontend suite. With Vite on port 1420, run `ego-browser nodejs < tests/project-orchestrators-browser.mjs` for the browser simulation.

Live runs use real account quota. Choose an authenticated executable for `codex`, `claude`, `grok`, `opencode` or `antigravity`. Harbor supplies its normal arguments. Set `HARBOR_SMOKE_MODEL` to select a model and `HARBOR_IMAGE_MODEL` to override it for images. The Codex run used `CODEX_CONFIG='{"model":"gpt-6-luna"}'`. OpenCode used a temporary empty `XDG_CONFIG_HOME` and `OPENCODE_DISABLE_DEFAULT_PLUGINS=1`. The runner may approve a one-time read of its own generated text attachment.

```sh
set -e
npm run prepare:worktrunk
cargo build --manifest-path src-tauri/Cargo.toml
export HARBOR_SMOKE_PROVIDER=claude
export HARBOR_SMOKE_COMMAND="$(command -v claude-agent-acp)"
base=$(mktemp -d /tmp/harbor-project-check.XXXXXX)
run_phase() {
  HARBOR_TEST_DATA_DIR="$base/harbor-owned-acceptance-$1" \
    HARBOR_AGENT_ACCEPTANCE="$2" src-tauri/target/debug/harbor
}
run_phase probe connect
for phase in create queue restart; do run_phase project "$phase"; done
if [ -n "${HARBOR_IMAGE_MODEL:-}" ]; then
  HARBOR_SMOKE_MODEL="$HARBOR_IMAGE_MODEL" run_phase image image
else
  run_phase image image
fi
run_phase lifecycle lifecycle
run_phase lifecycle recover
run_phase peers peers
node scripts/verify-project-agent.mjs "$base/harbor-owned-acceptance-probe" \
  "$base/harbor-owned-acceptance-project" "$base/harbor-owned-acceptance-image" \
  "$base/harbor-owned-acceptance-lifecycle" "$base/harbor-owned-acceptance-peers"
```

The verifier checks provider and version consistency, matching identities across restarts and the expected outcomes. Keep the raw databases, transcripts and logs private. Replace only the matching provider’s entry with the verifier’s output. The registry test checks that every provider has a matching, complete record. It does not rerun the external accounts or authenticate the origin of a hand-edited record.

### Historical Codex checks

These older checks predate automatic steering. The current queue test expects immediate steering in both directions between the lead and each worker.

Codex passed isolated live acceptance on October 28, 2026 using ACP 2.3.0 and Codex 0.164.0. The packaged application created an ordinary child with zero native subagents, delivered its real reply to resume the parent, changed the child model independently, displayed one literal parent message, accepted one direct human attachment, and answered the child's own question form. A second live phase held that question open while queuing an agent message and human input: the parent returned immediately, the question remained pending, and each queued input arrived once with the correct author. Process restart retained both session identities and all four agent deliveries, with no redispatch and one preserved human attachment input. The final signed main bundle also passed the busy-delivery phase in the same isolated database and a subsequent restart retained all five deliveries without redispatch. These are actual provider/application-service results, separate from browser fixtures. Native visual interaction was subsequently verified after the Mac was unlocked.

Local evidence for this run: `/tmp/harbor-owned-live-create3.log`, `/tmp/harbor-owned-live-queue.log`, and `/tmp/harbor-owned-live-restart.log`, `/tmp/harbor-owned-live-queue-final.log`, and `/tmp/harbor-owned-live-restart-final.log`. The isolated data path is recorded in `/tmp/harbor-owned-acceptance-path`.

Automated verification for this change: 166 Rust tests passed (11 opt-in tests skipped), 589 frontend tests passed, the production frontend build passed, and signed isolated macOS bundles built successfully. The browser fixture passed startup, ordinary-child navigation, fresh conversation, context access, and provider error handling; frontend component tests cover the shared sidebar menus. Filesystem and ownership-aware deletion behavior are covered by the Rust suites; native visual checks also passed after unlocking the Mac.

### Native UI and regular-app cutover (October 29, 2026)

Created `Owned chats UI verification` through the isolated packaged application's project dialog using the disposable QA workspace. Its introductory greeting appeared in the chat. The orchestrator created `UI child` through the visible Harbor MCP tool call and returned promptly. The child appeared only beneath the project, displayed a Needs you indicator, presented its own question form, received `UI-MARKER-20261029`, and sent that answer back as a labeled agent message. Direct human input appeared once under Your message and received `HUMAN-INPUT-OK`. Its right-click menu offered the standard pin/archive actions. The create-agent disclosure showed the real assignment and queued delivery receipt.

Quit and relaunched the regular signed Harbor app. Migration advanced its database from v4 to v5, retained all 42 existing session IDs and the existing project ID, removed all project-native worker records, and kept the project context files. Reopened the existing AI chat project and visually confirmed its conversation history and normal composer. No assignment was submitted to the regular project during this check. Closed the isolated QA app and left the regular updated app open.

### Original image forwarding (November 2, 2026)

`create_agent` and `send_message` accept `attachments: [{"reference": "latest"}]` to forward the caller's most recently received files, or an exact `harbor-attachment:` reference supplied with its prompt. Inline base64 remains supported. Harbor resolves references only from attachments already received by that session, validates storage containment and symlinks, and copies the original bytes into the ordinary recipient attachment pipeline. The child sees the image preview and the provider receives image content or its supported resource/link fallback. Legacy image metadata remains forwardable through `previewSource`.

Project role instructions now explicitly require forwarding the original relevant images rather than substituting descriptions. A separate instruction block exposes current file references without changing displayed user/agent message text. Context-only follow-ups can use `latest` without reuploading the screenshot.

An isolated signed-app live Codex acceptance forwarded an actual PNG through the orchestrator's create-agent call, compared the child's stored bytes to the original, verified preview metadata, and received the child's own visual inspection report. Evidence: `/tmp/harbor-image-forward-live.log`. Reproduce this isolated packaged-app check with `HARBOR_AGENT_ACCEPTANCE=image` and the standard dedicated acceptance data directory and authenticated ACP executable. Rust tests cover exact-byte forwarding, reference ownership, legacy images, later text-only follow-ups, file-link fallback, traversal/symlink rejection, and old inline payloads. The full Rust suite passed (169 tests, 11 opt-in tests skipped). Frontend attachment/image/protocol tests passed (56 tests).

### Human message ordering after reconnect (November 2, 2026)

A preserved project transcript reset its turn counter on reconnect. A new human input could reuse an earlier fallback stream key and inherit that earlier message's replay position, moving the new input above its preceding reply. Project/reconnected human inputs now use their durable event sequence as a stable stream identity; only explicitly identified native streams can reuse replay positions. Transcript cache v8 rebuilds prior cached projections from the saved event log.

Two reducer regressions cover chronological placement with attachments and preservation when reconnect provides no assistant replay. The relevant transcript/protocol/queue suites passed (76 tests). A separate local replay of the affected conversation's saved events confirmed the existing human message appears exactly once before its actual response, at its original persisted sequence. No human input was reconstructed or resent. Local verification receipt: `/tmp/harbor-missing-user-real-replay.log`.
