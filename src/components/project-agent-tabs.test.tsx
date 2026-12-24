// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Chat } from "./Chat";
import { emptyTranscript } from "../lib/protocol";
import type { SessionRecord } from "../lib/bindings/SessionRecord";

const mock = vi.hoisted(() => ({
  sessions: [] as SessionRecord[],
  call: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../lib/api", () => ({
  desktop: false,
  call: mock.call,
  json: (value: unknown) => value,
}));
vi.mock("./ProcessTerminal", () => ({ ProcessTerminal: () => null }));
vi.mock("./NativeTerminal", () => ({ NativeTerminal: () => null }));
vi.mock("./ModelMenu", () => ({
  WorkerModelMenu: () => <button disabled>Provider-managed model</button>,
  SessionModelMenu: () => <button disabled>Choose model</button>,
}));
vi.mock("../lib/store", () => ({
  useStore: () => ({
    activeSubagents: {},
    data: {
      providers: [{ id: "codex", name: "Codex" }],
      projects: [],
      sessions: mock.sessions,
    },
    transcripts: Object.fromEntries(
      mock.sessions.map((s) => [s.id, emptyTranscript()]),
    ),
    loadTranscript: vi.fn().mockResolvedValue(undefined),
    setActiveSession: vi.fn(),
    loadedTranscripts: new Set(mock.sessions.map((s) => s.id)),
    visibleTranscripts: new Set(mock.sessions.map((s) => s.id)),
    updateSession: vi.fn(),
    setError: vi.fn(),
    configuration: {
      get: () => ({ busy: false, pending: [] }),
      blocked: () => false,
    },
  }),
}));

beforeAll(() => {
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
    addListener() {},
    removeListener() {},
  }));
});

beforeEach(() => {
  mock.call.mockResolvedValue(undefined);
});

afterEach(() => {
  mock.sessions = [];
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

const baseSession: SessionRecord = {
  id: "lead",
  title: "OTel Cleanup",
  projectId: "project",
  parentSessionId: null,
  isOrchestrator: true,
  workspaceId: "workspace",
  isGit: true,
  providerId: "codex",
  cwd: "/workspace",
  acpSessionId: "acp-lead",
  nativeSessionId: null,
  worktreeId: null,
  status: "completed",
  mode: "gui",
  createdAt: 1,
  updatedAt: 2,
  lastActivityAt: 2,
  configOptions: [],
  modes: null,
  models: null,
  capabilities: {
    loadSession: true,
    resumeSession: true,
    configOptions: false,
    nativeHandoff: false,
    nativeHandoffReason: "",
    raw: null,
  },
  error: null,
  draft: "",
  scrollTop: 0,
  reviewOpen: false,
  sidebarSection: "context",
  archived: false,
};

it("closes errored project agent tabs via both the close button and Cmd+W", () => {
  const tabsTarget = document.createElement("div");
  document.body.appendChild(tabsTarget);
  const erroredA: SessionRecord = {
    ...baseSession,
    id: "errored-a",
    parentSessionId: baseSession.id,
    isOrchestrator: false,
    title: "Independent code quality review · ENG-4448",
    acpSessionId: null,
    status: "error",
    error: "session/new timed out",
    createdAt: 10,
  };
  const erroredB: SessionRecord = {
    ...erroredA,
    id: "errored-b",
    title: "Independent code quality review · ENG-4452",
    createdAt: 20,
  };
  mock.sessions = [baseSession, erroredA, erroredB];
  const open = vi.fn();
  const close = vi.fn();
  const view = render(
    <Chat
      tabsTarget={tabsTarget}
      session={erroredB}
      onOpenProjectAgent={open}
      onCloseProjectAgent={close}
    />,
  );
  // Close active errored tab via its X button.
  fireEvent.click(
    screen.getByRole("button", { name: `Close ${erroredB.title}` }),
  );
  expect(close).toHaveBeenCalledWith(erroredB.id);
  close.mockClear();
  // Close inactive errored tab via its X button.
  fireEvent.click(
    screen.getByRole("button", { name: `Close ${erroredA.title}` }),
  );
  expect(close).toHaveBeenCalledWith(erroredA.id);
  close.mockClear();
  // Close active errored tab via Cmd+W.
  fireEvent.keyDown(window, { key: "w", metaKey: true });
  expect(close).toHaveBeenCalledWith(erroredB.id);
  view.unmount();
  tabsTarget.remove();
});
