import { useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Bolt,
  Check,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  GitPullRequest,
  Network,
  Search,
  Square,
  X,
} from "@/lib/icons";
import type { PullRequestDetails } from "../lib/bindings/PullRequestDetails";
import type { PullRequestMark as PullRequestMarkState } from "../lib/bindings/PullRequestMark";
import type { SubagentRecord } from "../lib/bindings/SubagentRecord";
import type { SessionRecord } from "../lib/bindings/SessionRecord";
import { rem } from "@/lib/units";
import {
  fallbackRootId,
  matchesPrQuery,
  projectTasks,
  statusDescriptionOf,
  subagentsSummary,
  subtreeHasCurrent,
  taskMatchesSearch,
  useProjectPullRequests,
  useTaskProgress,
  type ProjectTask,
  type RunningWorker,
  type TaskGroup,
} from "../lib/project-tasks";
import { pullRequestLabel } from "./PullRequestMark";
import { shortAgo } from "./HomeDashboard";
import {
  ThinkingIndicator,
  ThinkingIndicatorGlyph,
} from "./ui/thinking-indicator";
import { Button } from "./ui/button";
import {
  Banner,
  BannerAction,
  BannerActions,
  BannerTitle,
} from "./ui/banner";
import {
  FluidChevron,
  FluidCollapsible,
  FluidCollapsibleContent,
  FluidCollapsibleTrigger,
} from "./ui/fluid-collapsible";
import "./project-tasks.css";

export type TaskFilter = "all" | "active" | "pulls";

// Carry the list state through task navigation without persisting searches to disk.
export type TaskView = {
  root: string;
  query: string;
  filter: TaskFilter;
  expanded: Record<string, boolean>;
};

type SectionKey = TaskGroup | "pulls";

const SECTIONS: Record<
  SectionKey,
  { title: string; icon: ReactNode; tone: string }
> = {
  attention: {
    title: "Needs you",
    icon: <CircleAlert size={rem(13)} />,
    tone: "attention",
  },
  working: {
    title: "Working",
    icon: <Bolt size={rem(13)} />,
    tone: "working",
  },
  pulls: {
    title: "Open pull requests",
    icon: <GitPullRequest size={rem(13)} />,
    tone: "pulls",
  },
  success: {
    title: "Finished",
    icon: <CheckCheck size={rem(13)} />,
    tone: "success",
  },
  stopped: {
    title: "Stopped",
    icon: <Square size={rem(11)} />,
    tone: "muted",
  },
};

const SECTION_ORDER: SectionKey[] = [
  "attention",
  "working",
  "pulls",
  "success",
  "stopped",
];

const PR_STATUS_TEXT: Record<PullRequestMarkState, string> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  failing: "Checks failing",
  checks_running: "Checks running",
  closed: "Closed",
};

function attentionBadge(status: string): { label: string; tone: "danger" | "warning" } {
  if (status === "error") return { label: "Error", tone: "danger" };
  if (status === "cleanup_pending") return { label: "Cleanup", tone: "warning" };
  return { label: "Waiting", tone: "warning" };
}

function taskTimestamp(task: ProjectTask): string | null {
  const ts = task.session.lastActivityAt || task.session.updatedAt;
  if (!Number.isFinite(ts) || ts < 1_000_000_000) return null;
  return shortAgo(ts);
}

function TaskStatusGlyph({
  group,
  hasError,
  compact = false,
}: {
  group: TaskGroup;
  hasError: boolean;
  compact?: boolean;
}) {
  if (group === "working") {
    return (
      <span
        className="project-task-status"
        data-tone="working"
        data-compact={compact || undefined}
        aria-hidden="true"
      >
        <ThinkingIndicatorGlyph size={compact ? 12 : 14} state="background" />
      </span>
    );
  }
  if (group === "attention") {
    return (
      <span
        className="project-task-status"
        data-tone={hasError ? "error" : "attention"}
        data-compact={compact || undefined}
        aria-hidden="true"
      >
        <CircleAlert size={rem(compact ? 12 : 14)} />
      </span>
    );
  }
  if (group === "success") {
    return (
      <span
        className="project-task-status"
        data-tone="success"
        data-compact={compact || undefined}
        aria-hidden="true"
      >
        <Check size={rem(compact ? 12 : 14)} />
      </span>
    );
  }
  return (
    <span
      className="project-task-status"
      data-tone="muted"
      data-compact={compact || undefined}
      aria-hidden="true"
    >
      <Square size={rem(compact ? 8 : 10)} />
    </span>
  );
}

