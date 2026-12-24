import icon from "@/assets/providers/antigravity.svg";
import { adapterDescriptors } from "@/lib/bindings/adapter-descriptors";
import type { Adapter } from "../contract";
import { controlLabel, readAcpPlan } from "../acp";
const descriptor = adapterDescriptors.antigravity;
export const antigravity = {
  id: "antigravity",
  descriptor,
  icon,
  behavior: {
    autoApproval: {
      argument: "--dangerously-skip-permissions",
      restartHint: "Applies the next time Harbor starts Antigravity.",
    },
    hiddenToolTitles: [],
    workers: {
      titleFromDescription: null,
      refreshProjectHistory: false,
      modelRestriction: null,
    },
    replay: { workerHistorySource: null, asyncQuestionMarker: null },
    questions: {
      companionMetadata: null,
      companionFields: [{ pattern: /^q\d+_other$/, suffix: "_other" }],
      previewMetadata: null,
      secretMetadata: null,
      titleMetadata: null,
      placeholderMessage: null,
    },
    tools: {
      icons: { invoke_subagent: "worker", call_mcp_tool: "integration" },
      namePrefix: null,
      commandInput: "CommandLine",
      descriptionInput: "toolSummary",
      hiddenCommandInputs: [
        "BypassSandbox",
        "WaitMsBeforeAsync",
        "NotificationTimeoutSeconds",
        "IsDaemon",
      ],
      promptInput: "Prompt",
      pathInput: "Path",
      responseMetadata: null,
      imageResourceFilename: null,
      skillsViaCommand: null,
      skillReadTools: ["read_file"],
      fileInput: {
        start: "StartLine",
        end: "EndLine",
        hiddenInputs: ["ByteOffset", "ImageOptions"],
        binaryImageReceipt:
          /^Showing binary file of type image\/(?:png|jpe?g|gif|webp)(?:\s*\([^)\r\n]*\))?$/i,
        content: "Content",
        overwrite: "Overwrite",
        append: "Append",
        genericTitleVerbs: { read_file: "Read", write_file: "Write", edit_file: "Edit" },
      },
      codeTools: [],
      skillTools: [],
      messageTools: [],
      hideCompletedOutput: [],
      hideAsyncOutput: [],
    },
  },
  controlLabel: (control) => controlLabel(descriptor, control),
  readPlan: (request) => readAcpPlan(request, descriptor.planApproval),
} satisfies Adapter<"antigravity">;
