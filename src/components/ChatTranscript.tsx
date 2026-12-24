import { WakeupTool } from "./WakeupTool";
import { findAdapter } from "@/adapters";
import { Children, Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Clock } from "@/lib/icons";
import { Message, MessageContent } from "./ui/message";
import { Bubble, BubbleContent } from "./ui/bubble";
import { MessageAttachments } from "./MessageAttachments";
import { ThinkingIndicatorGlyph } from "./ui/thinking-indicator";
import { RichText } from "./shared";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "./ui/trace";
import { TraceStep, ToolGlyph, traceStatus } from "./AgentTrace";
import {
  TranscriptRow,
  VirtualTranscriptTurn,
  useTranscriptScroller,
} from "./ChatScroller";
import {
  record,
  type TimelineEntry,
  type Tool,
  type RecordedInteraction,
} from "../lib/protocol";
import type { SubagentRecord } from "../lib/bindings/SubagentRecord";
import type { ScheduledWaitContract } from "../lib/bindings/ScheduledWaitContract";
import "./chat-transcript.css";
import { diffStats } from "../lib/file-diff";
import { estimateTurnHeight } from "../lib/transcript-height";
import {
  toolActivityKind,
  toolActivityLabel,
  toolFileChanges,
  matchesScheduledTool,
  wakeupPresentation,
} from "../lib/tool-presentation";

type ActivityEntry =
  | Extract<TimelineEntry, { type: "tool" }>
  | Extract<TimelineEntry, { type: "message" }>;
type TranscriptGroup =
  | { type: "message"; entry: Extract<TimelineEntry, { type: "message" }> }
  | { type: "subagent"; entry: Extract<TimelineEntry, { type: "subagent" }> }
  | { type: "activity"; id: string; entries: ActivityEntry[] };

// Keep prose in its original position; only adjacent tools and reasoning fold
// together. A streaming update keeps the first entry's key and disclosure state.
export function groupActivity(entries: TimelineEntry[]): TranscriptGroup[] {
  const groups: TranscriptGroup[] = [];
  for (const entry of entries) {
    if (entry.type === "subagent") {
      groups.push({ type: "subagent", entry });
      continue;
    }
    if (entry.type === "message" && entry.message.role !== "thought") {
      groups.push({ type: "message", entry });
      continue;
    }
    const previous = groups.at(-1);
    if (previous?.type === "activity") previous.entries.push(entry);
    else
      groups.push({
        type: "activity",
        id: entry.type === "tool" ? entry.tool.id : entry.message.id,
        entries: [entry],
      });
  }
  return groups;
}

