// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { browserBootstrap } from "./lib/api";
import type { Project } from "./lib/bindings/Project";
import type { SessionRecord } from "./lib/bindings/SessionRecord";
import { applyFeatureFlags, resetFeatureFlags } from "./lib/feature-flags";
import { PINNED_CHATS_KEY } from "./lib/pinned-chats";

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  ready: true,
  sessions: [] as SessionRecord[],
  projects: [] as Project[],
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("./lib/api", async (original) => ({
  ...(await original<typeof import("./lib/api")>()),
  call: mocks.call,
}));
vi.mock("./lib/provider-config", () => ({
  useProviderConfig: () => ({ busy: false, selections: {} }),
}));
vi.mock("./components/ModelMenu", () => ({
  DiscoveryModelMenu: () => <button>Choose model</button>,
}));
vi.mock("./components/BackgroundProcesses", () => ({
  BackgroundProcesses: () => null,
}));
vi.mock("./components/Chat", () => ({
  Chat: ({ session }: { session: SessionRecord }) => (
    <div aria-label="Active chat">{session.title}</div>
  ),
}));
vi.mock("./components/Settings", () => ({
  Settings: () => <div>Settings page</div>,
}));
vi.mock("./components/Worktrees", () => ({
  Worktrees: () => <div>Worktrees page</div>,
}));
vi.mock("./lib/store", () => ({
  useStore: () => ({
    data: {
      ...browserBootstrap,
      sessions: mocks.sessions,
      projects: mocks.projects,
      workspaces: [
        {
          id: "ws-1",
          name: "repo",
          path: "/repo",
          lastUsedAt: 0,
          available: true,
          isGitRoot: true,
        },
      ],
    },
    ready: mocks.ready,
    refresh: vi.fn().mockResolvedValue(undefined),
    error: null,
    setError: vi.fn(),
    updateSession: vi.fn(),
    loadedTranscripts: new Set<string>(),
    pullRequests: {},
  }),
}));

import App from "./App";

const baseSession = (overrides: Partial<SessionRecord>): SessionRecord => ({
  id: "s-1",
  title: "Regular task",
  projectId: null,
  workspaceId: "ws-1",
  isGit: true,
  providerId: "codex",
  cwd: "/repo",
  acpSessionId: null,
  nativeSessionId: null,
  worktreeId: null,
  status: "idle",
  mode: "gui",
  createdAt: 1,
  updatedAt: 1,
  lastActivityAt: 1,
  configOptions: [],
  modes: null,
  models: null,
  capabilities: {
    loadSession: false,
    resumeSession: false,
    configOptions: false,
    nativeHandoff: false,
    nativeHandoffReason: "",
    raw: {},
  },
  error: null,
  draft: "",
  scrollTop: 0,
  reviewOpen: false,
  sidebarSection: "changes",
  archived: false,
  parentSessionId: null,
  isOrchestrator: false,
  ...overrides,
});

beforeAll(() => {
  window.matchMedia = vi.fn().mockReturnValue({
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
  localStorage.clear();
  mocks.call.mockReset();
  applyFeatureFlags({
    chatSidebarEnabled: true,
    sidebarPullRequestIconsEnabled: true,
    projectsEnabled: false,
  });
  mocks.ready = true;
  mocks.projects = [
    {
      id: "proj-1",
      name: "Secret Project",
      workspaceId: "ws-1",
      activeOrchestratorSessionId: "orch-1",
      icon: "folder",
    },
  ];
  mocks.sessions = [
    baseSession({ id: "task-1", title: "Regular task" }),
    baseSession({
      id: "orch-1",
      title: "Secret Project Orchestrator",
      projectId: "proj-1",
      isOrchestrator: true,
    }),
    baseSession({
      id: "worker-1",
      title: "Secret Project Worker",
      projectId: "proj-1",
      parentSessionId: "orch-1",
    }),
  ];
});

afterEach(() => {
  cleanup();
  resetFeatureFlags();
});

it("hides projects UI and project sessions when projectsEnabled is false", async () => {
  localStorage.setItem(
    "harbor.last-view",
    JSON.stringify({ session: "orch-1" }),
  );
  localStorage.setItem(PINNED_CHATS_KEY, JSON.stringify(["orch-1", "task-1"]));

  render(<App />);

  // Sidebar Projects section is not rendered.
  expect(screen.queryByRole("region", { name: "Projects" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Create project" })).toBeNull();
  expect(screen.queryByText("Secret Project")).toBeNull();

  // Stored orchestrator view is pruned back to home, not rendered as active chat.
  await waitFor(() => {
    expect(screen.queryByLabelText("Active chat")).toBeNull();
  });
  expect(screen.getByLabelText("New task composer")).toBeTruthy();

  // Pinned section shows regular task, not orchestrator.
  const pinned = screen.getByRole("region", { name: "Pinned" });
  expect(pinned.textContent).toContain("Regular task");
  expect(pinned.textContent).not.toContain("Secret Project Orchestrator");

  // Search does not include orchestrator or worker sessions.
  fireEvent.click(screen.getByRole("button", { name: "Search · ⌘ K" }));
  const dialog = await screen.findByRole("dialog", { name: "Search" });
  expect(dialog.textContent).toContain("Regular task");
  expect(dialog.textContent).not.toContain("Secret Project Orchestrator");
  expect(dialog.textContent).not.toContain("Secret Project Worker");
});

it("shows projects UI when projectsEnabled is true", () => {
  applyFeatureFlags({
    chatSidebarEnabled: true,
    sidebarPullRequestIconsEnabled: true,
    projectsEnabled: true,
  });

  render(<App />);

  expect(screen.getByRole("region", { name: "Projects" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Create project" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Secret Project" })).toBeTruthy();
});

it("applies live feature flag updates immediately without remounting", async () => {
  render(<App />);
  expect(screen.queryByRole("region", { name: "Projects" })).toBeNull();

  applyFeatureFlags({
    chatSidebarEnabled: true,
    sidebarPullRequestIconsEnabled: true,
    projectsEnabled: true,
  });

  await waitFor(() => {
    expect(screen.getByRole("region", { name: "Projects" })).toBeTruthy();
  });
});

it("does not show archived state while restoring a hidden project view", () => {
  localStorage.setItem(
    "harbor.last-view",
    JSON.stringify({ session: "orch-1" }),
  );
  mocks.ready = false;

  const { rerender } = render(<App />);

  expect(screen.queryByText("This conversation is archived")).toBeNull();
  expect(screen.queryByRole("button", { name: "View archives" })).toBeNull();

  mocks.ready = true;
  rerender(<App />);

  expect(screen.queryByText("This conversation is archived")).toBeNull();
  expect(screen.queryByRole("button", { name: "View archives" })).toBeNull();
  expect(screen.getByLabelText("New task composer")).toBeTruthy();
});
