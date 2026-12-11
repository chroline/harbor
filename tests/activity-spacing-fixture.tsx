import { createRoot } from "react-dom/client";
import { SubagentCard } from "../src/components/AgentTrace";
import { ChatScroller } from "../src/components/ChatScroller";
import { ChatTranscript } from "../src/components/ChatTranscript";
import type { TimelineEntry } from "../src/lib/protocol";
import "../src/styles.css";

document.documentElement.classList.add("dark");
const titles = [
  "Write pure logic modules in TypeScript",
  "Read rest of project-workspace",
  "Read settings page",
];
const entries: TimelineEntry[] = [
  {
    type: "message",
    sequence: 1,
    message: {
      id: "prompt",
      sequence: 1,
      streamId: "root",
      role: "user",
      text: "Update the workspace.",
    },
  },
  {
    type: "message",
    sequence: 2,
    message: {
      id: "progress",
      sequence: 2,
      streamId: "root",
      role: "assistant",
      text: "Shared styles and the section wrapper are ready.",
    },
  },
  ...titles.map((title, index): TimelineEntry => ({
    type: "tool",
    sequence: index + 3,
    tool: {
      id: `spacing-${index}`,
      title,
      name: "Bash",
      kind: "execute",
      status: "completed",
      content: [],
      sessionId: "root",
      rawInput: null,
      rawOutput: null,
      sequence: index + 3,
    },
  })),
];
const showReviewers = new URLSearchParams(location.search).has("reviewers");
const reviewerEntries: TimelineEntry[] = [
  entries[0],
  ...["A", "B"].map((reviewer, index): TimelineEntry => ({
    type: "subagent",
    sequence: index + 2,
    worker: {
      sessionId: reviewer,
      parentId: "root",
      title: `Review share image change (${reviewer})`,
      description: "general-purpose",
      state: { type: "running" },
      capabilities: null,
    },
  })),
  {
    type: "message",
    sequence: 4,
    message: {
      id: "review-progress",
      sequence: 4,
      streamId: "root",
      role: "assistant",
      text: "Both reviewers are running.",
    },
  },
];
createRoot(document.getElementById("root")!).render(
  <main
    style={{
      padding: "24px 36px",
      width: "700px",
      height: "400px",
      display: "flex",
    }}
  >
    <ChatScroller ready onScrollPosition={() => {}} minimapItems={[]}>
      <ChatTranscript
        entries={showReviewers ? reviewerEntries : entries}
        working
        renderSubagent={(worker) => (
          <SubagentCard worker={worker} onOpen={() => {}} />
        )}
        renderTool={() => <p>Tool output</p>}
      />
    </ChatScroller>
  </main>,
);
