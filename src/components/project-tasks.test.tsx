// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MotionConfig } from "framer-motion";
import { ProjectTasks } from "./ProjectTasks";
import type { SessionRecord } from "../lib/bindings/SessionRecord";
import type { SessionEvent } from "../lib/bindings/SessionEvent";
import type { PullRequestSnapshot } from "../lib/bindings/PullRequestSnapshot";

const mock = vi.hoisted(() => ({
  listener: null as null | ((event: { payload: SessionEvent }) => void),
  call: vi.fn(),
  setError: vi.fn(),
  rememberPullRequest: vi.fn(),
  openUrl: vi.fn(async (_url: string) => {}),
  pullRequests: {} as Record<string, PullRequestSnapshot>,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, fn: typeof mock.listener) => {
    mock.listener = fn;
    return () => {
      mock.listener = null;
    };
  },
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mock.openUrl }));
vi.mock("../lib/api", () => ({ desktop: true, call: mock.call }));
vi.mock("../lib/store", () => ({ useStore: () => mock }));

afterEach(() => {
  cleanup();
  mock.pullRequests = {};
  vi.clearAllMocks();
});

const session = (id: string, status: string) =>
  ({
    id,
    title: id,
    providerId: "codex",
    status,
    updatedAt: Date.now(),
    lastActivityAt: Date.now(),
    isOrchestrator: id === "root",
    parentSessionId: id === "root" ? null : "root",
  }) as SessionRecord;

const event = (
  sequence: number,
  kind: string,
  payload: SessionEvent["payload"],
  sessionId = "Build",
): SessionEvent => ({
  sessionId,
  sequence,
  kind,
  payload,
  timestamp: Date.now(),
});

const props = {
  onOpen: vi.fn(),
  onWorkerOpen: vi.fn(),
  workers: [],
};

const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

it("shows current plans, including changes arriving while saved work is loading", async () => {
  let resolve!: (events: SessionEvent[]) => void;
  mock.call.mockReturnValue(
    new Promise<SessionEvent[]>((r) => {
      resolve = r;
    }),
  );
  render(<ProjectTasks {...props} sessions={[session("Build", "working")]} />);
  await waitFor(() => expect(mock.call).toHaveBeenCalledOnce());
  const plan = (content: string) => ({
    update: {
      sessionUpdate: "plan",
      entries: [{ content, status: "in_progress" }],
    },
  });
  await act(async () => {
    mock.listener!({ payload: event(3, "session/update", plan("Run checks")) });
    resolve([
      event(1, "agent_message", { text: "Prepare release" }),
      event(2, "session/update", plan("Old step")),
    ]);
  });
  expect(await screen.findByText("Run checks")).toBeTruthy();
  expect(screen.queryByText("Old step")).toBeNull();
  expect(screen.queryByText("Prepare release")).toBeNull();
  click("Plan for Build, 0 of 1 complete");
  expect(screen.queryByText("Prepare release")).toBeNull();
  expect(screen.getByText("Plan · 0 of 1")).toBeTruthy();
  expect(screen.getByText("in progress")).toBeTruthy();
  click("Plan for Build, 0 of 1 complete");
  click("Open Build conversation");
  expect(props.onOpen).toHaveBeenCalledWith(
    "Build",
    expect.objectContaining({ root: "root" }),
  );
  act(() =>
    mock.listener!({
      payload: event(4, "user_message", { text: "New assignment" }),
    }),
  );
  expect(screen.queryByText("Run checks")).toBeNull();
  expect(screen.queryByText("New assignment")).toBeNull();
});

