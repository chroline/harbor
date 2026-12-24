// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ArchiveDialog, type ArchiveConfirmation } from "./ArchiveDialog";
import type { SessionRecord } from "../lib/bindings/SessionRecord";
import type { WorktreeRecord } from "../lib/bindings/WorktreeRecord";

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
});

afterEach(cleanup);

function makeSession(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    parentSessionId: null,
    isOrchestrator: false,
    id: "chat-1",
    title: "Update README screenshots and prose",
    projectId: null,
    workspaceId: "ws-1",
    isGit: true,
    providerId: "claude",
    cwd: "/worktrees/readme",
    acpSessionId: null,
    nativeSessionId: null,
    worktreeId: "wt-1",
    status: "idle",
    mode: "agent",
    createdAt: 1,
    updatedAt: 1,
    lastActivityAt: 1,
    configOptions: null,
    modes: null,
    models: null,
    capabilities: {
      loadSession: false,
      resumeSession: false,
      configOptions: false,
      nativeHandoff: false,
      nativeHandoffReason: "",
      raw: null,
    },
    error: null,
    draft: "",
    scrollTop: 0,
    reviewOpen: false,
    sidebarSection: "changes",
    archived: false,
    ...overrides,
  };
}

function makeWorktree(overrides: Partial<WorktreeRecord> = {}): WorktreeRecord {
  return {
    id: "wt-1",
    projectId: null,
    repo: "/repos/harbor",
    path: "/worktrees/readme",
    branch: "harbor/readme",
    owned: true,
    state: "active",
    ...overrides,
  };
}

function renderDialog({
  confirmation,
  worktrees = [makeWorktree()],
  sessions,
  onCancel = vi.fn(),
  onConfirm = vi.fn(),
}: {
  confirmation: ArchiveConfirmation | null;
  worktrees?: WorktreeRecord[];
  sessions?: SessionRecord[];
  onCancel?: () => void;
  onConfirm?: () => void;
}) {
  const allSessions = sessions ?? (confirmation ? [confirmation.session] : []);
  return {
    onCancel,
    onConfirm,
    ...render(
      <ArchiveDialog
        confirmation={confirmation}
        worktrees={worktrees}
        sessions={allSessions}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    ),
  };
}

