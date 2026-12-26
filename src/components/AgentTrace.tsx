import { recordedBehaviors } from "@/adapters";
import type { ToolIconKind } from "@/adapters/contract";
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
const toolIcons: Record<ToolIconKind, typeof Circle> = {
  write: FilePlus,
  edit: Pencil,
  skill: BookOpen,
  code: Code,
  integration: PlugZap,
  worker: Network,
  handoff: CornerDownLeft,
  result: CornerDownLeft,
  search: Search,
  message: MessageSquare,
  wait: Clock,
};

export function ToolGlyph({ kind, name }: { kind: string; name?: string }) {
  const toolName = name?.toLowerCase() ?? "";
  const declaredIcon = recordedBehaviors.map(({ tools }) => tools.icons[toolName]).find(Boolean);
  const namedIcon = (
    {
      write: FilePlus,
      write_file: FilePlus,
      edit: Pencil,
      edit_file: Pencil,
      multiedit: Pencil,
      bash: Terminal,
      shell: Terminal,
      agent: Network,
      subagent: Network,
      wait: Clock,
    } as Record<string, typeof Circle>
  )[toolName];
  const Icon =
    (declaredIcon && toolIcons[declaredIcon]) ?? namedIcon ??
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
      {/* WebKit paints the ellipsis over the last glyphs when a truncated
          line holds collapsed newlines, so show multi-line commands on one
          line; the tooltip keeps the original. */}
      <TraceTitle title={label}>{label.replace(/\s+/g, " ").trim()}</TraceTitle>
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

export function PlanTrace({
  entries,
  taskTitle,
  ...disclosure
}: { entries: unknown[]; taskTitle?: string } & (
  | { open?: undefined }
  | { open: boolean; onOpenChange: (open: boolean) => void }
)) {
  const completed = entries.filter((p) => record(p).status === "completed").length;
  return (
    <TraceCollapsible className="agent-plan" defaultOpen {...disclosure}>
      <TraceCollapsibleTrigger
        aria-label={taskTitle ? `Plan for ${taskTitle}, ${completed} of ${entries.length} complete` : undefined}
      >
        <TraceLine>
          <TraceIcon>
            <Check />
          </TraceIcon>
          <TraceTitle>
            Plan · {completed} of {entries.length}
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
  current,
}: {
  worker: Pick<SubagentRecord, "title" | "sessionId" | "description" | "state">;
  onOpen?: (id: string) => void;
  current?: boolean;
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
      disabled={!onOpen}
      aria-current={current || undefined}
      onClick={() => onOpen?.(worker.sessionId)}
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