it("uses task groups, opens provider workers, and searches stopped work", async () => {
  mock.call.mockImplementation(async (_, { sessionId }) =>
    sessionId === "Build"
      ? [event(4, "turn_complete", { stopReason: "cancelled" })]
      : [],
  );
  render(
    <ProjectTasks
      {...props}
      sessions={[
        session("root", "idle"),
        session("Build", "disconnected"),
        session("Paused", "disconnected"),
        session("Question", "needs_input"),
        session("Ship", "completed"),
      ]}
      workers={[
        {
          sessionId: "worker",
          parentId: "root",
          description: null,
          title: "Review",
          state: { type: "running" },
          capabilities: {},
        },
      ]}
    />,
  );
  await screen.findByText("Stopped");
  expect(
    screen
      .getByRole("button", { name: "Open Question conversation" })
      .getAttribute("aria-description"),
  ).toBe("needs input");
  expect(screen.getByText("Working")).toBeTruthy();
  expect(screen.getByText("Finished")).toBeTruthy();
  expect(screen.queryByText("Paused")).toBeNull();
  expect(screen.queryByText("root")).toBeNull();
  click("Open Review conversation");
  expect(props.onWorkerOpen).toHaveBeenCalledWith("worker");
  expect(screen.queryByText("Build")).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "build" },
  });
  expect(screen.getByText("Build")).toBeTruthy();
  expect(screen.queryByText("Question")).toBeNull();
});

it("shows finished tasks open by default when no active tasks are running", async () => {
  mock.call.mockResolvedValue([]);
  render(
    <ProjectTasks
      {...props}
      sessions={[session("root", "idle"), session("Ship", "completed")]}
    />,
  );
  expect(
    await screen.findByRole("button", { name: "Open Ship conversation" }),
  ).toBeTruthy();
});

it("links a unique PR, lists a shared one once, and removes closed PRs", async () => {
  mock.call.mockResolvedValue([]);
  const url = "https://github.com/example/demo/pull/42";
  const snapshot = {
    sessionId: "Build",
    pullRequest: {
      title: "Release",
      url,
      number: 42,
      mark: "open",
      merged: false,
    },
  } as PullRequestSnapshot;
  mock.pullRequests.Build = snapshot;
  const sessions = [session("Build", "working"), session("Test", "working")];
  const view = render(<ProjectTasks {...props} sessions={sessions} />);
  click("Only open pull requests");
  expect(screen.queryByText("Test")).toBeNull();
  click("Open pull request #42 · Release");
  expect(mock.openUrl).toHaveBeenCalledWith(url);
  mock.pullRequests.Test = { ...snapshot, sessionId: "Test" };
  view.rerender(<ProjectTasks {...props} sessions={sessions} />);
  expect(screen.getByText("Open pull requests")).toBeTruthy();
  expect(screen.getAllByText("#42")).toHaveLength(1);
  snapshot.pullRequest!.mark = "closed";
  view.rerender(<ProjectTasks {...props} sessions={sessions} />);
  expect(await screen.findByText("No open pull requests")).toBeTruthy();
});

it("reveals a completed step only when the plan is opened or searched", async () => {
  mock.call.mockResolvedValue([
    event(1, "session/update", {
      update: {
        sessionUpdate: "plan",
        entries: [
          { content: "Compile", status: "completed" },
          { content: "Test", status: "in_progress" },
        ],
      },
    }),
  ]);
  render(<ProjectTasks {...props} sessions={[session("Build", "working")]} />);
  const label = "Plan for Build, 1 of 2 complete";
  expect(
    (await screen.findByRole("button", { name: label })).getAttribute(
      "aria-expanded",
    ),
  ).toBe("false");
  expect(screen.getByText("Test")).toBeTruthy();
  expect(screen.queryByText("Compile")).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "compile" },
  });
  expect(
    screen.getByRole("button", { name: label }).getAttribute("aria-expanded"),
  ).toBe("true");
  expect(screen.getByText("Compile")).toBeTruthy();
  expect(props.onOpen).not.toHaveBeenCalled();
});