function PullChip({
  pr,
  onOpen,
}: {
  pr: PullRequestDetails;
  onOpen: (url: string) => void;
}) {
  const label = `${pullRequestLabel(pr)} · ${pr.title}`;
  return (
    <button
      type="button"
      className="project-task-pr-chip"
      data-mark={pr.mark}
      title={label}
      aria-label={label}
      onClick={() => onOpen(pr.url)}
    >
      <GitPullRequest
        size={rem(12)}
        className="project-task-pr-icon"
        aria-hidden="true"
      />
      <span className="project-task-pr-num">#{pr.number}</span>
      <span className="project-task-pr-title">{pr.title}</span>
      {pr.mark !== "open" && (
        <span className="project-task-pr-state" data-mark={pr.mark}>
          {PR_STATUS_TEXT[pr.mark]}
        </span>
      )}
      <ExternalLink
        size={rem(11)}
        className="project-task-pr-ext"
        aria-hidden="true"
      />
    </button>
  );
}

function SharedPullCard({
  pr,
  onOpen,
}: {
  pr: PullRequestDetails;
  onOpen: (url: string) => void;
}) {
  const label = `${pullRequestLabel(pr)} · ${pr.title}`;
  return (
    <li className="project-pr-card" data-mark={pr.mark}>
      <button
        type="button"
        className="project-pr-card-btn"
        title={label}
        aria-label={label}
        onClick={() => onOpen(pr.url)}
      >
        <span className="project-pr-card-icon" data-mark={pr.mark} aria-hidden="true">
          <GitPullRequest size={rem(14)} />
        </span>
        <span className="project-pr-card-body">
          <span className="project-pr-card-head">
            <span className="project-pr-card-title">{pr.title}</span>
            <ExternalLink
              size={rem(12)}
              className="project-pr-card-ext"
              aria-hidden="true"
            />
          </span>
          <span className="project-pr-card-meta">
            <span className="project-pr-card-num">#{pr.number}</span>
            <span className="project-pr-card-pill" data-mark={pr.mark}>
              {PR_STATUS_TEXT[pr.mark]}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

type TreeRenderContext = {
  currentId?: string;
  search: string;
  filter: TaskFilter;
  expanded: Record<string, boolean>;
  toggle: (key: string) => (open: boolean) => void;
  openFor: (task: ProjectTask) => ((id: string) => void) | undefined;
  onOpenPr: (url: string) => void;
};

function TaskSubagents({
  task,
  depth,
  ctx,
}: {
  task: ProjectTask;
  depth: number;
  ctx: TreeRenderContext;
}) {
  const { children } = task;
  const searchMatch =
    !!ctx.search &&
    children.some((child) => taskMatchesSearch(child, ctx.search));
  const prMatch =
    ctx.filter === "pulls" && children.some((child) => child.prCount > 0);
  const attentionMatch = children.some((child) => child.group === "attention");
  const currentMatch = children.some((child) =>
    subtreeHasCurrent(child, ctx.currentId),
  );
  const autoOpen = searchMatch || prMatch || attentionMatch || currentMatch;
  const mode = searchMatch
    ? "match"
    : prMatch
      ? "pulls"
      : attentionMatch
        ? "attention"
        : currentMatch
          ? "current"
          : "browse";
  const key = `subagents:${mode}:${task.session.id}`;
  const isOpen = ctx.expanded[key] ?? autoOpen;
  const summary = subagentsSummary(children);
  const tone = attentionMatch
    ? "attention"
    : children.some((c) => c.group === "working")
      ? "working"
      : undefined;

  return (
    <FluidCollapsible
      className="project-task-subagents"
      data-nested={depth > 0 ? "true" : undefined}
      open={isOpen}
      onOpenChange={ctx.toggle(key)}
    >
      <FluidCollapsibleTrigger
        className="project-task-subagents-trigger"
        data-tone={tone}
        aria-label={`Subagents for ${task.title}, ${summary}`}
      >
        <Network
          size={rem(11)}
          className="project-task-subagents-icon"
          aria-hidden="true"
        />
        <span className="project-task-subagents-summary">{summary}</span>
        <FluidChevron size={13} className="project-task-subagents-chevron" />
      </FluidCollapsibleTrigger>
      <FluidCollapsibleContent
        tier="fast"
        className="project-task-subagents-content"
      >
        <ul
          className="project-task-subagent-list"
          data-nested={depth > 0 ? "true" : undefined}
        >
          {children.map((child) => (
            <TaskNode
              key={child.session.id}
              task={child}
              depth={depth + 1}
              ctx={ctx}
            />
          ))}
        </ul>
      </FluidCollapsibleContent>
    </FluidCollapsible>
  );
}

function TaskNode({
  task,
  depth = 0,
  ctx,
}: {
  task: ProjectTask;
  depth?: number;
  ctx: TreeRenderContext;
}) {
  const {
    session,
    title,
    pr,
    group,
    ownGroup,
    hasError,
    native,
    ownerTitle,
    children,
  } = task;
  const compact = depth > 0;
  const current = ctx.currentId === session.id;
  const onOpen = ctx.openFor(task);
  const visibleDetail = task.detail && task.detail !== title ? task.detail : null;
  const ownAttention = ownGroup === "attention";
  const ownError = ownAttention && session.status === "error";
  const badge = ownAttention ? attentionBadge(session.status) : null;
  const ago = taskTimestamp(task);
  const statusDescription = statusDescriptionOf(task);
  const tooltipText = visibleDetail ? `${title}\n${visibleDetail}` : title;

  return (
    <li
      className={compact ? "project-task-subagent" : "project-task-card"}
      data-group={group}
      data-tone={hasError ? "error" : group}
      data-current={current || undefined}
    >
      <button
        type="button"
        className="project-task-main"
        data-compact={compact || undefined}
        title={tooltipText}
        disabled={!onOpen}
        aria-current={current ? "true" : undefined}
        aria-label={`Open ${title} conversation`}
        aria-description={statusDescription.replaceAll("_", " ")}
        onClick={() => onOpen?.(session.id)}
      >
        <TaskStatusGlyph group={group} hasError={hasError} compact={compact} />
        <span className="project-task-body">
          <span className="project-task-head">
            <span
              className="project-task-title"
              data-compact={compact || undefined}
            >
              {title}
            </span>
            <span className="project-task-trailing">
              {badge ? (
                <span
                  className="project-task-badge"
                  data-tone={badge.tone}
                  data-compact={compact || undefined}
                >
                  {badge.label}
                </span>
              ) : (
                ago && <span className="project-task-time">{ago}</span>
              )}
              {onOpen && (
                <ChevronRight
                  size={rem(compact ? 13 : 14)}
                  className="project-task-chevron"
                  aria-hidden="true"
                />
              )}
            </span>
          </span>
          {visibleDetail && (
            <span
              className="project-task-detail"
              data-error={ownError && !!session.error ? "true" : undefined}
            >
              {visibleDetail}
            </span>
          )}
          {native && !compact && (
            <span className="project-task-origin">
              <Network size={rem(11)} aria-hidden="true" />
              <span>{ownerTitle ? `Subagent · ${ownerTitle}` : "Subagent"}</span>
            </span>
          )}
        </span>
      </button>
      {pr && (
        <div
          className="project-task-pr-row"
          data-compact={compact || undefined}
        >
          <PullChip pr={pr} onOpen={ctx.onOpenPr} />
        </div>
      )}
      {children.length > 0 && (
        <TaskSubagents task={task} depth={depth} ctx={ctx} />
      )}
    </li>
  );
}

export function ProjectTasks({
  projectName,
  rootId,
  sessions,
  workers,
  running,
  onWorkerOpen,
  currentId,
  initialView,
  onOpen,
}: {
  projectName?: string;
  rootId?: string;
  sessions: SessionRecord[];
  workers: SubagentRecord[];
  running?: RunningWorker[];
  onWorkerOpen: (id: string) => void;
  currentId?: string;
  initialView?: TaskView;
  onOpen?: (id: string, view: TaskView, child?: string) => void;
}) {
  const {
    pullRequests,
    refreshing,
    failedPullSessions,
    awaitingPulls,
    retryPulls,
    setError,
  } = useProjectPullRequests(sessions);
  const { progress, state, retry } = useTaskProgress(sessions);
  const { tasks, shared } = projectTasks(
    sessions,
    progress,
    pullRequests,
    workers,
    running,
  );
  const [query, setQuery] = useState(initialView?.query ?? "");
  const [filter, setFilter] = useState<TaskFilter>(initialView?.filter ?? "all");
  const [expanded, setExpanded] = useState<Record<string, boolean>>(
    initialView?.expanded ?? {},
  );

  const toggle = (key: string) => (open: boolean) =>
    setExpanded((current) => ({ ...current, [key]: open }));

  const openPr = (url: string) =>
    void openUrl(url).catch((error) => setError(String(error)));

  const openTask = (task: ProjectTask) => {
    if (task.native && !task.ownerId) return onWorkerOpen;
    if (!onOpen) return undefined;
    return (id: string) => {
      const target = task.ownerId ?? id;
      const root = rootId ?? fallbackRootId(sessions, target);
      const view: TaskView = { root, query, filter, expanded };
      if (task.ownerId) onOpen(target, view, id);
      else onOpen(target, view);
    };
  };

  const attentionCount = tasks.filter((t) => t.group === "attention").length;
  const workingCount = tasks.filter((t) => t.group === "working").length;
  const activeCount = attentionCount + workingCount;
  const openPrCount =
    tasks.reduce((sum, task) => sum + task.prCount, 0) + shared.length;

  const search = query.trim().toLowerCase();
  const visibleTasks = tasks.filter((task) => {
    if (filter === "active" && task.group !== "attention" && task.group !== "working") {
      return false;
    }
    if (filter === "pulls" && task.prCount === 0) {
      return false;
    }
    return taskMatchesSearch(task, search);
  });

  const visiblePulls =
    filter === "active" ? [] : shared.filter((pr) => matchesPrQuery(pr, search));
  const empty = !visibleTasks.length && !visiblePulls.length;
  const filtered = !!search || filter !== "all";
  const hasAnyContent = tasks.length > 0 || shared.length > 0;

  const taskFailed = state === "failed";
  const showPullFailure = filter === "pulls" && failedPullSessions.length > 0;
  const failed = taskFailed || showPullFailure;
  const waitingOnPulls = filter === "pulls" && awaitingPulls;
  const pending = state === "loading" || waitingOnPulls;

  const handleRetry = async () => {
    if (refreshing) return;
    if (taskFailed) retry();
    await retryPulls();
  };

  const failureMessage =
    taskFailed && showPullFailure
      ? "Couldn’t load all task details or pull requests"
      : showPullFailure
        ? "Couldn’t check all pull requests"
        : "Couldn’t load all task details";
  const failureTooltip = showPullFailure
    ? failedPullSessions
        .map((s) => pullRequests[s.id]?.error)
        .filter(Boolean)
        .join("\n")
    : undefined;

  const EmptyIcon = search
    ? Search
    : filter === "pulls"
      ? GitPullRequest
      : filter === "active"
        ? Bolt
        : CheckCheck;
  const emptyHeading = search
    ? "No matching tasks"
    : filter === "pulls"
      ? "No open pull requests"
      : filter === "active"
        ? "No active tasks"
        : "No tasks yet";

  const showControls = hasAnyContent || filtered || failedPullSessions.length > 0;
  const treeContext: TreeRenderContext = {
    currentId,
    search,
    filter,
    expanded,
    toggle,
    openFor: openTask,
    onOpenPr: openPr,
  };

  return (
    <div className="sidebar-section project-tasks">
      <div className="sidebar-panel-header">
        <div className="sidebar-panel-title">
          {hasAnyContent ? (
            <>
              <span>
                {tasks.length > 0
                  ? `${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}`
                  : `${shared.length} ${shared.length === 1 ? "pull request" : "pull requests"}`}
              </span>
              {projectName && (
                <span className="project-tasks-project-name" title={projectName}>
                  {projectName}
                </span>
              )}
            </>
          ) : (
            <span className="sidebar-panel-muted">
              {projectName || "Tasks"}
            </span>
          )}
        </div>
        {(attentionCount > 0 || workingCount > 0) && (
          <div className="sidebar-panel-badges" aria-hidden="true">
            {attentionCount > 0 && (
              <span className="sidebar-pill" data-tone="attention">
                {attentionCount} needs you
              </span>
            )}
            {workingCount > 0 && (
              <span className="sidebar-pill" data-tone="working">
                {workingCount} working
              </span>
            )}
          </div>
        )}
      </div>

      {showControls && (
        <div className="project-tasks-controls">
          <div className="project-tasks-search">
            <Search
              size={rem(13)}
              className="project-tasks-search-icon"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.stopPropagation();
                  setQuery("");
                }
              }}
              placeholder="Search tasks, subagents, PRs…"
              aria-label="Search tasks"
            />
            {query && (
              <Button
                size="icon-compact"
                variant="ghost"
                className="icon-button project-tasks-search-clear"
                aria-label="Clear search"
                onClick={() => setQuery("")}
              >
                <X size={rem(12)} />
              </Button>
            )}
          </div>

          <div
            className="project-tasks-filters"
            role="group"
            aria-label="Filter tasks"
          >
            <button
              type="button"
              className="project-tasks-filter"
              aria-pressed={filter === "all"}
              onClick={() => setFilter("all")}
            >
              <span>All</span>{" "}
              <span className="project-tasks-filter-count">
                {tasks.length + shared.length}
              </span>
            </button>
            <button
              type="button"
              className="project-tasks-filter"
              aria-pressed={filter === "active"}
              onClick={() => setFilter(filter === "active" ? "all" : "active")}
            >
              <span>Active</span>
              {activeCount > 0 && (
                <>
                  {" "}
                  <span className="project-tasks-filter-count">
                    {activeCount}
                  </span>
                </>
              )}
            </button>
            <button
              type="button"
              className="project-tasks-filter"
              aria-label="Only open pull requests"
              aria-pressed={filter === "pulls"}
              onClick={() => setFilter(filter === "pulls" ? "all" : "pulls")}
            >
              <GitPullRequest size={rem(12)} aria-hidden="true" />
              <span>PRs</span>
              {openPrCount > 0 && (
                <>
                  {" "}
                  <span className="project-tasks-filter-count">
                    {openPrCount}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      <div className="sidebar-scroll project-tasks-scroll">
        {!failed && pending && empty && (
          <div className="empty-panel">
            <ThinkingIndicator
              size="compact"
              label={
                waitingOnPulls ? "Checking pull requests…" : "Loading tasks…"
              }
            />
          </div>
        )}

        {failed && empty && (
          <div className="empty-panel" data-tone="warning" role="alert">
            <span className="empty-panel-icon" aria-hidden="true">
              <CircleAlert size={rem(16)} />
            </span>
            <h3 title={failureTooltip}>{failureMessage}</h3>
            <Button
              variant="secondary"
              size="compact"
              disabled={refreshing}
              onClick={() => void handleRetry()}
            >
              {refreshing ? "Checking…" : "Retry"}
            </Button>
          </div>
        )}

        {failed && !empty && (
          <Banner
            status="warning"
            size="compact"
            className="project-tasks-alert"
          >
            <BannerTitle title={failureTooltip}>{failureMessage}</BannerTitle>
            <BannerActions>
              <BannerAction
                disabled={refreshing}
                onClick={() => void handleRetry()}
              >
                {refreshing ? "Checking…" : "Retry"}
              </BannerAction>
            </BannerActions>
          </Banner>
        )}

        {!pending && !failed && empty && (
          <div className="empty-panel" role="status">
            <span className="empty-panel-icon" aria-hidden="true">
              <EmptyIcon size={rem(16)} />
            </span>
            <h3>{emptyHeading}</h3>
            {filtered ? (
              <Button
                variant="secondary"
                size="compact"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                Show all tasks
              </Button>
            ) : (
              <p>
                Project assignments, subagents, and open pull requests appear
                here.
              </p>
            )}
          </div>
        )}

        {!empty && (
          <div className="project-tasks-groups">
            {SECTION_ORDER.map((group) => {
              const rows =
                group === "pulls"
                  ? []
                  : visibleTasks.filter((task) => task.group === group);
              const count = group === "pulls" ? visiblePulls.length : rows.length;
              if (!count) return null;
              const { title, tone, icon } = SECTIONS[group];
              const sectionKey = filtered ? `filtered:${group}` : group;
              const defaultOpen =
                filtered ||
                group === "pulls" ||
                rows.some(
                  (task) =>
                    task.prCount > 0 || subtreeHasCurrent(task, currentId),
                ) ||
                (group === "success"
                  ? activeCount === 0
                  : group !== "stopped");

              return (
                <FluidCollapsible
                  key={group}
                  className="project-tasks-section"
                  open={expanded[sectionKey] ?? defaultOpen}
                  onOpenChange={toggle(sectionKey)}
                >
                  <FluidCollapsibleTrigger className="project-tasks-section-trigger">
                    <span
                      className="project-tasks-section-icon"
                      data-tone={tone}
                      aria-hidden="true"
                    >
                      {icon}
                    </span>
                    <span className="project-tasks-section-title">{title}</span>{" "}
                    <span className="project-tasks-section-count">{count}</span>
                    <FluidChevron
                      size={13}
                      className="project-tasks-section-chevron"
                    />
                  </FluidCollapsibleTrigger>
                  <FluidCollapsibleContent tier="moderate">
                    <ul className="project-tasks-list">
                      {group === "pulls"
                        ? visiblePulls.map((pr) => (
                            <SharedPullCard
                              key={pr.url}
                              pr={pr}
                              onOpen={openPr}
                            />
                          ))
                        : rows.map((task) => (
                            <TaskNode
                              key={task.session.id}
                              task={task}
                              ctx={treeContext}
                            />
                          ))}
                    </ul>
                  </FluidCollapsibleContent>
                </FluidCollapsible>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
