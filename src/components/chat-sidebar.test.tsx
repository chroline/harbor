// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Chat } from "./Chat";
import { applyFeatureFlags, resetFeatureFlags } from "../lib/feature-flags";
import { emptyTranscript } from "../lib/protocol";
import type { SessionRecord } from "../lib/bindings/SessionRecord";
import type { SubagentRecord } from "../lib/bindings/SubagentRecord";

const call = vi.fn(async (command: string, args?: any) => {
  if (command === "get_review") return { diff: "", files: [], status: "" };
  if (command === "project_documents") return ["index.md", "decisions.md"];
  if (command === "read_project_document") {
    return args?.path === "decisions.md"
      ? "Billing belongs to organizations."
      : "Billing overview";
  }
  if (command === "list_shell_terminals" || command === "list_detached_tabs") return [];
  if (command === "list_tool_processes") {
    return [
      {
        id: "watch",
        command: "watch CI",
        cwd: "/workspace",
        startedAt: 1,
        wireSessionId: "root",
        output: "pending",
        truncated: false,
        exitCode: null,
        stopped: false,
      },
      {
        id: "done",
        command: "git status",
        cwd: "/workspace",
        startedAt: 1,
        wireSessionId: "root",
        output: "",
        truncated: false,
        exitCode: 0,
        stopped: false,
      },
    ];
  }
  return undefined;
});
const mock = vi.hoisted(() => ({
  children: {} as Record<string, SubagentRecord>,
}));