it("separates pending, failed and empty lookups and retries in place", async () => {
  mock.call.mockRejectedValueOnce(new Error("offline")).mockResolvedValue([]);
  render(<ProjectTasks {...props} sessions={[session("root", "idle")]} />);
  expect(screen.getByRole("status").textContent).toContain("Loading tasks…");
  expect(screen.queryByText("No tasks yet")).toBeNull();
  await screen.findByRole("alert");
  expect(screen.queryByText("No tasks yet")).toBeNull();
  click("Retry");
  expect(await screen.findByText("No tasks yet")).toBeTruthy();
  expect(mock.call).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps live updates through a failed read and a later retry", async () => {
  let fail!: (err: Error) => void;
  mock.call
    .mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    )
    .mockResolvedValue([]);
  render(<ProjectTasks {...props} sessions={[session("Build", "working")]} />);
  await waitFor(() => expect(mock.call).toHaveBeenCalledOnce());
  await act(async () => {
    mock.listener!({
      payload: event(1, "project_task", { status: "Make a build" }),
    });
    fail(new Error("offline"));
  });
  expect(await screen.findByText("Make a build")).toBeTruthy();
  click("Retry");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByText("Make a build")).toBeTruthy();
});

it("restores the selected task, expanded plan and active filter when opening a sibling", async () => {
  mock.call.mockResolvedValue([
    event(1, "session/update", {
      update: {
        sessionUpdate: "plan",
        entries: [{ content: "Compile", status: "pending" }],
      },
    }),
  ]);
  const sessions = [
    { ...session("Build", "working"), parentSessionId: "root" },
    session("Other", "completed"),
  ];
  const view = render(<ProjectTasks {...props} sessions={sessions} />);
  await screen.findByRole("button", {
    name: "Plan for Build, 0 of 1 complete",
  });
  click("Plan for Build, 0 of 1 complete");
  click("Active 1");
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Build" },
  });
  click("Open Build conversation");
  const [id, initialView] = props.onOpen.mock.calls[0];
  expect(initialView.root).toBe("root");
  view.unmount();
  render(
    <ProjectTasks
      {...props}
      sessions={sessions}
      currentId={id}
      initialView={initialView}
    />,
  );
  expect(await screen.findByText("Compile")).toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: "Open Build conversation" })
      .getAttribute("aria-current"),
  ).toBe("true");
  expect(
    screen.getByRole("button", { name: "Active 1" }).getAttribute("aria-pressed"),
  ).toBe("true");
  expect(screen.queryByText("Other")).toBeNull();
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
  expect(screen.queryByText("Other")).toBeNull();
  click("All 2");
  expect(screen.getByText("Finished")).toBeTruthy();
  expect(screen.getByText("Compile")).toBeTruthy();
});

it("ignores native subagent plans and tool calls identified by sessionId", async () => {
  mock.call.mockResolvedValue([
    event(1, "agent_message", { text: "Parent task" }),
    event(2, "session/update", {
      sessionId: "wire-build",
      update: {
        sessionUpdate: "plan",
        entries: [{ content: "Parent step", status: "in_progress" }],
      },
    }),
  ]);
  render(
    <ProjectTasks
      {...props}
      sessions={[
        { ...session("Build", "working"), acpSessionId: "wire-build" },
      ]}
    />,
  );
  expect(await screen.findByText("Parent step")).toBeTruthy();
  act(() => {
    mock.listener!({
      payload: event(3, "session/update", {
        sessionId: "worker-1",
        update: {
          sessionUpdate: "plan",
          entries: [{ content: "Subagent step", status: "in_progress" }],
        },
      }),
    });
    mock.listener!({
      payload: event(4, "session/update", {
        sessionId: "worker-1:generation:2",
        update: { sessionUpdate: "tool_call", title: "Subagent tool" },
      }),
    });
  });
  expect(screen.getByText("Parent step")).toBeTruthy();
  expect(screen.queryByText("Subagent step")).toBeNull();
  expect(screen.queryByText("Subagent tool")).toBeNull();
});

