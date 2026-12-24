import type { AdapterDescriptor } from "@/lib/bindings/AdapterDescriptor";
import type { SupportedProviderId } from "@/lib/bindings/SupportedProviderId";
import type { ConfigOption } from "@/lib/protocol";

export type PermissionKind =
  "allow_once" | "allow_always" | "reject_once" | "reject_always";
export type PlanChoice = { id: string; label: string; kind: PermissionKind };
export type PlanReview = {
  text: string;
  implement: PlanChoice;
  revise: PlanChoice;
  extra: PlanChoice[];
};

export type ToolIconKind =
  | "write"
  | "edit"
  | "skill"
  | "code"
  | "integration"
  | "worker"
  | "handoff"
  | "result"
  | "search"
  | "message"
  | "wait";

export type FrontendBehavior = {
  autoApproval: { argument: string; restartHint: string } | null;
  hiddenToolTitles: readonly string[];
  workers: {
    titleFromDescription: string | null;
    titleFromSpawnDescription?: boolean;
    refreshProjectHistory: boolean;
    modelRestriction: string | null;
  };
  replay: {
    workerHistorySource: string | null;
    asyncQuestionMarker: string | null;
  };
  questions: {
    companionMetadata: { key: string; flag?: string; noteRole?: string } | null;
    companionFields: readonly {
      pattern: RegExp;
      suffix: string;
      title?: string;
    }[];
    previewMetadata: string | null;
    secretMetadata: string | null;
    titleMetadata: string | null;
    placeholderMessage: string | null;
  };
  tools: {
    icons: Readonly<Partial<Record<string, ToolIconKind>>>;
    namePrefix: string | null;
    commandInput: string | null;
    descriptionInput: string | null;
    hiddenCommandInputs: readonly string[];
    promptInput: string | null;
    pathInput: string | null;
    responseMetadata: string | null;
    imageResourceFilename: RegExp | null;
    skillsViaCommand: string | null;
    skillReadTools: readonly string[];
    fileInput: {
      start: string;
      end: string;
      hiddenInputs: readonly string[];
      binaryImageReceipt: RegExp | null;
      content: string;
      overwrite: string;
      append: string;
      genericTitleVerbs: Readonly<Partial<Record<string, string>>>;
    } | null;
    codeTools: readonly string[];
    skillTools: readonly string[];
    messageTools: readonly string[];
    hideCompletedOutput: readonly string[];
    hideAsyncOutput: readonly string[];
  };
};

/** Every frontend adapter must supply all hooks. Metadata/capabilities are
 * generated from the Rust registry; unknown provider wire data is validated. */
export interface Adapter<Id extends SupportedProviderId = SupportedProviderId> {
  readonly id: Id;
  readonly descriptor: Omit<AdapterDescriptor, "id"> & { id: Id };
  readonly icon: string;
  readonly behavior: FrontendBehavior;
  controlLabel(control: ConfigOption): string;
  readPlan(request: unknown): PlanReview | undefined;
}
export type AdapterRegistry = { [Id in SupportedProviderId]: Adapter<Id> };