vi.mock("./ProcessTerminal", () => ({
  ProcessTerminal: ({ initial }: { initial: { command: string } }) => (
    <div data-testid="process-terminal">{initial.command}</div>
  ),
}));
vi.mock("../lib/api", () => ({
  desktop: false,
  call: (...args: Parameters<typeof call>) => call(...args),
  json: (value: unknown) => value,
}));
vi.mock("../lib/store", () => ({
  useStore: () => ({
    data: {
      providers: [{ id: "codex", name: "Codex" }],
      projects: [
        {
          id: "billing",
          name: "Billing",
          workspaceId: "ws-1",
          activeOrchestratorSessionId: "chat",
          icon: "folder",
        },
      ],
      sessions: [],
    },
    transcripts: {
      chat: {
        ...emptyTranscript(),
        get children() {
          return mock.children;
        },
      },
    },
    loadTranscript: vi.fn().mockResolvedValue(undefined),
    setActiveSession: vi.fn(),
    loadedTranscripts: new Set(["chat"]),
    visibleTranscripts: new Set(["chat"]),
    updateSession: vi.fn(),
    setError: vi.fn(),
    pullRequests: {},
    rememberPullRequest: vi.fn(),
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
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
});
afterEach(() => {
  cleanup();
  resetFeatureFlags();
  call.mockClear();
  mock.children = {};
  localStorage.clear();
  document.querySelectorAll(".test-chat-actions, .topbar-sidebar-tabs").forEach((el) => el.remove());
});

const session = {
  id: "chat",
  providerId: "codex",
  title: "hey!",
  status: "idle",
  mode: "gui",
  draft: "",
  scrollTop: 0,
  reviewOpen: false,
  sidebarSection: "changes",
  capabilities: {},
  error: null,
} as SessionRecord;

it("opens with a launcher and opens Changes, Pull request, Agents, and Processes as closable task tabs", async () => {
  const user = userEvent.setup();
  render(<Chat session={session} />);
  expect(screen.queryByRole("complementary", { name: "Chat sidebar" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
  const panes = document.querySelectorAll(".review-pane");
  expect(panes).toHaveLength(1);
  const sidebar = screen.getByRole("complementary", { name: "Chat sidebar" });
  expect(within(sidebar).queryByRole("tablist", { name: "Sidebar sections" })).toBeNull();
  const launcher = within(sidebar).getByRole("group", { name: "Open a sidebar view" });
  expect(within(launcher).getByRole("button", { name: "Changes" })).toBeTruthy();
  expect(within(launcher).getByRole("button", { name: "Pull request" })).toBeTruthy();
  expect(within(launcher).getByRole("button", { name: "Agents" })).toBeTruthy();
  expect(within(launcher).getByRole("button", { name: "Processes" })).toBeTruthy();

  fireEvent.click(within(launcher).getByRole("button", { name: "Changes" }));
  const sections = within(sidebar).getByRole("tablist", { name: "Sidebar sections" });
  const changes = within(sections).getByRole("tab", { name: "Changes" });
  expect(changes.getAttribute("aria-selected")).toBe("true");
  expect(changes.classList.contains("task-tab")).toBe(true);
  expect(call).toHaveBeenCalledWith("get_review", { sessionId: "chat" });

  const openFromMenu = async (name: string) => {
    await user.click(within(sidebar).getByRole("button", { name: "Open sidebar tab" }));
    await user.click(await screen.findByRole("menuitem", { name }));
  };

  await openFromMenu("Pull request");
  expect(within(sections).getByRole("tab", { name: "Pull request" }).classList.contains("task-tab")).toBe(true);
  expect(within(sidebar).getByRole("heading", { name: "No pull request" })).toBeTruthy();
  expect(document.querySelectorAll(".review-pane")).toHaveLength(1);

  await openFromMenu("Agents");
  expect(within(sections).getByRole("tab", { name: "Agents" }).classList.contains("task-tab")).toBe(true);
  expect(within(sidebar).getByRole("heading", { name: "No agents yet" })).toBeTruthy();
  expect(within(sidebar).queryByRole("textbox")).toBeNull();
  expect(document.querySelectorAll(".review-pane")).toHaveLength(1);

  await openFromMenu("Processes");
  expect(within(sections).getByRole("tab", { name: "Processes" }).classList.contains("task-tab")).toBe(true);
  const row = await within(sidebar).findByRole("button", { name: "watch CI" });
  expect(within(sidebar).queryByRole("button", { name: "git status" })).toBeNull();
  fireEvent.click(row);
  expect(screen.getByTestId("process-terminal").textContent).toBe("watch CI");
  expect(screen.queryByRole("tab", { name: "watch CI" })).toBeNull();
  expect(document.querySelectorAll(".review-pane")).toHaveLength(1);

  // Closing every open tab returns to the launcher screen.
  for (const label of ["Processes", "Agents", "Pull request", "Changes"]) {
    fireEvent.click(within(sidebar).getByRole("button", { name: `Close ${label}` }));
  }
  expect(within(sidebar).queryByRole("tablist", { name: "Sidebar sections" })).toBeNull();
  expect(within(sidebar).getByRole("group", { name: "Open a sidebar view" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Close sidebar" }));
  expect(screen.queryByRole("complementary", { name: "Chat sidebar" })).toBeNull();
  // Closing hands focus back to the control that opens it again.
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Toggle sidebar" }));
});

it("renders section tabs and the add menu in the top-bar strip and keeps the card for content", async () => {
  const user = userEvent.setup();
  const strip = document.createElement("div");
  strip.className = "topbar-sidebar-tabs";
  document.body.appendChild(strip);
  render(
    <Chat
      session={{ ...session, reviewOpen: true }}
      sidebarTabsTarget={strip}
    />,
  );
  const sections = within(strip).getByRole("tablist", { name: "Sidebar sections" });
  expect(within(sections).getByRole("tab", { name: "Changes" }).classList.contains("task-tab")).toBe(true);
  expect(within(strip).getByRole("button", { name: "Open sidebar tab" })).toBeTruthy();
  expect(document.querySelector(".review-card [aria-label='Sidebar sections']")).toBeNull();
  const sidebar = screen.getByRole("complementary", { name: "Chat sidebar" });
  await user.click(within(strip).getByRole("button", { name: "Open sidebar tab" }));
  await user.click(await screen.findByRole("menuitem", { name: "Pull request" }));
  expect(within(sidebar).getByRole("heading", { name: "No pull request" })).toBeTruthy();
  expect(within(sidebar).queryByRole("tablist")).toBeNull();
});

it("names the section panel after its tab and walks Tab from the strip into the column", async () => {
  const user = userEvent.setup();
  const strip = document.createElement("div");
  strip.className = "topbar-sidebar-tabs";
  document.body.appendChild(strip);
  render(<Chat session={{ ...session, reviewOpen: true }} sidebarTabsTarget={strip} />);
  const sidebar = screen.getByRole("complementary", { name: "Chat sidebar" });
  const changes = within(strip).getByRole("tab", { name: "Changes" });
  const close = within(strip.parentElement as HTMLElement).getByRole("button", { name: "Toggle sidebar" });
  expect(within(strip).queryByRole("button", { name: "Close sidebar" })).toBeNull();
  const panel = within(sidebar).getByRole("tabpanel", { name: "Changes" });
  expect(changes.getAttribute("aria-controls")).toBe(panel.id);

  // The strip sits far from the column in document order, so its controls
  // are reached through the column's entry point instead.
  const closeChanges = within(strip).getByRole("button", { name: "Close Changes" });
  const addTab = within(strip).getByRole("button", { name: "Open sidebar tab" });
  expect([changes, closeChanges, addTab, close].map((node) => node.tabIndex)).toEqual([-1, -1, -1, -1]);
  const guard = sidebar.querySelector<HTMLElement>("[data-focus-guard]")!;
  guard.focus();
  expect(document.activeElement).toBe(changes);
  fireEvent.keyDown(changes, { key: "Tab" });
  expect(document.activeElement).toBe(closeChanges);
  fireEvent.keyDown(closeChanges, { key: "Tab" });
  expect(document.activeElement).toBe(addTab);
  fireEvent.keyDown(addTab, { key: "Tab" });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Tab" });
  expect(document.activeElement).toBe(within(panel).getByRole("button", { name: "Refresh changes" }));
  // Back out of the content: Close, then strip controls in reverse order.
  guard.focus();
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(addTab);
  fireEvent.keyDown(addTab, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(closeChanges);
  fireEvent.keyDown(closeChanges, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(changes);

  // Open Agents from the strip menu: only the selected tab points at the panel,
  // and a section with nothing to focus still receives focus on its panel.
  await user.click(addTab);
  await user.click(await screen.findByRole("menuitem", { name: "Agents" }));
  expect(changes.hasAttribute("aria-controls")).toBe(false);
  const agents = within(sidebar).getByRole("tabpanel", { name: "Agents" });
  fireEvent.keyDown(close, { key: "Tab" });
  expect(document.activeElement).toBe(agents);

  // Closing a focused tab restores focus to the next remaining tab, and then
  // to the add button when the last tab closes.
  const closeAgents = within(strip).getByRole("button", { name: "Close Agents" });
  closeAgents.focus();
  fireEvent.click(closeAgents);
  expect(document.activeElement).toBe(changes);
  closeChanges.focus();
  fireEvent.click(closeChanges);
  expect(document.activeElement).toBe(addTab);
});

it.each([
  { providerId: "codex", title: "Worker", description: null, cardTitle: "Worker" },
  {
    providerId: "claude",
    title: "general-purpose",
    description: "Landing review A",
    cardTitle: "Landing review A",
  },
  {
    providerId: "claude",
    title: "Scout (general-purpose)",
    description: "Landing review B",
    cardTitle: "Scout (general-purpose)",
  },
] as const)("uses $cardTitle for the Agents card and worker tab ($providerId)", ({ providerId, title, description, cardTitle }) => {
  mock.children = {
    worker: {
      sessionId: "worker",
      parentId: "root",
      title,
      description,
      state: { type: "idle" },
      capabilities: { harborConnected: true },
    },
  };
  const tabsTarget = document.createElement("div");
  tabsTarget.className = "test-chat-actions";
  document.body.appendChild(tabsTarget);
  render(<Chat session={{ ...session, providerId, reviewOpen: true, sidebarSection: "agents" }} tabsTarget={tabsTarget} />);
  const sidebar = screen.getByRole("complementary", { name: "Chat sidebar" });
  expect(within(sidebar).queryByRole("textbox")).toBeNull();
  const card = within(sidebar).getByRole("button", { name: `Open ${cardTitle} conversation` });
  expect(card.classList.contains("subagent-card")).toBe(true);
  expect(card.querySelector(".subagent-card-title")?.textContent).toBe(cardTitle);
  expect(card.querySelector(".subagent-card-description")?.textContent ?? null).toBe(cardTitle === title ? description : title);
  expect(within(card).queryByText("idle")).toBeNull();
  expect(within(sidebar).queryByRole("button", { name: `Open ${cardTitle} in a new window` })).toBeNull();
  fireEvent.click(card);
  expect(screen.getByRole("tab", { name: cardTitle }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: session.title })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: `Message ${cardTitle}` })).toBeTruthy();
  expect(within(sidebar).queryByRole("textbox")).toBeNull();
});

it("offers Context as a closable sidebar tab for project sessions and hides it for ordinary chats", async () => {
  const user = userEvent.setup();
  const { unmount } = render(<Chat session={session} />);
  fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
  const ordinaryLauncher = within(
    screen.getByRole("complementary", { name: "Chat sidebar" }),
  ).getByRole("group", { name: "Open a sidebar view" });
  expect(within(ordinaryLauncher).queryByRole("button", { name: "Context" })).toBeNull();
  unmount();

  render(
    <Chat
      session={{
        ...session,
        projectId: "billing",
        isOrchestrator: true,
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
  const sidebar = screen.getByRole("complementary", { name: "Chat sidebar" });
  const launcher = within(sidebar).getByRole("group", { name: "Open a sidebar view" });
  fireEvent.click(within(launcher).getByRole("button", { name: "Context" }));

  const sections = within(sidebar).getByRole("tablist", { name: "Sidebar sections" });
  const contextTab = within(sections).getByRole("tab", { name: "Context" });
  expect(contextTab.getAttribute("aria-selected")).toBe("true");
  const panel = within(sidebar).getByRole("tabpanel", { name: "Context" });
  await within(panel).findByText("Billing overview");

  await user.click(within(panel).getByRole("button", { name: /Decisions/ }));
  await within(panel).findByText("Billing belongs to organizations.");

  fireEvent.click(within(sidebar).getByRole("button", { name: "Close Context" }));
  expect(within(sidebar).queryByRole("tablist", { name: "Sidebar sections" })).toBeNull();
});

it("reconciles an open Context tab without crashing when projectsEnabled turns off live", async () => {
  render(
    <Chat
      session={{
        ...session,
        projectId: "billing",
        isOrchestrator: true,
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
  const sidebar = screen.getByRole("complementary", { name: "Chat sidebar" });
  const launcher = within(sidebar).getByRole("group", { name: "Open a sidebar view" });
  fireEvent.click(within(launcher).getByRole("button", { name: "Context" }));
  expect(within(sidebar).getByRole("tab", { name: "Context" })).toBeTruthy();

  applyFeatureFlags({
    chatSidebarEnabled: true,
    sidebarPullRequestIconsEnabled: true,
    projectsEnabled: false,
  });

  await waitFor(() => {
    expect(within(sidebar).queryByRole("tab", { name: "Context" })).toBeNull();
  });
  expect(within(sidebar).getByRole("group", { name: "Open a sidebar view" })).toBeTruthy();
});

it("persists removal of a reconciled Context tab even when the sidebar is closed", async () => {
  const projectSession = {
    ...session,
    projectId: "billing",
    isOrchestrator: true,
  };
  const { unmount } = render(<Chat session={projectSession} />);
  fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
  const sidebar = screen.getByRole("complementary", { name: "Chat sidebar" });
  const launcher = within(sidebar).getByRole("group", { name: "Open a sidebar view" });
  fireEvent.click(within(launcher).getByRole("button", { name: "Context" }));
  expect(within(sidebar).getByRole("tab", { name: "Context" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Close sidebar" }));
  expect(screen.queryByRole("complementary", { name: "Chat sidebar" })).toBeNull();

  applyFeatureFlags({
    chatSidebarEnabled: true,
    sidebarPullRequestIconsEnabled: true,
    projectsEnabled: false,
  });

  await waitFor(() => {
    expect(localStorage.getItem("harbor.sidebar-tabs.chat")).toBe("[]");
  });

  unmount();
  applyFeatureFlags({
    chatSidebarEnabled: true,
    sidebarPullRequestIconsEnabled: true,
    projectsEnabled: true,
  });

  render(<Chat session={projectSession} />);
  fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
  const reopenedSidebar = screen.getByRole("complementary", { name: "Chat sidebar" });
  expect(within(reopenedSidebar).queryByRole("tab", { name: "Context" })).toBeNull();
  expect(within(reopenedSidebar).getByRole("group", { name: "Open a sidebar view" })).toBeTruthy();
});