it("loads missing pull requests for sibling git sessions", async () => {
  const siblingPr = {
    sessionId: "Sibling",
    repository: "example/demo",
    branch: "feat",
    pullRequest: null,
    linearIssues: [],
    error: null,
  } as PullRequestSnapshot;
  mock.pullRequests.Build = {
    sessionId: "Build",
    repository: "example/demo",
    branch: "main",
    pullRequest: null,
    linearIssues: [],
    error: null,
  };
  mock.call.mockImplementation(async (cmd, args) =>
    cmd === "pull_request_for_session" && args.sessionId === "Sibling"
      ? siblingPr
      : [],
  );
  render(
    <ProjectTasks
      {...props}
      sessions={[
        { ...session("Build", "working"), isGit: true },
        { ...session("Sibling", "working"), isGit: true },
        { ...session("Notes", "idle"), isGit: false },
      ]}
    />,
  );
  await waitFor(() =>
    expect(mock.rememberPullRequest).toHaveBeenCalledWith(siblingPr),
  );
  expect(mock.call).toHaveBeenCalledWith("pull_request_for_session", {
    sessionId: "Sibling",
  });
  expect(mock.call).not.toHaveBeenCalledWith("pull_request_for_session", {
    sessionId: "Build",
  });
  expect(mock.call).not.toHaveBeenCalledWith("pull_request_for_session", {
    sessionId: "Notes",
  });
});

it("retries all failed pull request lookups and handles combined task failures", async () => {
  mock.call.mockRejectedValueOnce(new Error("db busy")).mockResolvedValue([]);
  mock.pullRequests.First = {
    sessionId: "First",
    error: "Auth failed",
    pullRequest: null,
  } as PullRequestSnapshot;
  mock.pullRequests.Second = {
    sessionId: "Second",
    error: "Network error",
    pullRequest: null,
  } as PullRequestSnapshot;
  render(
    <ProjectTasks
      {...props}
      sessions={[session("First", "working"), session("Second", "working")]}
    />,
  );
  await screen.findByRole("alert");
  click("Only open pull requests");
  expect(
    screen.getByText("Couldn’t load all task details or pull requests"),
  ).toBeTruthy();
  const recovered = { ...mock.pullRequests.Second, error: null };
  mock.call.mockImplementation(async (cmd, args) => {
    if (cmd === "pull_request_for_session") {
      return args.sessionId === "First" ? mock.pullRequests.First : recovered;
    }
    return [];
  });
  click("Retry");
  await waitFor(() =>
    expect(mock.rememberPullRequest).toHaveBeenCalledWith(recovered),
  );
  expect(mock.call).toHaveBeenCalledWith("pull_request_for_session", {
    sessionId: "First",
  });
  expect(mock.call).toHaveBeenCalledWith("pull_request_for_session", {
    sessionId: "Second",
  });
});

it("ignores live subagent updates even when acpSessionId is not set yet", async () => {
  mock.call.mockResolvedValue([
    event(1, "project_task", { status: "Parent task" }),
  ]);
  render(
    <ProjectTasks
      {...props}
      sessions={[{ ...session("Build", "working"), acpSessionId: null }]}
      workers={[
        {
          sessionId: "worker-1",
          parentId: "Build",
          description: null,
          title: "Reviewer",
          state: { type: "running" },
          capabilities: {},
        },
      ]}
    />,
  );
  expect(await screen.findByText("Parent task")).toBeTruthy();
  act(() => {
    mock.listener!({
      payload: event(2, "session/update", {
        update: { sessionUpdate: "subagent_update", sessionId: "worker-2" },
      }),
    });
    mock.listener!({
      payload: event(3, "session/update", {
        sessionId: "worker-1",
        update: {
          sessionUpdate: "plan",
          entries: [{ content: "Worker 1 step", status: "in_progress" }],
        },
      }),
    });
    mock.listener!({
      payload: event(4, "session/update", {
        sessionId: "worker-2",
        update: { sessionUpdate: "tool_call", title: "Worker 2 tool" },
      }),
    });
  });
  expect(screen.queryByText("Worker 1 step")).toBeNull();
  expect(screen.queryByText("Worker 2 tool")).toBeNull();
});

