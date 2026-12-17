import { ThinkingIndicator, ThinkingIndicatorGlyph } from "./components/ui/thinking-indicator";
import { ROW_LEAVE_MS, SidebarConversationRow } from "./components/SidebarConversationRow";
import { ProjectDialog } from "./components/ProjectDialog";
import { projectGlyph } from "./components/ProjectIcon";
import { ProjectContext } from "./components/ProjectContext";
import type { Project } from "./lib/bindings/Project";
import { Tooltip } from "./components/ui/tooltip";
import {
  supportedProviderId,
  defaultProvider,
  preferredAvailableProvider,
  readDefaultAgent,
  defaultModelSelections,
} from "./lib/providers";
import type { SupportedProviderId } from "./lib/bindings/SupportedProviderId";
import {
  prepareAttachments,
  restoreDraftFiles,
  setDraftFiles,
  useDraftFiles,
} from "./lib/attachments";
import { normalizeCommandAliases } from "./lib/commands";
import { pixelsToRem, rem } from "@/lib/units";
import {
  SidebarProvider,
  Sidebar,
  useSidebar,
  SidebarTrigger,
  SidebarGroupAction,
  SidebarContent,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
} from "./components/ui/sidebar";
import {
  CommandMenuDialog,
  CommandMenu,
  CommandMenuInput,
  CommandMenuList,
  CommandMenuEmpty,
} from "./components/ui/command-menu";
import { discoveryMode } from "./components/ModePicker";
import { TaskComposer } from "./components/TaskComposer";
import { HomeScene, SkylineScene } from "./components/SkylineBackground";
import { HomeDashboard } from "./components/HomeDashboard";
import { HomePager } from "./components/HomePager";
import { skylineCity } from "./lib/skyline-city";
import { skylineTimeOfDay } from "./lib/skyline-period";
import { WorkspacePicker } from "./components/WorkspacePicker";
import { WorktreePicker } from "./components/WorktreePicker";
import { AppNotifications } from "./components/AppNotifications";
import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useState,
  useMemo,
  useRef,
  type CSSProperties,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Settings2,
  Plus,
  SquarePen,
  Search,
  FolderOpen,
  Home,
  Folder,
  CheckCheck,
  Command,
  X,
  Archive,
  Trash2,
} from "@/lib/icons";
import { Button } from "./components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "./components/ui/dialog";
import {
  ProviderIcon,
  Status,
  IconButton,
  providerGlyph,
} from "./components/shared";
import { DiscoveryModelMenu } from "./components/ModelMenu";
import { useCommandCatalog } from "./lib/command-catalog";
import { useProviderConfig } from "./lib/provider-config";
import { Chat } from "./components/Chat";
import { Settings } from "./components/Settings";
import { Worktrees } from "./components/Worktrees";
import { findAdapter } from "./adapters";
import { traceStatus } from "./components/AgentTrace";
import { useStore } from "./lib/store";
import { call, desktop, json } from "./lib/api";
import {
  record,
  str,
  sameWorker,
  summarizeSessionMarks,
} from "./lib/protocol";
import type { SessionRecord } from "./lib/bindings/SessionRecord";
import {
  restoreHistory,
  pruneHistory,
  travel,
  viewKey,
  visit,
  type View,
} from "./lib/navigation";
import { useShellLayout, WINDOW_GUTTER } from "./lib/shell-layout";
import { NO_WORKSPACE_ID, useSidebarOrder } from "./lib/sidebar-order";
import { usePinnedChats } from "./lib/pinned-chats";
import { restoreRootDraft } from "./lib/root-draft";
import { useUnseenTurns } from "./lib/unseen-turns";
import { transitionPage } from "./lib/page-transition";
import { SidebarKeyboardShortcut } from "./components/SidebarKeyboardShortcut";
import {
  ChromeSidebarDivider,
  ChromeSidebarTrack,
} from "./components/ChromeSidebarTrack";
import { TopbarHistory } from "./components/TopbarHistory";
import { ReorderableWorkspaceItem, SidebarRowMenu } from "./components/SidebarRowMenu";
import { ColumnResizeHandle } from "./components/ColumnResizeHandle";
import { chatSidebarEnabled, projectsEnabled } from "./lib/feature-flags";
import { MIN_SIDEBAR_WIDTH, sidebarWidthCeiling } from "./lib/shell-layout";

function SidebarResizeHandle({
  width,
  setWidth,
  active,
  setActive,
}: {
  width: number;
  setWidth: (next: string) => void;
  active: boolean;
  setActive: (next: boolean) => void;
}) {
  const { setIsResizing } = useSidebar();
  return (
    <ColumnResizeHandle
      className="harbor-sidebar-handle"
      label="Resize sidebar"
      width={width}
      setWidth={setWidth}
      active={active}
      setActive={setActive}
      edge="start"
      min={MIN_SIDEBAR_WIDTH}
      max={() => sidebarWidthCeiling(window.innerWidth)}
      onResizing={setIsResizing}
    />
  );
}
import { open as openFolder } from "@tauri-apps/plugin-dialog";
import type { Workspace } from "./lib/bindings/Workspace";

// Controls, rows, and floating layers that keep their own mouse behavior
// inside the draggable top band and sidebar.
const WINDOW_NO_DRAG = [
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "[contenteditable]",
  "[role='button']",
  "[role='menuitem']",
  "[role='separator']",
  "[role='tab']",
  "[role='menu']",
  "[role='listbox']",
  "[role='dialog']",
  "[data-task-tab-id]",
  "[data-reorder-id]",
  "[data-sidebar='menu-item']",
  "[data-sidebar='menu-sub-item']",
  ".harbor-sidebar-handle",
  ".review-pane-handle",
].join(", ");
const sidebarChildrenClassName = "ml-0 border-l-0 pl-0";
// Messages and input requests move a chat up; opening or scrolling it doesn't.
const lastActivity = (s: SessionRecord) => s.lastActivityAt;
const newestFirst = (a: SessionRecord, b: SessionRecord) =>
  lastActivity(b) - lastActivity(a);
const isProjectSession = (s: SessionRecord) =>
  s.isOrchestrator || !!s.parentSessionId;

