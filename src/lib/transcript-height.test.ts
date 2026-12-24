import { expect, it } from "vitest";
import { estimateTurnHeight, type EstimableTranscriptGroup } from "./transcript-height";

const msg = (
  role: "user" | "assistant",
  text: string,
  id = `${role}-1`,
): EstimableTranscriptGroup => ({
  type: "message",
  entry: {
    type: "message",
    sequence: 1,
    message: {
      id,
      streamId: id,
      sequence: 1,
      role,
      text,
      timestamp: 1,
    },
  },
});

it("estimates taller turns for long replies than short turns", () => {
  const shortTurn = estimateTurnHeight(
    [msg("user", "Hi"), msg("assistant", "Done.")],
    new Set(),
    {},
  );
  const longTurn = estimateTurnHeight(
    [
      msg("user", "Audit tracing"),
      msg("assistant", "Detailed verification line.\n".repeat(40)),
    ],
    new Set(),
    {},
  );
  expect(shortTurn).toBeGreaterThanOrEqual(72);
  expect(longTurn).toBeGreaterThan(shortTurn + 600);
});

it("counts a mermaid fence once as a diagram block instead of adding its source lines", () => {
  const shortDiagram = [
    "```mermaid",
    "flowchart TD",
    "A --> B",
    "```",
  ].join("\n");
  const tallSourceDiagram = [
    "```mermaid",
    "flowchart TD",
    ...Array.from({ length: 20 }, (_, i) => `N${i} --> N${i + 1}`),
    "```",
  ].join("\n");
  expect(
    estimateTurnHeight([msg("assistant", tallSourceDiagram)], new Set(), {}),
  ).toBe(
    estimateTurnHeight([msg("assistant", shortDiagram)], new Set(), {}),
  );
});
