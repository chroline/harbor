// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Worktrees } from "./Worktrees";
import { applyFeatureFlags, resetFeatureFlags } from "../lib/feature-flags";

const mock = vi.hoisted(() => ({
  call: vi.fn(),
  refresh: vi.fn(),
  setError: vi.fn(),
  projects: [] as unknown[],
  sessions: [] as unknown[],
  archives: [] as unknown[],
}));
vi.mock("../lib/api", () => ({ call: mock.call }));
vi.mock("../lib/store", () => ({
  useStore: () => ({
    data: {
      workspaces: [
        {
          id: "repo",
          name: "repository",
          path: "/repo",
          available: true,
          isGitRoot: true,
        },
      ],
      projects: mock.projects,
      sessions: mock.sessions,
      archives: mock.archives,
      worktrees: [],
    },
    refresh: mock.refresh,
    setError: mock.setError,
  }),
}));
beforeAll(() => {
  window.matchMedia = vi
    .fn()
    .mockReturnValue({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => {
  vi.clearAllMocks();
  resetFeatureFlags();
  mock.projects = [];
  mock.sessions = [];
  mock.archives = [];
});
afterEach(() => {
  cleanup();
  resetFeatureFlags();
});

it("distinguishes pending and failed loads from an empty workspace, and allows retry", async () => {
  let reject!: (error: Error) => void;
  mock.call.mockImplementation(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  const user = userEvent.setup();
  render(<Worktrees onSession={vi.fn()} onNew={vi.fn()} />);
  expect(screen.getByRole("status").textContent).toContain("Loading worktrees");
  expect(screen.queryByRole("button", { name: /Start a new task/ })).toBeNull();
  reject(new Error("Folder unavailable"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Folder unavailable",
  );
  expect(screen.queryByRole("button", { name: /Start a new task/ })).toBeNull();
  mock.call.mockResolvedValue([
    { path: "/repo", branch: "main", is_main: true },
  ]);
  await user.click(
    screen.getByRole("button", { name: "Refresh worktrees and archives" }),
  );
  await screen.findByText("Main checkout");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(mock.setError).not.toHaveBeenCalled();
});

it("keeps previously loaded rows visible when refresh fails", async () => {
  mock.call.mockResolvedValue([
    { path: "/repo", branch: "main", is_main: true },
  ]);
  const user = userEvent.setup();
  render(<Worktrees onSession={vi.fn()} onNew={vi.fn()} />);
  await screen.findByText("Main checkout");
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Refresh worktrees and archives" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  mock.call.mockRejectedValue(new Error("Workspace disconnected"));
  await user.click(
    screen.getByRole("button", { name: "Refresh worktrees and archives" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Previously loaded worktrees",
  );
  expect(screen.getByText("Main checkout")).toBeTruthy();
});

it("hides project worktree archives when projectsEnabled is false", async () => {
  applyFeatureFlags({
    chatSidebarEnabled: true,
    sidebarPullRequestIconsEnabled: true,
    projectsEnabled: false,
  });
  mock.call.mockResolvedValue([]);
  mock.projects = [{ id: "proj-1", name: "Secret Project" }];
  mock.sessions = [
    {
      id: "task-1",
      title: "Regular archived task",
      projectId: null,
      cwd: "/repo",
      archived: true,
      isOrchestrator: false,
      parentSessionId: null,
    },
    {
      id: "orch-1",
      title: "Secret Project Orchestrator",
      projectId: "proj-1",
      cwd: "/repo",
      archived: true,
      isOrchestrator: true,
      parentSessionId: null,
    },
    {
      id: "worker-1",
      title: "Secret Project Worker",
      projectId: null,
      cwd: "/repo",
      archived: true,
      isOrchestrator: false,
      parentSessionId: "orch-1",
    },
  ];
  mock.archives = [
    {
      id: "arch-task",
      sessionId: "task-1",
      restored: false,
      createdAt: Date.now(),
      worktree: {
        id: "wt-task",
        projectId: null,
        repo: "/repo",
        path: "/repo/wt-task",
        branch: "harbor/task-1",
        owned: true,
        state: "archived",
      },
    },
    {
      id: "arch-orch",
      sessionId: "orch-1",
      restored: false,
      createdAt: Date.now(),
      worktree: {
        id: "wt-orch",
        projectId: "proj-1",
        repo: "/repo",
        path: "/repo/wt-orch",
        branch: "harbor/orch-1",
        owned: true,
        state: "archived",
      },
    },
    {
      id: "arch-worker",
      sessionId: "worker-1",
      restored: false,
      createdAt: Date.now(),
      worktree: {
        id: "wt-worker",
        projectId: null,
        repo: "/repo",
        path: "/repo/wt-worker",
        branch: "harbor/worker-1",
        owned: true,
        state: "archived",
      },
    },
  ];

  const user = userEvent.setup();
  render(<Worktrees onSession={vi.fn()} onNew={vi.fn()} />);
  await user.click(screen.getByRole("tab", { name: "Archives" }));

  expect(screen.getByText("Regular archived task")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Restore worktree harbor/task-1" }),
  ).toBeTruthy();
  expect(screen.queryByText("Secret Project Orchestrator")).toBeNull();
  expect(screen.queryByText("Secret Project Worker")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Restore worktree harbor/orch-1" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Restore worktree harbor/worker-1" }),
  ).toBeNull();
});
