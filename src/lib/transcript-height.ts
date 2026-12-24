import type { TimelineEntry } from "./protocol";

export type EstimableTranscriptGroup =
  | { type: "message"; entry: Extract<TimelineEntry, { type: "message" }> }
  | { type: "subagent"; entry: Extract<TimelineEntry, { type: "subagent" }> }
  | { type: "activity"; id: string; entries: unknown[] };

function estimateTextHeight(text: string, maxLines?: number) {
  if (!text.trim()) return 0;
  let lines = 0;
  let extra = 0;
  let inMermaidFence = false;
  for (const rawLine of text.split("\n")) {
    const trimmed = rawLine.trim();
    if (inMermaidFence) {
      if (trimmed.startsWith("```")) inMermaidFence = false;
      continue;
    }
    if (!trimmed) {
      extra += 10;
      continue;
    }
    if (trimmed.startsWith("```mermaid")) {
      inMermaidFence = true;
      extra += 220;
      continue;
    }
    if (trimmed.startsWith("#")) extra += 14;
    lines += Math.max(1, Math.ceil(trimmed.length / 78));
    if (maxLines !== undefined && lines >= maxLines) return maxLines * 24;
  }
  return lines * 24 + extra;
}

export function estimateTurnHeight(
  turnGroups: EstimableTranscriptGroup[],
  expandedMessages: Set<string>,
  expandedActivities: Record<string, boolean>,
) {
  let height = 28;
  for (const group of turnGroups) {
    if (group.type === "activity") {
      height += 40;
      if (expandedActivities[group.id]) height += group.entries.length * 32;
      continue;
    }
    if (group.type === "subagent") {
      height += 64;
      continue;
    }
    const { message } = group.entry;
    if (message.planReview) {
      height += 220;
      continue;
    }
    const attachments = message.attachments ?? [];
    for (const file of attachments) {
      height += file.mimeType.startsWith("image/") ? 180 : 36;
    }
    if (message.role === "user") {
      const expanded = expandedMessages.has(message.id);
      height +=
        38 +
        (message.label ? 22 : 0) +
        Math.max(24, estimateTextHeight(message.text, expanded ? undefined : 3));
    } else {
      height += 16 + estimateTextHeight(message.text);
    }
  }
  return Math.max(72, Math.round(height));
}
