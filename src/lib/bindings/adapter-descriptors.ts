// Generated from Rust adapters::descriptors(); do not edit.
import type { AdapterDescriptor } from './AdapterDescriptor';
import type { SupportedProviderId } from './SupportedProviderId';
export const adapterDescriptors = {
  "antigravity": {
    "args": [
      "acp"
    ],
    "color": "mint",
    "command": "agy",
    "controlLabels": [],
    "id": "antigravity",
    "installHint": "Install the Google Antigravity CLI (agy) from https://antigravity.google, then run agy acp --login",
    "name": "Google Antigravity",
    "nativeCommand": "agy",
    "nativeHandoff": {
      "reason": "Only exact provider/version round trips in this adapter may enable handoff",
      "status": "unverified"
    },
    "nativePlanExtension": {
      "reason": "Uses advertised ACP modes; no native plan extension required",
      "status": "unsupported"
    },
    "planApproval": {
      "reason": "Google Antigravity leaves Plan by switching the advertised Mode; it sends no plan approval request",
      "status": "unsupported"
    },
    "scheduledWait": {
      "kind": "blocking_timer",
      "secondsField": "DurationSeconds",
      "toolName": "schedule"
    },
    "transport": "acp_v1",
    "workers": {
      "kind": "unsupported",
      "reason": "Google Antigravity does not publish structured worker session identities over ACP"
    }
  },
  "claude": {
    "args": [],
    "color": "peach",
    "command": "claude-agent-acp",
    "controlLabels": [],
    "id": "claude",
    "installHint": "npm install -g @agentclientprotocol/claude-agent-acp@0.97.0",
    "name": "Claude Code",
    "nativeCommand": "claude",
    "nativeHandoff": {
      "reason": "Claude Code native handoff is unverified: the tested CLI did not complete the ACP-to-terminal-to-ACP acceptance check. Continue in Chat or use a separate shell tab.",
      "status": "unsupported"
    },
    "nativePlanExtension": {
      "reason": "Uses advertised ACP modes and approvals; no native plan extension required",
      "status": "unsupported"
    },
    "planApproval": {
      "implementOptionId": "exit-plan-default",
      "reviseOptionId": "reject",
      "status": "implemented"
    },
    "scheduledWait": {
      "kind": "wakeup_receipt",
      "secondsField": "delaySeconds",
      "toolName": "ScheduleWakeup"
    },
    "transport": "acp_v1",
    "workers": {
      "instructions": "Use Claude SendMessage or Agent resume with the existing worker ID.",
      "kind": "parent_relay"
    }
  },
  "codex": {
    "args": [],
    "color": "mint",
    "command": "codex-acp",
    "controlLabels": [
      {
        "id": "mode",
        "label": "Permissions"
      }
    ],
    "id": "codex",
    "installHint": "npm install -g @agentclientprotocol/codex-acp@2.3.0",
    "name": "OpenAI Codex",
    "nativeCommand": "codex",
    "nativeHandoff": {
      "reason": "Only exact provider/version round trips in this adapter may enable handoff",
      "status": "unverified"
    },
    "nativePlanExtension": {
      "reason": "Uses advertised ACP modes and approvals; no native plan extension required",
      "status": "unsupported"
    },
    "planApproval": {
      "implementOptionId": "implement_plan",
      "reviseOptionId": "revise_plan",
      "status": "implemented"
    },
    "scheduledWait": {
      "kind": "unverified",
      "reason": "Scheduled waits have not been verified over Codex ACP."
    },
    "transport": "acp_v1",
    "workers": {
      "instructions": "Use Codex send_message/followup_task with the existing worker ID.",
      "kind": "parent_relay"
    }
  },
  "grok": {
    "args": [
      "--no-auto-update",
      "agent",
      "stdio"
    ],
    "color": "sand",
    "command": "grok",
    "controlLabels": [],
    "id": "grok",
    "installHint": "Install Grok Build: curl -fsSL https://x.ai/cli/install.sh | bash; then run grok login",
    "name": "Grok Build",
    "nativeCommand": "grok",
    "nativeHandoff": {
      "reason": "Only exact provider/version round trips in this adapter may enable handoff",
      "status": "unverified"
    },
    "nativePlanExtension": {
      "status": "implemented"
    },
    "planApproval": {
      "implementOptionId": "approved",
      "reviseOptionId": "cancelled",
      "status": "implemented"
    },
    "scheduledWait": {
      "kind": "unverified",
      "reason": "Scheduled waits have not been verified over Grok Build ACP."
    },
    "transport": "acp_v1",
    "workers": {
      "kind": "direct_attachment"
    }
  },
  "opencode": {
    "args": [
      "acp"
    ],
    "color": "mint",
    "command": "opencode",
    "controlLabels": [],
    "id": "opencode",
    "installHint": "Install OpenCode: curl -fsSL https://opencode.ai/install | bash; then run opencode auth login",
    "name": "OpenCode",
    "nativeCommand": "opencode",
    "nativeHandoff": {
      "reason": "Only exact provider/version round trips in this adapter may enable handoff",
      "status": "unverified"
    },
    "nativePlanExtension": {
      "reason": "Uses advertised ACP config options for Build and Plan; no native plan extension required",
      "status": "unsupported"
    },
    "planApproval": {
      "reason": "OpenCode leaves Plan by switching the advertised Session Mode to Build; it sends no plan approval request",
      "status": "unsupported"
    },
    "scheduledWait": {
      "kind": "unverified",
      "reason": "Scheduled waits have not been verified over OpenCode ACP."
    },
    "transport": "acp_v1",
    "workers": {
      "kind": "direct_attachment"
    }
  }
} satisfies { [Id in SupportedProviderId]: AdapterDescriptor & { id: Id } };
