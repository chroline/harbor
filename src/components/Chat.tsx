import { ThinkingIndicator, ThinkingIndicatorGlyph } from "./ui/thinking-indicator";
import { listen } from "@tauri-apps/api/event";
import { ProcessTerminal } from "./ProcessTerminal";
import type { ToolProcess } from "../hooks/use-tool-processes";
import { PromptQueue } from "./PromptQueue";
import { usePromptQueue } from "../lib/prompt-queue";
import { useFollowupSuggestion } from "../lib/followup-suggestion";
import {
  availableProviders,
  isSupportedProvider,
  preferredAvailableProvider,
  readDefaultAgent,
} from "../lib/providers";
import type { QueueSnapshot } from "../lib/bindings/QueueSnapshot";
import type { PromptAttachment } from "../lib/bindings/PromptAttachment";
import { WakeupTool } from "./WakeupTool";
import { findAdapter, isRecordedAsyncQuestion } from "@/adapters";
import type { FrontendBehavior } from "@/adapters/contract";
import { ToolResult } from "./ToolResult";
import { ToolCode, ToolJson } from "./ToolJson";
import {
  toolActivityKind,
  toolFileChanges,
  toolPresentation,
  wakeupPresentation,
} from "../lib/tool-presentation";
import type { SupportedProviderId } from "../lib/bindings/SupportedProviderId";
import { PlanReview } from "./PlanReview";
import {
  planReview,
  planReviewEntries,
  planReviewStatus,
} from "../lib/plan-review";
import { readRootDraft, useRootDraft } from "../lib/root-draft";
import { useWorkerDrafts } from "../lib/worker-drafts";
import { ElicitationForm } from "./ElicitationForm";
import { SkylineScene } from "./SkylineBackground";
import { skylineCity } from "@/lib/skyline-city";
import {
  prepareAttachments,
  useDraftFiles,
  getDraftFiles,
  setDraftFiles,
} from "../lib/attachments";
import { normalizeCommandAliases } from "../lib/commands";
import { pixelsToRem, rem } from "@/lib/units";
import { SessionModelMenu, WorkerModelMenu } from "./ModelMenu";
import { ChatScroller, TranscriptRow } from "./ChatScroller";
import { ChatLoadingSkeleton } from "./ChatLoadingSkeleton";
import { PlanTrace, SubagentCard, ToolGlyph, traceStatus } from "./AgentTrace";
import { Marker, MarkerContent } from "./ui/marker";
import { FileChange, FileRead } from "./FileDiff";
import { chatMinimapItems } from "./chat-minimap";
import { ChatTranscript } from "./ChatTranscript";
import { MessageImage, MessageImageContext } from "./MessageImage";
import { useSessionMode } from "./ModePicker";
import { useTerminalTabs } from "../hooks/use-terminal-tabs";
import { useTaskTabs, orderTaskTabs } from "../hooks/use-task-tabs";
import { BackgroundProcesses } from "./BackgroundProcesses";
import { ColumnResizeHandle } from "./ColumnResizeHandle";
import { TaskTab } from "./TaskTab";
import {
  chatSidebarWidthLimit,
  MIN_CHAT_SIDEBAR_WIDTH,
  useChatSidebarWidth,
} from "../lib/shell-layout";
import {
  readTaskTabSelection,
  saveTaskTabSelection,
  readNativeTerminalDismissed,
  saveNativeTerminalDismissed,
  readWorkerTabs,
  saveWorkerTabs,
  readSidebarTabs,
  saveSidebarTabs,
} from "../lib/task-tab-selection";
import { TaskComposer } from "./TaskComposer";
import * as Tabs from "@radix-ui/react-tabs";
import { Card } from "./ui/card";
import { Disclosure } from "./fluid";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal, flushSync } from "react-dom";
import {
  CircleAlert,
  CheckCheck,
  TerminalSquare,
  Check,
  RefreshCw,
  ShieldCheck,
  Plus,
  X,
  ExternalLink,
  PanelRight,
  Network,
  FileCode2,
  GitPullRequest,
  BookOpen,
} from "@/lib/icons";
import type { IconComponent } from "../lib/icon-context";
import { DropdownMenu, DropdownTrigger, DropdownContent } from "./ui/dropdown";
import { MenuItem } from "./ui/menu-item";
import { Button } from "./ui/button";
import { RichText, IconButton, ChatLink } from "./shared";
import { Review } from "./Review";
import { ProjectContext } from "./ProjectContext";
import { ProjectTasks, type TaskView } from "./ProjectTasks";
import { projectRoots, type RunningWorker } from "../lib/project-tasks";
import { PullRequestPanel } from "./PullRequestPanel";
import { NativeTerminal } from "./NativeTerminal";
import { useStore } from "../lib/store";
import { call, desktop, json } from "../lib/api";
import { getFeatureFlags, useFeatureFlags } from "../lib/feature-flags";
import {
  toolImageSource,
  emptyTranscript,
  timeline,
  withSubagents,
  workersWithSpawnTitles,
  record,
  str,
  array,
  sameWorker,
  type Interaction,
  type TimelineEntry,
  type Tool,
  type ToolTerminalOutput,
} from "../lib/protocol";
import type { SessionRecord } from "../lib/bindings/SessionRecord";
import type { PullRequestSnapshot } from "../lib/bindings/PullRequestSnapshot";
type SidebarSection =
  | "context"
  | "changes"
  | "pull_request"
  | "agents"
  | "processes";
