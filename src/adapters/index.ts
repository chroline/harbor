import type { SupportedProviderId } from "@/lib/bindings/SupportedProviderId";
import type { AdapterRegistry, FrontendBehavior, PlanReview } from "./contract";
import { antigravity } from "./antigravity";
import { claudeCode } from "./claude-code";
import { codex } from "./codex";
import { grokBuild } from "./grok-build";
import { opencode } from "./opencode";
export const adapters = {
  antigravity,
  claude: claudeCode,
  codex,
  grok: grokBuild,
  opencode,
} satisfies AdapterRegistry;
// Saved events can predate provider labels. Apply only recognized wire formats
// when interpreting those events, using the same rules as live conversations.
export const recordedBehaviors: readonly FrontendBehavior[] = Object.values(
  adapters,
).map((adapter) => adapter.behavior);

export function isRecordedAsyncQuestion(meta: Record<string, unknown>) {
  return recordedBehaviors.some(
    ({ replay }) =>
      replay.asyncQuestionMarker !== null &&
      meta[replay.asyncQuestionMarker] === true,
  );
}
export const DEFAULT_ADAPTER_ID = "codex" satisfies SupportedProviderId;
export function isAdapterId(id: string): id is SupportedProviderId {
  return Object.hasOwn(adapters, id);
}
export function getAdapter<Id extends SupportedProviderId>(
  id: Id,
): (typeof adapters)[Id] {
  return adapters[id];
}
/** Only legacy records/presentation boundaries may hold raw, unsupported IDs. */
export function findAdapter(id: string) {
  return isAdapterId(id) ? getAdapter(id) : undefined;
}
export function readPlan(
  request: unknown,
  provider?: SupportedProviderId,
): PlanReview | undefined {
  if (provider) return getAdapter(provider).readPlan(request);
  // Old request snapshots did not carry provider identity. Interpret only a
  // unique declared contract; ambiguous approvals keep their generic UI.
  const matches = Object.values(adapters).flatMap((adapter) => {
    const plan = adapter.readPlan(request);
    return plan ? [plan] : [];
  });
  return matches.length === 1 ? matches[0] : undefined;
}
