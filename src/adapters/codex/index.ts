import icon from "@/assets/providers/codex.svg";
import { adapterDescriptors } from "@/lib/bindings/adapter-descriptors";
import type { Adapter } from "../contract";
import { controlLabel, readAcpPlan } from "../acp";
const descriptor = adapterDescriptors.codex;
export const codex = {
  id: "codex",
  descriptor,
  icon,
  behavior: {
    autoApproval: null,
    hiddenToolTitles: ["Guardian Review"],
    workers: {
      titleFromDescription: null,
      refreshProjectHistory: true,
      modelRestriction:
        "This native worker’s model is managed by its provider. Codex continuation does not support changing the worker model.",
    },
    replay: {
      workerHistorySource: "codex-native-history",
      asyncQuestionMarker: "harborCodexAsyncQuestion",
    },
    questions: {
      companionMetadata: {
        key: "codex",
        flag: "isOtherAnswer",
        noteRole: "user_note",
      },
      companionFields: [
        { pattern: /^question_\d+_custom$/, suffix: "_custom", title: "Other" },
      ],
      previewMetadata: null,
      secretMetadata: "codex",
      titleMetadata: "codex",
      placeholderMessage: "Codex needs your input to continue.",
    },
    tools: {
      icons: {
        spawn_agent: "worker",
        send_message: "message",
        followup_task: "message",
        wait_agent: "wait",
      },
      namePrefix: null,
      commandInput: null,
      descriptionInput: null,
      hiddenCommandInputs: [],
      promptInput: null,
      pathInput: null,
      responseMetadata: null,
      imageResourceFilename: /\.(?:png|jpe?g|gif|webp)(?:[?#].*)?$/i,
      skillsViaCommand: "exec_command",
      skillReadTools: ["exec_command"],
      fileInput: null,
      codeTools: [],
      skillTools: [],
      messageTools: ["spawn_agent", "send_message"],
      hideCompletedOutput: [],
      hideAsyncOutput: [],
    },
  },
  controlLabel: (control) => controlLabel(descriptor, control),
  readPlan: (request) => readAcpPlan(request, descriptor.planApproval),
} satisfies Adapter<"codex">;