export default function App() {
  const {
    data, ready, refresh, error, setError, updateSession, loadedTranscripts,
    pullRequests = {}, activeSubagents = {},
  } = useStore();
  const [history, setHistory] = useState(restoreHistory);
  const [warmChatSwitch, setWarmChatSwitch] = useState(false);
  const view = history.entries[history.index];
  const {
    sidebar,
    setSidebar,
    width: sidebarWidth,
    setWidth: setSidebarWidth,
  } = useShellLayout();
  const [chromeCollapsed, setChromeCollapsed] = useState(!sidebar);
  const chromeAnimationReady = useRef(false);
  const chromeSequence = useRef(0);
  useLayoutEffect(() => {
    const collapsed = !sidebar;
    const animate =
      chromeAnimationReady.current &&
      !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    chromeAnimationReady.current = true;
    if (!desktop) {
      setChromeCollapsed(collapsed);
      return;
    }
    if (!animate) {
      setChromeCollapsed(collapsed);
      void call("set_sidebar_collapsed", { collapsed, animate: false }).catch(
        (error) => console.error("Unable to align window controls", error),
      );
      return;
    }
    const sequence = ++chromeSequence.current;
    void call("set_sidebar_collapsed", { collapsed, animate: true })
      .catch((error) =>
        console.error("Unable to align window controls", error),
      )
      .then(() => {
        if (chromeSequence.current === sequence) setChromeCollapsed(collapsed);
      });
  }, [sidebar]);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    const current = getCurrentWindow();
    const sync = () => {
      void current
        .isFullscreen()
        .then((value) => {
          if (!disposed) setFullscreen(value);
        })
        .catch((error) =>
          console.error("Unable to read fullscreen state", error),
        );
    };
    sync();
    window.addEventListener("resize", sync);
    return () => {
      disposed = true;
      window.removeEventListener("resize", sync);
    };
  }, []);
  const [startingProject, setStartingProject] = useState<Project | null>(null);
  const [projectDialog, setProjectDialog] = useState<Project | "new" | null>(null);
  const [projectHistory, setProjectHistory] = useState<Project | null>(null);
  const [deletingProject, setDeletingProject] = useState<Project | null>(null);
  const [projectDeleteBusy, setProjectDeleteBusy] = useState(false);
  const projectDeletePending = useRef(false);
  const requestProjectDelete = (project: Project) => {
    if (!projectDeletePending.current) setDeletingProject(project);
  };
  const deleteProject = async () => {
    if (!deletingProject || projectDeletePending.current) return;
    projectDeletePending.current = true;
    setProjectDeleteBusy(true);
    try {
      await call("delete_project", { projectId: deletingProject.id });
      if (typeof view === "object" && data.sessions.some((s) => s.id === view.session && s.projectId === deletingProject.id)) go("home");
      setContextOpen(false);
      setDeletingProject(null);
      await refresh();
    } catch (e) { setError(String(e)); await refresh(); }
    finally { projectDeletePending.current = false; setProjectDeleteBusy(false); }
  };
  const [contextOpen, setContextOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  // Prompts of tasks whose worktree or agent is still starting, by session.
  const [startingTasks, setStartingTasks] = useState<
    Record<string, { text: string; worktree: boolean }>
  >({});
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const creatingRef = useRef(false);
  const [tree, setTree] = useState(true);
  const [branch, setBranch] = useState("");
  const [base, setBase] = useState("HEAD");
  const [focusComposer, setFocusComposer] = useState(0);
  const taskComposer = useRef<HTMLElement>(null);
  const topbar = useRef<HTMLElement>(null);
  const [prompt, setPrompt] = useState("");
  const [files, setFiles] = useDraftFiles("home");
  const configuredDefault = readDefaultAgent(record(data.settings));
  const [selectedProvider, setProvider] = useState<SupportedProviderId | null>(null);
  const defaultAgentKey = JSON.stringify([
    configuredDefault.providerId,
    configuredDefault.model?.optionId ?? "",
    configuredDefault.model?.value ?? "",
  ]);
  const lastDefaultAgentKey = useRef<string | null>(null);
  useEffect(() => {
    if (!ready) return;
    if (
      lastDefaultAgentKey.current !== null &&
      lastDefaultAgentKey.current !== defaultAgentKey
    ) {
      setProvider(null);
    }
    lastDefaultAgentKey.current = defaultAgentKey;
  }, [ready, defaultAgentKey]);
  const preferredProvider = selectedProvider ?? configuredDefault.providerId;
  const providerDefinition = preferredAvailableProvider(data, preferredProvider);
  const provider = providerDefinition?.id ?? "";
  const modelState = useProviderConfig(
    providerDefinition,
    ready,
    defaultModelSelections(configuredDefault, providerDefinition?.id),
  );
  const [workspace, setWorkspace] = useState("");
  const [addingWorkspace, setAddingWorkspace] = useState(false);
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<
    Set<string | null>
  >(() => new Set());
  const selectedWorkspace = data.workspaces.find((w) => w.id === workspace);
  const canWorktree = !!selectedWorkspace?.isGitRoot;
  const catalog = useCommandCatalog(
    providerDefinition,
    selectedWorkspace?.path ?? null,
    ready && view === "home",
  );
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [deleting, setDeleting] = useState<SessionRecord | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const archivePending = useRef(false);
  const [tabDividerVisible, setTabDividerVisible] = useState(false);
  const [chatTabsTarget, setChatTabsTarget] = useState<HTMLDivElement | null>(
    null,
  );
  const [sidebarTabsTarget, setSidebarTabsTarget] = useState<HTMLDivElement | null>(
    null,
  );
  // Chats being archived, as they were when archiving began. They leave at
  // once; the sidebar keeps their rows from these snapshots only to collapse
  // them away, even after the backend has marked them archived.
  const [archiving, setArchiving] = useState<ReadonlyMap<string, SessionRecord>>(() => new Map());
  const unarchived = data.sessions.filter(
    (s) => !s.archived && (projectsEnabled || !isProjectSession(s)),
  );
  const sessions = unarchived.filter((s) => !archiving.has(s.id));
  const sidebarSessions = [
    ...sessions,
    ...archiving.values(),
  ];
  const workspaceChats = sidebarSessions.filter((s) => !s.isOrchestrator && !s.parentSessionId);
  const runningAgents = useMemo(() => {
    type SidebarAgent = {
      title: string;
      status: "working" | "needs_input";
      target: { session: string; child?: string };
      parentId?: string;
    };
    const groups = new Map<string, SidebarAgent[]>();
    const sessionsById = new Map(data.sessions.map((s) => [s.id, s]));
    const push = (groupId: string, entry: SidebarAgent) => {
      const group = groups.get(groupId) ?? [];
      group.push(entry);
      groups.set(groupId, group);
    };
    const visibleHostId = (startId: string | null | undefined) => {
      const visited = new Set<string>();
      let currentId = startId;
      while (currentId && !visited.has(currentId)) {
        visited.add(currentId);
        const current = sessionsById.get(currentId);
        if (!current || current.archived) return null;
        if (!current.parentSessionId || current.status === "working") {
          return current.id;
        }
        currentId = current.parentSessionId;
      }
      return null;
    };
    const workerStatus = (status: string): "working" | "needs_input" | null =>
      status === "needs_input" || status === "requires_action"
        ? "needs_input"
        : traceStatus(status) === "running"
          ? "working"
          : null;
    for (const session of data.sessions) {
      if (session.archived) continue;
      const workers = activeSubagents[session.id]?.flatMap((worker) => {
        const status = workerStatus(worker.status);
        return status ? [{ worker, status }] : [];
      });
      if (!workers?.length) continue;
      const hostId = visibleHostId(session.id);
      if (!hostId) continue;
      const genericTitle = findAdapter(session.providerId)?.behavior.workers.titleFromDescription;
      for (const { worker, status } of workers) {
        const parentId = workers.find(({ worker: w }) => sameWorker(worker.parentId, w.sessionId))?.worker.sessionId;
        push(parentId ? session.id : hostId, {
          title: (worker.title === genericTitle && worker.description?.trim()) || worker.title || "Subagent",
          status,
          target: { session: session.id, child: worker.sessionId },
          parentId,
        });
      }
    }
    // Project agents have their own chat, while provider subagents open in a tab.
    for (const session of data.sessions) {
      if (!session.parentSessionId || session.archived || session.status !== "working") continue;
      const hostId = visibleHostId(session.parentSessionId);
      if (!hostId) continue;
      push(hostId, { title: session.title, status: "working", target: { session: session.id } });
    }
    return groups;
  }, [activeSubagents, data.sessions]);
  const [chatSelectionVersion, setChatSelectionVersion] = useState(0);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const savedSessionIds = useMemo(() => ready ? new Set(data.sessions.map((s) => s.id)) : undefined, [ready, data.sessions]);
  const { pinnedChatIds, togglePinnedChat } = usePinnedChats(savedSessionIds);
  const sidebarOrder = useSidebarOrder(savedSessionIds);
  const sidebarWorkspaces = sidebarOrder.sort(
    "workspaces",
    [{ id: null, name: "No workspace", path: undefined }, ...data.workspaces],
    (w) => w.id ?? NO_WORKSPACE_ID,
  );
  const pinnedChats = sidebarOrder.sort(
    "pinned",
    pinnedChatIds.flatMap((id) => {
      const session = sidebarSessions.find((s) => s.id === id);
      return session && !session.parentSessionId ? [session] : [];
    }),
    (s) => s.id,
  );
  const active =
    typeof view === "object"
      ? sessions.find((s) => s.id === view.session)
      : undefined;
  const hiddenProjectView =
    typeof view === "object" &&
    !projectsEnabled &&
    data.sessions.some((s) => s.id === view.session && isProjectSession(s));
  const activeIdRef = useRef(active?.id);
  activeIdRef.current = active?.id;
  const unseen = useUnseenTurns(sessions, active?.id);
  const navigationGeneration = useRef(0);
  const changePage = (next: View, update: () => void) => {
    const chatSwitch =
      typeof next === "object" && !!active && next.session !== active.id;
    const warm = chatSwitch && loadedTranscripts.has(next.session);
    const render = () => {
      setWarmChatSwitch(warm);
      update();
    };
    // Leave the outgoing chat visible while React prepares a cached transcript.
    // A cold chat still opens straight away with its loading indicator.
    transitionPage(warm ? () => startTransition(render) : render, {
      snapshot: !chatSwitch,
    });
  };
  const go = (next: View) => {
    navigationGeneration.current++;
    changePage(next, () => {
      if (typeof next === "object")
        setChatSelectionVersion((version) => version + 1);
      setHistory((current) => visit(current, next));
    });
    setSearch(false);
    setContextOpen(false);
    setStartingProject(null);
  };
  const newTask = () => {
    go("home");
    setFocusComposer((value) => value + 1);
  };
  // Focus the composer only when asked (New task, ⌘N): focusing it centers it
  // and moves the dashboard aside, so merely landing on home must not.
  const pendingComposerFocus = useRef(false);
  useEffect(() => {
    if (focusComposer) pendingComposerFocus.current = true;
  }, [focusComposer]);
  useEffect(() => {
    if (view !== "home" || creating || !pendingComposerFocus.current) return;
    pendingComposerFocus.current = false;
    taskComposer.current
      ?.querySelector<HTMLElement>('[role="textbox"], textarea')
      ?.focus();
  }, [view, focusComposer, creating]);
  const openProject = async (project: Project, fresh = false, throwOnError = false) => {
    if (!projectsEnabled) return;
    if (creatingRef.current && startingProject?.id === project.id) return;
    const generation = ++navigationGeneration.current;
    setError(null);
    try {
      const session = await call<SessionRecord | null>("open_project_orchestrator", { projectId: project.id });
      if (generation !== navigationGeneration.current) return;
      if (session && !fresh) { updateSession(session); go({ session: session.id }); return; }
      if (fresh && session && ["working", "connecting", "needs_input"].includes(session.status)) throw new Error("Finish or stop the orchestrator and its workers before starting fresh.");
      if (creatingRef.current) return;
      if (!provider) throw new Error("No agents available.");
      creatingRef.current = true;
      setCreating(true);
      setStartingProject(project);
      setContextOpen(false);
      try {
        const started = await call<SessionRecord>("start_project", {
          projectId: project.id,
          providerId: supportedProviderId(provider),
          initialConfig: json(modelState.selections),
          fresh,
          expectedSessionId: session?.id,
        });
        updateSession(started);
        await refresh();
        if (generation === navigationGeneration.current) go({ session: started.id });
      } finally {
        creatingRef.current = false;
        setCreating(false);
        setStartingProject(null);
      }
    } catch (e) { setError(String(e)); if (throwOnError) throw e; }
  };
  const contextProject = projectsEnabled && active && isProjectSession(active) ? data.projects.find((p) => p.id === active.projectId) : undefined;
  const canCreate =
    ready &&
    !!provider &&
    (!workspace || !!selectedWorkspace?.available) &&
    !creating &&
    !addingWorkspace &&
    !modelState.busy &&
    !(modelState.error && modelState.pending) &&
    (!!prompt.trim() || !!files.length);
  const createTask = async () => {
    if (!canCreate || creatingRef.current || modelState.blocked?.()) return;
    creatingRef.current = true;
    setCreating(true);
    setError(null);
    const text = prompt;
    const pendingFiles = files;
    const newWorktree = canWorktree && tree;
    const initialConfig = json(modelState.selections);
    let attachments: Awaited<ReturnType<typeof prepareAttachments>>;
    let pending: SessionRecord;
    try {
      attachments = pendingFiles.length
        ? await prepareAttachments(pendingFiles)
        : [];
      // Record the conversation first so the chat opens while its worktree and
      // agent start.
      pending = await call<SessionRecord>("prepare_session", {
        workspaceId: workspace || null,
        providerId: supportedProviderId(provider),
        title:
          text.trim() || pendingFiles[0]?.name || "New conversation",
        newWorktree,
        branch:
          branch.trim() || `harbor/task-${crypto.randomUUID().slice(0, 8)}`,
        base: base.trim() || "HEAD",
      });
    } catch (e) {
      setError(String(e));
      return;
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
    updateSession(pending);
    setStartingTasks((current) => ({
      ...current,
      [pending.id]: { text, worktree: newWorktree },
    }));
    setPrompt("");
    setFiles([]);
    setBranch("");
    // Keep the chat the user opened in the meantime.
    transitionPage(() =>
      setHistory((current) =>
        current.entries[current.index] === "home"
          ? visit(current, { session: pending.id })
          : current,
      ),
    );
    const settle = () =>
      setStartingTasks(({ [pending.id]: _, ...rest }) => rest);
    let session: SessionRecord;
    try {
      session = await call<SessionRecord>("start_session", {
        sessionId: pending.id,
        initialConfig,
      });
    } catch (e) {
      // The worktree failed and the conversation is gone: give the prompt back
      // on the new-task page.
      settle();
      setError(String(e));
      await refresh().catch(() => {});
      setPrompt((current) => current || text);
      restoreDraftFiles("home", pendingFiles);
      transitionPage(() =>
        setHistory((current) => {
          const entry = current.entries[current.index];
          return typeof entry === "object" && entry.session === pending.id
            ? visit(current, "home")
            : current;
        }),
      );
      return;
    }
    await refresh().catch((e) => setError(String(e)));
    // Failed connections already own a session: keep the prompt there for retry.
    const failed = !!session.error || session.status === "error";
    updateSession({ ...session, draft: failed ? restoreRootDraft(session.id, text) : session.draft });
    if (failed) {
      setDraftFiles(`${session.id}:root`, pendingFiles);
      settle();
      return;
    }
    void call("send_prompt", {
      sessionId: session.id,
      text: normalizeCommandAliases(text, catalog.commands),
      ...(attachments.length ? { attachments } : {}),
    })
      .catch((e) => {
        restoreDraftFiles(`${session.id}:root`, pendingFiles);
        updateSession({ ...session, draft: restoreRootDraft(session.id, text) });
        setError(String(e));
      })
      .finally(settle);
  };
  const goBack = () => {
    changePage(history.entries[history.index - 1] ?? view, () =>
      setHistory((current) => travel(current, -1)),
    );
    setSearch(false);
  };
  const goForward = () => {
    changePage(history.entries[history.index + 1] ?? view, () =>
      setHistory((current) => travel(current, 1)),
    );
    setSearch(false);
  };
  useEffect(() => {
    if (!ready) return;
    setHistory((current) =>
      pruneHistory(
        current,
        new Set(
          data.sessions
            .filter((s) => !s.archived && (projectsEnabled || !isProjectSession(s)))
            .map((s) => s.id),
        ),
      ),
    );
  }, [ready, data.sessions]);
  useEffect(() => {
    if (
      !ready ||
      (typeof view === "object" && !sessions.some((s) => s.id === view.session))
    )
      return;
    try {
      localStorage.setItem("harbor.last-view", JSON.stringify(view));
    } catch {}
  }, [ready, view, sessions]);
  const theme = str(record(data.settings).theme, "dark");
  useEffect(() => {
    let disposed = false;
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      if (disposed) return;
      document.documentElement.classList.add("theme-changing");
      document.documentElement.classList.toggle(
        "dark",
        !(theme === "light" || (theme === "system" && !media.matches)),
      );
      document.documentElement.classList.toggle(
        "light",
        theme === "light" || (theme === "system" && !media.matches),
      );
      requestAnimationFrame(() =>
        document.documentElement.classList.remove("theme-changing"),
      );
    };
    media.addEventListener("change", apply);
    if (desktop) {
      // macOS media queries reflect the app's native appearance. Release the
      // override before reading System, and never force it on media changes.
      void getCurrentWindow()
        .setTheme(
          theme === "system" ? null : theme === "light" ? "light" : "dark",
        )
        .then(apply)
        .catch((error) => {
          console.error("Unable to update window appearance", error);
          apply();
        });
    } else {
      apply();
    }
    return () => {
      disposed = true;
      media.removeEventListener("change", apply);
    };
  }, [theme]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearch((v) => !v);
      }
      if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        newTask();
      }
      if (e.key === "[" || e.key === "]") {
        e.preventDefault();
        setHistory((current) => travel(current, e.key === "[" ? -1 : 1));
        setSearch(false);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const addWorkspace = async () => {
    if (addingWorkspace) return;
    setAddingWorkspace(true);
    try {
      const path = await openFolder({
        directory: true,
        multiple: false,
        title: "Choose a workspace folder",
      });
      if (typeof path !== "string") return;
      const saved = await call<Workspace>("save_workspace", { path });
      await refresh();
      setWorkspace(saved.id);
      newTask();
    } catch (e) {
      setError(String(e));
    } finally {
      setAddingWorkspace(false);
    }
  };
  // Optimistic: the chat leaves the sidebar now while its worktree archives in
  // the background, and comes back with the error if archiving fails.
  const archiveChat = (session: SessionRecord) => {
    const settle = () =>
      setArchiving((current) => {
        const next = new Map(current);
        next.delete(session.id);
        return next;
      });
    setArchiving((current) => new Map(current).set(session.id, session));
    setDeleting(null);
    if (activeIdRef.current === session.id) go("home");
    // A quick archive must not cut the row's collapse short.
    const collapsed = new Promise((resolve) => setTimeout(resolve, ROW_LEAVE_MS + 60));
    void call("delete_session", { sessionId: session.id })
      .then(() => Promise.all([refresh(), collapsed]))
      .catch((e) => {
        setError(String(e));
        return refresh().catch(() => {});
      })
      .finally(settle);
  };
  const requestArchive = async (session: SessionRecord) => {
    if (archivePending.current || deleting) return;
    archivePending.current = true;
    setDeleteBusy(true);
    try {
      const isActive = (candidate: SessionRecord) =>
        ["working", "connecting", "needs_input"].includes(candidate.status);
      if (isActive(session)) {
        setDeleting(session);
        return;
      }
      const dirty = session.worktreeId
        ? await call<boolean>("session_has_uncommitted_changes", {
            sessionId: session.id,
          })
        : false;
      const latest = sessionsRef.current.find((s) => s.id === session.id) ?? session;
      if (dirty || isActive(latest)) setDeleting(latest);
      else archiveChat(latest);
    } catch (e) {
      setError(String(e));
    } finally {
      archivePending.current = false;
      setDeleteBusy(false);
    }
  };
  const deleteChat = async () => {
    if (!deleting || archivePending.current) return;
    archivePending.current = true;
    setDeleteBusy(true);
    try {
      archiveChat(deleting);
    } catch (e) {
      setError(String(e));
    } finally {
      archivePending.current = false;
      setDeleteBusy(false);
    }
  };
  const searchItems = useMemo(
    () => [
      ...data.workspaces.map((w) => ({
        value: "workspace:" + w.id,
        label: w.name,
        description: w.path,
        group: "Workspaces",
        icon: Folder,
      })),
      ...sessions.map((s) => ({
        value: "session:" + s.id,
        label: s.title,
        description: data.workspaces.find((w) => w.id === s.workspaceId)?.name,
        group: "Conversations",
        icon: providerGlyph(s.providerId),
      })),
    ],
    [data.projects, data.sessions, data.workspaces, archiving],
  );
  // A project's last activity is its most recent conversation's or agent's.
  const projectUpdatedAt = (projectId: string) =>
    Math.max(0, ...sessions.filter((s) => s.projectId === projectId).map(lastActivity));
  const workspaceIds = new Set(data.workspaces.map((w) => w.id));
  const noWorkspaceSessions = workspaceChats.filter(
    (s) => !s.workspaceId || !workspaceIds.has(s.workspaceId),
  );
  const selectedChild = typeof view === "object" ? view.child : undefined;
  const selectedAgent =
    active && selectedChild
      ? [...runningAgents.values()]
          .flat()
          .find(
            (agent) =>
              agent.target.session === active.id &&
              agent.target.child === selectedChild,
          )
      : undefined;
  const agentRows = (sessionId: string, label: string, depth: number, parentId?: string): React.ReactNode => {
    const agents = runningAgents.get(sessionId)?.filter((agent) => agent.parentId === parentId);
    if (!agents?.length) return null;
    return (
      <SidebarMenuSub className={sidebarChildrenClassName} aria-label={`Agents in ${label}`}>
        {agents.map(({ title, status, target }) => {
          const mark = summarizeSessionMarks([status]);
          return (
            <SidebarMenuSubItem key={viewKey(target)}>
              <SidebarMenuSubButton
                asChild
                style={{ "--agent-indent": rem(8 + 24 * depth) } as CSSProperties}
                className="sidebar-subagent"
                isActive={active?.id === target.session && selectedAgent?.target.child === target.child}
                loading={mark.loading}
                attention={mark.attention}
                attentionTone={mark.attentionTone}
                title={title}
              >
                <button onClick={() => go(target)}>{title}</button>
              </SidebarMenuSubButton>
              {agentRows(target.session, title, depth + 1, target.child)}
            </SidebarMenuSubItem>
          );
        })}
      </SidebarMenuSub>
    );
  };
  const chatRows = (items: SessionRecord[], group: string, pinned = false) => {
    items = sidebarOrder.sort(group, pinned ? items : [...items].sort(newestFirst), (s) => s.id);
    const ids = items.map((item) => item.id);
    return items.map((s) => <SidebarConversationRow key={s.id}
      title={s.title} icon={providerGlyph(s.providerId)} status={s.status} unseen={unseen.has(s.id)}
      pullRequest={pullRequests[s.id]?.pullRequest ?? null}
      topLevel={pinned} pinned={pinnedChatIds.includes(s.id)} leaving={archiving.has(s.id)}
      active={active?.id === s.id && !selectedAgent}
      reorder={sidebarOrder.row(group,s.id,s.title,ids)}
      onOpen={()=>go({session:s.id})} onTogglePin={()=>togglePinnedChat(s.id)} onArchive={()=>void requestArchive(s)}>
      {agentRows(s.id, s.title, pinned ? 1 : 2)}
    </SidebarConversationRow>);
  };
  const title =
    startingProject?.name ?? selectedAgent?.title ?? active?.title ??
    (view === "worktrees"
      ? "Worktrees"
      : view === "settings"
        ? "Settings"
        : "");
  useEffect(() => {
    document.title = active ? title + " — Harbor" : "Harbor";
  }, [active?.id, title]);
  // Drag the window from any empty spot in the top band (the window's top edge
  // down to the bottom of the top bar) or in the sidebar. The header starts
  // below the card inset and its spacers ignore the pointer, so listen on the
  // document.
  useEffect(() => {
    if (!desktop) return;
    const onMouseDown = (event: MouseEvent) => {
      const bar = topbar.current;
      if (
        !bar ||
        event.button !== 0 ||
        event.detail > 1 ||
        !(event.target instanceof Element) ||
        (event.clientY > bar.getBoundingClientRect().bottom &&
          !event.target.closest("#harbor-sidebar, [data-sidebar='peek']")) ||
        event.target.closest(WINDOW_NO_DRAG)
      )
        return;
      event.preventDefault();
      void getCurrentWindow()
        .startDragging()
        .catch((error) => setError(String(error)));
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, []);
  return (
    <SidebarProvider
      className={"app-shell " + (!sidebar ? "sidebar-collapsed" : "")}
      data-chrome-collapsed={chromeCollapsed ? "true" : undefined}
      data-fullscreen={fullscreen || undefined}
      style={{ "--window-gutter": `${rem(WINDOW_GUTTER)}` } as CSSProperties}
      open={sidebar}
      onOpenChange={setSidebar}
      persist={false}
      shortcut={null}
      shortcutLabel={
        /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ B" : "Ctrl B"
      }
      width={`${pixelsToRem(sidebarWidth)}`}
      onWidthChange={setSidebarWidth}
      mobileBreakpoint={600}
    >
      <SidebarKeyboardShortcut />
      <header className="topbar" ref={topbar}>
        <div className="topbar-pinned">
          <div className="window-controls" aria-hidden="true">
            {!desktop && (
              <div className="traffic-lights">
                <i />
                <i />
                <i />
              </div>
            )}
          </div>
          <SidebarTrigger size="icon-compact" />
          <IconButton label="Search · ⌘ K" onClick={() => setSearch(true)}>
            <Search size={rem(16)} />
          </IconButton>
        </div>
        <ChromeSidebarTrack />
        <div className="topbar-context">
          <TopbarHistory
            canGoBack={history.index > 0}
            canGoForward={history.index < history.entries.length - 1}
            onBack={goBack}
            onForward={goForward}
          />
          <ChromeSidebarDivider />
          {active && typeof view === "object" ? (
            <div ref={setChatTabsTarget} className="topbar-task-tabs" />
          ) : title && view !== "settings" ? (
            <Tooltip content={title}><span className="topbar-title">
              {title}
            </span></Tooltip>
          ) : null}
        </div>
        {chatSidebarEnabled && (
          <div ref={setSidebarTabsTarget} className="topbar-sidebar-tabs" />
        )}
        <div className="topbar-right">
          {contextProject && <Button variant="ghost" size="compact" aria-expanded={contextOpen} onClick={() => setContextOpen((v) => !v)}>Context</Button>}
          {!desktop && <span className="preview-label">Browser preview</span>}
        </div>
      </header>
      <div className="workspace-body">
        <Sidebar
          id="harbor-sidebar"
          className="harbor-sidebar"
          variant="sidebar"
          bordered={false}
          rail={false}
        >
          <div className="sidebar-window-bar" aria-hidden="true" />
          <SidebarContent className="harbor-sidebar-items">
            <span id="sidebar-reorder-help" className="sr-only">
              Drag to rearrange, use Option or Alt plus Up or Down, or open the
              context menu for move actions.
            </span>
            <span role="status" aria-live="polite" className="sr-only">
              {sidebarOrder.announcement}
            </span>
            <SidebarGroup className="pt-0">
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    icon={SquarePen}
                    onClick={() => {
                      newTask();
                    }}
                  >
                    New task<kbd className="ml-auto">⌘ N</kbd>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    icon={Search}
                    onClick={() => setSearch(true)}
                  >
                    Search<kbd className="ml-auto">⌘ K</kbd>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroup>
            {pinnedChats.length > 0 && (
              <SidebarGroup collapsible role="region" aria-label="Pinned">
                <SidebarGroupLabel>Pinned</SidebarGroupLabel>
                <SidebarMenu>
                  {chatRows(pinnedChats, "pinned", true)}
                </SidebarMenu>
              </SidebarGroup>
            )}
            {projectsEnabled && (
            <SidebarGroup collapsible role="region" aria-label="Projects">
              <SidebarGroupLabel>Projects</SidebarGroupLabel>
              <SidebarGroupAction title="Create project" aria-label="Create project" onClick={() => setProjectDialog("new")}><Plus /></SidebarGroupAction>
              <SidebarMenu>{[...data.projects].sort((a, b) => projectUpdatedAt(b.id) - projectUpdatedAt(a.id)).map((project) => {
                const roots = sessions.filter((s) => s.isOrchestrator && s.projectId === project.id);
                const current = roots.find((s) => s.id === project.activeOrchestratorSessionId);
                const previous = roots.filter((s) => s.id !== current?.id);
                const mark = summarizeSessionMarks(current ? [current.status] : [], roots.filter((s) => unseen.has(s.id)).length);
                return <SidebarMenuItem key={project.id}>
                <SidebarRowMenu label={project.name} actions={[
                  { label: "Open project", icon: FolderOpen, onSelect: () => void openProject(project) },
                  { label: "Start fresh conversation", icon: SquarePen, onSelect: () => void openProject(project, true) },
                  ...(previous.length ? [{ label: "Conversation history…", icon: Archive, onSelect: () => setProjectHistory(project) }] : []),

                  ...(data.sessions.some(s=>s.archived && roots.some(root=>s.parentSessionId===root.id)) ? [{label:"Restore archived agents",icon:Archive,onSelect:()=>void Promise.all(data.sessions.filter(s=>s.archived && roots.some(root=>s.parentSessionId===root.id)).map(s=>call("restore_chat",{sessionId:s.id}))).then(refresh).catch(e=>setError(String(e)))}] : []),
                  { label: "Edit project…", icon: Settings2, onSelect: () => setProjectDialog(project) },
                  { label: "Delete project…", icon: Trash2, destructive: true, onSelect: () => void requestProjectDelete(project) },
                ]}>
                  <SidebarMenuButton loading={mark.loading} attention={mark.attention} attentionTone={mark.attentionTone} unseen={mark.unseen} icon={projectGlyph(project.icon)} isActive={active?.id === current?.id && !!current && !selectedAgent} title={data.workspaces.find((w) => w.id === project.workspaceId)?.path} onClick={() => void openProject(project)}>{project.name}</SidebarMenuButton>
                </SidebarRowMenu>
                {current && agentRows(current.id, project.name, 1)}
              </SidebarMenuItem>;
              })}</SidebarMenu>
            </SidebarGroup>
            )}
            <SidebarGroup collapsible role="region" aria-label="Workspaces">
              <SidebarGroupLabel>Workspaces</SidebarGroupLabel>
              <SidebarGroupAction title={"Add workspace"}
                aria-label="Add workspace"
                aria-disabled={addingWorkspace}
                onClick={() => void addWorkspace()}
              >
                <Plus />
              </SidebarGroupAction>
              <SidebarMenu>
                {sidebarWorkspaces.map((w, position) => {
                  const workspaceSessions =
                    w.id === null
                      ? noWorkspaceSessions
                      : workspaceChats.filter((s) => s.workspaceId === w.id);
                  const open = !collapsedWorkspaces.has(w.id);
                  const chatsId = `workspace-chats-${w.id ?? "none"}`;
                  // Only a collapsed workspace summarizes hidden chats and subagents.
                  const marked = workspaceSessions.filter((s) => !archiving.has(s.id));
                  const workspaceMark = summarizeSessionMarks(
                    open ? [] : marked.flatMap((s) => [
                      s.status,
                      ...(runningAgents.get(s.id) ?? []).map((agent) => agent.status),
                    ]),
                    open
                      ? 0
                      : marked.filter((s) => unseen.has(s.id)).length,
                  );
                  const startWorkspaceTask = () => {
                    setCollapsedWorkspaces((current) => {
                      const next = new Set(current);
                      next.delete(w.id);
                      return next;
                    });
                    setWorkspace(w.id ?? "");
                    newTask();
                  };
                  return (
                    <ReorderableWorkspaceItem key={w.id ?? "__no_workspace__"} position={position}>
                      <SidebarRowMenu
                        label={w.name}
                        reorder={sidebarOrder.row(
                          "workspaces",
                          w.id ?? NO_WORKSPACE_ID,
                          w.name,
                          sidebarWorkspaces.map(
                            (item) => item.id ?? NO_WORKSPACE_ID,
                          ),
                        )}
                        actions={[
                          {
                            label: "New task",
                            icon: Plus,
                            onSelect: startWorkspaceTask,
                          },
                        ]}
                      >
                        <SidebarMenuButton
                          icon={w.id === null ? Home : open ? FolderOpen : Folder}
                          style={
                            {
                              "--row-gutter": "var(--row-gutter-hover)",
                            } as CSSProperties
                          }
                          title={
                            [
                              w.path,
                              workspaceMark.attention ??
                                workspaceMark.loading ??
                                workspaceMark.unseen,
                            ]
                              .filter(Boolean)
                              .join(" · ") || undefined
                          }
                          loading={workspaceMark.loading}
                          attention={workspaceMark.attention}
                          attentionTone={workspaceMark.attentionTone}
                          unseen={workspaceMark.unseen}
                          aria-expanded={open}
                          aria-controls={chatsId}
                          onClick={() =>
                            setCollapsedWorkspaces((current) => {
                              const next = new Set(current);
                              if (open) next.add(w.id);
                              else next.delete(w.id);
                              return next;
                            })
                          }
                        >
                          {w.name}
                        </SidebarMenuButton>
                      </SidebarRowMenu>
                      <SidebarMenuSub
                        id={chatsId}
                        open={open}
                        className={sidebarChildrenClassName}
                        aria-label={`Chats in ${w.name}`}
                      >
                        {chatRows(
                          workspaceSessions,
                          `chats:${w.id ?? NO_WORKSPACE_ID}`,
                        )}
                        {!workspaceSessions.length && (
                          <SidebarMenuSubItem>
                            <SidebarMenuSubButton asChild>
                              <button onClick={startWorkspaceTask}>
                                Start a conversation
                              </button>
                            </SidebarMenuSubButton>
                          </SidebarMenuSubItem>
                        )}
                      </SidebarMenuSub>
                    </ReorderableWorkspaceItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroup>
          </SidebarContent>
          <SidebarFooter className="harbor-sidebar-items">
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  icon={Settings2}
                  isActive={view === "settings"}
                  onClick={() => go("settings")}
                >
                  Settings
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
        </Sidebar>
        <SidebarResizeHandle
          width={sidebarWidth}
          setWidth={setSidebarWidth}
          active={resizingSidebar}
          setActive={setResizingSidebar}
        />
        <div className="main-shell workspace-frame">
          <SkylineScene
            frame
            role="main"
            className="main-content"
            city={skylineCity(record(data.settings).skylineCity)}
            timeOfDay={skylineTimeOfDay(record(data.settings).skylineTimeOfDay)}
            variant={view === "home" || hiddenProjectView ? "home" : "chat"}
            active={view === "home" || hiddenProjectView || !!active}
          >
            {projectsEnabled && startingProject ? (
              <div className="large-empty"><ThinkingIndicator label={`Starting ${startingProject.name}…`} /></div>
            ) : view === "home" || hiddenProjectView ? (
              <HomeScene city={skylineCity(record(data.settings).skylineCity)}>
                <HomePager
                  sheet={
                    <HomeDashboard
                      sessions={sessions}
                      workspaces={data.workspaces}
                      onOpenSession={(id) => go({ session: id })}
                      onNewTask={(id) => {
                        setWorkspace(id);
                        newTask();
                      }}
                    />
                  }
                >
                <div className="home-content chat-composer-wrap">
                  <section
                    ref={taskComposer}
                    className="home-message-card"
                    aria-label="New task composer"
                  >
                    {workspace && !selectedWorkspace?.available && (
                      <p className="workspace-unavailable">
                        This workspace folder is unavailable. Choose another
                        workspace.
                      </p>
                    )}
                    <TaskComposer
                      catalog={catalog}
                      files={files}
                      onFilesChange={setFiles}
                      value={prompt}
                      onValueChange={setPrompt}
                      placeholder="Describe what you want to work on…"
                      onSubmit={() => void createTask()}
                      actionLabel={creating ? "Starting task…" : "Start task"}
                      actionDisabled={!canCreate}
                      modePicker={discoveryMode(modelState, creating)}
                      disabled={creating}
                      busy={creating}
                      textareaProps={{
                        "aria-label": "Describe a new task",
                      }}
                      context={
                        <div className="home-composer-heading">
                          <div className="task-location">
                            <WorkspacePicker
                              workspaces={data.workspaces}
                              value={workspace}
                              disabled={creating || addingWorkspace}
                              onValueChange={setWorkspace}
                              onAddWorkspace={() => void addWorkspace()}
                            />
                            {canWorktree && (
                              <WorktreePicker
                                workspaceId={workspace}
                                tree={tree}
                                onTreeChange={setTree}
                                branch={branch}
                                onBranchChange={setBranch}
                                base={base}
                                onBaseChange={setBase}
                                disabled={creating}
                              />
                            )}
                          </div>
                        </div>
                      }
                      modelMenu={
                        <DiscoveryModelMenu
                          state={modelState}
                          provider={provider}
                          onProviderChange={(id) => setProvider(defaultProvider(id))}
                          disabled={creating}
                          workspaceId={workspace || null}
                        />
                      }
                    />
                  </section>
                </div>
                </HomePager>
              </HomeScene>
            ) : view === "settings" ? (
              <Settings />
            ) : view === "worktrees" ? (
              <Worktrees
                onSession={(id) => go({ session: id })}
                onNew={newTask}
              />
            ) : active ? (
              <Chat
                key={active.id}
                session={active}
                warmChatSwitch={warmChatSwitch}
                selectedWorker={selectedChild ?? (active.isOrchestrator ? null : undefined)}
                chatSelectionVersion={chatSelectionVersion}
                onConversationChange={(child) => go({ session: active.id, ...(child ? { child } : {}) })}
                tabsTarget={chatTabsTarget}
                sidebarTabsTarget={sidebarTabsTarget}
                onTabDividerChange={setTabDividerVisible}
                starting={startingTasks[active.id]}
              />
            ) : !ready ? null : (
              <div className="large-empty">
                <Archive size={rem(30)} />
                <h2>This conversation is archived</h2>
                <Button onClick={() => go("worktrees")}>View archives</Button>
              </div>
            )}
          </SkylineScene>
        </div>
        {contextOpen && contextProject && <ProjectContext key={contextProject.id} projectId={contextProject.id} sessionId={active?.isOrchestrator || active?.parentSessionId ? active.id : undefined} onClose={() => setContextOpen(false)} />}
      </div>
      {projectsEnabled && projectDialog && <ProjectDialog project={projectDialog === "new" ? undefined : projectDialog} workspaces={data.workspaces} modelMenu={projectDialog === "new" ? <DiscoveryModelMenu state={modelState} provider={provider} onProviderChange={(id) => setProvider(defaultProvider(id))} disabled={creating} /> : undefined} startDisabled={projectDialog === "new" && (!provider || modelState.busy || creating)} onClose={() => setProjectDialog(null)} onSaved={async (project) => { await refresh(); await openProject(project, false, true); }} />}
      {projectsEnabled && (
      <CommandMenuDialog
        open={!!projectHistory}
        onOpenChange={(open) => { if (!open) setProjectHistory(null); }}
        shortcut={null}
        title="Project conversation history"
        description={`Previous conversations in ${projectHistory?.name ?? "this project"}.`}
      >
        <CommandMenu
          items={sessions.filter(s => s.isOrchestrator && s.projectId === projectHistory?.id && s.id !== projectHistory?.activeOrchestratorSessionId).map(s => ({ value: s.id, label: s.title, description: new Date(s.createdAt).toLocaleString(), icon: providerGlyph(s.providerId) }))}
          onSelect={(item) => { setProjectHistory(null); go({ session: item.value }); }}
        >
          <CommandMenuInput placeholder="Search previous conversations…" />
          <CommandMenuList><CommandMenuEmpty>No previous conversations.</CommandMenuEmpty></CommandMenuList>
        </CommandMenu>
      </CommandMenuDialog>
      )}
      <CommandMenuDialog
        open={search}
        onOpenChange={setSearch}
        shortcut={null}
        title="Search"
        description="Find workspaces and conversations."
      >
        <CommandMenu
          items={searchItems}
          onSelect={(item) => {
            const [kind, id] = item.value.split(":");
            if (kind === "workspace") {
              setWorkspace(id);
              go("home");
            } else go({ session: id });
          }}
        >
          <CommandMenuInput placeholder="Search workspaces and conversations…" />
          <CommandMenuList>
            <CommandMenuEmpty>
              No matching workspaces or conversations.
            </CommandMenuEmpty>
          </CommandMenuList>
        </CommandMenu>
      </CommandMenuDialog>
      <Dialog
        open={!!deleting}
        onOpenChange={(v) => {
          if (!v && !deleteBusy) setDeleting(null);
        }}
      >
        <DialogContent className="archive-dialog">
          <DialogHeader>
            <DialogTitle>Archive “{deleting?.title}”?</DialogTitle>
            <DialogDescription>
              The agent will stop. Its conversation will be archived.
              {deleting?.worktreeId
                ? " Its owned worktree will be backed up and removed once no other chat uses it."
                : " Its working files will be kept."}
            </DialogDescription>
          </DialogHeader>
          {deleting?.worktreeId && (
            <p className="archive-explainer">
              <Archive size={rem(17)} />
              <span>
                Tracked, untracked, and ignored files are preserved before
                removal.
              </span>
            </p>
          )}
          <div className="dialog-footer">
            <Button
              variant="ghost"
              disabled={deleteBusy}
              onClick={() => setDeleting(null)}
            >
              Keep chat
            </Button>
            <Button
              className="primary-button"
              disabled={deleteBusy}
              onClick={() => void deleteChat()}
            >
              {deleteBusy && <ThinkingIndicatorGlyph size={rem(14)} />}
              Archive and delete
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {projectsEnabled && (
      <Dialog open={!!deletingProject} onOpenChange={(open) => { if (!open && !projectDeleteBusy) setDeletingProject(null); }}>
        <DialogContent className="archive-dialog" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Delete “{deletingProject?.name}”?</DialogTitle>
          </DialogHeader>
          <div className="dialog-footer">
            <Button variant="ghost" disabled={projectDeleteBusy} onClick={() => setDeletingProject(null)}>Keep project</Button>
            <Button disabled={projectDeleteBusy} onClick={() => void deleteProject()}>
              {projectDeleteBusy && <ThinkingIndicatorGlyph size={rem(14)} />}Delete project
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      )}
      <AppNotifications
        error={error}
        onDismissError={() => setError(null)}
        sessions={projectsEnabled ? data.sessions : data.sessions.filter((s) => !isProjectSession(s))}
        ready={ready}
        activeSessionId={active?.id}
        onOpenSession={(id) => go({ session: id })}
      />
    </SidebarProvider>
  );
}