it("retains in-flight sibling pull request results when another sibling finishes first", async () => {
  let resolveFirst!: (snap: PullRequestSnapshot) => void;
  let resolveSecond!: (snap: PullRequestSnapshot) => void;
  mock.call.mockImplementation((cmd, args) => {
    if (cmd !== "pull_request_for_session") return Promise.resolve([]);
    return new Promise<PullRequestSnapshot>((resolve) => {
      if (args.sessionId === "First") resolveFirst = resolve;
      else resolveSecond = resolve;
    });
  });
  const sessions = [
    { ...session("First", "working"), isGit: true },
    { ...session("Second", "working"), isGit: true },
  ];
  const view = render(<ProjectTasks {...props} sessions={sessions} />);
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("pull_request_for_session", {
      sessionId: "Second",
    }),
  );
  const firstSnap = {
    sessionId: "First",
    repository: "example/demo",
    branch: "a",
    pullRequest: null,
    linearIssues: [],
    error: null,
  } as PullRequestSnapshot;
  const secondSnap = {
    sessionId: "Second",
    repository: "example/demo",
    branch: "b",
    pullRequest: null,
    linearIssues: [],
    error: null,
  } as PullRequestSnapshot;
  await act(async () => {
    resolveFirst(firstSnap);
  });
  mock.pullRequests.First = firstSnap;
  view.rerender(<ProjectTasks {...props} sessions={sessions} />);
  await act(async () => {
    resolveSecond(secondSnap);
  });
  expect(mock.rememberPullRequest).toHaveBeenCalledWith(secondSnap);
});

it("shows only workers and their own task updates across messages and shell commands", async () => {
  mock.call.mockImplementation(async (_, { sessionId }) => sessionId === "root"
    ? [event(1, "user_message", { text: "whats it doing" }, "root")]
    : [event(2, "project_task", { status: "Reading code", plan: [{title:"Review changes",status:"in_progress"}] })]);
  render(<ProjectTasks {...props} sessions={[session("root","working"), session("Build","working")]} />);
  await screen.findByText("Reading code");
  expect(screen.queryByText("whats it doing")).toBeNull();
  act(() => {
    mock.listener!({payload:event(3,"user_message",{text:"Follow up"})});
    mock.listener!({payload:event(4,"project_task",{status:"Checking traces"})});
    mock.listener!({payload:event(5,"session/update",{update:{sessionUpdate:"tool_call",title:"git show HEAD"}})});
    mock.listener!({payload:event(6,"session/update",{update:{sessionUpdate:"plan",entries:[{content:"Lead plan"}]}},"root")});
  });
  expect(screen.getByText("Checking traces")).toBeTruthy();
  expect(screen.queryByText("git show HEAD")).toBeNull();
  expect(screen.queryByText("Follow up")).toBeNull();
  expect(screen.queryByText("Lead plan")).toBeNull();
  expect(screen.queryByRole("button", {name:"Open root conversation"})).toBeNull();
  click("Plan for Build, 0 of 1 complete");
  expect(screen.getByText("Review changes")).toBeTruthy();
  act(() => mock.listener!({payload:event(7,"project_task",{status:"Done",plan:[]})}));
  expect(screen.queryByText("Review changes")).toBeNull();
});

