import icon from "@/assets/providers/grok.svg";
import { adapterDescriptors } from "@/lib/bindings/adapter-descriptors";
import type { Adapter } from "../contract";
import { controlLabel, readAcpPlan } from "../acp";
const descriptor = adapterDescriptors.grok;
export const grokBuild = {
  id: "grok",
  descriptor,
  icon,
  behavior: {
    autoApproval: null,
    hiddenToolTitles: [],
    workers: {
      titleFromDescription: null,
      refreshProjectHistory: false,
      modelRestriction: null,
    },
    replay: { workerHistorySource: null, asyncQuestionMarker: null },
    questions: {
      companionMetadata: null,
      companionFields: [],
      previewMetadata: null,
      secretMetadata: null,
      titleMetadata: null,
      placeholderMessage: null,
    },
    tools: {
      icons: {},
      namePrefix: null,
      commandInput: null,
      descriptionInput: null,
      hiddenCommandInputs: [
        "variant",
        "is_background",
        "block_until_ms",
        "timeout",
        "timeout_ms",
        "persistent",
        "run_in_background",
      ],
      promptInput: null,
      pathInput: null,
      responseMetadata: null,
      imageResourceFilename: null,
      skillsViaCommand: null,
      skillReadTools: [],
      fileInput: null,
      codeTools: [],
      skillTools: [],
      messageTools: [],
      hideCompletedOutput: [],
      hideAsyncOutput: [],
    },
  },
  controlLabel: (control) => controlLabel(descriptor, control),
  readPlan: (request) => readAcpPlan(request, descriptor.planApproval),
} satisfies Adapter<"grok">;
