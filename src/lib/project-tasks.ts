import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { call, desktop } from "./api";
import { array, record, sessionActivityGroup, str } from "./protocol";
import type { ActiveSubagent } from "./bindings/ActiveSubagent";
import type { SubagentRecord } from "./bindings/SubagentRecord";
import type { SessionEvent } from "./bindings/SessionEvent";
import type { SessionRecord } from "./bindings/SessionRecord";
import type { PullRequestDetails } from "./bindings/PullRequestDetails";
import type { PullRequestSnapshot } from "./bindings/PullRequestSnapshot";

export type TaskStep = { title: string; status: string };
type Progress = {
  sequence: number;
  input?: string;
  human?: boolean;
  activity?: string;
  steps?: TaskStep[];
  stop?: string;
};
type ProgressMap = Record<string, Progress>;

function baseStreamId(stream: string): string {
  const cut = stream.indexOf(":generation:");
  return cut >= 0 ? stream.slice(0, cut) : stream;
}

function isForeignStream(
  payload: Record<string, unknown>,
  sessionId: string,
  wireId?: string | null,
  subagentIds?: ReadonlySet<string>,
): boolean {
  if (payload.childId) return true;
  const stream = str(payload.sessionId);
  if (!stream) return false;
  if (stream.includes(":generation:")) return true;
  if (subagentIds?.has(stream) || subagentIds?.has(baseStreamId(stream))) {
    return true;
  }
  if (wireId) return stream !== wireId && stream !== sessionId;
  return false;
}

export function taskUpdate(
  previous: Progress | undefined,
  event: SessionEvent,
  wireId?: string | null,
  subagentIds?: ReadonlySet<string>,
): Progress | undefined {
  const { sequence, kind } = event;
  if (previous && sequence <= previous.sequence) return previous;
  const payload = record(event.payload);
  if (payload.childId) return previous;
  if (kind === "agent_message" || kind === "user_message")
    return {
      sequence,
      input: str(payload.text).trim().slice(0, 240),
      human: kind === "user_message",
    };
  if (kind === "turn_complete")
    return { ...previous, sequence, stop: str(payload.stopReason, "end_turn") };
  if (kind !== "session/update") return previous;
  if (isForeignStream(payload, event.sessionId, wireId, subagentIds))
    return previous;
  const update = record(payload.update);
  if (update.sessionUpdate === "tool_call")
    return { ...previous, sequence, activity: str(update.title).slice(0, 240) };
  if (update.sessionUpdate !== "plan") return previous;
  const steps = array(update.entries)
    .map(record)
    .map((item) => ({
      title: str(item.content, str(item.title)).trim(),
      status: str(item.status, "pending"),
    }))
    .filter((step) => step.title);
  return { ...previous, sequence, steps };
}

type SessionIdentity = Pick<SessionRecord, "id" | "acpSessionId">;

