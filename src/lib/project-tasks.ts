import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { call, desktop } from "./api";
import { record, sessionActivityGroup, str } from "./protocol";
import { useStore } from "./store";
import type { ActiveSubagent } from "./bindings/ActiveSubagent";
import type { SubagentRecord } from "./bindings/SubagentRecord";
import type { SessionEvent } from "./bindings/SessionEvent";
import type { SessionRecord } from "./bindings/SessionRecord";
import type { PullRequestDetails } from "./bindings/PullRequestDetails";
import type { PullRequestSnapshot } from "./bindings/PullRequestSnapshot";

const MAX_AGENT_DEPTH = 32;

type Progress = {
  sequence: number;
  status?: string;
  stop?: string;
};
type ProgressMap = Record<string, Progress>;

export type LineageSession = Pick<
  SessionRecord,
  "id" | "parentSessionId" | "projectId" | "isOrchestrator"
>;

/**
 * Resolve every project session's validated orchestrator root ID in one O(N) pass,
 * checking cycles, max depth, matching projectId, and `root.isOrchestrator`.
 */
export function projectRoots(
  sessions: readonly LineageSession[],
): ReadonlyMap<string, string> {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const roots = new Map<string, string>();
  for (const session of sessions) {
    let current: LineageSession | undefined = session;
    const visited = new Set([current.id]);
    let depth = 0;
    let valid = true;
    while (current.parentSessionId) {
      const parentId = current.parentSessionId;
      if (visited.has(parentId) || depth >= MAX_AGENT_DEPTH) {
        valid = false;
        break;
      }
      visited.add(parentId);
      depth += 1;
      const parent = byId.get(parentId);
      if (!parent || parent.projectId !== session.projectId) {
        valid = false;
        break;
      }
      current = parent;
    }
    if (valid && !current.parentSessionId && current.isOrchestrator) {
      roots.set(session.id, current.id);
    }
  }
  return roots;
}

/**
 * Fallback root lookup for standalone component renders where the orchestrator
 * record itself may not be present in the passed `sessions` subset.
 */
export function fallbackRootId(
  sessions: readonly Pick<
    SessionRecord,
    "id" | "parentSessionId" | "projectId" | "isOrchestrator"
  >[],
  sessionId: string,
): string {
  const validated = projectRoots(sessions).get(sessionId);
  if (validated) return validated;
  const byId = new Map(sessions.map((s) => [s.id, s]));
  let currentId = sessionId;
  const visited = new Set([currentId]);
  while (visited.size <= MAX_AGENT_DEPTH) {
    const parentId = byId.get(currentId)?.parentSessionId;
    if (!parentId || visited.has(parentId)) return currentId;
    if (!byId.has(parentId)) return parentId;
    visited.add(parentId);
    currentId = parentId;
  }
  return currentId;
}

/**
 * Walk `parentSessionId` across `allSessions` (including archived intermediate
 * ancestors) to find the nearest unarchived, non-closed ancestor tab.
 */
export function openAncestorSessionId(
  allSessions: readonly Pick<
    SessionRecord,
    "id" | "parentSessionId" | "projectId"
  >[],
  visibleSessionIds: ReadonlySet<string>,
  closedTabIds: ReadonlySet<string>,
  closingSessionId: string,
): string | null {
  const byId = new Map(allSessions.map((s) => [s.id, s]));
  const start = byId.get(closingSessionId);
  if (!start) return null;
  let cursor = start.parentSessionId;
  const visited = new Set([closingSessionId]);
  while (cursor && !visited.has(cursor) && visited.size <= MAX_AGENT_DEPTH) {
    visited.add(cursor);
    const candidate = byId.get(cursor);
    if (!candidate || candidate.projectId !== start.projectId) return null;
    if (visibleSessionIds.has(cursor) && !closedTabIds.has(cursor)) {
      return cursor;
    }
    cursor = candidate.parentSessionId;
  }
  return null;
}