it("renders nothing before it has ever opened", () => {
  renderDialog({ confirmation: null });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("explains uncommitted changes and backup behavior for an idle managed worktree", () => {
  const session = makeSession({ status: "idle" });
  renderDialog({
    confirmation: { session, confirmedDirty: true },
  });

  expect(
    screen.getByRole("dialog", {
      name: "Archive “Update README screenshots and prose”?",
    }),
  ).toBeTruthy();
  expect(
    screen.getByText(
      "This worktree has uncommitted changes. Archiving moves this conversation to Archives.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByText("Uncommitted changes are backed up first"),
  ).toBeTruthy();
  expect(
    screen.getByText(
      "Tracked, untracked, and ignored files are saved and can be restored anytime from Archives.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Archive conversation" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
});

it("uses active-agent wording and Stop and archive when running", () => {
  const session = makeSession({ status: "working" });
  renderDialog({
    confirmation: { session, confirmedDirty: false },
  });

  expect(
    screen.getByText(
      "The agent is still running. Archiving stops it and moves this conversation to Archives.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByText("Worktree files are backed up before removal"),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Stop and archive" }),
  ).toBeTruthy();
});

it("combines active-agent and dirty-worktree wording when both apply", () => {
  const session = makeSession({ status: "working" });
  renderDialog({
    confirmation: { session, confirmedDirty: true },
  });

  expect(
    screen.getByText(
      "The agent is still running and this worktree has uncommitted changes. Archiving stops the agent and moves this conversation to Archives.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByText("Uncommitted changes are backed up first"),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Stop and archive" }),
  ).toBeTruthy();
});

it("uses waiting-for-input wording when status is needs_input", () => {
  const session = makeSession({ status: "needs_input" });
  renderDialog({
    confirmation: { session, confirmedDirty: false },
  });

  expect(
    screen.getByText(
      "The agent is waiting for your input. Archiving stops it and moves this conversation to Archives.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Stop and archive" }),
  ).toBeTruthy();
});

it("notes that the worktree stays active when another conversation shares it", () => {
  const session = makeSession({ status: "idle" });
  const peer = makeSession({
    id: "chat-2",
    title: "Peer chat",
    worktreeId: "wt-1",
    cwd: "/worktrees/readme",
  });
  renderDialog({
    confirmation: { session, confirmedDirty: true },
    sessions: [session, peer],
  });

  expect(screen.getByText("Worktree stays active")).toBeTruthy();
  expect(
    screen.getByText(
      "Another conversation still uses this worktree. Its files will be backed up and removed only after all conversations using it are archived.",
    ),
  ).toBeTruthy();
});

it("detects shared folders even when both sessions point at the filesystem root", () => {
  const session = makeSession({ status: "idle", cwd: "/" });
  const peer = makeSession({
    id: "chat-2",
    title: "Peer chat",
    worktreeId: null,
    cwd: "/",
  });
  renderDialog({
    confirmation: { session, confirmedDirty: true },
    sessions: [session, peer],
  });

  expect(screen.getByText("Worktree stays active")).toBeTruthy();
});

it("omits the backup banner and states files stay untouched for non-worktree chats", () => {
  const session = makeSession({
    status: "working",
    worktreeId: null,
    cwd: "/repos/harbor",
  });
  renderDialog({
    confirmation: { session, confirmedDirty: false },
    worktrees: [],
  });

  expect(
    screen.getByText(
      "The agent is still running. Archiving stops it and moves this conversation to Archives. Your files won’t be changed.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("note")).toBeNull();
});

it("omits the backup banner for an unowned or missing worktree", () => {
  const session = makeSession({ status: "idle" });
  const { rerender } = renderDialog({
    confirmation: { session, confirmedDirty: true },
    worktrees: [makeWorktree({ owned: false })],
  });

  expect(
    screen.getByText(
      "This worktree has uncommitted changes. Archiving moves this conversation to Archives. Your files won’t be changed.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("note")).toBeNull();

  rerender(
    <ArchiveDialog
      confirmation={{ session, confirmedDirty: true }}
      worktrees={[]}
      sessions={[session]}
      onCancel={vi.fn()}
      onConfirm={vi.fn()}
    />,
  );
  expect(screen.queryByRole("note")).toBeNull();
});

it("retains the banner during exit even if the worktree flips to archived", () => {
  const session = makeSession({ status: "idle" });
  const { rerender } = renderDialog({
    confirmation: { session, confirmedDirty: true },
    worktrees: [makeWorktree({ state: "active" })],
  });

  expect(
    screen.getByText("Uncommitted changes are backed up first"),
  ).toBeTruthy();

  rerender(
    <ArchiveDialog
      confirmation={null}
      worktrees={[makeWorktree({ state: "archived" })]}
      sessions={[{ ...session, archived: true }]}
      onCancel={vi.fn()}
      onConfirm={vi.fn()}
    />,
  );

  // While Radix/Framer completes the exit transition, the cached view stays
  // intact instead of flashing empty or dropping the banner mid-fade.
  expect(
    screen.getByText("Archive “Update README screenshots and prose”?"),
  ).toBeTruthy();
  expect(
    screen.getByText("Uncommitted changes are backed up first"),
  ).toBeTruthy();
});

it("invokes cancel and confirm callbacks", () => {
  const session = makeSession({ status: "working" });
  const { onCancel, onConfirm } = renderDialog({
    confirmation: { session, confirmedDirty: false },
  });

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop and archive" }));
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onConfirm).toHaveBeenCalledOnce();
});
