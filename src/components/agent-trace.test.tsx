// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PlanTrace, SubagentCard, ToolGlyph, TraceStep } from "./AgentTrace";

beforeAll(() => {
  window.matchMedia = vi
    .fn()
    .mockImplementation(() => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }));
});
afterEach(cleanup);

it.each([
  { kind: "execute", name: undefined, icon: "Terminal" },
  { kind: "other", name: "Bash", icon: "Terminal" },
  { kind: "other", name: "shell", icon: "Terminal" },
  { kind: "execute", name: "call_mcp_tool", icon: "PlugZap" },
  { kind: "execute", name: "execute", icon: "Code" },
  { kind: "execute", name: "mcp__opencode__execute", icon: "Code" },
])(
  "uses $icon for tool kind $kind and name $name",
  ({ kind, name, icon }) => {
    const { container } = render(<ToolGlyph kind={kind} name={name} />);
    expect(container.querySelector("svg")?.getAttribute("data-icon")).toBe(icon);
  },
);

it("keeps pending plan entries visible with accurate states and counts", () => {
  const { container } = render(
    <PlanTrace
      entries={[
        { content: "Inspect", status: "completed" },
        { content: "Implement", status: "in_progress" },
        { content: "Verify", status: "pending" },
      ]}
    />,
  );
  expect(screen.getByText("Plan · 1 of 3")).toBeTruthy();
  expect(
    container.querySelector('[data-status="pending"]')?.textContent,
  ).toContain("Verify");
  expect(
    container.querySelector('[data-status="running"]')?.textContent,
  ).toContain("Implement");
});

it("shows real worker status and opens the selected worker ID", () => {
  const onOpen = vi.fn();
  const worker = {
    sessionId: "worker-73",
    parentId: "root",
    title: "Lighthouse",
    description: "Audit page speed",
    state: { type: "needs_input" },
    capabilities: {},
  };
  const view = render(<SubagentCard onOpen={onOpen} worker={worker} />);
  const card = screen.getByRole("button", { name: "Open Lighthouse conversation" });
  expect(card.classList.contains("subagent-card")).toBe(true);
  expect(card.getAttribute("aria-description")).toBe("needs input");
  expect(screen.queryByText("needs input")).toBeNull();
  expect(screen.getByText("Audit page speed")).toBeTruthy();
  expect(card.querySelector(".subagent-card-indicator")).toBeNull();
  view.rerender(
    <SubagentCard onOpen={onOpen} worker={{ ...worker, state: { type: "working" } }} />,
  );
  expect(screen.queryByText("working")).toBeNull();
  expect(card.querySelector("[data-slot='thinking-indicator-glyph']")).toBeTruthy();
  view.rerender(
    <SubagentCard
      onOpen={onOpen}
      worker={{ ...worker, state: { type: "completed" } }}
    />,
  );
  expect(screen.queryByText("completed")).toBeNull();
  expect(card.querySelector("[data-icon='Check']")).toBeTruthy();
  view.rerender(
    <SubagentCard onOpen={onOpen} worker={{ ...worker, state: { type: "idle" } }} />,
  );
  expect(card.querySelector("[data-icon='Check']")).toBeTruthy();
  view.rerender(
    <SubagentCard onOpen={onOpen} worker={{ ...worker, state: { type: "failed" } }} />,
  );
  expect(card.querySelector("[data-icon='CircleAlert']")).toBeTruthy();
  fireEvent.click(card);
  expect(onOpen).toHaveBeenCalledWith("worker-73");
});

it("opens newly failed details unless the reader has explicitly collapsed them", () => {
  const view = render(
    <TraceStep label="Run checks" status="running" detailLabel="Details">
      Output
    </TraceStep>,
  );
  expect(
    screen
      .getByRole("button", { name: "Details" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  view.rerender(
    <TraceStep
      label="Run checks"
      status="error"
      defaultOpen
      detailLabel="Details"
    >
      Failed
    </TraceStep>,
  );
  expect(
    screen
      .getByRole("button", { name: "Details" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  view.rerender(
    <TraceStep
      label="Run checks"
      status="error"
      defaultOpen
      detailLabel="Details"
    >
      More details
    </TraceStep>,
  );
  expect(
    screen
      .getByRole("button", { name: "Details" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
});

it("shows multi-line labels on one line so WebKit's ellipsis stays intact", () => {
  const label = "Ran set -eu\n  git fetch origin\tmain\n";
  const { container } = render(<TraceStep label={label} />);
  const title = container.querySelector("[data-slot=trace-title]");
  expect(title?.getAttribute("title")).toBe(label);
  expect(title?.textContent).toBe("Ran set -eu git fetch origin main");
});