// Listen before loading so a plan change during the read can't be lost. Keep
// these small summaries independent of the chat's bounded transcript cache.
export function useTaskProgress(
  sessions: SessionIdentity[],
  knownSubagents: string[] = [],
) {
  const key = JSON.stringify(
    sessions
      .map((s) => [s.id, s.acpSessionId ?? null] as const)
      .sort((a, b) => a[0].localeCompare(b[0])),
  );
  const subagentsRef = useRef(new Set<string>());
  for (const id of knownSubagents) {
    if (id) subagentsRef.current.add(baseStreamId(id));
  }
  const [progress, setProgress] = useState<ProgressMap>({});
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "failed">(
    desktop ? "loading" : "ready",
  );
  useEffect(() => {
    if (!desktop) return;
    setState("loading");
    const entries: [string, string | null][] = JSON.parse(key);
    const wires = new Map<string, string | null>(entries);
    // Pre-populate buffers before subscribing so early live events arriving
    // before reads launch are never dropped or overwritten by stale reads.
    const loading = new Map<string, SessionEvent[]>(
      entries.map(([id]) => [id, []]),
    );
    let disposed = false;
    let off: (() => void) | undefined;
    const start = async () => {
      off = await listen<SessionEvent>(
        "session-event",
        ({ payload: event }) => {
          if (disposed || !wires.has(event.sessionId)) return;
          if (event.kind === "session/update") {
            const update = record(record(event.payload).update);
            if (update.sessionUpdate === "subagent_update") {
              const childStream = str(update.sessionId);
              if (childStream) subagentsRef.current.add(baseStreamId(childStream));
              return;
            }
          }
          const wireId = wires.get(event.sessionId);
          if (!taskUpdate(undefined, event, wireId, subagentsRef.current)) return;
          const buffer = loading.get(event.sessionId);
          if (buffer) buffer.push(event);
          else
            setProgress((current) => {
              const next = taskUpdate(
                current[event.sessionId],
                event,
                wireId,
                subagentsRef.current,
              );
              return next ? { ...current, [event.sessionId]: next } : current;
            });
        },
      );
      if (disposed) return off();
      await Promise.all(
        entries.map(async ([sessionId, wireId]) => {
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
                  (acc, ev) => taskUpdate(acc, ev, wireId, subagentsRef.current),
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
  isOrchestrator?: boolean;
  ownerId?: string;
  ownerTitle?: string;
  title: string;
  detail?: string;
  liveActivity?: string;
  group: TaskGroup;
  steps: TaskStep[];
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

export function projectTasks(
  sessions: SessionRecord[],
  progress: ProgressMap,
  pulls: Record<string, PullRequestSnapshot>,
  workers: SubagentRecord[],
  running: RunningWorker[] = [],
) {
  const tasks: ProjectTask[] = [];
  const open = new Map<string, { pr: PullRequestDetails; owners: string[] }>();
  const titlesById = new Map<string, string>();
  for (const session of sessions) {
    titlesById.set(session.id, session.title);
    const pr = pulls[session.id]?.pullRequest;
    if (pr && !pr.merged && pr.mark !== "closed" && pr.mark !== "merged") {
      const entry = open.get(pr.url) ?? { pr, owners: [] };
      entry.owners.push(session.id);
      open.set(pr.url, entry);
    }
    const info = progress[session.id];
    const steps = info?.steps ?? [];
    const group = taskGroup(session.status, info?.stop);
    // Exclude the greeting and automatic replies unless the project needs input.
    if (
      session.isOrchestrator &&
      group !== "attention" &&
      !steps.length &&
      !info?.human
    )
      continue;
    const liveActivity = group === "working" ? info?.activity : undefined;
    tasks.push({
      session,
      isOrchestrator: session.isOrchestrator,
      group,
      title:
        session.isOrchestrator && info?.human && info.input
          ? info.input
          : session.title,
      detail:
        session.error ||
        (liveActivity && !steps.length ? liveActivity : undefined) ||
        (session.isOrchestrator ? undefined : info?.input),
      liveActivity: !steps.length ? liveActivity : undefined,
      steps: steps.map((step) => {
        if (step.status !== "in_progress" || group === "working") return step;
        const wasCanceled =
          info?.stop === "cancelled" ||
          session.status === "canceled" ||
          session.status === "cancelled";
        return {
          ...step,
          status: wasCanceled ? "canceled" : "pending",
        };
      }),
    });
  }
  tasks.sort(
    (a, b) =>
      (b.session.lastActivityAt || b.session.updatedAt) -
      (a.session.lastActivityAt || a.session.updatedAt),
  );
  // Agents often share a checkout. Don't attribute the same PR to each of them.
  const shared: PullRequestDetails[] = [];
  for (const { pr, owners } of open.values()) {
    const owner =
      owners.length === 1 &&
      tasks.find((task) => task.session.id === owners[0]);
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
    tasks.push({
      session: {
        id: worker.sessionId,
        status,
        updatedAt: 0,
      },
      native: true,
      ownerId,
      ownerTitle: ownerId ? titlesById.get(ownerId) : undefined,
      title: worker.title,
      detail: worker.description ?? undefined,
      steps: [],
      group: taskGroup(status),
    });
  }
  return { tasks, shared };
}

function workerStatus(raw: string) {
  if (["running", "queued", "in_progress"].includes(raw)) return "working";
  if (["failed", "interrupted"].includes(raw)) return "error";
  if (raw === "requires_action") return "needs_input";
  if (raw === "stopped") return "canceled";
  return raw;
}