it("immediately reveals and hides section and plan accordions under reduced motion", async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("reduced-motion"),
    media: query,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
  try {
    mock.call.mockResolvedValue([
      event(1, "session/update", {
        update: {
          sessionUpdate: "plan",
          entries: [
            { content: "Step one", status: "completed" },
            { content: "Step two", status: "completed" },
          ],
        },
      }),
    ]);

    render(
      <MotionConfig reducedMotion="always">
        <ProjectTasks {...props} sessions={[session("Build", "completed")]} />
      </MotionConfig>,
    );

    const planTrigger = await screen.findByRole("button", {
      name: "Plan for Build, 2 of 2 complete",
    });
    const sectionTrigger = screen.getByRole("button", { name: /Finished\s*1/ });

    const planContent = planTrigger
      .closest(".project-task-plan")!
      .querySelector<HTMLElement>('[data-slot="collapsible-content"]')!;
    const planPanel = planContent.querySelector<HTMLElement>(
      '[data-fluid-disclosure="panel"]',
    )!;
    const sectionContent = sectionTrigger
      .closest(".project-tasks-section")!
      .querySelector<HTMLElement>('[data-slot="collapsible-content"]')!;
    const sectionPanel = sectionContent.querySelector<HTMLElement>(
      '[data-fluid-disclosure="panel"]',
    )!;

    // Plan starts closed, hidden, inert, and unmounted.
    expect(planTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(planContent.hidden).toBe(true);
    expect(planContent.hasAttribute("inert")).toBe(true);
    expect(screen.queryByText("Step one")).toBeNull();

    // Section starts settled open with natural height and unclipped overflow.
    expect(sectionTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(sectionContent.hidden).toBe(false);
    expect(sectionContent.hasAttribute("inert")).toBe(false);
    expect(sectionPanel.style.height).toBe("auto");
    expect(sectionPanel.classList.contains("overflow-visible")).toBe(true);

    // Opening the plan under reduced motion immediately enters the settled "open" phase.
    fireEvent.click(planTrigger);
    expect(planTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(planContent.hidden).toBe(false);
    expect(planContent.hasAttribute("inert")).toBe(false);
    expect(screen.getByText("Step one")).toBeTruthy();
    expect(planPanel.classList.contains("overflow-visible")).toBe(true);
    await waitFor(() => expect(planPanel.style.height).toBe("auto"));

    // Closing under reduced motion hides and unmounts immediately.
    fireEvent.click(planTrigger);
    expect(planTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(planContent.hidden).toBe(true);
    expect(planContent.hasAttribute("inert")).toBe(true);
    expect(screen.queryByText("Step one")).toBeNull();

    // Closing the section hides and unmounts its cards immediately too.
    fireEvent.click(sectionTrigger);
    expect(sectionTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(sectionContent.hidden).toBe(true);
    expect(sectionContent.hasAttribute("inert")).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Open Build conversation" }),
    ).toBeNull();
  } finally {
    window.matchMedia = originalMatchMedia;
  }
});

it("keeps closing accordion content inert until the exit animation completes", async () => {
  mock.call.mockResolvedValue([
    event(1, "session/update", {
      update: {
        sessionUpdate: "plan",
        entries: [{ content: "Verify exit", status: "completed" }],
      },
    }),
  ]);

  render(<ProjectTasks {...props} sessions={[session("Build", "completed")]} />);

  const planTrigger = await screen.findByRole("button", {
    name: "Plan for Build, 1 of 1 complete",
  });
  const planContent = planTrigger
    .closest(".project-task-plan")!
    .querySelector<HTMLElement>('[data-slot="collapsible-content"]')!;

  fireEvent.click(planTrigger);
  expect(screen.getByText("Verify exit")).toBeTruthy();

  // Closing keeps the panel mounted and unhidden (but inert) while animating out,
  // then hides and unmounts once exit completes.
  fireEvent.click(planTrigger);
  expect(planTrigger.getAttribute("aria-expanded")).toBe("false");
  expect(planContent.hasAttribute("inert")).toBe(true);
  expect(planContent.hidden).toBe(false);
  expect(screen.getByText("Verify exit")).toBeTruthy();

  await waitFor(() => {
    expect(planContent.hidden).toBe(true);
    expect(screen.queryByText("Verify exit")).toBeNull();
  });
});
