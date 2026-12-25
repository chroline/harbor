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
import {
  openAncestorSessionId,
  projectRoots,
  projectTasks,
} from "../lib/project-tasks";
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

const session = (id: string, status: string, parentSessionId: string | null = id === "root" ? null : "root") =>
  ({
    id,
    title: id,
    providerId: "codex",
    status,
    updatedAt: Date.now(),
    lastActivityAt: Date.now(),
    isOrchestrator: id === "root",
    parentSessionId,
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

it("shows live status updates arriving while saved work loads and ignores plan events", async () => {
  let resolve!: (events: SessionEvent[]) => void;
  mock.call.mockReturnValue(
    new Promise<SessionEvent[]>((r) => {
      resolve = r;
    }),
  );
  render(<ProjectTasks {...props} sessions={[session("Build", "working")]} />);
  await waitFor(() => expect(mock.call).toHaveBeenCalledOnce());
  await act(async () => {
    mock.listener!({
      payload: event(3, "project_task", { status: "Running integration checks" }),
    });
    mock.listener!({
      payload: event(4, "session/update", {
        update: {
          sessionUpdate: "plan",
          entries: [{ content: "Ignored plan step", status: "in_progress" }],
        },
      }),
    });
    resolve([
      event(1, "agent_message", { text: "Prepare release" }),
      event(2, "project_task", {
        status: "Old saved status",
        plan: [{ title: "Legacy step", status: "in_progress" }],
      }),
    ]);
  });
  expect(await screen.findByText("Running integration checks")).toBeTruthy();
  expect(screen.queryByText("Old saved status")).toBeNull();
  expect(screen.queryByText("Ignored plan step")).toBeNull();
  expect(screen.queryByText("Legacy step")).toBeNull();
  expect(screen.queryByText("Prepare release")).toBeNull();
  click("Open Build conversation");
  expect(props.onOpen).toHaveBeenCalledWith(
    "Build",
    expect.objectContaining({ root: "root" }),
  );
  act(() =>
    mock.listener!({
      payload: event(5, "user_message", { text: "New assignment" }),
    }),
  );
  expect(screen.getByText("Running integration checks")).toBeTruthy();
  expect(screen.queryByText("New assignment")).toBeNull();
});

it("renders recursive sub-sub-subagent accordions, rolls up active state, and searches deep descendants", async () => {
  mock.call.mockImplementation(async (_, { sessionId }) => {
    if (sessionId === "Build")
      return [event(1, "project_task", { status: "Coordinating SDK verification" }, "Build")];
    if (sessionId === "SDK Tester")
      return [event(1, "project_task", { status: "Delegated language checks" }, "SDK Tester")];
    if (sessionId === "Python Runner")
      return [event(1, "project_task", { status: "Executing pytest suite" }, "Python Runner")];
    return [];
  });
  const sessions = [
    session("root", "idle", null),
    session("Build", "completed", "root"),
    session("SDK Tester", "completed", "Build"),
    session("Python Runner", "working", "SDK Tester"),
    session("Node Runner", "completed", "SDK Tester"),
  ];
  render(<ProjectTasks {...props} sessions={sessions} />);
  expect(await screen.findByText("Coordinating SDK verification")).toBeTruthy();
  // Build rolls up into Working because its grandchild Python Runner is working.
  expect(screen.getByText("Working")).toBeTruthy();
  expect(screen.getByText("1 working")).toBeTruthy();
  const topTrigger = "Subagents for Build, 1 subagent · working";
  expect(
    screen.getByRole("button", { name: topTrigger }).getAttribute("aria-expanded"),
  ).toBe("false");
  expect(screen.queryByText("SDK Tester")).toBeNull();

  // Manual accordion expansion reveals depth 1, then depth 2.
  click(topTrigger);
  expect(screen.getByText("SDK Tester")).toBeTruthy();
  expect(screen.getByText("Delegated language checks")).toBeTruthy();
  const nestedTrigger = "Subagents for SDK Tester, 2 subagents · 1 working";
  expect(
    screen.getByRole("button", { name: nestedTrigger }).getAttribute("aria-expanded"),
  ).toBe("false");
  expect(screen.queryByText("Python Runner")).toBeNull();
  click(nestedTrigger);
  expect(screen.getByText("Python Runner")).toBeTruthy();
  expect(screen.getByText("Executing pytest suite")).toBeTruthy();
  expect(screen.getByText("Node Runner")).toBeTruthy();

  // Clicking a deeply nested sub-sub-subagent navigates with root = "root".
  click("Open Python Runner conversation");
  expect(props.onOpen).toHaveBeenCalledWith(
    "Python Runner",
    expect.objectContaining({ root: "root" }),
  );

  // Collapse top accordion, then verify search automatically expands the path to a deep descendant.
  click(topTrigger);
  await waitFor(() => expect(screen.queryByText("Python Runner")).toBeNull());
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "pytest" },
  });
  expect(
    screen.getByRole("button", { name: topTrigger }).getAttribute("aria-expanded"),
  ).toBe("true");
  expect(
    screen.getByRole("button", { name: nestedTrigger }).getAttribute("aria-expanded"),
  ).toBe("true");
  expect(screen.getByText("Python Runner")).toBeTruthy();
});