export function taskUpdate(
  previous: Progress | undefined,
  event: SessionEvent,
): Progress | undefined {
  const { sequence, kind } = event;
  if (previous && sequence <= previous.sequence) return previous;
  const payload = record(event.payload);
  if (payload.childId) return previous;
  if (kind === "project_task") {
    return { ...previous, sequence, status: str(payload.status) };
  }
  // A chat turn changes the running state, never the worker's own progress report.
  if (kind === "agent_message" || kind === "user_message")
    return { sequence, status: previous?.status };
  if (kind === "turn_complete")
    return { ...previous, sequence, stop: str(payload.stopReason, "end_turn") };
  return previous;
}

type SessionIdentity = Pick<SessionRecord, "id">;

// Listen before loading so a status update during the read can't be lost. Keep
// these small summaries independent of the chat's bounded transcript cache.
export function useTaskProgress(sessions: SessionIdentity[]) {
  const key = JSON.stringify(
    sessions.map((s) => s.id).sort((a, b) => a.localeCompare(b)),
  );
  const [progress, setProgress] = useState<ProgressMap>({});
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "failed">(
    desktop ? "loading" : "ready",
  );
  useEffect(() => {
    if (!desktop) return;
    setState("loading");
    const ids: string[] = JSON.parse(key);
    const tracked = new Set(ids);
    // Pre-populate buffers before subscribing so early live events arriving
    // before reads launch are never dropped or overwritten by stale reads.
    const loading = new Map<string, SessionEvent[]>(
      ids.map((id) => [id, []]),
    );
    let disposed = false;
    let off: (() => void) | undefined;
    const start = async () => {
      off = await listen<SessionEvent>(
        "session-event",
        ({ payload: event }) => {
          if (disposed || !tracked.has(event.sessionId)) return;
          if (!taskUpdate(undefined, event)) return;
          const buffer = loading.get(event.sessionId);
          if (buffer) buffer.push(event);
          else
            setProgress((current) => {
              const next = taskUpdate(current[event.sessionId], event);
              return next ? { ...current, [event.sessionId]: next } : current;
            });
        },
      );
      if (disposed) return off();
      await Promise.all(
        ids.map(async (sessionId) => {
          const buffer = loading.get(sessionId) ?? [];
          let saved: SessionEvent[] = [];
          try {
            saved = await call<SessionEvent[]>("get_project_task_events", {
              sessionId,
            });
          } finally {
            loading.delete(sessionId);
            // Even if the read failed, apply any live updates we buffered.
            if (!disposed && (saved.length || buffer.length)) {
              setProgress((current) => {
                const next = [...saved, ...buffer].reduce<Progress | undefined>(
                  (acc, ev) => taskUpdate(acc, ev),
                  saved.length ? undefined : current[sessionId],
                );
                return next ? { ...current, [sessionId]: next } : current;
              });
            }
          }
        }),
      );
    };
    void start().then(
      () => {
        if (!disposed) setState("ready");
      },
      () => {
        if (!disposed) setState("failed");
      },
    );
    return () => {
      disposed = true;
      off?.();
    };
  }, [key, attempt]);
  return { progress, state, retry: () => setAttempt((value) => value + 1) };
}

/**
 * Fetch missing pull requests for git sessions in this project, keeping
 * in-flight requests alive across session updates and supporting batch retry.
 */
