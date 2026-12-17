// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatTranscript, groupActivity } from "./ChatTranscript";
import type { TimelineEntry, Tool } from "../lib/protocol";
import { emptyTranscript, reduceEvent, timeline } from "../lib/protocol";

vi.mock("../lib/store", () => ({ useStore: () => ({ setError: vi.fn() }) }));

beforeAll(() => {
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:attachment-preview"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  window.matchMedia = vi.fn().mockImplementation(() => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(cleanup);
const message = (
  sequence: number,
  role: "user" | "assistant" | "thought",
): TimelineEntry => ({
  type: "message",
  sequence,
  message: {
    id: `message-${sequence}`,
    streamId: "root",
    sequence,
    role,
    text: `${role} ${sequence}`,
    timestamp: sequence,
  },
});
const tool = (sequence: number, status = "completed"): TimelineEntry => ({
  type: "tool",
  sequence,
  tool: {
    id: `tool-${sequence}`,
    sequence,
    sessionId: "root",
    title: `Read file ${sequence}`,
    status,
    kind: "read",
    content: [],
    rawInput: null,
    rawOutput: null,
  },
});
const renderTool = (tool: Tool) => <span>{tool.title}</span>;
it("renders a replayed image as an image without exposing its data as message text", () => {
  const src =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS9sAAAAASUVORK5CYII=";
  const transcript = reduceEvent(emptyTranscript(), {
    sequence: 1,
    sessionId: "chat",
    timestamp: 1,
    kind: "session/update",
    payload: {
      sessionId: "root",
      update: {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: `Review this\n[screen.png](${src})` },
      },
    },
  });
  render(
    <ChatTranscript entries={timeline(transcript)} renderTool={renderTool} />,
  );
  expect(
    screen.getByRole("img", { name: "screen.png" }).getAttribute("src"),
  ).toBe(src);
  expect(screen.getByRole("button", { name: "Open screen.png" }).getAttribute("aria-haspopup")).toBe("dialog");
  expect(screen.getByTitle("screen.png")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Remove screen.png" }),
  ).toBeNull();
  const prompt = screen.getByLabelText("Your message");
  expect(prompt.textContent).toContain("Review this");
  expect(prompt.textContent).not.toContain("base64");
  expect(prompt.querySelector('[title="Review this"]')).toBeTruthy();
});
it("aligns user turns to the end and assistant turns to the start", () => {
  render(
    <ChatTranscript
      entries={[message(1, "user"), message(2, "assistant")]}
      renderTool={renderTool}
    />,
  );
  expect(screen.getByLabelText("Your message").getAttribute("data-align")).toBe(
    "end",
  );
  expect(
    screen.getByLabelText("Assistant message").getAttribute("data-align"),
  ).toBe("start");
});

it("leaves an idle chat empty when there are no messages or requests", () => {
  const { container } = render(
    <ChatTranscript entries={[]} renderTool={renderTool}>
      {false}
      {[]}
    </ChatTranscript>,
  );
  expect(container.querySelector(".chat-transcript")?.childElementCount).toBe(0);
});

it("keeps the project greeting and activity in the same column as later replies", () => {
  const view = render(
    <ChatTranscript entries={[]} working renderTool={renderTool} />,
  );
  expect(screen.getByRole("status").closest(".transcript-responses")).toBeTruthy();

  view.rerender(
    <ChatTranscript
      entries={[
        message(1, "assistant"),
        tool(2),
        message(3, "assistant"),
        message(4, "user"),
        message(5, "assistant"),
      ]}
      renderTool={renderTool}
    />,
  );
  const columns = view.container.querySelectorAll(".transcript-responses");
  expect(columns).toHaveLength(2);
  expect(columns[0].querySelectorAll(".transcript-assistant")).toHaveLength(2);
  expect(columns[0].querySelector(".transcript-activity")).toBeTruthy();
  expect(columns[1].textContent).toContain("assistant 5");
  expect(view.container.querySelectorAll(".transcript-prompt-header")).toHaveLength(1);
});

it("toggles each user message independently and preserves expansion during updates", () => {
  const entries = [
    message(1, "user"),
    message(2, "assistant"),
    message(3, "user"),
  ];
  const view = render(
    <ChatTranscript entries={entries} renderTool={renderTool} />,
  );
  const [first, second] = screen.getAllByRole("button", {
    name: "Expand message",
  });
  expect(first.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(first);
  expect(first.getAttribute("aria-expanded")).toBe("true");
  expect(second.getAttribute("aria-expanded")).toBe("false");
  view.rerender(
    <ChatTranscript
      entries={[...entries, message(4, "assistant")]}
      renderTool={renderTool}
    />,
  );
  expect(first.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(first);
  expect(first.getAttribute("aria-expanded")).toBe("false");
  fireEvent.keyDown(first, { key: "Enter" });
  expect(first.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(first, { key: " " });
  expect(first.getAttribute("aria-expanded")).toBe("false");
});

it("keeps links and text selection from toggling a user message", () => {
  const entry = message(1, "user");
  if (entry.type !== "message") throw new Error("Expected a message");
  entry.message.text = "Read the [details](https://example.com).";
  render(<ChatTranscript entries={[entry]} renderTool={renderTool} />);
  const toggle = screen.getByRole("button", { name: "Expand message" });
  const link = screen.getByRole("link", { name: "details" });
  link.addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(link);
  fireEvent.keyDown(link, { key: "Enter" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const selection = vi.spyOn(window, "getSelection").mockReturnValue({
    toString: () => "selected text",
  } as Selection);
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  selection.mockRestore();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
});

it("shows the actual message to the parent with a visible destination label", () => {
  const entry = message(1, "assistant") as Extract<
    TimelineEntry,
    { type: "message" }
  >;
  entry.message.text = "CHILD_READY_713\nHARBOR_CHILD_ORIGIN_713";
  entry.message.label = "Message to parent";
  render(<ChatTranscript entries={[entry]} renderTool={renderTool} />);
  expect(screen.getByLabelText("Message to parent")).toBeTruthy();
  expect(screen.getByText("Message to parent")).toBeTruthy();
  expect(screen.getByText(/CHILD_READY_713/)).toBeTruthy();
});

it("groups adjacent work without moving tools across prose or user messages", () => {
  const entries = [
    message(1, "user"),
    message(2, "assistant"),
    tool(3),
    message(4, "thought"),
    tool(5),
    message(6, "assistant"),
    tool(7),
    message(8, "user"),
  ];
  const groups = groupActivity(entries);
  expect(groups.map((group) => group.type)).toEqual([
    "message",
    "message",
    "activity",
    "message",
    "activity",
    "message",
  ]);
  expect(
    groups.flatMap((group): TimelineEntry[] =>
      group.type === "activity" ? group.entries : [group.entry],
    ),
  ).toEqual(entries);
});

it("collapses completed work and lets the user expand it", () => {
  render(
    <ChatTranscript
      entries={[tool(1), tool(2), message(3, "assistant")]}
      renderTool={renderTool}
    />,
  );
  const toggle = screen.getByRole("button", { name: "Worked" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  // Radix adds aria-controls only when open; the closed content stays mounted
  // for the Fluid disclosure exit animation and carries the hidden attribute.
  expect(
    document.querySelector(".transcript-activity > [hidden]"),
  ).toBeTruthy();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(
    document.getElementById(toggle.getAttribute("aria-controls")!)?.hidden,
  ).toBe(false);
  expect(screen.getByLabelText("Assistant message").textContent).toContain(
    "assistant 3",
  );
});

it("opens running work and preserves an explicit collapse after a tool fails", () => {
  const view = render(
    <ChatTranscript
      entries={[tool(1, "in_progress")]}
      renderTool={renderTool}
    />,
  );
  const toggle = screen.getByRole("button", { name: "Working..." });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(toggle);
  view.rerender(
    <ChatTranscript
      entries={[tool(1, "in_progress"), tool(2)]}
      renderTool={renderTool}
    />,
  );
  expect(
    screen
      .getByRole("button", { name: "Working..." })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  view.rerender(
    <ChatTranscript
      entries={[tool(1, "failed"), tool(2)]}
      renderTool={renderTool}
    />,
  );
  expect(screen.queryByRole("button", { name: "Needs attention" })).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Worked" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
});

it.each(["failed", "interrupted"])(
  "keeps %s status on the individual tool rather than the work group",
  (status) => {
    const { container } = render(
      <ChatTranscript entries={[tool(1, status)]} renderTool={renderTool} />,
    );
    const toggle = screen.getByRole("button", { name: "Worked" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(
      toggle
        .querySelector('[data-slot="trace-line"]')
        ?.getAttribute("data-status"),
    ).not.toBe("error");
    expect(screen.queryByText("Needs attention")).toBeNull();
    fireEvent.click(toggle);
    const toolToggle = screen.getByRole("button", { name: "View details" });
    expect(toolToggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toolToggle);
    expect(toolToggle.getAttribute("aria-expanded")).toBe("true");
    if (status === "failed") {
      expect(screen.queryByText("Failed")).toBeNull();
      expect(
        container.querySelector('.activity-step[data-status="error"] .sr-only')
          ?.textContent,
      ).toBe("error");
    } else {
      expect(screen.getByText("Interrupted")).toBeTruthy();
    }
    expect(
      container.querySelectorAll('.activity-step[data-status="error"]'),
    ).toHaveLength(1);
  },
);

it("shows working between tool calls until the response finishes", () => {
  const view = render(
    <ChatTranscript entries={[tool(1)]} renderTool={renderTool} working />,
  );
  expect(
    screen
      .getByRole("button", { name: "Working..." })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(screen.queryByText("Thinking…")).toBeNull();
  expect(screen.queryByText("Done")).toBeNull();
  view.rerender(<ChatTranscript entries={[tool(1)]} renderTool={renderTool} />);
  expect(
    screen
      .getByRole("button", { name: "Worked" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Worked" }));
  expect(screen.queryByText("Done")).toBeNull();
});

it("shows thinking while reasoning arrives and working after the stream goes quiet", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const thought = message(1, "thought");
  if (thought.type !== "message") throw new Error("Expected thought fixture");
  thought.message.updatedAt = Date.now();
  const view = render(
    <ChatTranscript entries={[]} renderTool={renderTool} working />,
  );
  expect(screen.getByRole("status").textContent).toBe("Working...");
  expect(screen.queryByText("Thinking…")).toBeNull();
  view.rerender(
    <ChatTranscript
      entries={[thought]}
      renderTool={renderTool}
      working
    />,
  );
  expect(
    document.querySelector(
      '.transcript-activity .activity-step[data-status="running"] [data-slot="trace-title"]',
    )?.textContent,
  ).toBe("Thinking…");
  expect(screen.queryByText("Done")).toBeNull();
  const details = screen.getByRole("button", { name: "View reasoning" });
  expect(details.getAttribute("aria-expanded")).toBe("true");
  expect(
    document.querySelector("[data-slot='streaming-text']")?.textContent,
  ).toBe("thought 1");
  fireEvent.click(details);
  view.rerender(
    <ChatTranscript
      entries={[thought]}
      renderTool={renderTool}
      working
    />,
  );
  expect(details.getAttribute("aria-expanded")).toBe("false");
  act(() => vi.advanceTimersByTime(5000));
  expect(screen.queryByText("Thinking…")).toBeNull();
  expect(screen.getByRole("button", { name: "Working..." })).toBeTruthy();
  view.rerender(
    <ChatTranscript
      entries={[
        { ...thought, message: { ...thought.message, updatedAt: Date.now() } },
      ]}
      renderTool={renderTool}
      working
    />,
  );
  expect(screen.getByText("Thinking…")).toBeTruthy();
});

it("shows working for a running command even if prose arrives before it finishes", () => {
  const command = tool(2, "in_progress");
  if (command.type !== "tool") throw new Error("Expected tool fixture");
  command.tool.kind = "execute";
  const prompt = message(1, "user");
  const progress = message(3, "assistant");
  const view = render(
    <ChatTranscript
      entries={[prompt, command, progress]}
      renderTool={renderTool}
      working
    />,
  );
  expect(screen.getByRole("button", { name: "Working..." })).toBeTruthy();
  expect(screen.queryByText("Thinking…")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
  view.rerender(
    <ChatTranscript
      entries={[
        prompt,
        { ...command, tool: { ...command.tool, status: "completed" } },
        progress,
      ]}
      renderTool={renderTool}
      working
    />,
  );
  expect(screen.getByRole("status").textContent).toBe("Working...");
  expect(screen.queryByText("Thinking…")).toBeNull();
});

it("shows the active Antigravity timer through its confirmation and resumes on completion", () => {
  const timer = tool(2, "in_progress");
  if (timer.type !== "tool") throw new Error("Expected tool fixture");
  Object.assign(timer.tool, { name: "schedule", title: "Run schedule" });
  const prompt = message(1, "user");
  const confirmation = message(3, "assistant");
  const transcript = (entries: TimelineEntry[], working = true) => (
    <ChatTranscript
      entries={entries}
      providerId="antigravity"
      renderTool={renderTool}
      working={working}
    />
  );
  const view = render(transcript([prompt, timer]));
  expect(screen.getByRole("button", { name: "Waiting for timer" })).toBeTruthy();
  expect(screen.queryByText("Thinking…")).toBeNull();

  view.rerender(transcript([prompt, timer, confirmation]));
  const waiting = screen.getByRole("button", { name: "Waiting for timer" });
  expect(waiting.querySelector('[data-slot="thinking-indicator-glyph"]')).toBeNull();
  expect(screen.queryByText("Thinking…")).toBeNull();
  expect(screen.queryByRole("button", { name: "Working..." })).toBeNull();

  const completed = { ...timer, tool: { ...timer.tool, status: "completed" } };
  view.rerender(transcript([prompt, completed, confirmation]));
  expect(screen.queryByRole("button", { name: "Waiting for timer" })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Working...");

  const interrupted = { ...timer, tool: { ...timer.tool, status: "interrupted" } };
  view.rerender(transcript([prompt, interrupted, confirmation], false));
  expect(screen.queryByRole("button", { name: "Waiting for timer" })).toBeNull();
  expect(screen.queryByText("Thinking…")).toBeNull();
});

it("counts down from the recorded start time while the schedule is active", () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const startedAt = new Date("2026-12-14T06:11:00Z").getTime();
  vi.setSystemTime(startedAt + 5 * 60_000);

  const timer = tool(2, "in_progress");
  if (timer.type !== "tool") throw new Error("Expected tool fixture");
  Object.assign(timer.tool, {
    name: "schedule",
    title: "Run schedule",
    timestamp: startedAt,
    rawInput: { DurationSeconds: 25 * 60 },
  });
  render(
    <ChatTranscript
      entries={[message(1, "user"), timer, message(3, "assistant")]}
      providerId="antigravity"
      renderTool={renderTool}
      working
    />,
  );
  expect(screen.getByText("20:00 left")).toBeTruthy();
  expect(screen.queryByText("Running schedule")).toBeNull();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("19:59 left")).toBeTruthy();

  vi.setSystemTime(startedAt + 25 * 60_000);
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("0:00 left")).toBeTruthy();
  expect(screen.queryByText("Thinking…")).toBeNull();
});

it("labels Antigravity commands with toolSummary instead of the raw command", () => {
  const cmd = tool(2, "in_progress");
  if (cmd.type !== "tool") throw new Error("Expected tool fixture");
  Object.assign(cmd.tool, {
    name: "run_command",
    kind: "execute",
    title: 'rg -n "accent" src/index.css',
    rawInput: {
      CommandLine: 'rg -n "accent" src/index.css',
      WaitMsBeforeAsync: 5000,
      toolSummary: "Check theme CSS variables",
    },
  });
  const view = render(
    <ChatTranscript
      entries={[message(1, "user"), cmd]}
      providerId="antigravity"
      renderTool={renderTool}
      working
    />,
  );
  expect(screen.getByText("Check theme CSS variables")).toBeTruthy();
  expect(screen.queryByText(/Running rg -n/)).toBeNull();

  const completed = { ...cmd, tool: { ...cmd.tool, status: "completed" } };
  view.rerender(
    <ChatTranscript
      entries={[message(1, "user"), completed]}
      providerId="antigravity"
      renderTool={renderTool}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Worked/ }));
  expect(screen.getByText("Check theme CSS variables")).toBeTruthy();
  expect(screen.queryByText(/Ran rg -n/)).toBeNull();
});

it("preserves a tool detail disclosure while streamed steps arrive", () => {
  const view = render(
    <ChatTranscript
      entries={[tool(1, "in_progress")]}
      renderTool={renderTool}
    />,
  );
  const details = screen.getByRole("button", { name: "View details" });
  fireEvent.click(details);
  view.rerender(
    <ChatTranscript
      entries={[tool(1), tool(2, "pending")]}
      renderTool={renderTool}
    />,
  );
  expect(
    screen
      .getAllByRole("button", { name: "View details" })[0]
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(
    document.querySelector(
      '.activity-step[data-status="pending"] [data-slot="trace-title"]',
    )?.textContent,
  ).toBe("Reading file 2");
  expect(screen.queryByText("Done")).toBeNull();
});

it("replaces the tool's working header with the recorded duration", () => {
  const entry = tool(1, "in_progress");
  if (entry.type !== "tool") throw new Error("Expected tool fixture");
  entry.tool.timestamp = 1000;
  const view = render(
    <ChatTranscript entries={[entry]} renderTool={renderTool} working />,
  );
  const header = screen.getByRole("button", { name: "Working..." });
  expect(header.querySelector('[data-state="working"]')).toBeTruthy();
  view.rerender(
    <ChatTranscript
      entries={[
        {
          ...entry,
          tool: {
            ...entry.tool,
            status: "completed",
            updatedAt: 65000,
            workCompletedAt: 66000,
          },
        },
      ]}
      renderTool={renderTool}
    />,
  );
  const completed = screen.getByRole("button", { name: "Worked for 1m 5s" });
  expect(
    completed.querySelector('[data-slot="thinking-indicator-glyph"]'),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Working..." })).toBeNull();
  view.unmount();
  render(
    <ChatTranscript
      entries={[
        {
          ...entry,
          tool: { ...entry.tool, status: "completed", workCompletedAt: 66000 },
        },
      ]}
      renderTool={renderTool}
    />,
  );
  expect(screen.getByRole("button", { name: "Worked for 1m 5s" })).toBeTruthy();
});

it("ends an earlier activity block when assistant prose resumes", () => {
  const entry = tool(1);
  if (entry.type !== "tool") throw new Error("Expected tool fixture");
  entry.tool.timestamp = 1000;
  entry.tool.workCompletedAt = 21000;
  const prose = message(2, "assistant");
  if (prose.type !== "message") throw new Error("Expected message fixture");
  prose.message.timestamp = 4000;
  render(<ChatTranscript entries={[entry, prose]} renderTool={renderTool} />);
  expect(screen.getByRole("button", { name: "Worked for 3s" })).toBeTruthy();
});

it("does not keep animating an unfinished tool after its turn ended", () => {
  const entry = tool(1, "in_progress");
  if (entry.type !== "tool") throw new Error("Expected tool fixture");
  entry.tool.timestamp = 1000;
  entry.tool.workCompletedAt = 9000;
  render(<ChatTranscript entries={[entry]} renderTool={renderTool} />);
  expect(screen.getByRole("button", { name: "Worked for 8s" })).toBeTruthy();
  expect(
    document.querySelector('[data-slot="trace-line"][data-status="running"]'),
  ).toBeNull();
});

it("uses streaming text for the reply still arriving, not for settled or user text", () => {
  const view = render(
    <ChatTranscript
      entries={[message(1, "user"), message(2, "assistant")]}
      renderTool={renderTool}
      working
    />,
  );
  expect(
    screen
      .getByLabelText("Assistant message")
      .querySelector("[data-slot='streaming-text']"),
  ).toBeTruthy();
  expect(
    screen
      .getByLabelText("Your message")
      .querySelector("[data-slot='streaming-text']"),
  ).toBeNull();
  view.rerender(
    <ChatTranscript
      entries={[message(1, "user"), message(2, "assistant")]}
      renderTool={renderTool}
    />,
  );
  expect(document.querySelector("[data-slot='streaming-text']")).toBeNull();
});

it("shows responding for fresh reply chunks and working after they stop", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const prompt = message(1, "user");
  const reply = message(2, "assistant");
  if (reply.type !== "message") throw new Error("Expected reply fixture");
  const updateReply = () => ({
    ...reply,
    message: { ...reply.message, updatedAt: Date.now() },
  });
  const view = render(<ChatTranscript entries={[prompt]} renderTool={renderTool} working />);
  expect(screen.getByRole("status").textContent).toBe("Working...");
  view.rerender(
    <ChatTranscript entries={[prompt, updateReply()]} renderTool={renderTool} working />,
  );
  expect(screen.getByRole("status").textContent).toBe("Responding…");
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.getByRole("status").textContent).toBe("Working...");
  view.rerender(
    <ChatTranscript entries={[prompt, updateReply()]} renderTool={renderTool} working />,
  );
  expect(screen.getByRole("status").textContent).toBe("Responding…");
  view.rerender(
    <ChatTranscript entries={[prompt, updateReply()]} renderTool={renderTool} />,
  );
  expect(screen.queryByRole("status")).toBeNull();
});

it("does not stream an earlier reply once a tool is the active step", () => {
  render(
    <ChatTranscript
      entries={[message(1, "assistant"), tool(2, "in_progress")]}
      renderTool={renderTool}
      working
    />,
  );
  expect(document.querySelector("[data-slot='streaming-text']")).toBeNull();
});

it("uses the same readable tool presentation in activity rows", () => {
  const entry = tool(1);
  if (entry.type !== "tool") throw new Error("Expected tool");
  entry.tool = {
    ...entry.tool,
    name: "Bash",
    kind: "execute",
    title: "cat wiki.md",
    rawInput: { command: "cat wiki.md", description: "Read wiki quickstart" },
  };
  render(<ChatTranscript entries={[entry]} renderTool={renderTool} working />);
  expect(screen.getByText("Read wiki quickstart")).toBeTruthy();
});

it("renders scheduling receipts with delay inside an expandable body", () => {
  const entry = tool(1);
  if (entry.type !== "tool") throw new Error("Expected tool");
  entry.tool = {
    ...entry.tool,
    name: "ScheduleWakeup",
    title: "ScheduleWakeup",
    kind: "other",
    rawInput: { delaySeconds: 1200 },
    rawOutput:
      "Next wakeup scheduled for 12:06:00. Internal harness instructions.",
  };
  render(<ChatTranscript providerId="claude" entries={[entry]} renderTool={renderTool} working />);
  expect(screen.getByText("Wakeup scheduled for 12:06:00")).toBeTruthy();
  const toggle = screen.getByRole("button", { name: "View details" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.textContent).not.toContain("20 min delay");
  fireEvent.click(toggle);
  expect(screen.getByText("20 min delay")).toBeTruthy();
  expect(screen.queryByText(/Internal harness/)).toBeNull();
});

it("does not open a tool when it fails during active work", () => {
  const view = render(
    <ChatTranscript
      entries={[tool(1, "in_progress")]}
      renderTool={renderTool}
      working
    />,
  );
  expect(
    screen
      .getByRole("button", { name: "View details" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  view.rerender(
    <ChatTranscript
      entries={[tool(1, "failed")]}
      renderTool={renderTool}
      working
    />,
  );
  const toggle = screen.getByRole("button", { name: "View details" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
});

it("keeps streaming markdown with inline formatting and new paragraphs in document order", () => {
  const entry = message(2, "assistant") as Extract<
    TimelineEntry,
    { type: "message" }
  >;
  entry.message.text = "First part";
  const view = render(
    <ChatTranscript
      entries={[message(1, "user"), entry]}
      renderTool={renderTool}
      working
    />,
  );
  const next = {
    ...entry,
    message: {
      ...entry.message,
      text: "First part with **bold** and `code`\n\nSecond paragraph already here.",
    },
  };
  view.rerender(
    <ChatTranscript
      entries={[message(1, "user"), next]}
      renderTool={renderTool}
      working
    />,
  );
  expect(screen.getByLabelText("Assistant message").textContent).toBe(
    "First part with bold and code\nSecond paragraph already here.",
  );
});

it("removes the icon from a thought step once thinking finishes", () => {
  const thought = message(1, "thought");
  if (thought.type !== "message") throw new Error("Expected thought fixture");
  thought.message.updatedAt = Date.now();
  const view = render(
    <ChatTranscript entries={[thought]} renderTool={renderTool} working />,
  );
  const activeStep = screen
    .getByRole("button", { name: "View reasoning" })
    .querySelector('[data-slot="trace-line"]');
  expect(
    activeStep?.querySelector('[data-slot="trace-icon"] [data-slot="thinking-indicator-glyph"]'),
  ).toBeTruthy();

  view.rerender(
    <ChatTranscript
      entries={[thought, tool(2)]}
      renderTool={renderTool}
      working
    />,
  );
  const finishedStep = screen
    .getByRole("button", { name: "View reasoning" })
    .querySelector('[data-slot="trace-line"]');
  expect(finishedStep?.querySelector('[data-slot="trace-icon"]')).toBeNull();
});

it("shows diff line counts for large Antigravity file edits", () => {
  const filler = Array.from(
    { length: 600 },
    (_, i) => `const line_${i} = "${"x".repeat(40)}";`,
  ).join("\n");
  const path = "/repo/src/lib/protocol.ts";
  let transcript = reduceEvent(emptyTranscript(), {
    sequence: 1,
    sessionId: "chat",
    timestamp: 1,
    kind: "session/update",
    payload: {
      sessionId: "root",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "large-edit",
        name: "edit_file",
        kind: "edit",
        title: "File ../../../repo/src/lib/protocol.ts",
        status: "in_progress",
        locations: [{ path }],
        rawInput: {
          Path: path,
          Target: "const oldValue = 1;",
          Replacement: "const newValue = 2;\nconst extraValue = 3;",
        },
      },
    },
  });
  transcript = reduceEvent(transcript, {
    sequence: 2,
    sessionId: "chat",
    timestamp: 2,
    kind: "session/update",
    payload: {
      sessionId: "root",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "large-edit",
        status: "completed",
        content: [
          {
            type: "diff",
            path,
            oldText: `${filler}\nconst oldValue = 1;\n`,
            newText: `${filler}\nconst newValue = 2;\nconst extraValue = 3;\n`,
          },
        ],
        rawOutput: {},
      },
    },
  });
  render(
    <ChatTranscript
      entries={timeline(transcript)}
      providerId="antigravity"
      renderTool={renderTool}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Worked/ }));
  const row = screen.getByText("Edited protocol.ts").closest(".activity-step");
  expect(row?.textContent).toContain("+2");
  expect(row?.textContent).toContain("-1");
});
