import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  CheckCheck,
  CircleAlert,
  Rows3,
  ChevronRight,
  GitPullRequest,
  Pause,
  Search,
  X,
} from "@/lib/icons";
import { call, desktop } from "../lib/api";
import type { PullRequestSnapshot } from "../lib/bindings/PullRequestSnapshot";
import { rem } from "@/lib/units";
import { useStore } from "../lib/store";
import {
  projectTasks,
  useTaskProgress,
  type ProjectTask,
  type RunningWorker,
} from "../lib/project-tasks";
import type { SubagentRecord } from "../lib/bindings/SubagentRecord";
import type { SessionRecord } from "../lib/bindings/SessionRecord";
import type { PullRequestDetails } from "../lib/bindings/PullRequestDetails";
import {
  PullRequestMark,
  PullRequestNumber,
  pullRequestLabel,
} from "./PullRequestMark";
import { ThinkingIndicator } from "./ui/thinking-indicator";
import { Tooltip } from "./ui/tooltip";
import { Button } from "./ui/button";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "./ui/collapsible";
import { InputGroup, InputField } from "./ui/input-group";
import { activityCards } from "./HomeDashboard";
import { PlanTrace, SubagentCard } from "./AgentTrace";
import "./project-tasks.css";

const sections = {
  attention: activityCards.attention,
  working: activityCards.working,
  pulls: {
    title: "Open pull requests",
    icon: <GitPullRequest size={rem(16)} />,
    tone: "neutral",
  },
  paused: { title: "Paused", icon: <Pause size={rem(16)} />, tone: "muted" },
  success: activityCards.success,
  canceled: { title: "Canceled", icon: <X size={rem(16)} />, tone: "muted" },
};
const order = Object.keys(sections) as (keyof typeof sections)[];

function PullLink({
  pr,
  full = false,
}: {
  pr: PullRequestDetails;
  full?: boolean;
}) {
  const { setError } = useStore();
  const label = `${pullRequestLabel(pr)} · ${pr.title}`;
  const open = () =>
    void openUrl(pr.url).catch((error) => setError(String(error)));
  return full ? (
    <button
      className="home-row"
      title={label}
      aria-label={label}
      onClick={open}
    >
      <PullRequestMark details={pr} />
      <span className="home-row-title">{pr.title}</span>
      <span className="home-row-time">#{pr.number}</span>
    </button>
  ) : (
    <PullRequestNumber details={pr} label={label} onOpen={open} />
  );
}

function TaskRow({
  task,
  current,
  expanded,
  setExpanded,
  onOpen,
  compact,
  search,
}: {
  task: ProjectTask;
  current: boolean;
  expanded: boolean;
  setExpanded: (open: boolean) => void;
  onOpen?: (id: string) => void;
  compact: boolean;
  search: string;
}) {
  const { session, title, steps, pr, group } = task;
  const active = steps.find((step) => step.status === "in_progress");
  const detail = expanded ? task.detail : active?.title || task.detail;
  const status =
    group === "canceled"
      ? "canceled"
      : group === "success"
        ? "completed"
        : group === "working"
          ? "working"
          : session.status;
  const card = (
    <SubagentCard
      worker={{
        sessionId: session.id,
        title,
        description:
          detail && detail !== title && (!compact || search) ? detail : null,
        state: { type: status },
      }}
      current={current}
      onOpen={onOpen}
    />
  );
  return (
    <li>
      {pr ? (
        <div className="fluid-action-row-wrap">
          {card}
          <span className="fluid-action-row-trailing">
            <PullLink pr={pr} />
          </span>
        </div>
      ) : (
        card
      )}
      {steps.length > 0 && (
        <PlanTrace
          entries={steps}
          taskTitle={title}
          open={expanded}
          onOpenChange={setExpanded}
        />
      )}
    </li>
  );
}

// Carry the list through task navigation, without saving searches to disk.
export type TaskView = {
  root: string;
  query: string;
  compact: boolean;
  onlyPulls: boolean;
  expanded: Record<string, boolean>;
};

