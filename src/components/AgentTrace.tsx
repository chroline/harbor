import { useState, type ReactNode } from "react";
import {
  Brain,
  BookOpen,
  Check,
  CircleAlert,
  Code,
  Circle,
  FileCode2,
  FilePlus,
  Clock,
  CornerDownLeft,
  Globe,
  Network,
  Pencil,
  PlugZap,
  Search,
  Terminal,
  Trash2,
  MessageSquare,
  X,
} from "@/lib/icons";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "./ui/trace";
import { record, str } from "../lib/protocol";
import type { SubagentRecord } from "../lib/bindings/SubagentRecord";
import { ThinkingIndicatorGlyph } from "./ui/thinking-indicator";

export type TraceStatus = "running" | "error" | "pending" | undefined;
export function traceStatus(status: string, ended = false): TraceStatus {
  if (["failed", "interrupted", "error"].includes(status)) return "error";
  if (ended) return undefined;
  if (["in_progress", "running", "working", "queued"].includes(status))
    return "running";
  if (status === "pending") return "pending";
  return undefined;
}
export function ToolGlyph({ kind, name }: { kind: string; name?: string }) {
  const namedIcon = (
    {
      write: FilePlus,
      write_file: FilePlus,
      edit: Pencil,
      edit_file: Pencil,
      multiedit: Pencil,
      skill: BookOpen,
      bash: Terminal,
      shell: Terminal,
      call_mcp_tool: PlugZap,
      // Code Mode's JavaScript sandbox, not a shell command.
      execute: Code,
      mcp__opencode__execute: Code,
      agent: Network,
      task: Network,
      subagent: Network,
      invoke_subagent: Network,
      mcp__opencode__subagent: Network,
      subagenthandback: CornerDownLeft,
      taskoutput: CornerDownLeft,
      toolsearch: Search,
      schedulewakeup: Clock,
      spawn_agent: Network,
      send_message: MessageSquare,
      followup_task: MessageSquare,
      wait_agent: Clock,
      wait: Clock,
    } as Record<string, typeof Circle>
  )[name?.toLowerCase() ?? ""];
  const Icon =
    namedIcon ??
    (
      {
        read: FileCode2,
        skill: BookOpen,
        write: FilePlus,
        edit: Pencil,
        delete: Trash2,
        search: Search,
        fetch: Globe,
        execute: Terminal,
        think: Brain,
      } as Record<string, typeof Circle>
    )[kind] ??
    Circle;
  return <Icon />;
}

export function TraceStep({
  label,
  status,
  description,
  stats,
  icon,
  children,
  detailLabel,
  defaultOpen = false,
}: {
  label: string;
  status?: TraceStatus;
  description?: string;
  /** Shown beside the label, e.g. a diff's +added -removed. */
  stats?: ReactNode;
  icon?: ReactNode;
  children?: ReactNode;
  detailLabel?: string;
  defaultOpen?: boolean;
}) {
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? defaultOpen;
  const line = (
    <TraceLine status={status} className="activity-step">
      {icon && <TraceIcon>{icon}</TraceIcon>}
      <TraceTitle title={label}>{label}</TraceTitle>
      {stats}
      {description && <TraceDescription>{description}</TraceDescription>}
      {status && !description && <span className="sr-only">{status}</span>}
    </TraceLine>
  );
  if (children === undefined) return line;
  return (
    <TraceCollapsible open={open} onOpenChange={setExpanded}>
      <TraceCollapsibleTrigger
        aria-label={detailLabel ?? label}
        aria-description={detailLabel ? label : undefined}
      >
        {line}
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>{children}</TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

export function PlanTrace({ entries }: { entries: unknown[] }) {
  return (
    <TraceCollapsible className="agent-plan" defaultOpen>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon>
            <Check />
          </TraceIcon>
          <TraceTitle>
            Plan ·{" "}
            {entries.filter((p) => record(p).status === "completed").length} of{" "}
            {entries.length}
          </TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Trace>
          {entries.map((entry, i) => {
            const item = record(entry);
            return (
              <TraceStep
                key={i}
                label={str(item.content, str(item.title))}
                status={traceStatus(str(item.status))}
                description={str(item.status).replaceAll("_", " ")}
                icon={item.status === "completed" ? <Check /> : <Circle />}
              />
            );
          })}
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

export function SubagentCard({
  worker,
  onOpen,
}: {
  worker: SubagentRecord;
  onOpen: (id: string) => void;
}) {
  const state = record(worker.state);
  const status = str(state.type, str(state.state, "unknown"));
  const tone = traceStatus(status);
  const indicator =
    tone === "error" ? (
      <CircleAlert />
    ) : tone === "running" ? (
      <ThinkingIndicatorGlyph size={16} state="background" />
    ) : ["idle", "completed"].includes(status) ? (
      <Check />
    ) : tone === "pending" ? (
      <Clock />
    ) : ["cancelled", "canceled", "stopped"].includes(status) ? (
      <X />
    ) : null;
  // Both lines truncate in a narrow column; the title carries the full text.
  const full = worker.description
    ? `${worker.title}\n${worker.description}`
    : worker.title;
  return (
    <button
      type="button"
      className="subagent-card"
      data-status={tone}
      data-worker-state={status}
      title={full}
      onClick={() => onOpen(worker.sessionId)}
      aria-label={`Open ${worker.title} conversation`}
      aria-description={status.replaceAll("_", " ")}
    >
      <span className="subagent-card-body">
        <span className="subagent-card-title">{worker.title}</span>
        {worker.description && (
          <span className="subagent-card-description">
            {worker.description}
          </span>
        )}
      </span>
      {indicator && (
        <span className="subagent-card-indicator" aria-hidden="true">
          {indicator}
        </span>
      )}
    </button>
  );
}