const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]";
const SIDEBAR_SECTIONS: {
  id: SidebarSection;
  label: string;
  icon: IconComponent;
}[] = [
  { id: "context", label: "Context", icon: BookOpen },
  { id: "changes", label: "Changes", icon: FileCode2 },
  { id: "pull_request", label: "Pull request", icon: GitPullRequest },
  { id: "agents", label: "Agents", icon: Network },
  { id: "processes", label: "Processes", icon: TerminalSquare },
];
// Keep the saved Agents tab selection when showing the project-wide task list.
const PROJECT_SECTIONS = SIDEBAR_SECTIONS.map(item =>
  item.id === "agents" ? { ...item, label: "Tasks", icon: CheckCheck } : item
);
function hasProjectContext(session: SessionRecord): boolean {
  return (
    getFeatureFlags().projectsEnabled &&
    Boolean(session.projectId) &&
    (session.isOrchestrator || Boolean(session.parentSessionId))
  );
}
function sidebarSectionsFor(session: SessionRecord) {
  return hasProjectContext(session)
    ? PROJECT_SECTIONS
    : SIDEBAR_SECTIONS.filter((section) => section.id !== "context");
}
function isSidebarSection(
  value: unknown,
  session: SessionRecord,
): value is SidebarSection {
  return sidebarSectionsFor(session).some((section) => section.id === value);
}
function sidebarSectionOf(session: SessionRecord): SidebarSection {
  const value = (session as SessionRecord & { sidebarSection?: string }).sidebarSection;
  return isSidebarSection(value, session) ? value : "changes";
}
function initialSidebarTabs(session: SessionRecord, tasks?: TaskView): {
  open: SidebarSection[];
  active: SidebarSection | null;
} {
  const saved = readSidebarTabs(session.id)?.filter((item): item is SidebarSection => isSidebarSection(item, session));
  const preferred = sidebarSectionOf(session);
  if (tasks) {
    const open = saved ?? (session.reviewOpen ? [preferred] : []);
    if (!open.includes("agents")) open.push("agents");
    return { open, active: "agents" };
  }
  if (saved) {
    return {
      open: saved,
      active: saved.includes(preferred) ? preferred : (saved[0] ?? null),
    };
  }
  if (session.reviewOpen) {
    return { open: [preferred], active: preferred };
  }
  return { open: [], active: null };
}
export function Chat({
  session,
  tabsTarget,
  sidebarTabsTarget,
  onTabDividerChange,
  standaloneTab,
  initialDraft,
  processRequest,
  onProcessOpened,
  selectedWorker,
  chatSelectionVersion = 0,
  onOpenProjectAgent,
  closedAgentTabs = [],
  onCloseConversation,
  onCloseProjectAgent,
  onConversationChange,
  initialTasks,
  starting,
  warmChatSwitch = false,
}: {
  session: SessionRecord;
  /** The first prompt of a task whose worktree or agent is still starting. */
  starting?: { text: string; worktree: boolean };
  warmChatSwitch?: boolean;
  selectedWorker?: string | null;
  chatSelectionVersion?: number;
  closedAgentTabs?: string[];
  onCloseConversation?: () => void;
  onCloseProjectAgent?: (id: string) => void;
  onOpenProjectAgent?: (id: string, view?: TaskView, child?: string) => void;
  initialTasks?: TaskView;
  onConversationChange?: (child: string | null) => void;
  tabsTarget?: HTMLDivElement | null;
  /** Top-bar strip aligned with this chat's sidebar. Section tabs render here. */
  sidebarTabsTarget?: HTMLDivElement | null;
  onTabDividerChange?: (visible: boolean) => void;
  standaloneTab?: string;
  initialDraft?: string;
  processRequest?: { process: ToolProcess; nonce: number };
  onProcessOpened?: () => void;
}) {
  const {
    data,
    transcripts,
    loadedTranscripts,
    loadTranscript,
    setActiveSession,
    setError,
    updateSession,
    activeSubagents = {},
    pullRequests = {},
    rememberPullRequest = () => {},
  } = useStore();
  const { chatSidebarEnabled, sidebarPullRequestIconsEnabled, projectsEnabled } =
    useFeatureFlags();
  const project = hasProjectContext(session);
  const allSessions = data.sessions ?? [];
  const projectRootsById = useMemo(() => projectRoots(allSessions), [allSessions]);
  const projectRoot = project
    ? (projectRootsById.get(session.id) ?? session.id)
    : session.id;
  const projectSessions = useMemo(
    () =>
      project
        ? allSessions.filter(
            (s) =>
              !s.archived &&
              s.projectId === session.projectId &&
              projectRootsById.get(s.id) === projectRoot,
          )
        : [],
    [project, allSessions, projectRootsById, session.projectId, projectRoot],
  );
  const [initialTab] = useState(() => {
    if (standaloneTab) return standaloneTab;
    if (selectedWorker !== undefined) return selectedWorker ? `worker:${selectedWorker}` : "parent";
    const saved = readTaskTabSelection(session.id);
    return session.isOrchestrator && saved.startsWith("worker:") ? "parent" : saved;
  });
  const terminals = useTerminalTabs(
    session.id,
    setError,
    !standaloneTab && initialTab.startsWith("shell:")
      ? initialTab.slice(6)
      : null,
  );
  const [processTabs, setProcessTabs] = useState<ToolProcess[]>([]);
  const [activeProcess, setActiveProcess] = useState<string | null>(null);
  const openProcessRef = useRef<(process: ToolProcess) => void>(() => {});
  useEffect(() => {
    if (!processRequest) return;
    openProcessRef.current(processRequest.process);
    onProcessOpened?.();
  }, [processRequest]);
  const closeProcessTab = (id: string) => {
    setProcessTabs((tabs) => tabs.filter((p) => p.id !== id));
    setActiveProcess((active) => active === id ? null : active);
  };
  const savedTranscript = transcripts[session.id];
  const savedWorkers = savedTranscript?.children;
  const savedTools = savedTranscript?.tools;
  const workerPolicy: FrontendBehavior["workers"] | undefined =
    findAdapter(session.providerId)?.behavior.workers;
  const titleFromDescription = workerPolicy?.titleFromDescription;
  const titleFromSpawnDescription = workerPolicy?.titleFromSpawnDescription;
  const refreshProjectWorkerHistory = workerPolicy?.refreshProjectHistory;
  const displayWorkers = useMemo(() => {
    if (titleFromSpawnDescription && savedWorkers && savedTools)
      return workersWithSpawnTitles({ children: savedWorkers, tools: savedTools });
    if (!titleFromDescription || !savedWorkers) return savedWorkers;
    let workers = savedWorkers;
    for (const [id, worker] of Object.entries(savedWorkers)) {
      if (worker.title !== titleFromDescription || !worker.description?.trim()) continue;
      if (workers === savedWorkers) workers = { ...savedWorkers };
      workers[id] = { ...worker, title: worker.description, description: worker.title };
    }
    return workers;
  }, [savedWorkers, savedTools, titleFromDescription, titleFromSpawnDescription]);
  const transcript = useMemo(() => {
    if (!savedTranscript) return emptyTranscript();
    return displayWorkers && displayWorkers !== savedWorkers
      ? { ...savedTranscript, children: displayWorkers }
      : savedTranscript;
  }, [savedTranscript, savedWorkers, displayWorkers]);
  const [draft, setDraft] = useRootDraft(
    session.id,
    initialDraft ?? session.draft,
  );
  const [review, setReview] = useState(!!initialTasks || session.reviewOpen);
  const sidebarPane = useRef<HTMLElement>(null);
  // The shell stays mounted so the first open can ease in. Section content
  // stays through the close so the column doesn't empty mid-slide.
  const [sidebarHeld, setSidebarHeld] = useState(review);
  if (review && !sidebarHeld) setSidebarHeld(true);
  useEffect(() => {
    if (review || !sidebarHeld) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
      setSidebarHeld(false);
      return;
    }
    const slide = sidebarPane.current?.querySelector(".review-pane-slide");
    if (!slide) {
      setSidebarHeld(false);
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      setSidebarHeld(false);
    };
    const onEnd = (event: Event) => {
      const transition = event as TransitionEvent;
      if (transition.target !== slide || transition.propertyName !== "transform") return;
      finish();
    };
    slide.addEventListener("transitionend", onEnd);
    const timer = window.setTimeout(finish, 500);
    return () => {
      slide.removeEventListener("transitionend", onEnd);
      window.clearTimeout(timer);
    };
  }, [review, sidebarHeld]);
  const [openSections, setOpenSections] = useState<SidebarSection[]>(
    () => initialSidebarTabs(session, initialTasks).open,
  );
  const [section, setSection] = useState<SidebarSection | null>(
    () => initialSidebarTabs(session, initialTasks).active,
  );
  useEffect(() => {
    const valid = new Set(sidebarSectionsFor(session).map((entry) => entry.id));
    setOpenSections((tabs) => {
      const next = tabs.filter((id) => valid.has(id));
      return next.length === tabs.length ? tabs : next;
    });
    setSection((current) => {
      if (!current || valid.has(current)) return current;
      return openSections.find((id) => valid.has(id)) ?? null;
    });
  }, [
    projectsEnabled,
    session.id,
    session.projectId,
    session.isOrchestrator,
    session.parentSessionId,
  ]);
  // In the top-bar strip the section tabs sit far from the column in document
  // order. There they leave the Tab sequence and rejoin it at the column:
  // entry guard, selected tab (or add menu), Close, then the section's content.
  const sidebarStripped = !!sidebarTabsTarget;
  const sidebarId = useId();
  const sidebarPanelId = `${sidebarId}-panel`;
  const sidebarTabId = (id: SidebarSection) => `${sidebarId}-tab-${id}`;
  const sidebarChrome = useRef<HTMLDivElement>(null);
  const sidebarGuard = useRef<HTMLSpanElement>(null);
  const sidebarPanel = useRef<HTMLDivElement>(null);
  const sidebarToggleButton = useRef<HTMLButtonElement>(null);
  const leavingSidebar = useRef(false);
  const sidebarStripStops = (focused?: HTMLElement | null): HTMLElement[] => {
    const chrome = sidebarChrome.current;
    if (!chrome) return [];
    const stops: HTMLElement[] = [];
    const focusedTab =
      focused && chrome.contains(focused)
        ? focused.closest<HTMLElement>('[role="tab"]') ??
          focused
            .closest(".task-tab-item")
            ?.querySelector<HTMLElement>('[role="tab"]')
        : null;
    const activeTabEl =
      focusedTab ??
      chrome.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (activeTabEl) {
      stops.push(activeTabEl);
      const closeBtn = activeTabEl
        .closest(".task-tab-item")
        ?.querySelector<HTMLElement>(".terminal-tab-close");
      if (closeBtn) stops.push(closeBtn);
    }
    const addBtn = chrome.querySelector<HTMLElement>("[data-sidebar-add]");
    if (addBtn) stops.push(addBtn);
    return stops;
  };
  const focusSidebarTab = () => {
    sidebarStripStops()[0]?.focus();
  };
  const focusSidebarStripEnd = () => {
    const stops = sidebarStripStops();
    stops[stops.length - 1]?.focus();
  };
  const focusSidebarClose = () => sidebarToggleButton.current?.focus();
  const focusSidebarContent = () => {
    const panel = sidebarPanel.current;
    if (!panel) return;
    // Whether a control takes focus is the browser's call (hidden, inert), so
    // try each in order rather than guess at visibility.
    for (const node of panel.querySelectorAll<HTMLElement>(FOCUSABLE)) {
      if (node.tabIndex < 0 || node.matches(":disabled")) continue;
      node.focus();
      if (document.activeElement === node) return;
    }
    panel.focus();
  };
  const { width: reviewWidth, setWidth: setReviewWidth } = useChatSidebarWidth();
  const [reviewResizing, setReviewResizing] = useState(false);
  const initialChild = standaloneTab?.startsWith("worker:")
    ? standaloneTab.slice(7)
    : initialTab.startsWith("worker:")
      ? initialTab.slice(7)
      : null;
  const [workerTabs, setWorkerTabs] = useState<string[]>(() => {
    if (standaloneTab) return initialChild ? [initialChild] : [];
    const saved = session.isOrchestrator ? [] : readWorkerTabs(session.id);
    return initialChild && !saved.includes(initialChild) ? [...saved, initialChild] : saved;
  });
  const [child, setChild] = useState<string | null>(initialChild);
  // Transcript rows are memoized; cards call the latest opener through this.
  const openWorkerTabRef = useRef<(id: string) => void>(() => {});
  const openSectionTab = (next: SidebarSection) => {
    setOpenSections((tabs) => (tabs.includes(next) ? tabs : [...tabs, next]));
    setSection(next);
  };
  const closeSectionTab = (target: SidebarSection) => {
    const index = openSections.indexOf(target);
    if (index === -1) return;
    const closingItem = document
      .getElementById(sidebarTabId(target))
      ?.closest(".task-tab-item");
    const shouldRestoreFocus = Boolean(
      closingItem &&
        document.activeElement &&
        closingItem.contains(document.activeElement),
    );
    const nextTabs = openSections.filter((item) => item !== target);
    flushSync(() => {
      setOpenSections(nextTabs);
      if (section === target) {
        setSection(nextTabs[Math.min(index, nextTabs.length - 1)] ?? null);
      }
    });
    if (shouldRestoreFocus) {
      focusSidebarTab();
    }
  };
  const openSidebar = (next: SidebarSection) => {
    if (!chatSidebarEnabled) return;
    openSectionTab(next);
    setReview(true);
  };
  const [nativeTerminal, setNativeTerminal] = useState(
    session.mode === "terminal",
  );
  const openProcess = (process: ToolProcess) => {
    setProcessTabs((tabs) => tabs.some((item) => item.id === process.id) ? tabs : [...tabs, process]);
    terminals.setActive(null);
    setNativeTerminal(false);
    setActiveProcess(process.id);
    openSidebar("processes");
  };
  openProcessRef.current = openProcess;
  const [nativeTerminalDismissed, setNativeTerminalDismissed] = useState(
    () => readNativeTerminalDismissed(session.id),
  );
  const historyLoaded = loadedTranscripts.has(session.id);
  const conversation = useMemo(
    () =>
      historyLoaded &&
      !nativeTerminal &&
      !terminals.active &&
      session.mode === "gui"
        ? { sessionId: session.id, child }
        : null,
    [
      session.id,
      child,
      historyLoaded,
      nativeTerminal,
      terminals.active,
      session.mode,
    ],
  );
  // Include cached messages in the incoming page snapshot. Other entry
  // points defer the initial mount so the tab can open first.
  const deferredConversation = useDeferredValue(
    conversation,
    warmChatSwitch ? undefined : null,
  );
  const conversationReady =
    !!conversation && deferredConversation === conversation;
  const [childDrafts, setChildDraft] = useWorkerDrafts(
    session.id,
    standaloneTab?.startsWith("worker:") && initialChild && initialDraft !== undefined
      ? { [initialChild]: initialDraft }
      : undefined,
  );
  const [childOpeningState, setChildOpeningState] = useState<
    Record<string, boolean>
  >({});
  const [childSendingState, setChildSendingState] = useState<
    Record<string, boolean>
  >({});
  const [childErrors, setChildErrors] = useState<Record<string, string | null>>(
    {},
  );
  const activeSession = useRef(session.id);
  activeSession.current = session.id;
  const activeTarget = useRef(child);
  activeTarget.current = child;
  const worker = child ? transcript.children[child] : undefined;
  const workerConnected = record(worker?.capabilities).harborConnected === true;
  const childOpening = !!child && !workerConnected && !!childOpeningState[child];
  const childError = child && !workerConnected ? childErrors[child] : null;
  const workerViaParent = record(worker?.capabilities).harborViaParent === true;
  const workerState = str(
    record(worker?.state).type,
    str(record(worker?.state).state),
  );
  const workerWorking =
    (child ? !!childSendingState[child] : false) ||
    ["working", "running", "queued", "needs_input", "requires_action"].includes(
      workerState,
    );
  const fileKey = `${session.id}:${child ?? "root"}`;
  const [files, setFiles] = useDraftFiles(fileKey);
  const [preparing, setPreparing] = useState(false);
  const preparingRef = useRef(false);
  const activeDraft = child ? (childDrafts[child] ?? "") : draft;
  const [busy, setBusy] = useState(false);
  const nativeHandoffPending = useRef(false);
  const modePicker = useSessionMode(session, !!child);
  const conversationHeights = useRef<Record<string, Map<string, number>>>({});
  const composer = useRef<HTMLDivElement>(null);
  const draftRef = useRef(draft);
  const reviewRef = useRef(review);
  const sectionRef = useRef<SidebarSection>(section ?? sidebarSectionOf(session));
  const scrollRef = useRef(session.scrollTop);
  const taskTabs = useTaskTabs(
    session.id,
    async (id, x, y) => {
      const workerId = id.startsWith("worker:") ? id.slice(7) : null;
      const conversation = id === "parent" || !!workerId;
      const attachments = conversation
        ? await prepareAttachments(
            getDraftFiles(`${session.id}:${workerId ?? "root"}`),
          )
        : [];
      if (id === "parent")
        await call("save_session_ui", {
          sessionId: session.id,
          draft: draftRef.current,
          scrollTop: scrollRef.current,
          reviewOpen: reviewRef.current,
          sidebarSection: sectionRef.current,
        });
      await call("detach_task_tab", {
        sessionId: session.id,
        tabId: id,
        draft: workerId
          ? (childDrafts[workerId] ?? "")
          : id === "parent"
            ? draftRef.current
            : null,
        attachments,
        x,
        y,
      });
      if (conversation)
        setDraftFiles(`${session.id}:${workerId ?? "root"}`, []);
    },
    setError,
  );
  const ownsParent = standaloneTab
    ? standaloneTab === "parent"
    : !taskTabs.detached.includes("parent");
  const ownsParentRef = useRef(ownsParent);
  ownsParentRef.current = ownsParent;
  const parentWasDetached = useRef(false);
  useEffect(() => {
    if (!ownsParent && !standaloneTab)
      setDraft(readRootDraft(session.id) ?? session.draft);
  }, [session.draft, ownsParent, standaloneTab]);
  useEffect(() => {
    if (
      !standaloneTab &&
      parentWasDetached.current &&
      !taskTabs.detached.includes("parent")
    )
      setDraft(readRootDraft(session.id) ?? session.draft);
    parentWasDetached.current = taskTabs.detached.includes("parent");
  }, [taskTabs.detached, standaloneTab]);
  const working = ["working", "needs_input"].includes(session.status);
  const connected =
    ["idle", "working", "needs_input", "completed"].includes(session.status) &&
    session.mode === "gui";
  useEffect(() => {
    setActiveSession(session.id);
    return () => setActiveSession(null);
  }, [session.id, setActiveSession]);
  useEffect(() => {
    void loadTranscript(session.id);
    scrollRef.current = session.scrollTop;
    setDraft(initialDraft ?? readRootDraft(session.id) ?? session.draft);
    setReview(!!initialTasks || session.reviewOpen);
    const nextSidebar = initialSidebarTabs(session, initialTasks);
    setOpenSections(nextSidebar.open);
    setSection(nextSidebar.active);
    setChild(initialChild);
    setChildErrors({});
    setChildOpeningState({});
    setChildSendingState({});
  }, [session.id]);
  // Preserve the saved tab on first open. A later sidebar selection, including
  // returning from a worker to the parent, takes precedence.
  const previousSelection = useRef({ selectedWorker, chatSelectionVersion });
  useEffect(() => {
    if (standaloneTab) return;
    const previous = previousSelection.current;
    previousSelection.current = { selectedWorker, chatSelectionVersion };
    if (previous.selectedWorker === selectedWorker && previous.chatSelectionVersion === chatSelectionVersion) return;
    if (selectedWorker) {
      setWorkerTabs((tabs) => (tabs.includes(selectedWorker) ? tabs : [...tabs, selectedWorker]));
      setChild(selectedWorker);
    } else setChild(null);
    terminals.setActive(null);
    setActiveProcess(null);
    setNativeTerminal(false);
  }, [session.id, selectedWorker, chatSelectionVersion, standaloneTab]);
  const loadPullRequest = () =>
    call<PullRequestSnapshot>("pull_request_for_session", { sessionId: session.id }).then(
      rememberPullRequest,
    );
  useEffect(() => {
    if (!desktop || !(chatSidebarEnabled || sidebarPullRequestIconsEnabled)) return;
    void loadPullRequest().catch((error) => setError(String(error)));
  }, [session.id, chatSidebarEnabled, sidebarPullRequestIconsEnabled]);
  const seenPullRequest = useRef<boolean | null>(null);
  const seenAgents = useRef<string | null>(null);
  const seenSession = useRef(session.id);
  if (seenSession.current !== session.id) {
    seenSession.current = session.id;
    seenPullRequest.current = null;
    seenAgents.current = null;
  }
  const pullSnapshot = pullRequests[session.id];
  useEffect(() => {
    // The first snapshot is the baseline. Opening a chat that already has a
    // pull request must not pop the column open; a later appearance does.
    if (!pullSnapshot) return;
    const hasPullRequest = !!pullSnapshot.pullRequest;
    if (seenPullRequest.current === false && hasPullRequest && !(project && review && section === "agents")) openSidebar("pull_request");
    seenPullRequest.current = hasPullRequest;
  }, [pullSnapshot, session.id]);
  const childSessions = project ? projectSessions.filter(s => s.parentSessionId === session.id) : [];
  const agentKey = [
    ...Object.keys(transcript.children),
    ...childSessions.map((item) => item.id),
  ]
    .sort()
    .join("\0");
  useEffect(() => {
    if (seenAgents.current !== null) {
      const previous = new Set(seenAgents.current.split("\0").filter(Boolean));
      if (agentKey.split("\0").filter(Boolean).some((id) => id && !previous.has(id)))
        openSidebar("agents");
    }
    seenAgents.current = agentKey;
  }, [agentKey]);
  useEffect(() => {
    const persistedSection = section ?? sidebarSectionOf(session);
    draftRef.current = draft;
    reviewRef.current = review;
    sectionRef.current = persistedSection;
    if (!ownsParent) return;
    updateSession({
      ...session,
      draft,
      reviewOpen: review,
      sidebarSection: persistedSection,
      scrollTop: scrollRef.current,
    });
    const timer = setTimeout(() => {
      void call("save_session_ui", {
        sessionId: session.id,
        draft,
        scrollTop: scrollRef.current,
        reviewOpen: review,
        sidebarSection: persistedSection,
      }).catch((e) => setError(String(e)));
    }, 350);
    return () => clearTimeout(timer);
  }, [draft, review, section, session.id, ownsParent]);
  useEffect(() => {
    if (standaloneTab) return;
    if (openSections.length > 0 || review) saveSidebarTabs(session.id, openSections);
  }, [session.id, openSections, review, standaloneTab]);
  useEffect(
    () => () => {
      if (!ownsParentRef.current) return;
      void call("save_session_ui", {
        sessionId: session.id,
        draft: draftRef.current,
        scrollTop: scrollRef.current,
        reviewOpen: reviewRef.current,
        sidebarSection: sectionRef.current,
      }).catch(() => {});
    },
    [session.id],
  );
  useEffect(() => {
    if (standaloneTab) return;
    saveWorkerTabs(session.id, workerTabs);
  }, [session.id, workerTabs, standaloneTab]);
  const openWorker = async (id: string) => {
    const root = session.id;
    setChildOpeningState((previous) => ({ ...previous, [id]: true }));
    setChildErrors((previous) => ({ ...previous, [id]: null }));
    try {
      await call("open_subagent", { sessionId: root, childId: id });
    } catch (error) {
      if (activeSession.current === root)
        setChildErrors((previous) => ({ ...previous, [id]: String(error) }));
    } finally {
      if (activeSession.current === root)
        setChildOpeningState((previous) => ({ ...previous, [id]: false }));
    }
  };
  useEffect(() => {
    // Connection events own readiness. Selecting an attached worker must not
    // start a redundant request or block its composer waiting for that request.
    if (!child || !connected || (workerConnected && (!session.isOrchestrator || !refreshProjectWorkerHistory || (record(worker?.capabilities).harborHistoryLoaded === true && record(worker?.capabilities).harborHistoryDirty !== true) || workerWorking || working))) return;
    void openWorker(child);
  }, [child, connected, workerConnected, session.id, session.isOrchestrator, refreshProjectWorkerHistory, workerWorking, working, record(worker?.capabilities).harborHistoryLoaded, record(worker?.capabilities).harborHistoryDirty]);
  const promptQueue = usePromptQueue(session.id, child, setError);
  const [queuedEdit, setQueuedEdit] = useState<{ sessionId: string; childId: string | null; id: string; text: string; files: File[] } | null>(null);
  const editRef = useRef(queuedEdit);
  editRef.current = queuedEdit;
  const edit = queuedEdit?.sessionId === session.id && queuedEdit.childId === child ? queuedEdit : null;
  const composerText = edit ? edit.text : activeDraft;
  const composerFiles = edit ? edit.files : files;
  useEffect(() => {
    setQueuedEdit(previous => previous && (previous.sessionId !== session.id || previous.childId !== child) ? null : previous);
  }, [session.id, child]);
  useEffect(() => {
    const root = session.id, targetChild = child;
    return () => {
      const current = editRef.current;
      if (current?.sessionId === root && current.childId === targetChild) {
        editRef.current = null;
        void call("end_queued_edit", { sessionId: root, childId: targetChild, id: current.id, text: null, attachments: null, steer: false }).catch(() => {});
      }
    };
  }, [session.id, child]);
  const beginQueuedEdit = async (id: string) => {
    if (preparingRef.current || edit) return;
    const root = session.id, targetChild = child;
    preparingRef.current = true; setPreparing(true);
    let reserved = false;
    try {
      const result = await call<{text: string; attachments: PromptAttachment[]}>("begin_queued_edit", { sessionId: root, childId: targetChild, id });
      reserved = true;
      const loadedFiles = result.attachments.map((attachment) => {
        const bytes = Uint8Array.from(atob(attachment.data), (c) => c.charCodeAt(0));
        return new File([bytes], attachment.name, { type: attachment.mimeType });
      });
      if (activeSession.current !== root || activeTarget.current !== targetChild) {
        await call("end_queued_edit", { sessionId: root, childId: targetChild, id, text: null, attachments: null, steer: false });
        reserved = false;
        return;
      }
      const next = { sessionId: root, childId: targetChild, id, text: result.text, files: loadedFiles };
      editRef.current = next; setQueuedEdit(next);
      requestAnimationFrame(() => composer.current?.querySelector<HTMLElement>('[role="textbox"]')?.focus());
    } catch (error) {
      if (reserved) void call("end_queued_edit", { sessionId: root, childId: targetChild, id, text: null, attachments: null, steer: false }).catch(() => {});
      setError(String(error));
    }
    finally { preparingRef.current = false; setPreparing(false); }
  };
  const cancelQueuedEdit = async () => {
    if (!edit || preparingRef.current) return;
    preparingRef.current = true; setPreparing(true);
    try {
      const result = await call<QueueSnapshot>("end_queued_edit", { sessionId: edit.sessionId, childId: edit.childId, id: edit.id, text: null, attachments: null, steer: false });
      promptQueue.accept(result); editRef.current = null; setQueuedEdit(null);
    } catch (error) { setError(String(error)); }
    finally { preparingRef.current = false; setPreparing(false); }
  };
  const send = async (intent: "send" | "steer" = "send") => {
    if (
      preparingRef.current ||
      (!composerText.trim() && !composerFiles.length) ||
      !connected ||
      (child
        ? !workerConnected ||
          childOpening
        : false)
    )
      return;
    const root = session.id;
    const id = child;
    const text = composerText;
    const pendingFiles = composerFiles;
    const restoreFiles = setFiles;
    preparingRef.current = true;
    setPreparing(true);
    try {
      const attachments = pendingFiles.length
        ? await prepareAttachments(pendingFiles)
        : [];
      if (activeSession.current !== root) return;
      const textToSend = normalizeCommandAliases(text, id ? workerViaParent ? [] : (transcript.childCommands[id] ?? []) : transcript.commands);
      if (!id && /\bdiff\b/i.test(textToSend)) openSidebar("changes");
      if (edit) {
        const accepted = await call<QueueSnapshot>("end_queued_edit", { sessionId: root, childId: id, id: edit.id, text: textToSend, attachments, steer: intent === "steer" });
        promptQueue.accept(accepted);
        editRef.current = null; setQueuedEdit(null);
        return;
      }
      const accepted = await call<QueueSnapshot>("submit_prompt", {
        sessionId: root, childId: id, text: textToSend, attachments, intent,
      });
      promptQueue.accept(accepted);
      if (id) setChildDraft(id, previous => previous === text ? "" : previous);
      else setDraft(previous => previous === text ? "" : previous);
      restoreFiles([]);
    } catch (error) {
      setError(String(error));
    } finally {
      preparingRef.current = false;
      setPreparing(false);
    }
  };
  const reconnect = async () => {
    setBusy(true);
    try {
      updateSession(
        await call<SessionRecord>("reconnect", { sessionId: session.id }),
      );
      await loadTranscript(session.id);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const enterNativeTerminal = async () => {
    if (nativeHandoffPending.current) return;
    const root = session.id;
    nativeHandoffPending.current = true;
    setBusy(true);
    try {
      if (session.mode !== "terminal")
        await call("enter_terminal", { sessionId: root });
      if (activeSession.current !== root) return;
      terminals.setActive(null);
      setChild(null);
      setNativeTerminalDismissed(false);
      saveNativeTerminalDismissed(root, false);
      setNativeTerminal(true);
    } catch (error) {
      if (activeSession.current === root) setError(String(error));
    } finally {
      nativeHandoffPending.current = false;
      if (activeSession.current === root) setBusy(false);
    }
  };
  const closeNativeTerminal = async () => {
    if (nativeHandoffPending.current || busy) return;
    if (session.mode === "terminal" && !(await reconnect())) return;
    setNativeTerminal(false);
    setNativeTerminalDismissed(true);
    saveNativeTerminalDismissed(session.id, true);
  };
  const toggleTerminal = () => {
    if (nativeTerminal) {
      setNativeTerminal(false);
      void reconnect();
    } else if (session.capabilities.nativeHandoff) {
      void enterNativeTerminal();
    }
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (e.metaKey || (e.ctrlKey && !/Mac/.test(navigator.platform))) &&
        !e.shiftKey &&
        !e.altKey
      ) {
        if (e.key.toLowerCase() === "t") {
          if (standaloneTab) return;
          e.preventDefault();
          setActiveProcess(null);
          void terminals.create();
          return;
        }
        if (e.key.toLowerCase() === "w" && !standaloneTab) {
          e.preventDefault();
          if (!e.repeat) closeActiveTab();
          return;
        }
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "t"
      ) {
        e.preventDefault();
        toggleTerminal();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [session, terminals, standaloneTab]);
  const messages = useMemo(
    () =>
      conversationReady
        ? transcript.messages.filter((m) =>
            child ? sameWorker(m.childId, child) : !m.childId,
          )
        : [],
    [transcript, child, conversationReady],
  );
  const visibleRequests = useMemo(() => transcript.requests.filter((request) => {
    const meta = record(request.params._meta);
    // Legacy async receipts cannot be answered without inventing another user prompt.
    if (session.isOrchestrator && isRecordedAsyncQuestion(meta)) return false;
    const wire = str(request.params.sessionId);
    const owner = str(request.params._harborChildId) || str(meta.harborWorkerContextId) ||
      (wire && wire !== session.acpSessionId && wire !== session.id ? wire : "");
    return child ? sameWorker(owner, child) : !owner;
  }), [transcript.requests, session.isOrchestrator, session.acpSessionId, session.id, child]);
  const entries = useMemo(
    () =>
      conversationReady
        ? planReviewEntries(
            child
              ? timeline(transcript, child)
              : withSubagents(timeline(transcript, child), transcript, child),
            transcript.interactions,
            child,
          )
        : [],
    [transcript, child, conversationReady],
  );
  // Show a starting task's prompt until the agent records it.
  const startingPrompt =
    starting && !child &&
    !entries.some((entry) => entry.type === "message" && entry.message.role === "user")
      ? starting
      : undefined;
  const shownEntries = useMemo(
    (): TimelineEntry[] =>
      startingPrompt
        ? [
            ...entries,
            {
              type: "message",
              sequence: Number.MAX_SAFE_INTEGER,
              message: {
                id: "starting-prompt",
                streamId: "starting-prompt",
                sequence: Number.MAX_SAFE_INTEGER,
                role: "user",
                text: startingPrompt.text,
                timestamp: session.createdAt,
              },
            },
          ]
        : entries,
    [entries, startingPrompt?.text, session.createdAt],
  );
  // Compare the original records, since plan reviews and pending prompts
  // can be rebuilt even when only another conversation changed.
  const readChatOutput = useCallback(() => {
    const output: unknown[] = [...messages, ...visibleRequests];
    if (!child) output.push(transcript.plan);
    for (const entry of entries) {
      if (entry.type === "tool") {
        output.push(entry.tool);
        for (const block of entry.tool.content) {
          const part = record(block);
          if (part.type === "terminal")
            output.push(transcript.terminals[str(part.terminalId)]);
        }
      } else if (entry.type === "subagent") {
        output.push(entry.worker);
      } else if (entry.message.planReview) {
        output.push(entry.message.planReview);
      }
    }
    return output;
  }, [messages, visibleRequests, child, transcript.plan, transcript.terminals, entries]);
  const startingLabel = startingPrompt
    ? startingPrompt.worktree && !session.worktreeId
      ? "Creating worktree…"
      : "Starting your agent…"
    : undefined;
  const minimapItems = useMemo(() => chatMinimapItems(entries), [entries]);
  const configurationError =
    connected &&
    !!session.error &&
    /selected .+ unavailable/i.test(session.error);
  const needsAuthentication =
    !connected &&
    !!session.error &&
    /auth|sign.?in|log.?in|credential/i.test(session.error);
  const activeTab = activeProcess
    ? `process:${activeProcess}`
    : terminals.active
    ? `shell:${terminals.active}`
    : nativeTerminal
      ? "terminal"
      : child
        ? `worker:${child}`
        : "parent";
  useEffect(() => {
    // Wait for both sources before validating a saved selection. Otherwise
    // the initial empty tab list would overwrite it during startup.
    if (standaloneTab || activeProcess || !terminals.loaded || !historyLoaded) return;
    const known = (id: string) => !!transcript.children[id];
    if (child && !known(child)) {
      setChild(null);
      setWorkerTabs((tabs) => tabs.filter((id) => id !== child));
      if (selectedWorker) onConversationChange?.(null);
      return;
    }
    setWorkerTabs((tabs) => {
      const next = tabs.filter(known);
      return next.length === tabs.length ? tabs : next;
    });
    saveTaskTabSelection(session.id, activeTab);
  }, [
    session.id,
    activeTab,
    activeProcess,
    child,
    terminals.loaded,
    historyLoaded,
    transcript,
    standaloneTab,
    agentKey,
  ]);
  const detachedActive =
    !standaloneTab && taskTabs.detached.includes(activeTab);
  const settings = record(data.settings);
  const { providerId: preferredAgent, model: preferredModel } = readDefaultAgent(settings);
  const defaultAgent = isSupportedProvider(str(settings.defaultProvider))
    ? availableProviders(data).find((provider) => provider.id === preferredAgent)
    : preferredAvailableProvider(data, preferredAgent);
  const followup = useFollowupSuggestion(
    session.id,
    connected && !preparing && !edit && !activeProcess && !detachedActive &&
    !visibleRequests.length && !promptQueue.snapshot.items.length &&
    (child
      ? workerConnected && !workerWorking && !(workerViaParent && working)
      : !working)
      ? JSON.stringify([
          fileKey,
          defaultAgent?.command,
          defaultAgent?.args,
          defaultAgent?.id === preferredAgent ? preferredModel?.optionId : null,
          defaultAgent?.id === preferredAgent ? preferredModel?.value : null,
        ])
      : null,
    entries,
    defaultAgent && isSupportedProvider(defaultAgent.id) ? defaultAgent.id : null,
  );
  const openedWorkerTabs = workerTabs.flatMap((id) => {
    const workerRecord = transcript.children[id];
    if (historyLoaded && !workerRecord) return [];
    return [{
      id: `worker:${id}`,
      title: workerRecord?.title ?? "Worker",
      status: workerRecord
        ? str(record(workerRecord.state).type, str(record(workerRecord.state).state, "unknown"))
        : "",
      shellId: "",
    }];
  });
  const parentWorking = session.status === "working";
  const localTabs = orderTaskTabs(
    [
      { id: "parent", title: session.title, status: parentWorking ? "working" : "", shellId: "" },
      ...openedWorkerTabs,
      ...((session.capabilities.nativeHandoff && !nativeTerminalDismissed) ||
      nativeTerminal ||
      session.mode === "terminal"
        ? [
            {
              id: "terminal",
              title: "Native terminal",
              status: "",
              shellId: "",
            },
          ]
        : []),
      ...terminals.tabs.map((tab) => ({
        id: `shell:${tab.id}`,
        title: tab.title,
        status: "",
        shellId: tab.id,
      })),
    ],
    taskTabs.order,
  );
  // Each project chat owns its own transcript, composer and connection. Keep
  // their tabs together in creation order, even when activity reorders Tasks.
  const family = !standaloneTab && onOpenProjectAgent
    ? projectSessions
        .filter(s => s.id === session.id || !closedAgentTabs.includes(s.id))
        .sort((a, b) => Number(b.id === projectRoot) - Number(a.id === projectRoot) || a.createdAt - b.createdAt)
    : [];
  const tabItems = localTabs.flatMap(tab =>
    tab.id === "parent" && family.some(s => s.id === session.id)
      ? family.map(s => s.id === session.id ? tab : {
          id: `project:${s.id}`, title: s.title, status: s.status === "working" ? "working" : "", shellId: "",
        })
      : [tab],
  );
  const tabIds = localTabs.map((tab) => tab.id);
  const tabList = useRef<HTMLDivElement>(null);
  const sectionList = useRef<HTMLDivElement>(null);
  const firstTabId = tabItems[0]?.id;
  useLayoutEffect(() => {
    const list = tabList.current;
    if (!list) return;
    const update = () => {
      const leading = Math.max(0, list.scrollLeft);
      const remaining = Math.max(
        0,
        list.scrollWidth - list.clientWidth - list.scrollLeft,
      );
      list.style.setProperty("--task-tabs-overflow-start", `${leading}px`);
      list.style.setProperty("--task-tabs-overflow", `${remaining}px`);
      list.dataset.overflowStart = String(leading > 0.5);
      list.dataset.overflowEnd = String(remaining > 0.5);
      onTabDividerChange?.(activeTab !== firstTabId || list.scrollLeft > 0.5);
    };
    update();
    list.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(list);
    return () => {
      list.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [activeTab, firstTabId, tabItems.length, tabsTarget, onTabDividerChange]);
  // Section tabs live in the top-bar strip, on the same row as the conversation
  // tabs and aligned to this column. The card below stays content only.
  useLayoutEffect(() => {
    const pane = sidebarPane.current;
    const slot = sidebarTabsTarget;
    const shell = pane?.closest(".app-shell") as HTMLElement | null;
    if (!pane || !slot || !shell) return;
    const sync = () => {
      const bar = slot.parentElement;
      if (!bar) return;
      const paneRect = pane.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      const slide = pane.querySelector<HTMLElement>(".review-pane-slide");
      const slideStyle = slide ? getComputedStyle(slide) : null;
      const pad = Number.parseFloat(slideStyle?.paddingRight ?? "") || 0;
      // Room the slide leaves on the left for the card's edge ring.
      const edge = Number.parseFloat(slideStyle?.paddingLeft ?? "") || 0;
      // The strip clips to the column the way the pane clips its card, with
      // the bleed styles.css gives it so focus rings at its ends stay whole.
      const bleed = Number.parseFloat(getComputedStyle(slot).paddingTop) || 0;
      const visible = Math.max(0, paneRect.width - pad);
      slot.style.left = `${paneRect.left - barRect.left - bleed}px`;
      slot.style.width = `${visible ? visible + bleed * 2 : 0}px`;
      slot.style.right = "auto";
      // The tabs keep the card's full width and ride with it through the
      // open and close slide, so their labels never squeeze mid-transition.
      if (slide) {
        const slideRect = slide.getBoundingClientRect();
        slot.style.setProperty(
          "--sidebar-chrome-width",
          `${Math.max(0, slideRect.width - pad - edge)}px`,
        );
        slot.style.setProperty(
          "--sidebar-chrome-offset",
          `${slideRect.left + edge - paneRect.left + bleed}px`,
        );
      }
      shell.style.setProperty("--review-column-width", `${paneRect.width}px`);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(pane);
    if (pane.parentElement) observer.observe(pane.parentElement);
    window.addEventListener("resize", sync);
    pane.addEventListener("transitionend", sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sync);
      pane.removeEventListener("transitionend", sync);
      slot.style.left = "";
      slot.style.width = "";
      slot.style.right = "";
      slot.style.removeProperty("--sidebar-chrome-width");
      slot.style.removeProperty("--sidebar-chrome-offset");
      shell.style.removeProperty("--review-column-width");
    };
  }, [sidebarTabsTarget, review, reviewWidth, terminals.active, detachedActive]);

  useLayoutEffect(() => {
    const list = sectionList.current;
    if (!list) return;
    const updateFade = () => {
      const leading = Math.max(0, list.scrollLeft);
      const remaining = Math.max(0, list.scrollWidth - list.clientWidth - list.scrollLeft);
      list.style.setProperty("--task-tabs-overflow-start", `${leading}px`);
      list.style.setProperty("--task-tabs-overflow", `${remaining}px`);
      list.dataset.overflowStart = String(leading > 0.5);
      list.dataset.overflowEnd = String(remaining > 0.5);
    };
    const revealSelected = () => {
      if (review) {
        list.querySelector<HTMLElement>('[aria-selected="true"]')
          ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      }
      updateFade();
    };
    revealSelected();
    list.addEventListener("scroll", updateFade, { passive: true });
    const observer = new ResizeObserver(revealSelected);
    observer.observe(list);
    return () => {
      list.removeEventListener("scroll", updateFade);
      observer.disconnect();
    };
  }, [section, review, sidebarHeld, sidebarTabsTarget, terminals.active, detachedActive]);

  useEffect(() => {
    const list = tabList.current;
    if (!list) return;
    const reveal = () =>
      list
        .querySelector<HTMLElement>('[data-state="active"]')
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeTab, tabsTarget]);
  // Draft edits do not change conversation content. Reuse the history tree
  // so typing never reconciles every saved message and tool disclosure.
  const renderedTranscript = useMemo(
    () => (
      <ChatTranscript
        entries={shownEntries}
        providerId={session.providerId}
        renderPlan={(interaction) =>
          interaction.status === "pending" &&
          connected &&
          visibleRequests.some(
            (request) => request.id === interaction.id,
          ) ? (
            <RequestCard
              request={interaction}
              sessionId={session.id}
              childName={
                transcript.children[str(interaction.params.sessionId)]?.title
              }
            />
          ) : (
            <div className="request-card request-card-plan">
              <PlanReview
                review={planReview(interaction)!}
                busy={false}
                status={planReviewStatus(interaction)}
              />
            </div>
          )
        }
        renderTool={(tool) => (
          <ToolCard
            tool={tool}
            providerId={session.providerId}
            terminals={transcript.terminals}
            detailsOnly
          />
        )}
        renderSubagent={(worker) => (
          <SubagentCard
            worker={worker}
            onOpen={(id) => openWorkerTabRef.current(id)}
          />
        )}
        working={
          (child ? workerWorking : session.status === "working") &&
          !visibleRequests.length
        }
      >
        {!child && transcript.plan.length > 0 && (
          <TranscriptRow id="plan">
            <PlanTrace entries={transcript.plan} />
          </TranscriptRow>
        )}
        {connected &&
          visibleRequests
            .filter(
              (r) =>
                !entries.some(
                  (entry) =>
                    entry.type === "message" &&
                    entry.message.planReview?.status === "pending" &&
                    entry.message.planReview.id === r.id,
                ),
            )
            .map((r) => (
              <TranscriptRow key={String(r.id)} id={`request:${r.id}`}>
                <RequestCard
                  request={r}
                  sessionId={session.id}
                  childName={
                    transcript.children[str(r.params.sessionId)]?.title
                  }
                />
              </TranscriptRow>
            ))}
        {startingLabel && (
          <TranscriptRow id="starting-task">
            <Marker>
              <MarkerContent>
                <ThinkingIndicator label={startingLabel} />
              </MarkerContent>
            </Marker>
          </TranscriptRow>
        )}
        {session.status === "needs_input" && !transcript.requests.length && (
          <TranscriptRow id="waiting-for-response">
            <Marker>
              <MarkerContent>
                <ThinkingIndicator label="Waiting for your response" />
              </MarkerContent>
            </Marker>
          </TranscriptRow>
        )}
      </ChatTranscript>
    ),
    [
      shownEntries,
      startingLabel,
      visibleRequests,
      transcript,
      child,
      workerWorking,
      session.status,
      session.id,
      session.providerId,
      connected,
    ],
  );
  const imageContext = useMemo(() => ({ sessionId: session.id, childId: child }), [session.id, child]);
  const closeWorkerTab = (id: string) => {
    setWorkerTabs((tabs) => tabs.filter((tab) => tab !== id));
    if (child !== id) return;
    const showingWorker = !activeProcess && !terminals.active && !nativeTerminal;
    setChild(null);
    if (showingWorker && selectedWorker) onConversationChange?.(null);
  };
  const closeTab = (id: string) => {
    if (standaloneTab || taskTabs.detached.includes(id)) return;
    if (id.startsWith("process:")) closeProcessTab(id.slice("process:".length));
    else if (id.startsWith("shell:")) void terminals.close(id.slice("shell:".length));
    else if (id === "terminal") void closeNativeTerminal();
    else if (id.startsWith("worker:")) closeWorkerTab(id.slice("worker:".length));
    else if (id.startsWith("project:")) onCloseProjectAgent?.(id.slice("project:".length));
    else if (id === "parent" && session.parentSessionId) onCloseProjectAgent?.(session.id);
    else if (id === "parent") onCloseConversation?.();
  };
  const closeActiveTab = useEffectEvent(() => closeTab(activeTab));
  useEffect(() => {
    if (!desktop || standaloneTab) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen("close-active-tab", () => {
      if (!disposed) closeActiveTab();
    }, { target: "main" }).then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    }).catch((error) => {
      if (!disposed) setError(String(error));
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [standaloneTab]);
  const selectTab = (value: string) => {
    if (value.startsWith("project:")) {
      const tasks = review && section === "agents"
        ? initialTasks ?? { root: projectRoot, query: "", filter: "all" as const, expanded: {} }
        : undefined;
      onOpenProjectAgent?.(value.slice(8), tasks);
      return;
    }
    if (taskTabs.detached.includes(value)) {
      taskTabs.focus(value);
      return;
    }
    if (value.startsWith("process:")) {
      terminals.setActive(null);
      setActiveProcess(value.slice(8));
      return;
    }
    setActiveProcess(null);
    if (value.startsWith("shell:")) {
      terminals.setActive(value.slice("shell:".length));
      return;
    }
    if (value === "terminal") {
      void enterNativeTerminal();
    } else {
      terminals.setActive(null);
      setNativeTerminal(false);
      const nextChild = value === "parent" ? null : value.slice("worker:".length);
      setChild(nextChild);
      if (nextChild !== child) onConversationChange?.(nextChild);
      if (session.mode === "terminal" || nativeTerminal) void reconnect();
    }
  };
  openWorkerTabRef.current = (id: string) => {
    if (onOpenProjectAgent && projectSessions.some((item) => item.id === id)) {
      onOpenProjectAgent(id);
      return;
    }
    setWorkerTabs((tabs) => (tabs.includes(id) ? tabs : [...tabs, id]));
    const leavingTerminal = nativeTerminal || session.mode === "terminal";
    terminals.setActive(null);
    setActiveProcess(null);
    setNativeTerminal(false);
    setChild(id);
    if (child !== id) onConversationChange?.(id);
    if (leavingTerminal) void reconnect();
  };
  const agents = Object.values(transcript.children).filter(
    worker => !projectSessions.some(s => s.id === worker.sessionId),
  );
  const localWorkerSubagents: RunningWorker[] =
    project && !session.isOrchestrator
      ? agents.map((worker) => {
          const state = record(worker.state);
          return {
            sessionId: worker.sessionId,
            parentId: worker.parentId,
            ownerId: session.id,
            title: worker.title,
            description: worker.description,
            status: str(state.type, str(state.state, "working")),
          };
        })
      : [];
  // The live roster includes workers in project chats whose transcripts aren't loaded.
  const projectWorkers = [
    ...localWorkerSubagents,
    ...projectSessions.flatMap(owner => {
      const genericTitle = findAdapter(owner.providerId)?.behavior.workers.titleFromDescription;
      return (activeSubagents[owner.id] ?? [])
        .filter(worker => owner.id !== session.id || !agents.some(agent => sameWorker(worker.sessionId, agent.sessionId)))
        .map(worker => ({
          ...worker,
          ownerId: owner.id,
          title: (worker.title === genericTitle && worker.description?.trim()) || worker.title || "Subagent",
        }));
    }),
  ];
  const sidebarToggle = (
    <Button
      ref={sidebarToggleButton}
      variant={review ? "secondary" : "ghost"}
      size="icon-compact"
      className="icon-button"
      aria-label="Toggle sidebar"
      aria-pressed={review}
      tabIndex={sidebarStripped && review ? -1 : undefined}
      onKeyDown={
        sidebarStripped && review
          ? (event) => {
              if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
              event.preventDefault();
              if (event.shiftKey) focusSidebarStripEnd();
              else focusSidebarContent();
            }
          : undefined
      }
      onClick={() => setReview((open) => !open)}
    >
      <PanelRight size={rem(15)} />
    </Button>
  );
  const agentStatuses = agents.map((worker) => {
    const state = record(worker.state);
    return traceStatus(str(state.type, str(state.state, "unknown")));
  });
  for (const item of projectSessions) if (item.parentSessionId) agentStatuses.push(traceStatus(item.status));
  for (const worker of projectWorkers) agentStatuses.push(traceStatus(worker.status));
  const activeAgentCount = agentStatuses.filter((status) => status === "running").length;
  const failedAgentCount = agentStatuses.filter((status) => status === "error").length;
  const sectionStatus = (id: SidebarSection): string | undefined => {
    if (id === "pull_request") {
      const mark = pullSnapshot?.pullRequest?.mark;
      if (mark === "failing") return "error";
      if (mark === "checks_running") return "working";
    }
    if (id === "agents") {
      if (failedAgentCount > 0) return "error";
      if (activeAgentCount > 0) return "working";
    }
    return undefined;
  };
  const contextProject = project
    ? data.projects.find((project) => project.id === session.projectId)
    : undefined;
  const availableSections = sidebarSectionsFor(session);
  const visibleSections = openSections.filter((id) =>
    availableSections.some((entry) => entry.id === id),
  );
  const activeSection =
    section && availableSections.some((entry) => entry.id === section)
      ? section
      : (visibleSections[0] ?? null);
  const sidebarAddMenu = (
    <DropdownMenu size="compact">
      <DropdownTrigger
        render={
          <Button
            variant="ghost"
            size="icon-compact"
            className="icon-button sidebar-add-button"
            aria-label="Open sidebar tab"
            data-sidebar-add
            tabIndex={sidebarStripped ? -1 : undefined}
          >
            <Plus size={rem(15)} />
          </Button>
        }
      />
      <DropdownContent align="start" className="w-44">
        {availableSections.map((item, index) => (
          <MenuItem
            key={item.id}
            index={index}
            icon={item.icon}
            label={item.label}
            onSelect={() => openSectionTab(item.id)}
          />
        ))}
      </DropdownContent>
    </DropdownMenu>
  );
  const sectionTabs = (
    <div
      ref={sidebarChrome}
      className="sidebar-chrome"
      inert={review ? undefined : true}
      aria-hidden={review ? undefined : true}
      onKeyDown={
        sidebarStripped
          ? (event) => {
              if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
              const active = document.activeElement as HTMLElement | null;
              const stops = sidebarStripStops(active);
              const index = active ? stops.indexOf(active) : -1;
              if (!event.shiftKey) {
                event.preventDefault();
                if (index >= 0 && index + 1 < stops.length) {
                  stops[index + 1].focus();
                } else {
                  focusSidebarClose();
                }
              } else if (index > 0) {
                event.preventDefault();
                stops[index - 1].focus();
              } else if (sidebarGuard.current) {
                // Step out backwards from the column's place in the page, not
                // the strip's: move to the guard and let the key carry on.
                leavingSidebar.current = true;
                sidebarGuard.current.focus();
              }
            }
          : undefined
      }
    >
      <div className="sidebar-section-switcher">
        {visibleSections.length > 0 && (
          <Tabs.Root
            className="sidebar-section-tabs"
            value={activeSection ?? undefined}
            activationMode="manual"
            onValueChange={(value) => setSection(value as SidebarSection)}
          >
            <Tabs.List
              ref={sectionList}
              className="task-tab-list sidebar-sections"
              aria-label="Sidebar sections"
              tabIndex={sidebarStripped ? -1 : undefined}
            >
              {visibleSections.map((id) => {
                const item = availableSections.find((entry) => entry.id === id);
                if (!item) return null;
                const Icon = item.icon;
                return (
                  <div className="task-tab-item" key={item.id}>
                    <div className="task-tab-surface">
                      <TaskTab
                        value={item.id}
                        title={item.label}
                        active={activeSection === item.id}
                        icon={<Icon size={rem(14)} aria-hidden="true" />}
                        status={sectionStatus(item.id)}
                        id={sidebarTabId(item.id)}
                        controls={activeSection === item.id ? sidebarPanelId : undefined}
                        tabIndex={sidebarStripped ? -1 : undefined}
                      />
                      <Button
                        variant="ghost"
                        size="icon-compact"
                        className="icon-button terminal-tab-close"
                        aria-label={`Close ${item.label}`}
                        tabIndex={sidebarStripped ? -1 : undefined}
                        onClick={() => closeSectionTab(item.id)}
                      >
                        <X size={rem(12)} />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </Tabs.List>
          </Tabs.Root>
        )}
        {sidebarAddMenu}
      </div>
      {/* In the card (no top-bar strip) this is the only close control. In the
          strip the sidebar button takes its place and stays on screen. */}
      {!sidebarStripped && (
        <Button
          variant="ghost"
          size="icon-compact"
          className="icon-button"
          aria-label="Close sidebar"
          data-sidebar-close
          onClick={() => {
            flushSync(() => setReview(false));
            sidebarToggleButton.current?.focus();
          }}
        >
          <X size={rem(14)} />
        </Button>
      )}
    </div>
  );
  return (
    <Tabs.Root
      asChild
      activationMode="manual"
      value={activeTab}
      onValueChange={selectTab}
    >
      <div
        className="chat-layout"
        data-resizing={reviewResizing || undefined}
        style={{ "--review-open-width": pixelsToRem(reviewWidth) } as CSSProperties}
      >
        {chatSidebarEnabled && !tabsTarget && !sidebarTabsTarget && (
          <div className="chat-sidebar-toggle">{sidebarToggle}</div>
        )}
        {tabsTarget &&
          createPortal(
            <div className="task-tabs-toolbar">
              <Tabs.List
                ref={tabList}
                className="task-tab-list"
                aria-label="Task conversations"
              >
                {tabItems.map((tab) => {
                  const otherSessionId = tab.id.startsWith("project:") ? tab.id.slice(8) : undefined;
                  const agentId = otherSessionId ?? (tab.id === "parent" ? session.id : undefined);
                  const canCloseAgent = onCloseProjectAgent && agentId && family.some(s => s.id === agentId && s.parentSessionId);
                  const detached = taskTabs.detached.includes(tab.id);
                  const floating = taskTabs.dragging === tab.id;
                  const surface = (
                    <div
                      className={`task-tab-surface${floating ? " topbar task-tab-floating" : ""}`}
                      {...taskTabs.surfaceProps(tab.id)}
                    >
                      <TaskTab
                        value={tab.id}
                        title={
                          detached
                            ? `${tab.title} · Open in standalone window`
                            : tab.id === "parent" && !project
                              ? session.isOrchestrator && child
                                ? worker?.title ?? tab.title
                                : parentWorking
                                  ? "Parent conversation · Working"
                                  : "Parent conversation"
                              : tab.title
                        }
                        label={detached ? "Open in standalone window" : tab.title}
                        active={activeTab === tab.id}
                        icon={
                          detached ? (
                            <ExternalLink size={rem(14)} aria-hidden="true" />
                          ) : tab.shellId ? (
                            <TerminalSquare size={rem(14)} aria-hidden="true" />
                          ) : null
                        }
                        status={!detached && tab.status ? tab.status : undefined}
                        onClick={() => {
                          if (detached) taskTabs.focus(tab.id);
                        }}
                      />
                      {(canCloseAgent || tab.id.startsWith("worker:") || !!tab.shellId || tab.id === "terminal") && !detached && (
                        <IconButton
                          label={`Close ${tab.title}`}
                          size="icon-compact"
                          className="terminal-tab-close"
                          disabled={tab.id === "terminal" && busy}
                          onClick={() => closeTab(tab.id)}
                        >
                          <X size={rem(12)} />
                        </IconButton>
                      )}
                    </div>
                  );
                  return (
                    <div
                      className={`task-tab-item${tab.shellId ? " terminal-tab" : ""}`}
                      key={tab.id}
                      {...(otherSessionId ? {} : taskTabs.props(tab.id, tab.title, tabIds))}
                    >
                      {floating
                        ? createPortal(surface, document.body)
                        : surface}
                    </div>
                  );
                })}
              </Tabs.List>
              <IconButton
                label="New terminal tab"
                size="icon-compact"
                disabled={terminals.creating}
                onClick={() => { setActiveProcess(null); void terminals.create(); }}
              >
                <Plus size={rem(15)} />
              </IconButton>
              {chatSidebarEnabled && !sidebarTabsTarget && sidebarToggle}
            </div>,
            tabsTarget,
          )}
        <Tabs.Content
          value={terminals.active || activeProcess ? "conversation" : activeTab}
          forceMount
          asChild
        >
          <SkylineScene
            variant="chat"
            city={skylineCity(record(data.settings).skylineCity)}
            style={
              terminals.active || activeProcess || detachedActive
                ? { display: "none" }
                : undefined
            }
          >
            {nativeTerminal &&
              session.mode === "terminal" &&
              (!taskTabs.detached.includes("terminal") || !!standaloneTab) && (
                <NativeTerminal
                  sessionId={session.id}
                  visible={!terminals.active}
                />
              )}
            {nativeTerminal && session.mode === "terminal" && (
              <div className="terminal-caption">
                Native CLI · Exit with <code>/exit</code>, then select a
                conversation to restore the conversation.
              </div>
            )}
            {!conversationReady && !nativeTerminal && !terminals.active &&
              !detachedActive && session.mode === "gui" && <ChatLoadingSkeleton />}
            {conversationReady && (
              <>
                <ChatScroller
                  key={`${session.id}:${activeTab}`}
                  ready
                  readOutput={readChatOutput}
                  heightCache={
                    (conversationHeights.current[
                      `${session.id}:${child ?? "root"}`
                    ] ??= new Map<string, number>())
                  }
                  minimapItems={minimapItems}
                  onScrollPosition={(top) => {
                    if (!child) scrollRef.current = top;
                  }}
                  requestId={
                    connected && visibleRequests.length
                      ? `request:${visibleRequests.at(-1)!.id}`
                      : undefined
                  }
                >
                  {!messages.length && child && (
                    <TranscriptRow id="worker-waiting">
                      <Marker className="conversation-waiting">
                        <MarkerContent>
                          Waiting for this worker’s transcript…
                        </MarkerContent>
                      </Marker>
                    </TranscriptRow>
                  )}
                  <MessageImageContext.Provider value={imageContext}>
                    {renderedTranscript}
                  </MessageImageContext.Provider>
                </ChatScroller>
                <div className="chat-composer-wrap" ref={composer}>
                  {session.error && (
                    <div className="chat-notice" role="alert">
                      <CircleAlert size={rem(15)} aria-hidden="true" />
                      <div className="chat-notice-content">
                        <p>{session.error}</p>
                        {configurationError && (
                          <span>
                            Your message is saved. Review the model settings,
                            then send again.
                          </span>
                        )}
                        <div className="chat-notice-actions">
                          {configurationError ? (
                            <Button
                              variant="ghost"
                              size="compact"
                              onClick={() =>
                                composer.current
                                  ?.querySelector<HTMLButtonElement>(
                                    ".model-menu-trigger",
                                  )
                                  ?.click()
                              }
                            >
                              Model settings
                            </Button>
                          ) : (
                            !connected && (
                              <Button
                                variant="ghost"
                                size="compact"
                                leadingIcon={RefreshCw}
                                disabled={busy}
                                onClick={() => void reconnect()}
                              >
                                Retry connection
                              </Button>
                            )
                          )}
                          {needsAuthentication &&
                            transcript.authMethods.map((method) => (
                              <Button
                                key={method.id}
                                variant="ghost"
                                size="compact"
                                disabled={busy}
                                onClick={() => {
                                  setBusy(true);
                                  void call<SessionRecord>("authenticate", {
                                    sessionId: session.id,
                                    methodId: method.id,
                                  })
                                    .then((s) => {
                                      updateSession(s);
                                      void loadTranscript(s.id);
                                    })
                                    .catch((e) => setError(String(e)))
                                    .finally(() => setBusy(false));
                                }}
                              >
                                {method.name}
                              </Button>
                            ))}
                        </div>
                      </div>
                    </div>
                  )}
                  {child && childError && (
                    <div className="chat-notice" role="alert">
                      <p>{childError}</p>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={childOpening || !connected}
                        onClick={() => void openWorker(child)}
                      >
                        Retry worker connection
                      </Button>
                    </div>
                  )}
                  {edit && <div className="prompt-queue-status"><span>Editing queued message</span><Button variant="ghost" size="compact" disabled={preparing} onClick={() => void cancelQueuedEdit()}>Cancel</Button></div>}
                  <div className="prompt-composer-stack">
                  <PromptQueue
                    key={`${session.id}:${child ?? "root"}`}
                    queue={promptQueue.snapshot}
                    onMove={promptQueue.move}
                    onRemove={promptQueue.remove}
                    editing={!!edit || preparing}
                    onEdit={(id) => void beginQueuedEdit(id)}
                    onSteer={(id) => void call<QueueSnapshot>("steer_queued_prompt", { sessionId: session.id, childId: child, id }).then(promptQueue.accept).catch((error) => setError(String(error)))}
                  />
                  <TaskComposer
                    key={`${session.id}:${child ?? "root"}`}
                    catalog={{
                      commands: child
                        ? workerViaParent
                          ? []
                          : (transcript.childCommands[child] ?? [])
                        : transcript.commands,
                      status: "ready",
                    }}
                    files={composerFiles}
                    onFilesChange={(value) => edit ? setQueuedEdit(previous => previous ? { ...previous, files: value } : previous) : setFiles(value)}
                    busy={preparing}
                    value={composerText}
                    followup={composerFiles.length ? undefined : followup}
                    onValueChange={(value) =>
                      edit ? setQueuedEdit(previous => previous ? { ...previous, text: value } : previous) : child ? setChildDraft(child, value) : setDraft(value)
                    }
                    onSubmit={(intent) => void send(intent)}
                    actionLabel={edit ? "Save changes" : (child ? workerWorking || (workerViaParent && working) : working) ? "Queue message" : "Send message"}
                    actionDisabled={
                      (!composerText.trim() && !composerFiles.length) ||
                      preparing ||
                      !connected ||
                      (child
                        ? !workerConnected ||
                          childOpening
                        : false)
                    }
                    modePicker={session.isOrchestrator || session.parentSessionId ? undefined : modePicker}
                    placeholder={
                      child
                        ? childOpening
                          ? "Connecting to worker…"
                          : workerWorking
                            ? "Queue a message, or ⌘Enter to steer…"
                            : `Message ${worker?.title ?? "this worker"}…`
                        : session.status === "connecting"
                          ? "Reconnecting to your agent…"
                          : session.status === "needs_input"
                            ? visibleRequests.length ? "Answer the question above to continue" : "Open the worker awaiting your answer"
                            : working
                              ? "Queue a message, or ⌘Enter to steer…"
                              : "Ask a follow-up or describe the next step…"
                    }
                    textareaProps={{
                      "aria-label": child
                        ? `Message ${worker?.title ?? "worker"}`
                        : "Message your agent",
                      readOnly: preparing,
                    }}
                    modelMenu={
                      child ? (
                        <WorkerModelMenu provider={session.providerId} capabilities={worker?.capabilities} />
                      ) : (
                        <SessionModelMenu
                          session={session}
                          disabled={!connected}
                        />
                      )
                    }
                    onStop={
                      (
                        child
                          ? workerWorking &&
                            workerConnected &&
                            !workerViaParent &&
                            !["needs_input", "requires_action"].includes(workerState)
                          : session.status === "working"
                      )
                        ? () =>
                            void call("cancel_turn", {
                              sessionId: session.id,
                              childId: child,
                            }).catch((e) => setError(String(e)))
                        : undefined
                    }
                  />
                  </div>
                </div>
              </>
            )}
          </SkylineScene>
        </Tabs.Content>
        {detachedActive && (
          <section className="chat-main detached-tab-placeholder">
            <Button
              variant="secondary"
              onClick={() => taskTabs.focus(activeTab)}
            >
              <ExternalLink size={rem(15)} />
              Open in standalone window
            </Button>
          </section>
        )}
        {processTabs.map((process) => (
          <Tabs.Content key={process.id} value={`process:${process.id}`} forceMount asChild>
            <section className="chat-main shell-terminal-pane" style={{display: activeProcess === process.id ? "flex" : "none"}}>
              <ProcessTerminal sessionId={session.id} initial={process} visible={activeProcess === process.id} />
            </section>
          </Tabs.Content>
        ))}
        {terminals.tabs
          .filter(
            (tab) =>
              !standaloneTab && !taskTabs.detached.includes(`shell:${tab.id}`),
          )
          .map((tab) => (
            <Tabs.Content
              key={tab.id}
              value={`shell:${tab.id}`}
              forceMount
              asChild
            >
              <section
                className="chat-main shell-terminal-pane"
                style={{
                  display: !activeProcess && terminals.active === tab.id ? "flex" : "none",
                }}
              >
                <NativeTerminal
                  sessionId={tab.id}
                  visible={terminals.active === tab.id}
                  onStatus={(status) => terminals.update(tab.id, status)}
                />
                {!tab.alive && (
                  <div className="terminal-caption">
                    Shell exited. Open a new terminal tab to start another
                    shell.
                  </div>
                )}
              </section>
            </Tabs.Content>
          ))}
        {chatSidebarEnabled && !terminals.active && !detachedActive && (
            <>
            {sidebarTabsTarget &&
              createPortal(
                (review || sidebarHeld) && sectionTabs,
                sidebarTabsTarget,
              )}
            {sidebarTabsTarget?.parentElement &&
              createPortal(
                <div className="sidebar-toggle-anchor">{sidebarToggle}</div>,
                sidebarTabsTarget.parentElement,
              )}
            <ColumnResizeHandle
              className="review-pane-handle"
              label="Resize chat sidebar"
              width={reviewWidth}
              setWidth={setReviewWidth}
              active={reviewResizing}
              setActive={setReviewResizing}
              edge="end"
              min={MIN_CHAT_SIDEBAR_WIDTH}
              max={() => chatSidebarWidthLimit(sidebarPane.current?.parentElement?.clientWidth || window.innerWidth)}
            />
            <aside
              ref={sidebarPane}
              className="review-pane"
              data-state={review ? "open" : "closed"}
              aria-label="Chat sidebar"
              aria-hidden={review ? undefined : true}
              inert={review ? undefined : true}
            >
              <div className="review-pane-slide">
              {(review || sidebarHeld) && <>
              {!sidebarTabsTarget && sectionTabs}
              {sidebarStripped && (
                <span
                  ref={sidebarGuard}
                  className="sr-only"
                  tabIndex={0}
                  aria-hidden="true"
                  data-focus-guard
                  onFocus={(event) => {
                    if (leavingSidebar.current) {
                      leavingSidebar.current = false;
                      return;
                    }
                    const from = event.relatedTarget as Node | null;
                    if (from && sidebarPanel.current?.contains(from)) focusSidebarClose();
                    else focusSidebarTab();
                  }}
                />
              )}
              <div
                ref={sidebarPanel}
                className="review-card"
                role={activeSection ? "tabpanel" : undefined}
                id={activeSection ? sidebarPanelId : undefined}
                aria-labelledby={activeSection ? sidebarTabId(activeSection) : undefined}
                tabIndex={-1}
              >
              {activeSection === null && (
                <div className="sidebar-launcher" role="group" aria-label="Open a sidebar view">
                  <div className="sidebar-launcher-list">
                    {availableSections.map((item) => {
                      const status = sectionStatus(item.id);
                      return (
                        <Button
                          key={item.id}
                          variant="secondary"
                          size="default"
                          leadingIcon={item.icon}
                          className="sidebar-launcher-button"
                          onClick={() => openSectionTab(item.id)}
                        >
                          <span>{item.label}</span>
                          {status && (
                            <span
                              className="task-tab-status"
                              data-status={status}
                              aria-hidden="true"
                            />
                          )}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}
              {activeSection === "context" &&
                project &&
                session.projectId && (
                  <ProjectContext
                    key={session.projectId}
                    projectId={session.projectId}
                    projectName={contextProject?.name}
                    sessionId={session.id}
                  />
                )}
              {activeSection === "changes" && <Review sessionId={session.id} />}
              {activeSection === "pull_request" && (
                <PullRequestPanel
                  sessionId={session.id}
                  snapshot={pullRequests[session.id]}
                  onRefresh={desktop ? loadPullRequest : undefined}
                />
              )}
              {activeSection === "processes" && (
                <BackgroundProcesses
                  sessionId={session.id}
                  sessionCwd={session.cwd}
                  activeId={activeProcess}
                  onOpen={openProcess}
                />
              )}
              {activeSection === "agents" && project && (
                <ProjectTasks
                  projectName={contextProject?.name}
                  rootId={projectRoot}
                  sessions={projectSessions}
                  workers={session.isOrchestrator ? agents : []}
                  running={projectWorkers}
                  currentId={child ?? session.id}
                  initialView={initialTasks}
                  onOpen={onOpenProjectAgent}
                  onWorkerOpen={(id) => openWorkerTabRef.current(id)}
                />
              )}
              {activeSection === "agents" && !project && (
                <div className="sidebar-section sidebar-agents">
                  {agents.length ? (
                    <>
                      <div className="sidebar-panel-header">
                        <div className="sidebar-panel-title">
                          <span>
                            {agents.length}{" "}
                            {agents.length === 1 ? "agent" : "agents"}
                          </span>
                        </div>
                        <div className="sidebar-panel-badges" aria-hidden="true">
                          {activeAgentCount > 0 && (
                            <span className="sidebar-pill" data-tone="working">
                              {activeAgentCount} running
                            </span>
                          )}
                          {failedAgentCount > 0 && (
                            <span className="sidebar-pill" data-tone="error">
                              {failedAgentCount} failed
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="sidebar-scroll sidebar-agents-list">
                        {agents.map((worker) => (
                          <SubagentCard
                            key={worker.sessionId}
                            worker={worker}
                            onOpen={(id) => openWorkerTabRef.current(id)}
                          />
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="empty-panel">
                      <span className="empty-panel-icon" aria-hidden="true">
                        <Network size={rem(16)} />
                      </span>
                      <h3>No agents yet</h3>
                      <p>Workers started from this chat show up here.</p>
                    </div>
                  )}
                </div>
              )}
              </div>
              </>}
              </div>
            </aside>
            </>
        )}
      </div>
    </Tabs.Root>
  );
}
export function ToolCard({
  tool,
  providerId,
  detailsOnly = false,
  terminals = {},
}: {
  tool: Tool;
  providerId?: string;
  detailsOnly?: boolean;
  terminals?: Record<string, ToolTerminalOutput>;
}) {
  const scheduledWait = providerId
    ? findAdapter(providerId)?.descriptor.scheduledWait
    : undefined;
  const wakeup = wakeupPresentation(tool, scheduledWait);
  if (wakeup) return <WakeupTool tool={tool} wakeup={wakeup} />;
  const presentation = toolPresentation(tool);
  const hasTerminal = tool.content.some(
    (block) => record(block).type === "terminal",
  );
  const files = toolFileChanges(tool);
  const hasContentImage = tool.content.some(toolImageSource);
  const fallbackImage = !hasContentImage ? presentation.imageSource : undefined;
  const readSnapshot =
    tool.kind === "read" &&
    tool.status === "completed" &&
    presentation.path &&
    presentation.output.length > 0 &&
    !hasContentImage &&
    !fallbackImage;
  const details = (
    <div className="tool-detail">
      {presentation.url && (
        <p>
          <ChatLink href={presentation.url}>{presentation.url}</ChatLink>
        </p>
      )}
      {presentation.command && !presentation.commandInTitle && (
        <ToolCode heading="Input" language="bash" text={presentation.command} />
      )}
      {presentation.task && <RichText text={presentation.task} />}
      {presentation.context && (
        <p className="tool-context">{presentation.context}</p>
      )}
      {/* A diff already shows the old and new text the input carries. */}
      {!files.length && !!Object.keys(presentation.parameters).length && (
        <ToolJson heading="Input" value={presentation.parameters} />
      )}

      {files.length ? (
        files.map((file, i) => (
          <FileChange
            key={i}
            filename={str(file.path)}
            before={
              typeof file.oldText === "string" || file.oldText === null
                ? file.oldText
                : undefined
            }
            after={
              typeof file.newText === "string" || file.newText === null
                ? file.newText
                : undefined
            }
          />
        ))
      ) : (
        <>
          {tool.content.map((c, i) => {
            const v = record(c);
            const imageSource = toolImageSource(c);
            if (imageSource) {
              return (
                <MessageImage
                  key={i}
                  src={imageSource}
                  alt={tool.title}
                />
              );
            }
            if (v.type === "terminal") {
              const terminal = terminals[str(v.terminalId)];
              return (
                <ToolResult
                  key={i}
                  code
                  text={
                    terminal?.output ||
                    presentation.output.join("\n\n") ||
                    (["pending", "in_progress"].includes(tool.status) &&
                    terminal?.exitCode === undefined
                      ? "Waiting for terminal output…"
                      : terminal
                        ? "No terminal output was recorded."
                        : "Terminal output was not captured for this call.")
                  }
                />
              );
            }
            if (v.type === "diff")
              return (
                <FileChange
                  key={i}
                  filename={str(v.path)}
                  before={
                    typeof v.oldText === "string" || v.oldText === null
                      ? v.oldText
                      : undefined
                  }
                  after={
                    typeof v.newText === "string" || v.newText === null
                      ? v.newText
                      : undefined
                  }
                />
              );
            return null;
          })}
          {fallbackImage && (
            <MessageImage src={fallbackImage} alt={presentation.title} />
          )}
          {!!presentation.references.length && (
            <div className="tool-references">
              {presentation.references.map((reference) => (
                <code key={reference}>{reference}</code>
              ))}
            </div>
          )}
          {!hasTerminal &&
            presentation.output.map((text, index) =>
              readSnapshot ? (
                <FileRead
                  key={index}
                  filename={presentation.path!}
                  start={presentation.start}
                  text={text}
                />
              ) : tool.kind === "execute" ? (
                <ToolResult key={index} code text={text} />
              ) : (
                <ToolResult key={index} text={text} />
              ),
            )}
        </>
      )}
    </div>
  );
  if (detailsOnly) return details;
  return (
    <Disclosure
      className="agent-tool"
      title={
        <span className="tool-summary" data-status={tool.status}>
          {tool.status === "in_progress" ? (
            <ThinkingIndicatorGlyph size={rem(14)} />
          ) : (
            <ToolGlyph
              kind={toolActivityKind(tool)}
              name={tool.name || tool.title}
            />
          )}
          <span className="tool-summary-title">{presentation.title}</span>
          <span className="tool-summary-status">
            {tool.status.replaceAll("_", " ")}
          </span>
        </span>
      }
    >
      {details}
    </Disclosure>
  );
}
export function RequestCard({
  request,
  sessionId,
  childName,
  providerId,
}: {
  providerId?: SupportedProviderId;
  request: Interaction;
  sessionId: string;
  childName?: string;
}) {
  const { setError } = useStore();
  const [busy, setBusy] = useState(false);
  const [answerError, setAnswerError] = useState<string>();
  const p = request.params;
  const answer = async (result: unknown) => {
    setBusy(true);
    setAnswerError(undefined);
    try {
      await call("answer_request", {
        sessionId,
        requestId: str(p._harborChildId)
          ? json({ childId: p._harborChildId, requestId: p._harborRequestId })
          : request.id,
        result: json(result),
      });
    } catch (e) {
      setError(String(e));
      setAnswerError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const review = planReview(request, providerId);
  return (
    <Card
      className={`request-card${review ? " request-card-plan" : request.method === "elicitation/create" ? " request-card-question" : ""}`}
    >
      {childName && <p className="request-child-label">{childName}</p>}
      {review ? (
        <PlanReview
          review={review}
          busy={busy}
          error={answerError}
          onSelect={(choice) =>
            void answer({
              outcome: { outcome: "selected", optionId: choice.id },
            })
          }
        />
      ) : (
        <>
          {request.method !== "elicitation/create" && (
            <div className="request-heading">
              <ShieldCheck size={rem(16)} />
              <strong>Your permission is needed</strong>
            </div>
          )}
          {request.method === "elicitation/create" ? (
            <ElicitationForm
              key={JSON.stringify([
                request.id,
                p.toolCallId,
                p.message,
                p.requestedSchema,
              ])}
              params={p}
              busy={busy}
              error={answerError}
              onAnswer={(result) => void answer(result)}
            />
          ) : request.method === "session/request_permission" ? (
            <>
              <p>
                {str(
                  record(p.toolCall).title,
                  "The agent would like to run a tool.",
                )}
              </p>
              {record(p.toolCall).kind === "switch_mode" &&
                array(record(p.toolCall).content).map((raw, index) => {
                  const content = record(record(raw).content);
                  return content.type === "text" ? (
                    <RichText key={index} text={str(content.text)} />
                  ) : null;
                })}
              <div className="request-buttons">
                {array(p.options).map((raw) => {
                  const o = record(raw);
                  return (
                    <Button
                      variant={
                        str(o.kind).startsWith("allow")
                          ? "primary"
                          : "secondary"
                      }
                      key={str(o.optionId)}
                      disabled={busy}
                      onClick={() =>
                        void answer({
                          outcome: {
                            outcome: "selected",
                            optionId: o.optionId,
                          },
                        })
                      }
                    >
                      {str(o.name)}
                    </Button>
                  );
                })}
              </div>
            </>
          ) : (
            <p>This interaction is not supported by the connected provider.</p>
          )}
        </>
      )}
    </Card>
  );
}
