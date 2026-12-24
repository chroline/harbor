import { useEffect, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Bolt,
  Check,
  CheckCheck,
  ChevronRight,
  Circle,
  CircleAlert,
  ExternalLink,
  GitPullRequest,
  Network,
  Search,
  Square,
  X,
} from "@/lib/icons";
import { call, desktop } from "../lib/api";
import type { PullRequestSnapshot } from "../lib/bindings/PullRequestSnapshot";
import type { PullRequestDetails } from "../lib/bindings/PullRequestDetails";
import type { PullRequestMark as PullRequestMarkState } from "../lib/bindings/PullRequestMark";
import type { SubagentRecord } from "../lib/bindings/SubagentRecord";
import type { SessionRecord } from "../lib/bindings/SessionRecord";
import { rem } from "@/lib/units";
import { useStore } from "../lib/store";
import {
  projectTasks,
  useTaskProgress,
  type ProjectTask,
  type RunningWorker,
  type TaskGroup,
  type TaskStep,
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

function TaskStatusGlyph({ group, status }: { group: TaskGroup; status: string }) {
  if (group === "working") {
    return (
      <span className="project-task-status" data-tone="working" aria-hidden="true">
        <ThinkingIndicatorGlyph size={14} state="background" />
      </span>
    );
  }
  if (group === "attention") {
    return (
      <span
        className="project-task-status"
        data-tone={status === "error" ? "error" : "attention"}
        aria-hidden="true"
      >
        <CircleAlert size={rem(13)} />
      </span>
    );
  }
  if (group === "success") {
    return (
      <span className="project-task-status" data-tone="success" aria-hidden="true">
        <Check size={rem(13)} />
      </span>
    );
  }
  return (
    <span className="project-task-status" data-tone="muted" aria-hidden="true">
      <Square size={rem(10)} />
    </span>
  );
}

function StepStatusGlyph({ status }: { status: string }) {
  if (status === "completed") {
    return (
      <span className="project-task-step-icon" data-step="completed" aria-hidden="true">
        <Check size={rem(12)} />
      </span>
    );
  }
  if (status === "in_progress") {
    return (
      <span className="project-task-step-icon" data-step="in_progress" aria-hidden="true">
        <ThinkingIndicatorGlyph size={12} state="background" />
      </span>
    );
  }
  if (status === "failed" || status === "error") {
    return (
      <span className="project-task-step-icon" data-step="error" aria-hidden="true">
        <CircleAlert size={rem(12)} />
      </span>
    );
  }
  if (status === "canceled" || status === "cancelled") {
    return (
      <span className="project-task-step-icon" data-step="canceled" aria-hidden="true">
        <X size={rem(12)} />
      </span>
    );
  }
  return (
    <span className="project-task-step-icon" data-step="pending" aria-hidden="true">
      <Circle size={rem(11)} />
    </span>
  );
}

function TaskPlan({
  steps,
  taskTitle,
  group,
  expanded,
  setExpanded,
}: {
  steps: TaskStep[];
  taskTitle: string;
  group: TaskGroup;
  expanded: boolean;
  setExpanded: (open: boolean) => void;
}) {
  const completed = steps.filter((step) => step.status === "completed").length;
  const pct = steps.length ? Math.round((completed / steps.length) * 100) : 0;
  const barTone =
    completed === steps.length
      ? "success"
      : group === "attention"
        ? "attention"
        : group === "working"
          ? "working"
          : "muted";

  return (
    <FluidCollapsible
      className="project-task-plan"
      open={expanded}
      onOpenChange={setExpanded}
    >
      <FluidCollapsibleTrigger
        className="project-task-plan-trigger"
        aria-label={`Plan for ${taskTitle}, ${completed} of ${steps.length} complete`}
      >
        <span className="project-task-progress-track" aria-hidden="true">
          <span
            className="project-task-progress-fill"
            data-tone={barTone}
            style={{ width: `${pct}%` }}
          />
        </span>
        <span className="project-task-plan-summary">
          Plan · {completed} of {steps.length}
        </span>
        <FluidChevron size={14} className="project-task-plan-chevron" />
      </FluidCollapsibleTrigger>
      <FluidCollapsibleContent
        tier="fast"
        className="project-task-plan-content"
      >
        <ul className="project-task-step-list">
          {steps.map((step, index) => (
            <li
              key={`${index}-${step.title}`}
              className="project-task-step"
              data-step-status={step.status}
            >
              <StepStatusGlyph status={step.status} />
              <span className="project-task-step-title">{step.title}</span>
              <span className="sr-only">
                {step.status.replaceAll("_", " ")}
              </span>
            </li>
          ))}
        </ul>
      </FluidCollapsibleContent>
    </FluidCollapsible>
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
          <GitPullRequest size={rem(13)} />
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

function TaskCard({
  task,
  current,
  expanded,
  setExpanded,
  onOpen,
  onOpenPr,
}: {
  task: ProjectTask;
  current: boolean;
  expanded: boolean;
  setExpanded: (open: boolean) => void;
  onOpen?: (id: string) => void;
  onOpenPr: (url: string) => void;
}) {
  const { session, title, steps, pr, group, native, ownerTitle } = task;
  const activeStep = steps.find((step) => step.status === "in_progress");
  const detail = task.detail || (!expanded && activeStep?.title);
  const visibleDetail = detail && detail !== title ? detail : null;
  const isError = group === "attention" && session.status === "error";
  const badge = group === "attention" ? attentionBadge(session.status) : null;
  const ago = taskTimestamp(task);
  const statusDescription =
    group === "stopped"
      ? "stopped"
      : group === "success"
        ? "completed"
        : group === "working"
          ? "working"
          : session.status;
  const tooltipText = visibleDetail ? `${title}\n${visibleDetail}` : title;

  return (
    <li
      className="project-task-card"
      data-group={group}
      data-tone={isError ? "error" : group}
      data-current={current || undefined}
    >
      <button
        type="button"
        className="project-task-main"
        title={tooltipText}
        disabled={!onOpen}
        aria-current={current ? "true" : undefined}
        aria-label={`Open ${title} conversation`}
        aria-description={statusDescription.replaceAll("_", " ")}
        onClick={() => onOpen?.(session.id)}
      >
        <TaskStatusGlyph group={group} status={session.status} />
        <span className="project-task-body">
          <span className="project-task-head">
            <span className="project-task-title">{title}</span>
            <span className="project-task-trailing">
              {badge ? (
                <span className="project-task-badge" data-tone={badge.tone}>
                  {badge.label}
                </span>
              ) : (
                ago && <span className="project-task-time">{ago}</span>
              )}
              {onOpen && (
                <ChevronRight
                  size={rem(14)}
                  className="project-task-chevron"
                  aria-hidden="true"
                />
              )}
            </span>
          </span>
          {visibleDetail && (
            <span
              className="project-task-detail"
              data-live={!expanded && !!activeStep ? "step" : undefined}
              data-error={isError && !!session.error ? "true" : undefined}
            >
              {visibleDetail}
            </span>
          )}
          {native && (
            <span className="project-task-origin">
              <Network size={rem(11)} aria-hidden="true" />
              <span>{ownerTitle ? `Subagent · ${ownerTitle}` : "Subagent"}</span>
            </span>
          )}
        </span>
      </button>
      {pr && (
        <div className="project-task-pr-row">
          <PullChip pr={pr} onOpen={onOpenPr} />
        </div>
      )}
      {steps.length > 0 && (
        <TaskPlan
          steps={steps}
          taskTitle={title}
          group={group}
          expanded={expanded}
          setExpanded={setExpanded}
        />
      )}
    </li>
  );
}

export function ProjectTasks({
  projectName,
  sessions,
  workers,
  running,
  onWorkerOpen,
  currentId,
  initialView,
  onOpen,
}: {
  projectName?: string;
  sessions: SessionRecord[];
  workers: SubagentRecord[];
  running?: RunningWorker[];
  onWorkerOpen: (id: string) => void;
  currentId?: string;
  initialView?: TaskView;
  onOpen?: (id: string, view: TaskView, child?: string) => void;
}) {
  const {
    pullRequests = {},
    rememberPullRequest = () => {},
    setError = () => {},
  } = useStore();
  const [refreshing, setRefreshing] = useState(false);
  const { progress, state, retry } = useTaskProgress(sessions, [
    ...workers.map((w) => w.sessionId),
    ...(running ?? []).map((w) => w.sessionId),
  ]);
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

  // Fetch missing pull requests for sibling git sessions in this project.
  // Keep in-flight requests alive across missingPullKey updates so one sibling
  // finishing never discards another sibling's pending lookup.
  const mounted = useRef(true);
  const rememberPullRef = useRef(rememberPullRequest);
  rememberPullRef.current = rememberPullRequest;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const missingPullIds = desktop
    ? sessions
        .filter((s) => s.isGit && !pullRequests[s.id])
        .map((s) => s.id)
        .sort()
    : [];
  const missingPullKey = JSON.stringify(missingPullIds);
  const inflightPulls = useRef(new Set<string>());
  useEffect(() => {
    const ids: string[] = JSON.parse(missingPullKey);
    if (!ids.length) return;
    for (const sessionId of ids) {
      if (inflightPulls.current.has(sessionId)) continue;
      inflightPulls.current.add(sessionId);
      void call<PullRequestSnapshot>("pull_request_for_session", { sessionId })
        .then(
          (snapshot) => {
            if (mounted.current) rememberPullRef.current(snapshot);
          },
          (error) => {
            if (mounted.current) {
              rememberPullRef.current({
                sessionId,
                repository: null,
                branch: null,
                pullRequest: null,
                linearIssues: [],
                error: String(error),
              });
            }
          },
        )
        .finally(() => {
          inflightPulls.current.delete(sessionId);
        });
    }
  }, [missingPullKey]);

  const toggle = (key: string) => (open: boolean) =>
    setExpanded((current) => ({ ...current, [key]: open }));

  const openPr = (url: string) =>
    void openUrl(url).catch((error) => setError(String(error)));

  const openTask = (task: ProjectTask) => {
    if (task.native && !task.ownerId) return onWorkerOpen;
    if (!onOpen) return undefined;
    return (id: string) => {
      const target = task.ownerId ?? id;
      const root =
        sessions.find((s) => s.id === target)?.parentSessionId ?? target;
      const view: TaskView = { root, query, filter, expanded };
      if (task.ownerId) onOpen(target, view, id);
      else onOpen(target, view);
    };
  };

  const attentionCount = tasks.filter((t) => t.group === "attention").length;
  const workingCount = tasks.filter((t) => t.group === "working").length;
  const activeCount = attentionCount + workingCount;
  const openPrCount =
    tasks.filter((t) => !!t.pr).length + shared.length;

  const search = query.trim().toLowerCase();
  const matchesPr = (pr: PullRequestDetails) =>
    !search || `#${pr.number} ${pr.title}`.toLowerCase().includes(search);

  const visibleTasks = tasks.filter((task) => {
    if (filter === "active" && task.group !== "attention" && task.group !== "working") {
      return false;
    }
    if (filter === "pulls" && !task.pr) {
      return false;
    }
    if (!search) return true;
    if (task.pr && matchesPr(task.pr)) return true;
    return [
      task.title,
      task.detail,
      task.ownerTitle,
      ...task.steps.map((step) => step.title),
    ].some((text) => text?.toLowerCase().includes(search));
  });

  const visiblePulls =
    filter === "active" ? [] : shared.filter(matchesPr);
  const empty = !visibleTasks.length && !visiblePulls.length;
  const filtered = !!search || filter !== "all";
  const hasAnyContent = tasks.length > 0 || shared.length > 0;

  const failedPullSessions = sessions.filter(
    ({ id }) => pullRequests[id]?.error && !pullRequests[id]?.pullRequest,
  );
  const taskFailed = state === "failed";
  const showPullFailure = filter === "pulls" && failedPullSessions.length > 0;
  const failed = taskFailed || showPullFailure;
  const awaitingPulls =
    filter === "pulls" &&
    desktop &&
    sessions.some((s) => s.isGit && !pullRequests[s.id]);
  const pending = state === "loading" || awaitingPulls;

  const handleRetry = async () => {
    if (refreshing) return;
    if (taskFailed) retry();
    if (!failedPullSessions.length) return;
    setRefreshing(true);
    try {
      const results = await Promise.allSettled(
        failedPullSessions.map(({ id }) =>
          call<PullRequestSnapshot>("pull_request_for_session", {
            sessionId: id,
          }),
        ),
      );
      for (const result of results) {
        if (result.status === "fulfilled") {
          rememberPullRequest(result.value);
        }
      }
    } finally {
      setRefreshing(false);
    }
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
              placeholder="Search tasks, steps, PRs…"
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
                awaitingPulls ? "Checking pull requests…" : "Loading tasks…"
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
                Project assignments, plans, and open pull requests appear here.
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
                  (task) => task.pr || task.session.id === currentId,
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
                        : rows.map((task) => {
                            const id = task.session.id;
                            const stepMatch =
                              !!search &&
                              task.steps.some((step) =>
                                step.title.toLowerCase().includes(search),
                              );
                            const planKey = (stepMatch ? "match:" : "plan:") + id;
                            return (
                              <TaskCard
                                key={id}
                                task={task}
                                current={currentId === id}
                                expanded={expanded[planKey] ?? stepMatch}
                                setExpanded={toggle(planKey)}
                                onOpen={openTask(task)}
                                onOpenPr={openPr}
                              />
                            );
                          })}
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
