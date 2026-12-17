import icon from "@/assets/providers/claude.svg";
import { adapterDescriptors } from "@/lib/bindings/adapter-descriptors";
import type { Adapter } from "../contract";
import { controlLabel, readAcpPlan } from "../acp";
const descriptor = adapterDescriptors.claude;
export const claudeCode = {
  id: "claude",
  descriptor,
  icon,
  behavior: {
    autoApproval: null,
    hiddenToolTitles: [],
    workers: {
      titleFromDescription: "general-purpose",
      refreshProjectHistory: false,
      modelRestriction: null,
    },
    replay: { workerHistorySource: null, asyncQuestionMarker: null },
    questions: {
      companionMetadata: { key: "_askUserQuestionCustomAnswer" },
      companionFields: [],
      previewMetadata: "_claude/askUserQuestionOption",
      secretMetadata: null,
      titleMetadata: null,
      placeholderMessage: null,
    },
    tools: {
      icons: { skill: "skill", task: "worker", taskoutput: "result", toolsearch: "search" },
      namePrefix: null,
      commandInput: null,
      descriptionInput: null,
      hiddenCommandInputs: ["timeout", "run_in_background"],
      promptInput: null,
      pathInput: null,
      responseMetadata: "claudeCode",
      imageResourceFilename: null,
      skillsViaCommand: null,
      skillReadTools: [],
      fileInput: null,
      codeTools: [],
      skillTools: ["skill"],
      messageTools: [],
      hideCompletedOutput: [],
      hideAsyncOutput: ["agent", "task"],
    },
  },
  controlLabel: (control) => controlLabel(descriptor, control),
  readPlan: (request) => readAcpPlan(request, descriptor.planApproval),
} satisfies Adapter<"claude">;