export function ProjectTasks({
  sessions,
  workers,
  running,
  onWorkerOpen,
  currentId,
  initialView,
  onOpen,
}: {
  sessions: SessionRecord[];
  workers: SubagentRecord[];
  running?: RunningWorker[];
  onWorkerOpen: (id: string) => void;
  currentId?: string;
  initialView?: TaskView;
  onOpen?: (id: string, view: TaskView, child?: string) => void;
}) {
  const { pullRequests = {}, rememberPullRequest } = useStore();
  const [refreshing, setRefreshing] = useState(false);
  const { progress, state, retry } = useTaskProgress(
    sessions.map((s) => s.id).sort(),
  );
  const { tasks, shared } = projectTasks(
    sessions,
    progress,
    pullRequests,
    workers,
    running,
  );
  const [query, setQuery] = useState(initialView?.query ?? "");
  const [onlyPulls, setOnlyPulls] = useState(initialView?.onlyPulls ?? false);
  const [compact, setCompact] = useState(initialView?.compact ?? false);
  const [expanded, setExpanded] = useState(initialView?.expanded ?? {});
  const toggle = (key: string) => (open: boolean) =>
    setExpanded((current) => ({ ...current, [key]: open }));
  const openTask = (task: ProjectTask) => {
    if (task.native && !task.ownerId) return onWorkerOpen;
    if (!onOpen) return undefined;
    return (id: string) => {
      const target = task.ownerId ?? id;
      const root =
        sessions.find((s) => s.id === target)?.parentSessionId ?? target;
      const view = { root, query, compact, onlyPulls, expanded };
      if (task.ownerId) onOpen(target, view, id);
      else onOpen(target, view);
    };
  };
  const search = query.trim().toLowerCase();
  const matches = (pr: PullRequestDetails) =>
    `#${pr.number} ${pr.title}`.toLowerCase().includes(search);
  const visible = tasks.filter(
    (task) =>
      (!onlyPulls || task.pr) &&
      (!search ||
        (task.pr && matches(task.pr)) ||
        [task.title, task.detail, ...task.steps.map((step) => step.title)].some(
          (text) => text?.toLowerCase().includes(search),
        )),
  );
  const pulls = shared.filter(matches);
  const empty = !visible.length && !pulls.length;
  const filtered = !!search || onlyPulls;
  const failedPull =
    onlyPulls &&
    sessions.find(
      ({ id }) => pullRequests[id]?.error && !pullRequests[id]?.pullRequest,
    );
  const awaitingPulls =
    onlyPulls &&
    desktop &&
    sessions.some((s) => s.isGit && !pullRequests[s.id]);
  const retryPull = async () => {
    if (!failedPull || refreshing) return;
    setRefreshing(true);
    try {
      // The desktop also refreshes other sessions on the same branch.
      rememberPullRequest(
        await call<PullRequestSnapshot>("pull_request_for_session", {
          sessionId: failedPull.id,
        }),
      );
    } catch {
      // Keep the existing failure and retry action visible.
    } finally {
      setRefreshing(false);
    }
  };
  const failed = state === "failed" || failedPull;
  const pending = state === "loading" || awaitingPulls;
  const EmptyIcon = search ? Search : onlyPulls ? GitPullRequest : CheckCheck;
  return (
    <div className="sidebar-section sidebar-agents project-tasks">
      <div className="sidebar-panel-header">
        <InputGroup size="compact" className="min-w-0 flex-1">
          <InputField
            index={0}
            labelHidden
            label="Search tasks"
            type="search"
            placeholder="Search tasks"
            icon={Search}
            value={query}
            onChange={setQuery}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
        </InputGroup>
        <div className="review-toolbar-controls">
          <Tooltip content="Only open pull requests">
            <Button
              size="icon-compact"
              variant="ghost"
              active={onlyPulls}
              aria-pressed={onlyPulls}
              aria-label="Only open pull requests"
              onClick={() => setOnlyPulls(!onlyPulls)}
            >
              <GitPullRequest />
            </Button>
          </Tooltip>
          <Tooltip content="Compact list">
            <Button
              size="icon-compact"
              variant="ghost"
              active={compact}
              aria-pressed={compact}
              aria-label="Compact list"
              onClick={() => setCompact(!compact)}
            >
              <Rows3 />
            </Button>
          </Tooltip>
        </div>
      </div>
      <div className="sidebar-scroll sidebar-agents-list">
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
        {failed && (
          <div
            role="alert"
            className={empty ? "empty-panel" : "project-task-warning"}
            data-tone="warning"
          >
            <span
              className={empty ? "empty-panel-icon" : "home-card-icon"}
              data-tone="attention"
            >
              <CircleAlert size={rem(16)} />
            </span>
            <span
              title={
                failedPull
                  ? (pullRequests[failedPull.id].error ?? undefined)
                  : undefined
              }
            >
              {failedPull
                ? "Couldn’t check all pull requests"
                : "Couldn’t load all task details"}
            </span>
            <Button
              variant="secondary"
              size="compact"
              disabled={refreshing}
              onClick={failedPull ? retryPull : retry}
            >
              {refreshing ? "Checking…" : "Retry"}
            </Button>
          </div>
        )}
        {!pending && !failed && empty && (
          <div className="empty-panel" role="status">
            <span className="empty-panel-icon">
              <EmptyIcon />
            </span>
            <h3>
              {search
                ? "No matches"
                : onlyPulls
                  ? "No open pull requests"
                  : "No tasks yet"}
            </h3>
            {filtered ? (
              <Button
                variant="secondary"
                size="compact"
                onClick={() => {
                  setQuery("");
                  setOnlyPulls(false);
                }}
              >
                Show all tasks
              </Button>
            ) : (
              <p>
                Project assignments, plans and open pull requests appear here.
              </p>
            )}
          </div>
        )}
        {order.map((group) => {
          const rows = visible.filter((task) => task.group === group);
          const { title, tone, icon } = sections[group];
          const count = group === "pulls" ? pulls.length : rows.length;
          if (!count) return null;
          const key = filtered ? "filtered:" + group : group;
          return (
            <Collapsible
              key={group}
              onOpenChange={toggle(key)}
              open={
                expanded[key] ??
                (filtered ||
                  rows.some(
                    (task) => task.pr || task.session.id === currentId,
                  ) ||
                  (group !== "success" && group !== "canceled"))
              }
            >
              <CollapsibleTrigger className="home-card-header project-section-heading">
                <span className="home-card-icon" data-tone={tone}>
                  {icon}
                </span>
                <span className="project-section-name">{title}</span>
                <span className="home-card-count">{count}</span>
                <ChevronRight
                  size={rem(14)}
                  className="ml-auto text-muted-foreground"
                  aria-hidden
                />
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul className="home-card-list">
                  {group === "pulls"
                    ? pulls.map((pr) => (
                        <li key={pr.url}>
                          <PullLink pr={pr} full />
                        </li>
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
                          <TaskRow
                            key={id}
                            task={task}
                            current={currentId === id}
                            expanded={expanded[planKey] ?? stepMatch}
                            setExpanded={toggle(planKey)}
                            compact={compact}
                            search={search}
                            onOpen={openTask(task)}
                          />
                        );
                      })}
                </ul>
              </CollapsibleContent>
            </Collapsible>
          );
        })}
      </div>
    </div>
  );
}