export function useProjectPullRequests(sessions: SessionRecord[]) {
  const {
    pullRequests = {},
    rememberPullRequest = () => {},
    setError = () => {},
  } = useStore();
  const [refreshing, setRefreshing] = useState(false);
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

  const failedPullSessions = sessions.filter(
    ({ id }) => pullRequests[id]?.error && !pullRequests[id]?.pullRequest,
  );
  const awaitingPulls =
    desktop && sessions.some((s) => s.isGit && !pullRequests[s.id]);

  const retryPulls = async () => {
    if (refreshing || !failedPullSessions.length) return;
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

  return {
    pullRequests,
    refreshing,
    failedPullSessions,
    awaitingPulls,
    retryPulls,
    setError,
  };
}

export type TaskGroup =
  | NonNullable<ReturnType<typeof sessionActivityGroup>>
  | "stopped";
export type RunningWorker = ActiveSubagent & { ownerId: string };
export type ProjectTask = {
  session: Pick<SessionRecord, "id" | "status" | "updatedAt"> & {
    lastActivityAt?: number;
    error?: string | null;
  };
  native?: boolean;
  ownerId?: string;
  ownerTitle?: string;
  title: string;
  detail?: string;
  ownGroup: TaskGroup;
  group: TaskGroup;
  hasError: boolean;
  prCount: number;
  children: ProjectTask[];
  pr?: PullRequestDetails;
};

function taskGroup(status: string, stop?: string): TaskGroup {
  const group = sessionActivityGroup(status);
  if (group === "attention" || group === "working") return group;
  // Canceled turns go back to idle, and restart disconnects even finished chats.
  if (stop === "cancelled" || status === "canceled" || status === "cancelled")
    return "stopped";
  if (stop === "end_turn") return "success";
  return group ?? "stopped";
}

function activityOf(task: ProjectTask): number {
  return Math.max(
    task.session.lastActivityAt || task.session.updatedAt || 0,
    ...task.children.map(activityOf),
  );
}

export function statusDescriptionOf(task: ProjectTask): string {
  if (task.group === "working") return "working";
  if (task.group === "attention") {
    if (task.ownGroup === "attention") return task.session.status;
    return task.hasError ? "error" : "needs_input";
  }
  if (task.group === "stopped") return "stopped";
  if (task.group === "success") return "completed";
  return task.session.status;
}

export function subtreeHasCurrent(
  task: ProjectTask,
  currentId?: string,
): boolean {
  if (!currentId) return false;
  return (
    task.session.id === currentId ||
    task.children.some((child) => subtreeHasCurrent(child, currentId))
  );
}

export function matchesPrQuery(
  pr: PullRequestDetails,
  search: string,
): boolean {
  return !search || `#${pr.number} ${pr.title}`.toLowerCase().includes(search);
}

export function taskMatchesSearch(task: ProjectTask, search: string): boolean {
  if (!search) return true;
  if (task.pr && matchesPrQuery(task.pr, search)) return true;
  if (
    [task.title, task.detail, task.ownerTitle].some((text) =>
      text?.toLowerCase().includes(search),
    )
  ) {
    return true;
  }
  return task.children.some((child) => taskMatchesSearch(child, search));
}

export function subagentsSummary(children: ProjectTask[]): string {
  const count = children.length;
  const noun = count === 1 ? "1 subagent" : `${count} subagents`;
  const attention = children.filter((c) => c.group === "attention").length;
  const working = children.filter((c) => c.group === "working").length;
  if (count === 1) {
    if (attention) return "1 subagent · needs you";
    if (working) return "1 subagent · working";
    return noun;
  }
  const active: string[] = [];
  if (attention) active.push(`${attention} needs you`);
  if (working) active.push(`${working} working`);
  return active.length ? `${noun} · ${active.join(", ")}` : noun;
}

export function projectTasks(
  sessions: SessionRecord[],
  progress: ProgressMap,
  pulls: Record<string, PullRequestSnapshot>,
  workers: SubagentRecord[],
  running: RunningWorker[] = [],
) {
  const tasks: ProjectTask[] = [];
  const open = new Map<string, { pr: PullRequestDetails; owners: string[] }>();
  const sessionsById = new Map<string, SessionRecord>();
  const nodesById = new Map<string, ProjectTask>();

  for (const session of sessions) {
    sessionsById.set(session.id, session);
    const pr = pulls[session.id]?.pullRequest;
    if (pr && !pr.merged && pr.mark !== "closed" && pr.mark !== "merged") {
      const entry = open.get(pr.url) ?? { pr, owners: [] };
      entry.owners.push(session.id);
      open.set(pr.url, entry);
    }
    if (!session.parentSessionId || session.isOrchestrator) continue;
    const info = progress[session.id];
    const ownGroup = taskGroup(session.status, info?.stop);
    nodesById.set(session.id, {
      session,
      ownGroup,
      group: ownGroup,
      hasError: ownGroup === "attention" && session.status === "error",
      prCount: 0,
      title: session.title,
      detail: info?.status,
      children: [],
    });
  }

  const inCycle = (startId: string): boolean => {
    let cursor = sessionsById.get(startId)?.parentSessionId;
    const seen = new Set([startId]);
    while (cursor) {
      if (cursor === startId) return true;
      if (seen.has(cursor)) return false;
      seen.add(cursor);
      cursor = sessionsById.get(cursor)?.parentSessionId;
    }
    return false;
  };

  for (const session of sessions) {
    const node = nodesById.get(session.id);
    if (!node) continue;
    const parent =
      !inCycle(session.id) && session.parentSessionId
        ? nodesById.get(session.parentSessionId)
        : undefined;
    if (parent) parent.children.push(node);
    else tasks.push(node);
  }

  // Agents often share a checkout. Don't attribute the same PR to each of them.
  const shared: PullRequestDetails[] = [];
  for (const { pr, owners } of open.values()) {
    const owner = owners.length === 1 ? nodesById.get(owners[0]) : undefined;
    if (owner) owner.pr = pr;
    else shared.push(pr);
  }

  // Provider workers have a tab within their parent instead of their own session.
  for (const worker of [...workers, ...running]) {
    const state = "state" in worker ? record(worker.state) : {};
    const raw =
      "status" in worker ? worker.status : str(state.type, str(state.state));
    const status = workerStatus(raw);
    const ownerId = "ownerId" in worker ? worker.ownerId : undefined;
    const ownGroup = taskGroup(status);
    const nativeNode: ProjectTask = {
      session: {
        id: worker.sessionId,
        status,
        updatedAt: 0,
      },
      native: true,
      ownerId,
      ownerTitle: ownerId ? sessionsById.get(ownerId)?.title : undefined,
      title: worker.title,
      detail: worker.description ?? undefined,
      ownGroup,
      group: ownGroup,
      hasError: ownGroup === "attention" && status === "error",
      prCount: 0,
      children: [],
    };
    const parentNode = ownerId ? nodesById.get(ownerId) : undefined;
    if (parentNode) parentNode.children.push(nativeNode);
    else tasks.push(nativeNode);
  }

  const finalize = (task: ProjectTask) => {
    for (const child of task.children) finalize(child);
    task.children.sort((a, b) => activityOf(b) - activityOf(a));
    if (
      task.ownGroup === "attention" ||
      task.children.some((c) => c.group === "attention")
    ) {
      task.group = "attention";
    } else if (
      task.ownGroup === "working" ||
      task.children.some((c) => c.group === "working")
    ) {
      task.group = "working";
    } else {
      task.group = task.ownGroup;
    }
    task.hasError =
      (task.ownGroup === "attention" && task.session.status === "error") ||
      task.children.some((c) => c.hasError);
    task.prCount =
      (task.pr ? 1 : 0) +
      task.children.reduce((sum, child) => sum + child.prCount, 0);
  };

  for (const task of tasks) finalize(task);
  tasks.sort((a, b) => activityOf(b) - activityOf(a));

  return { tasks, shared };
}

function workerStatus(raw: string) {
  if (["running", "queued", "in_progress"].includes(raw)) return "working";
  if (["failed", "interrupted"].includes(raw)) return "error";
  if (raw === "requires_action") return "needs_input";
  if (raw === "stopped") return "canceled";
  return raw;
}
