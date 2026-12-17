import icon from "@/assets/providers/opencode.svg";
import { adapterDescriptors } from "@/lib/bindings/adapter-descriptors";
import type { Adapter } from "../contract";
import { controlLabel, readAcpPlan } from "../acp";
const descriptor = adapterDescriptors.opencode;
export const opencode = {
  id: "opencode",
  descriptor,
  icon,
  behavior: {
    autoApproval: null,
    hiddenToolTitles: [],
    workers: {
      titleFromDescription: null,
      titleFromSpawnDescription: true,
      refreshProjectHistory: false,
      modelRestriction: null,
    },
    replay: { workerHistorySource: null, asyncQuestionMarker: null },
    questions: {
      companionMetadata: null,
      companionFields: [{ pattern: /^q\d+_custom$/, suffix: "_custom" }],
      previewMetadata: null,
      secretMetadata: null,
      titleMetadata: null,
      placeholderMessage: null,
    },
    tools: {
      icons: {
        execute: "code",
        mcp__opencode__execute: "code",
        mcp__opencode__subagent: "worker",
        subagenthandback: "handoff",
      },
      namePrefix: "mcp__opencode__",
      commandInput: null,
      descriptionInput: null,
      hiddenCommandInputs: ["timeout", "background", "workdir"],
      promptInput: null,
      pathInput: null,
      responseMetadata: null,
      imageResourceFilename: null,
      skillsViaCommand: null,
      skillReadTools: [],
      fileInput: null,
      codeTools: ["execute"],
      skillTools: [],
      messageTools: ["subagenthandback"],
      hideCompletedOutput: ["subagenthandback"],
      hideAsyncOutput: [],
    },
  },
  controlLabel: (control) => controlLabel(descriptor, control),
  readPlan: (request) => readAcpPlan(request, descriptor.planApproval),
} satisfies Adapter<"opencode">;