function Activity({
  entries,
  renderTool,
  active = false,
  reasoning = false,
  timer,
  scheduledWait,
  endedBefore,
  streamingId,
  animateFirstChunk,
  expanded: savedExpanded,
  onExpandedChange,
}: {
  entries: ActivityEntry[];
  renderTool: (tool: Tool) => ReactNode;
  active?: boolean;
  reasoning?: boolean;
  timer?: Tool;
  scheduledWait?: ScheduledWaitContract;
  endedBefore?: number;
  streamingId?: string;
  animateFirstChunk?: boolean;
  expanded?: boolean;
  onExpandedChange?: (open: boolean) => void;
}) {
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const timeLeft = useScheduleCountdown(
    timer?.timestamp,
    scheduledWait?.kind === "blocking_timer"
      ? record(timer?.rawInput)[scheduledWait.secondsField]
      : undefined,
  );
  const tools = entries.flatMap((entry) =>
    entry.type === "tool" ? [entry.tool] : [],
  );
  const toolsRunning = tools.some(toolIsActive);
  const running = active || toolsRunning;
  const thinking = reasoning ? entries.at(-1) : undefined;
  const open = savedExpanded ?? expanded ?? running;
  const duration = activityDuration(entries, endedBefore);
  const heading = timer
    ? "Waiting for timer"
    : running
      ? "Working..."
      : duration === null
        ? "Worked"
        : `Worked for ${formatWorkDuration(duration)}`;
  return (
    <TraceCollapsible
      className="transcript-activity"
      open={open}
      onOpenChange={onExpandedChange ?? setExpanded}
    >
      <TraceCollapsibleTrigger aria-label={heading}>
        <TraceLine status={running && !timer ? "running" : undefined}>
          {running && (
            <TraceIcon>
              {timer ? <Clock /> : <ThinkingIndicatorGlyph size={16} />}
            </TraceIcon>
          )}
          <TraceTitle>{heading}</TraceTitle>
          {/* Everything this block changed, without opening it. */}
          <DiffStat tools={tools} />
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Trace>
          {entries.map((entry, index) => {
            if (entry.type === "tool") {
              const wakeup = wakeupPresentation(entry.tool, scheduledWait);
              if (wakeup)
                return (
                  <WakeupTool key={entry.tool.id} tool={entry.tool} wakeup={wakeup} />
                );
              return (
                <TraceStep
                  key={entry.tool.id}
                  label={
                    (entry.tool === timer && timeLeft) ||
                    toolActivityLabel(entry.tool)
                  }
                  icon={
                    <ToolGlyph
                      kind={toolActivityKind(entry.tool)}
                      name={entry.tool.name || entry.tool.title}
                    />
                  }
                  status={traceStatus(
                    entry.tool.status,
                    entry.tool.workCompletedAt !== undefined,
                  )}
                  description={
                    entry.tool.status === "interrupted"
                      ? "Interrupted"
                      : undefined
                  }
                  stats={<DiffStat tools={[entry.tool]} />}
                  detailLabel="View details"
                >
                  {renderTool(entry.tool)}
                </TraceStep>
              );
            }
            return (
              <TraceStep
                key={entry.message.id}
                label={
                  entry === thinking
                    ? "Thinking…"
                    : thoughtLabel(entry.message, entries[index + 1], endedBefore)
                }
                icon={
                  entry === thinking ? (
                    <ThinkingIndicatorGlyph size={16} state="reasoning" />
                  ) : undefined
                }
                status={entry === thinking ? "running" : undefined}
                detailLabel="View reasoning"
                defaultOpen={entry === thinking}
              >
                <RichText
                  text={entry.message.text}
                  streaming={streamingId === entry.message.id}
                  animateFirstChunk={
                    animateFirstChunk && streamingId === entry.message.id
                  }
                />
              </TraceStep>
            );
          })}
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** "+added -removed" for the files tools changed, in the diff header's colors. */
function DiffStat({ tools }: { tools: Tool[] }) {
  let added = 0;
  let removed = 0;
  for (const tool of tools)
    for (const file of toolFileChanges(tool)) {
      const side = (value: unknown) =>
        typeof value === "string" || value === null ? value : undefined;
      const stats = diffStats(side(file.oldText), side(file.newText));
      added += stats.added;
      removed += stats.removed;
    }
  if (!added && !removed) return null;
  return (
    <span
      aria-hidden
      className="flex shrink-0 gap-1.5 text-xs tabular-nums"
    >
      <span dir="ltr" className="text-success">+{added}</span>
      <span dir="ltr" className="text-destructive">-{removed}</span>
    </span>
  );
}

// Thinking ends when its last chunk lands, or when the next step begins.
function thoughtLabel(
  message: { timestamp?: number; updatedAt?: number; workCompletedAt?: number },
  next?: ActivityEntry,
  endedBefore?: number,
) {
  const start = message.timestamp;
  if (start === undefined) return "Thought";
  const nextStart = next
    ? next.type === "tool"
      ? next.tool.timestamp
      : next.message.timestamp
    : undefined;
  // workCompletedAt is the whole turn's end, shared by every step, so it only
  // stands in for the last thought, which has no next step; the next prose
  // segment (endedBefore) closes it earlier.
  const closedAt =
    nextStart === undefined && message.workCompletedAt !== undefined
      ? endedBefore === undefined
        ? message.workCompletedAt
        : Math.min(message.workCompletedAt, endedBefore)
      : undefined;
  const end = Math.max(
    start,
    message.updatedAt ?? start,
    nextStart ?? start,
    closedAt ?? start,
  );
  const elapsed = end - start;
  if (elapsed < 1000) return `Thought for ${Math.round(elapsed)}ms`;
  // Two significant figures under a minute: 1.2s, 12s, 43s.
  const seconds = Number((elapsed / 1000).toPrecision(2));
  return `Thought for ${seconds < 60 ? `${seconds}s` : formatWorkDuration(elapsed)}`;
}

// Use recorded event times so reopening a chat doesn't restart its timer.
// The next prose segment closes an earlier block of adjacent activity.
function activityDuration(entries: ActivityEntry[], endedBefore?: number) {
  const values = entries.map((entry) =>
    entry.type === "tool" ? entry.tool : entry.message,
  );
  const starts = values.flatMap((value) =>
    value.timestamp === undefined ? [] : [value.timestamp],
  );
  if (!starts.length) return null;
  const start = Math.min(...starts);
  const end = Math.max(
    start,
    ...values.map(
      (value) =>
        value.workCompletedAt ?? value.updatedAt ?? value.timestamp ?? start,
    ),
  );
  return Math.max(
    0,
    (endedBefore === undefined ? end : Math.min(end, endedBefore)) - start,
  );
}

function formatWorkDuration(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 1) return `${Math.round(milliseconds)}ms`;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return `${minutes}m${seconds % 60 ? ` ${seconds % 60}s` : ""}`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`;
}

function activeStreamMessage(entries: TimelineEntry[], working: boolean) {
  if (!working) return undefined;
  const last = entries.at(-1);
  if (
    last?.type !== "message" ||
    (last.message.role !== "assistant" && last.message.role !== "thought") ||
    last.message.planReview ||
    last.message.workCompletedAt !== undefined
  )
    return undefined;
  return last.message;
}

function toolIsActive(tool: Tool) {
  return (
    tool.workCompletedAt === undefined &&
    (tool.status === "pending" || tool.status === "in_progress")
  );
}

function activeTool(entries: TimelineEntry[]): Tool | undefined {
  // Prose can arrive while a tool is still running.
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry.type === "message" && entry.message.role === "user") break;
    if (entry.type === "tool" && toolIsActive(entry.tool)) return entry.tool;
  }
}

function useRecentOutput(message: ReturnType<typeof activeStreamMessage>) {
  const lastChunk = message?.updatedAt ?? message?.timestamp;
  // Providers can pause between chunks without sending an end marker.
  const gracePeriod = message?.role === "thought" ? 5000 : 2000;
  const deadline = lastChunk === undefined ? 0 : lastChunk + gracePeriod;
  const [expired, setExpired] = useState(0);
  useEffect(() => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    const timeout = window.setTimeout(() => setExpired(deadline), remaining);
    return () => window.clearTimeout(timeout);
  }, [deadline]);
  return deadline !== expired && deadline > Date.now();
}

function useScheduleCountdown(startedAt: number | undefined, duration: unknown) {
  const deadline =
    startedAt !== undefined &&
    Number.isFinite(startedAt) &&
    typeof duration === "number" &&
    Number.isFinite(duration) &&
    duration >= 0
      ? startedAt + duration * 1000
      : undefined;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (deadline === undefined) return;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      if (current >= deadline) window.clearInterval(interval);
    };
    const interval = window.setInterval(tick, 1000);
    tick();
    return () => window.clearInterval(interval);
  }, [deadline]);

  if (deadline === undefined || startedAt === undefined) return;
  const remaining = Math.max(
    0,
    Math.ceil((deadline - Math.max(startedAt, now)) / 1000),
  );
  const minutes = Math.floor(remaining / 60);
  const seconds = String(remaining % 60).padStart(2, "0");
  return `${minutes}:${seconds} left`;
}

export function ChatTranscript({
  entries,
  providerId,
  renderTool,
  renderPlan,
  renderSubagent,
  working = false,
  children,
}: {
  entries: TimelineEntry[];
  providerId?: string;
  renderTool: (tool: Tool) => ReactNode;
  renderPlan?: (interaction: RecordedInteraction) => ReactNode;
  renderSubagent?: (worker: SubagentRecord) => ReactNode;
  working?: boolean;
  children?: ReactNode;
}) {
  const adapter = providerId ? findAdapter(providerId) : undefined;
  const hiddenToolTitles: readonly string[] = adapter?.behavior.hiddenToolTitles ?? [];
  const visibleEntries = hiddenToolTitles.length
    ? entries.filter((entry) => entry.type !== "tool" || !hiddenToolTitles.includes(entry.tool.title))
    : entries;
  const groups = groupActivity(visibleEntries);
  const [expandedMessages, setExpandedMessages] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedActivities, setExpandedActivities] = useState<
    Record<string, boolean>
  >({});
  const toggleMessage = (id: string) => {
    setExpandedMessages((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  // The scroller considers an unhandled anchor a newly submitted turn, even
  // when a historical row remounts after scrolling back into view.
  // Keep automatic anchoring on the latest live user turn; history opens
  // at the bottom and all rows retain stable message IDs.
  const historyUsers = useRef(
    new Set(
      entries.flatMap((entry) =>
        entry.type === "message" && entry.message.role === "user"
          ? [entry.message.id]
          : [],
      ),
    ),
  );
  const latestUser = [...entries]
    .reverse()
    .find((entry) => entry.type === "message" && entry.message.role === "user");
  const streamingMessage = activeStreamMessage(visibleEntries, working);
  const streamingId = streamingMessage?.id;
  // Existing text on open should be readable immediately.
  const initialStreamId = useRef(streamingId);
  const animateFirstChunk = streamingId !== initialStreamId.current;
  const receivingOutput = useRecentOutput(streamingMessage);
  const reasoning = receivingOutput && streamingMessage?.role === "thought";
  const responding = receivingOutput && streamingMessage?.role === "assistant";
  const runningTool =
    working && !reasoning ? activeTool(visibleEntries) : undefined;
  const scheduledWait = adapter?.descriptor.scheduledWait;
  const timer =
    scheduledWait?.kind === "blocking_timer" &&
    runningTool &&
    matchesScheduledTool(runningTool, scheduledWait.toolName)
      ? runningTool
      : undefined;
  const workingWithoutOutput = working && !receivingOutput && !runningTool;
  const inScroller = useTranscriptScroller();
  const Container = inScroller ? Fragment : "div";
  const rows = groups.map((group, index) => {
    const next = groups[index + 1];
    if (group.type === "activity") {
      const last = index === groups.length - 1;
      const ownsTimer =
        timer && group.entries.some(
          (entry) => entry.type === "tool" && entry.tool === timer,
        );
      return (
        <TranscriptRow key={group.id} id={`activity:${group.id}`}>
          <Activity
            entries={group.entries}
            renderTool={renderTool}
            active={last && (reasoning || workingWithoutOutput)}
            reasoning={last && reasoning}
            timer={ownsTimer ? timer : undefined}
            scheduledWait={scheduledWait}
            streamingId={streamingId}
            animateFirstChunk={animateFirstChunk}
            expanded={expandedActivities[group.id]}
            onExpandedChange={(open) =>
              setExpandedActivities((previous) => ({
                ...previous,
                [group.id]: open,
              }))
            }
            endedBefore={
              next?.type === "message"
                ? next.entry.message.timestamp
                : undefined
            }
          />
        </TranscriptRow>
      );
    }
    if (group.type === "subagent") {
      const worker = group.entry.worker;
      return (
        <TranscriptRow
          key={`subagent:${worker.sessionId}`}
          id={`subagent:${worker.sessionId}`}
        >
          {renderSubagent?.(worker)}
        </TranscriptRow>
      );
    }
    const message = group.entry.message;
    if (message.planReview && renderPlan)
      return (
        <TranscriptRow key={message.id} id={`message:${message.id}`}>
          {renderPlan(message.planReview)}
        </TranscriptRow>
      );
    const expanded = expandedMessages.has(message.id);
    const attachments = message.attachments ?? [];
    const images = attachments.filter((file) => file.mimeType.startsWith("image/"));
    const documents = attachments.filter((file) => !file.mimeType.startsWith("image/"));
    const hasBody =
      message.text.trim().length > 0 ||
      !!message.label ||
      message.role === "system";
    const content = (
      <Message
        key={message.id}
        align={message.role === "user" ? "end" : "start"}
        className={`transcript-message transcript-${message.role}`}
        aria-label={
          message.label ??
          (message.role === "user"
            ? "Your message"
            : message.role === "system"
              ? "Parent relay"
              : "Assistant message")
        }
      >
        <MessageContent>
          {images.length > 0 && <MessageAttachments files={images} />}
          {hasBody && <Bubble
            align={message.role === "user" ? "end" : "start"}
            variant={message.role === "user" ? "muted" : "ghost"}
          >
            <BubbleContent title={message.role === "user" ? message.text : undefined}
              {...(message.role === "user"
                ? {
                    role: "button",
                    tabIndex: 0,
                    "aria-label": expanded
                      ? "Collapse message"
                      : "Expand message",
                    "aria-expanded": expanded,
                    "data-expanded": expanded,
                    onClick: (event) => {
                      // Links, attachments, code controls, and text selection
                      // keep their own interactions instead of toggling.
                      if (
                        (event.target as Element).closest(
                          "a, button, input, [role='button']",
                        ) !== event.currentTarget ||
                        window.getSelection()?.toString()
                      )
                        return;
                      toggleMessage(message.id);
                    },
                    onKeyDown: (event) => {
                      if (
                        event.target !== event.currentTarget ||
                        (event.key !== "Enter" && event.key !== " ")
                      )
                        return;
                      event.preventDefault();
                      toggleMessage(message.id);
                    },
                  }
                : {})}
            >
              {(message.label || message.role === "system") && (
                <small className="transcript-message-label">
                  {message.label ?? "Parent relay"}
                </small>
              )}
              <RichText
                text={message.text}
                commandRanges={
                  message.role === "user" ? message.commandRanges : undefined
                }
                streaming={streamingId === message.id}
                animateFirstChunk={
                  animateFirstChunk && streamingId === message.id
                }
              />
            </BubbleContent>
          </Bubble>}
          {documents.length > 0 && <MessageAttachments files={documents} />}
        </MessageContent>
      </Message>
    );
    return message.role === "user" ? (
      content
    ) : (
      <TranscriptRow key={message.id} id={`message:${message.id}`}>
        {content}
      </TranscriptRow>
    );
  });
  // Each user turn owns its responses, so native sticky positioning ends at
  // the next turn. The scroller still measures a stable, normal-flow turn row.
  const turns: {
    id: string;
    user?: Extract<TimelineEntry, { type: "message" }>["message"];
    groups: TranscriptGroup[];
    rows: ReactNode[];
  }[] = [];
  // A project can start with a working indicator, tools or a greeting.
  // Give these the same response column without a sticky prompt.
  const first = groups[0];
  const startsWithPrompt = first?.type === "message" && first.entry.message.role === "user";
  if (!startsWithPrompt && (first || working || Children.toArray(children).length)) {
    turns.push({ id: "leading-activity", groups: [], rows: [] });
  }
  groups.forEach((group, index) => {
    if (group.type === "message" && group.entry.message.role === "user") {
      turns.push({
        id: `message:${group.entry.message.id}`,
        user: group.entry.message,
        groups: [],
        rows: [],
      });
    }
    const current = turns.at(-1)!;
    current.groups.push(group);
    current.rows.push(rows[index]);
  });
  const hasActiveOutput =
    responding || (workingWithoutOutput && groups.at(-1)?.type !== "activity");
  const hasTrailing = hasActiveOutput || Children.toArray(children).length > 0;
  const trailing = (
    <>
      {hasActiveOutput && (
        <TranscriptRow key="active-output" id="active-output">
          <div className="transcript-activity">
            <TraceLine role="status" className="py-1">
              <TraceIcon>
                <ThinkingIndicatorGlyph size={16} />
              </TraceIcon>
              <TraceTitle>{responding ? "Responding…" : "Working..."}</TraceTitle>
            </TraceLine>
          </div>
        </TranscriptRow>
      )}
      {children}
    </>
  );
  return (
    <Container {...(inScroller ? {} : { className: "chat-transcript" })}>
      {turns.map((turn, index) => {
        const last = index === turns.length - 1;
        const unanswered =
          !!turn.user && turn.rows.length <= 1 && (!last || !hasTrailing);
        return (
          <VirtualTranscriptTurn
            key={turn.id}
            id={turn.id}
            live={last}
            user={!!turn.user}
            className={unanswered ? "transcript-turn-unanswered" : undefined}
            estimateHeight={() =>
              estimateTurnHeight(
                turn.groups,
                expandedMessages,
                expandedActivities,
              )
            }
            anchor={
              !!turn.user &&
              latestUser?.type === "message" &&
              latestUser.message.id === turn.user.id &&
              !historyUsers.current.has(turn.user.id)
            }
          >
            {turn.user && (
              <div className="transcript-prompt-header">{turn.rows[0]}</div>
            )}
            <div className="transcript-responses">
              {turn.user ? turn.rows.slice(1) : turn.rows}
              {last && trailing}
            </div>
          </VirtualTranscriptTurn>
        );
      })}
    </Container>
  );
}