it("auto-expands ancestor accordions when a nested subagent needs user input", async () => {
  mock.call.mockResolvedValue([]);
  render(
    <ProjectTasks
      {...props}
      sessions={[
        session("root", "idle", null),
        session("Migration", "completed", "root"),
        session("Schema Audit", "completed", "Migration"),
        session("Backfill Check", "needs_input", "Schema Audit"),
      ]}
    />,
  );
  expect(await screen.findByText("Needs you")).toBeTruthy();
  expect(screen.getByText("1 needs you")).toBeTruthy();
  expect(screen.getByText("Backfill Check")).toBeTruthy();
  expect(screen.getByText("Waiting")).toBeTruthy();
  expect(
    screen
      .getByRole("button", {
        name: "Subagents for Migration, 1 subagent · needs you",
      })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(
    screen
      .getByRole("button", {
        name: "Subagents for Schema Audit, 1 subagent · needs you",
      })
      .getAttribute("aria-expanded"),
  ).toBe("true");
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

it("links a unique PR (including on a nested subagent), lists a shared one once, and removes closed PRs", async () => {
  mock.call.mockResolvedValue([]);
  const url = "https://github.com/example/demo/pull/42";
  const snapshot = {
    sessionId: "Subworker",
    pullRequest: {
      title: "Release",
      url,
      number: 42,
      mark: "open",
      merged: false,
    },
  } as PullRequestSnapshot;
  mock.pullRequests.Subworker = snapshot;
  const sessions = [
    session("Build", "working", "root"),
    session("Subworker", "completed", "Build"),
    session("Test", "working", "root"),
  ];
  const view = render(<ProjectTasks {...props} sessions={sessions} />);
  click("Only open pull requests");
  expect(screen.queryByText("Test")).toBeNull();
  expect(screen.getByText("Subworker")).toBeTruthy();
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

it("restores the selected task, expanded subagent accordion and active filter when opening a sibling", async () => {
  mock.call.mockResolvedValue([]);
  const sessions = [
    session("Build", "working", "root"),
    session("Compile Check", "completed", "Build"),
    session("Other", "completed", "root"),
  ];
  const view = render(<ProjectTasks {...props} sessions={sessions} />);
  await screen.findByRole("button", {
    name: "Subagents for Build, 1 subagent",
  });
  click("Subagents for Build, 1 subagent");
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
  expect(await screen.findByText("Compile Check")).toBeTruthy();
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
  expect(screen.getByText("Compile Check")).toBeTruthy();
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

it("nests provider workers owned by a task inside that task's subagents accordion", async () => {
  mock.call.mockResolvedValue([
    event(1, "project_task", { status: "Parent task" }),
  ]);
  render(
    <ProjectTasks
      {...props}
      sessions={[{ ...session("Build", "working"), acpSessionId: null }]}
      running={[
        {
          sessionId: "worker-1",
          parentId: "wire-build",
          ownerId: "Build",
          description: "Checking types",
          title: "Reviewer",
          status: "running",
        },
      ]}
    />,
  );
  expect(await screen.findByText("Parent task")).toBeTruthy();
  click("Subagents for Build, 1 subagent · working");
  expect(screen.getByText("Reviewer")).toBeTruthy();
  expect(screen.getByText("Checking types")).toBeTruthy();
});

it("resolves roots across archived parents, skips closed or archived intermediate tabs, and isolates cycles", () => {
  const mk = (
    id: string,
    parentSessionId: string | null,
    isOrchestrator = false,
    projectId = "proj-a",
  ) =>
    ({
      ...session(id, "completed", parentSessionId),
      isOrchestrator,
      projectId,
    }) as SessionRecord;

  const all = [
    mk("root", null, true),
    mk("archived-mid", "root"),
    mk("closed-mid", "root"),
    mk("leaf-under-archived", "archived-mid"),
    mk("leaf-under-closed", "closed-mid"),
    mk("cycle-a", "cycle-b"),
    mk("cycle-b", "cycle-a"),
    mk("child-of-cycle", "cycle-a"),
    mk("foreign-child", "root", false, "proj-b"),
  ];
  const roots = projectRoots(all);
  expect(roots.get("root")).toBe("root");
  expect(roots.get("leaf-under-archived")).toBe("root");
  expect(roots.get("leaf-under-closed")).toBe("root");
  expect(roots.get("cycle-a")).toBeUndefined();
  expect(roots.get("foreign-child")).toBeUndefined();

  // Visible unarchived sessions omit "archived-mid", while "closed-mid" has its tab closed.
  const visible = new Set(["root", "closed-mid", "leaf-under-archived", "leaf-under-closed"]);
  const closedTabs = new Set(["closed-mid"]);
  expect(
    openAncestorSessionId(all, visible, closedTabs, "leaf-under-closed"),
  ).toBe("root");
  expect(
    openAncestorSessionId(all, visible, closedTabs, "leaf-under-archived"),
  ).toBe("root");

  // Non-cyclic child attached to a cycle node still nests under its immediate parent.
  const built = projectTasks(
    [mk("cycle-a", "cycle-b"), mk("cycle-b", "cycle-a"), mk("child-of-cycle", "cycle-a")],
    {},
    {},
    [],
  );
  const cycleA = built.tasks.find((t) => t.session.id === "cycle-a")!;
  expect(cycleA.children.map((c) => c.session.id)).toEqual(["child-of-cycle"]);
});

it("re-expands a manually collapsed accordion when attention, PR filter, or selection requires it and propagates error tone", async () => {
  mock.call.mockResolvedValue([]);
  const sessions = [
    session("root", "idle", null),
    session("Parent", "completed", "root"),
    session("Child", "working", "Parent"),
  ];
  const view = render(<ProjectTasks {...props} sessions={sessions} />);
  const browseTrigger = await screen.findByRole("button", {
    name: "Subagents for Parent, 1 subagent · working",
  });
  // Open then manually collapse in browse mode.
  fireEvent.click(browseTrigger);
  fireEvent.click(browseTrigger);
  await waitFor(() => expect(screen.queryByText("Child")).toBeNull());

  // Child transitions to error -> parent rolls up error tone and auto-expands despite browse collapse.
  const errored = [
    session("root", "idle", null),
    session("Parent", "completed", "root"),
    session("Child", "error", "Parent"),
  ];
  view.rerender(<ProjectTasks {...props} sessions={errored} />);
  expect(await screen.findByText("Child")).toBeTruthy();
  expect(screen.getByText("Error")).toBeTruthy();
  const parentBtn = screen.getByRole("button", {
    name: "Open Parent conversation",
  });
  expect(parentBtn.getAttribute("aria-description")).toBe("error");
  expect(
    parentBtn.closest(".project-task-card")?.getAttribute("data-tone"),
  ).toBe("error");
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

it("shows only workers and their own status updates across messages and shell commands", async () => {
  mock.call.mockImplementation(async (_, { sessionId }) =>
    sessionId === "root"
      ? [event(1, "user_message", { text: "whats it doing" }, "root")]
      : [event(2, "project_task", { status: "Reading code" })],
  );
  render(
    <ProjectTasks
      {...props}
      sessions={[session("root", "working"), session("Build", "working")]}
    />,
  );
  await screen.findByText("Reading code");
  expect(screen.queryByText("whats it doing")).toBeNull();
  act(() => {
    mock.listener!({ payload: event(3, "user_message", { text: "Follow up" }) });
    mock.listener!({ payload: event(4, "project_task", { status: "Checking traces" }) });
    mock.listener!({
      payload: event(5, "session/update", {
        update: { sessionUpdate: "tool_call", title: "git show HEAD" },
      }),
    });
    mock.listener!({
      payload: event(
        6,
        "session/update",
        { update: { sessionUpdate: "plan", entries: [{ content: "Lead plan" }] } },
        "root",
      ),
    });
  });
  expect(screen.getByText("Checking traces")).toBeTruthy();
  expect(screen.queryByText("git show HEAD")).toBeNull();
  expect(screen.queryByText("Follow up")).toBeNull();
  expect(screen.queryByText("Lead plan")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open root conversation" })).toBeNull();
});

it("immediately reveals and hides section and subagent accordions under reduced motion", async () => {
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
    mock.call.mockResolvedValue([]);

    render(
      <MotionConfig reducedMotion="always">
        <ProjectTasks
          {...props}
          sessions={[
            session("Build", "completed", "root"),
            session("Child one", "completed", "Build"),
            session("Child two", "completed", "Build"),
          ]}
        />
      </MotionConfig>,
    );

    const subagentsTrigger = await screen.findByRole("button", {
      name: "Subagents for Build, 2 subagents",
    });
    const sectionTrigger = screen.getByRole("button", { name: /Finished\s*1/ });

    const subagentsContent = subagentsTrigger
      .closest(".project-task-subagents")!
      .querySelector<HTMLElement>('[data-slot="collapsible-content"]')!;
    const subagentsPanel = subagentsContent.querySelector<HTMLElement>(
      '[data-fluid-disclosure="panel"]',
    )!;
    const sectionContent = sectionTrigger
      .closest(".project-tasks-section")!
      .querySelector<HTMLElement>('[data-slot="collapsible-content"]')!;
    const sectionPanel = sectionContent.querySelector<HTMLElement>(
      '[data-fluid-disclosure="panel"]',
    )!;

    // Subagents accordion starts closed, hidden, inert, and unmounted.
    expect(subagentsTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(subagentsContent.hidden).toBe(true);
    expect(subagentsContent.hasAttribute("inert")).toBe(true);
    expect(screen.queryByText("Child one")).toBeNull();

    // Section starts settled open with natural height and unclipped overflow.
    expect(sectionTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(sectionContent.hidden).toBe(false);
    expect(sectionContent.hasAttribute("inert")).toBe(false);
    expect(sectionPanel.style.height).toBe("auto");
    expect(sectionPanel.classList.contains("overflow-visible")).toBe(true);

    // Opening the subagents accordion under reduced motion immediately enters the settled "open" phase.
    fireEvent.click(subagentsTrigger);
    expect(subagentsTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(subagentsContent.hidden).toBe(false);
    expect(subagentsContent.hasAttribute("inert")).toBe(false);
    expect(screen.getByText("Child one")).toBeTruthy();
    expect(subagentsPanel.classList.contains("overflow-visible")).toBe(true);
    await waitFor(() => expect(subagentsPanel.style.height).toBe("auto"));

    // Closing under reduced motion hides and unmounts immediately.
    fireEvent.click(subagentsTrigger);
    expect(subagentsTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(subagentsContent.hidden).toBe(true);
    expect(subagentsContent.hasAttribute("inert")).toBe(true);
    expect(screen.queryByText("Child one")).toBeNull();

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
  mock.call.mockResolvedValue([]);

  render(
    <ProjectTasks
      {...props}
      sessions={[
        session("Build", "completed", "root"),
        session("Verify exit", "completed", "Build"),
      ]}
    />,
  );

  const subagentsTrigger = await screen.findByRole("button", {
    name: "Subagents for Build, 1 subagent",
  });
  const subagentsContent = subagentsTrigger
    .closest(".project-task-subagents")!
    .querySelector<HTMLElement>('[data-slot="collapsible-content"]')!;

  fireEvent.click(subagentsTrigger);
  expect(screen.getByText("Verify exit")).toBeTruthy();

  // Closing keeps the panel mounted and unhidden (but inert) while animating out,
  // then hides and unmounts once exit completes.
  fireEvent.click(subagentsTrigger);
  expect(subagentsTrigger.getAttribute("aria-expanded")).toBe("false");
  expect(subagentsContent.hasAttribute("inert")).toBe(true);
  expect(subagentsContent.hidden).toBe(false);
  expect(screen.getByText("Verify exit")).toBeTruthy();

  await waitFor(() => {
    expect(subagentsContent.hidden).toBe(true);
    expect(screen.queryByText("Verify exit")).toBeNull();
  });
});
