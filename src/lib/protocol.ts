import { isRecordedAsyncQuestion, recordedBehaviors } from "@/adapters";
import {
  commandList,
  commandRanges,
  type AvailableCommand,
  type CommandRange,
} from "./commands";
import type { SessionEvent } from "./bindings/SessionEvent";
import type { SubagentRecord } from "./bindings/SubagentRecord";
export type ConfigValue = { value: string; name: string; description?: string };
export type ConfigOption = {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: "select" | "boolean";
  currentValue: string | boolean;
  options?: (
    ConfigValue | { group: string; name: string; options: ConfigValue[] }
  )[];
};
export type Tool = {
  id: string;
  sequence: number;
  sessionId: string;
  title: string;
  status: string;
  kind: string;
  content: unknown[];
  name?: string;
  description?: string;
  command?: string;
  locations?: { path: string; line?: number }[];
  providerResponse?: Record<string, unknown>;
  rawInput: unknown;
  rawOutput: unknown;
  timestamp?: number;
  updatedAt?: number;
  turn?: number;
  workCompletedAt?: number;
};
function mergeAttachmentPreviews(
  existing: NonNullable<Message["attachments"]>,
  incoming: NonNullable<Message["attachments"]>,
) {
  const merged = [...existing];
  for (const image of incoming) {
    const index = merged.findIndex(
      (file) => !file.previewUrl && file.mimeType === image.mimeType && file.size === image.size,
    );
    if (index >= 0) merged[index] = { ...merged[index], ...image };
    else merged.push(image);
  }
  return merged;
}

export type RecordedInteraction = Interaction & {
  sequence: number;
  timestamp: number;
  childId?: string;
  prompt?: { id: string; text: string; occurrence: number };
  status: "pending" | "answered" | "interrupted";
  result?: unknown;
};
const messageToWorkerLabel = "Message to worker";

export type Message = {
  planReview?: RecordedInteraction;
  attachments?: {
    name: string;
    mimeType: string;
    size: number;
    previewUrl?: string;
    previewSource?: string;
  }[];
  commandRanges?: CommandRange[];
  id: string;
  streamId: string;
  sequence: number;
  role: "user" | "assistant" | "thought" | "system";
  text: string;
  label?: string;
  authored?: boolean;
  authorSessionId?: string;
  childId?: string;
  timestamp: number;
  updatedAt?: number;
  turn?: number;
  workCompletedAt?: number;
};
export type Interaction = {
  id: string | number;
  method: string;
  params: Record<string, unknown>;
};
export type ToolTerminalOutput = {
  output: string;
  truncated: boolean;
  exitCode?: number;
};
export type Transcript = {
  replayOrdering?: Record<string, {sequence: number; timestamp?: number}>;
  commands: AvailableCommand[];
  childCommands: Record<string, AvailableCommand[]>;
  trimmed: boolean;
  messages: Message[];
  tools: Record<string, Tool>;
  terminals: Record<string, ToolTerminalOutput>;
  replayMessageIds?: string[];
  replayActiveMessageIds?: string[];
  replayToolIds?: string[];
  replayToolDetails: Record<
    string,
    Pick<
      Tool,
      | "content"
      | "rawInput"
      | "name"
      | "description"
      | "command"
      | "locations"
      | "providerResponse"
    >
  >;
  attachmentMetadata: {
    text: string;
    childId?: string;
    attachments: NonNullable<Message["attachments"]>;
  }[];
  children: Record<string, SubagentRecord>;
  /** Where each worker was first announced, so its card keeps its place. */
  childSequences?: Record<string, number>;
  requests: Interaction[];
  interactions: RecordedInteraction[];
  plan: unknown[];
  diagnostics: string[];
  lastSequence: number;
  turn: number;
  childTurns: Record<string, number>;
  authMethods: { id: string; name: string; description?: string }[];
};
export const record = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
// ACP tool content wraps image blocks; some providers send them directly.
export function toolImageSource(value: unknown): string | undefined {
  const block = record(value);
  const image = block.type === "content" ? record(block.content) : block;
  // A provider can declare image resource filenames as a MIME fallback.
  if (
    image.type === "resource_link" &&
    typeof image.uri === "string" &&
    image.uri.length > 0 &&
    (/^image\/[a-z0-9.+-]+$/i.test(str(image.mimeType)) ||
      recordedBehaviors.some(({ tools }) => tools.imageResourceFilename?.test(String(image.uri))))
  ) {
    return image.uri;
  }
  if (
    image.type === "image" &&
    typeof image.mimeType === "string" &&
    /^image\/[a-z0-9.+-]+$/i.test(image.mimeType) &&
    typeof image.data === "string" &&
    image.data.length > 0
  ) {
    return `data:${image.mimeType};base64,${image.data}`;
  }
}
export const str = (v: unknown, fallback = ""): string =>
  typeof v === "string" ? v : fallback;
export const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
function isRecordedWorkerHistory(source: unknown) {
  return typeof source === "string" &&
    recordedBehaviors.some(({ replay }) => source === replay.workerHistorySource);
}
const persistentQuestion = (request: Interaction) =>
  request.method === "elicitation/create" &&
  isRecordedAsyncQuestion(record(request.params._meta));
export const sameWorker = (candidate: string | undefined, worker: string) =>
  candidate === worker ||
  (candidate?.startsWith(`${worker}:generation:`) === true &&
    /^\d+$/.test(candidate.slice(`${worker}:generation:`.length)));
export const emptyTranscript = (): Transcript => ({
  commands: [],
  childCommands: {},
  trimmed: false,
  messages: [],
  tools: {},
  terminals: {},
  replayMessageIds: [],
  replayActiveMessageIds: [],
  replayToolIds: [],
  replayToolDetails: {},
  attachmentMetadata: [],
  children: {},
  requests: [],
  interactions: [],
  plan: [],
  diagnostics: [],
  lastSequence: 0,
  turn: 0,
  childTurns: {},
  authMethods: [],
});
export function options(v: unknown): ConfigOption[] {
  return array(v).filter((x) =>
    ["select", "boolean"].includes(str(record(x).type)),
  ) as ConfigOption[];
}
export function values(option: ConfigOption): ConfigValue[] {
  return (option.options ?? []).flatMap((v) =>
    "group" in v ? v.options : [v],
  );
}
function workerCapabilitiesPatch(previous: unknown, next: unknown): SubagentRecord["capabilities"] {
  const owned = Object.fromEntries(Object.entries(record(previous)).filter(([key]) => key.startsWith("harbor")));
  return (Object.keys(owned).length ? { ...record(next), ...owned } : next) as SubagentRecord["capabilities"];
}
export function reduceEvent(
  previous: Transcript,
  event: SessionEvent,
): Transcript {
  if (event.sequence <= previous.lastSequence) return previous;
  let t = { ...previous, lastSequence: event.sequence };
  const p = record(event.payload);
  const targetChild = str(p.childId) || undefined;
  const interruptInteractions = (
    matches: (entry: RecordedInteraction) => boolean,
  ) => {
    t.interactions = t.interactions.map((entry) =>
      entry.status === "pending" && matches(entry)
        ? { ...entry, status: "interrupted" }
        : entry,
    );
  };
  const setTerminalOutput = (
    id: string,
    output: string,
    exitCode: unknown,
    truncated = false,
  ) => {
    t.terminals = Object.fromEntries(
      Object.entries({
        ...t.terminals,
        [id]: {
          output: output.slice(-32768),
          truncated: truncated || output.length > 32768,
          exitCode:
            typeof exitCode === "number" ? exitCode : t.terminals[id]?.exitCode,
        },
      }).slice(-100),
    );
  };
  if (event.kind === "tool_terminal" && typeof p.terminalId === "string") {
    setTerminalOutput(
      p.terminalId,
      str(p.output),
      record(p.exitStatus).exitCode,
      p.truncated === true,
    );
  }
  if (event.kind === "child_history_reset" && targetChild) {
    interruptInteractions((entry) => entry.childId === targetChild);
    const capabilities = record(t.children[targetChild]?.capabilities);
    if (capabilities.harborViaParent === true && capabilities.harborHistoryLoaded === true) {
      // Native continuation records human input in the parent rather than as a
      // child user message. Reconcile the native snapshot with Harbor's existing
      // conversation so those messages and their chronology survive reconnects.
      t.replayMessageIds = [...new Set([...(t.replayMessageIds ?? []), ...t.messages.filter((m) => m.childId === targetChild).map((m) => JSON.stringify([m.childId, m.role, m.streamId]))])];
      t.replayToolIds = Object.entries(t.tools).filter(([, tool]) => tool.sessionId === targetChild).map(([id]) => id);
    } else {
      t.messages = t.messages.filter((m) => m.childId !== targetChild);
      t.tools = Object.fromEntries(Object.entries(t.tools).filter(([, tool]) => tool.sessionId !== targetChild));
    }
  }

  if (
    targetChild &&
    t.children[targetChild] &&
    ["child_connected", "child_disconnected", "child_status"].includes(
      event.kind,
    )
  ) {
    const old = t.children[targetChild];
    t.children = {
      ...t.children,
      [targetChild]: {
        ...old,
        ...(event.kind === "child_status"
          ? { state: { type: str(p.state), error: str(p.error) } }
          : event.kind === "child_disconnected"
            ? { state: { type: "unknown" } }
            : {}),
        capabilities: {
          ...record(old.capabilities),
          ...(event.kind === "child_connected"
            ? { harborViaParent: p.viaParent === true, harborHistoryLoaded: p.historyLoaded === true, harborHistoryDirty: false, ...(Array.isArray(p.configOptions) && !record(old.capabilities).harborConfigOptions ? { harborConfigOptions: p.configOptions } : {}) }
            : {}),
          harborConnected:
            event.kind === "child_connected"
              ? true
              : event.kind === "child_disconnected"
                ? false
                : record(old.capabilities).harborConnected === true,
        },
      },
    };
    if (event.kind === "child_connected") {
      t.replayMessageIds = t.replayMessageIds?.filter((key) => JSON.parse(key)[0] !== targetChild);
      t.replayActiveMessageIds = t.replayActiveMessageIds?.filter((key) => JSON.parse(key)[0] !== targetChild);
      t.replayToolIds = t.replayToolIds?.filter((id) => t.tools[id]?.sessionId !== targetChild);
    }
    if (event.kind === "child_disconnected")
      t.childCommands = { ...t.childCommands, [targetChild!]: [] };
    if (event.kind === "child_disconnected")
      interruptInteractions((entry) => entry.childId === targetChild);
    if (event.kind === "child_disconnected")
      t.requests = t.requests.filter(
        (r) => str(r.params.sessionId) !== targetChild,
      );
  }
  if (event.kind === "history_reset") {
    const keepSubagents = !p.preserveAuthored || p.preserveSubagents;
    return {
      ...emptyTranscript(),
      lastSequence: event.sequence,
      authMethods: t.authMethods,
      // Request/answer events remain authoritative when native history is replayed.
      interactions: t.interactions.map((entry) =>
        !entry.childId &&
        entry.status === "pending" &&
        !persistentQuestion(entry)
          ? { ...entry, status: "interrupted" }
          : entry,
      ),
      requests: t.requests.filter(
        (request) =>
          persistentQuestion(request) || !!str(request.params._harborChildId),
      ),
      commands: t.commands,
      childCommands: t.childCommands,
      // Terminal snapshots belong to persisted calls, including provider replays.
      terminals: t.terminals,
      attachmentMetadata: t.attachmentMetadata,
      // Parent replay cannot replace a child's independently imported history.
      // Only an explicit child replay resets that conversation.
      replayOrdering: p.preserveAuthored ? Object.fromEntries([...t.messages.map(m=>[JSON.stringify([m.childId,m.role,m.streamId]),{sequence:m.sequence,timestamp:m.timestamp}] as const),...Object.values(t.tools).map(tool=>[tool.id,{sequence:tool.sequence,timestamp:tool.timestamp}] as const)]) : undefined,
      // A wiped parent transcript is replayed with new sequences, so a root
      // worker's old event number is no longer a place in the chat. Nested
      // workers stay anchored in the child transcript this reset keeps.
      childSequences: p.preserveAuthored ? t.childSequences : nestedChildSequences(t),
      children: keepSubagents ? t.children : {},
      childTurns: keepSubagents ? t.childTurns : {},
      replayMessageIds: t.messages.filter((m) => !!m.childId).map((m) => JSON.stringify([m.childId, m.role, m.streamId])),
      messages: t.messages.filter((m) => m.childId ? keepSubagents : p.preserveAuthored && m.authored),
      tools: Object.fromEntries(
        Object.entries(t.tools).filter(
          ([, tool]) => !!t.children[tool.sessionId],
        ),
      ),
      // Providers may replay receipts without original presentation details.
      // Keep details off the timeline until that exact call is replayed.
      replayToolDetails: Object.fromEntries(
        Object.entries({
          ...t.replayToolDetails,
          ...Object.fromEntries(
            Object.entries(t.tools).map(([id, tool]) => [
              id,
              {
                content: tool.content,
                rawInput: tool.rawInput,
                name: tool.name,
                description: tool.description,
                command: tool.command,
                locations: tool.locations,
                providerResponse: tool.providerResponse,
              },
            ]),
          ),
        }),
      ),
    };
  }
  if (event.kind === "connected") {
    t.replayToolDetails = {};
    t.replayMessageIds = [];
    t.replayActiveMessageIds = [];
    t.replayToolIds = [];
    t.children = Object.fromEntries(
      Object.entries(t.children).map(([id, child]) => [
        id,
        {
          ...child,
          capabilities: {
            ...record(child.capabilities),
            harborConnected: false,
          },
        },
      ]),
    );
  }
  const append = (
    role: Message["role"],
    text: string,
    childId?: string,
    messageId?: string,
    label?: string,
  ) => {
    const attachments: NonNullable<Message["attachments"]> = [];
    // Some ACP adapters replay attached images as Markdown data links. Extract
    // their image source before the text limit can cut the link into raw base64.
    if (role === "user") {
      text = text.replace(
        /!?\[([^\]\n]*)\]\(data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\r\n]+)\)/gi,
        (_link, name: string, mimeType: string, data: string) => {
          const bytes = data.replace(/[\r\n]/g, "");
          attachments.push({
            name: name && name !== "@image" ? name : "Image",
            mimeType,
            previewUrl: `data:${mimeType};base64,${bytes}`,
            size:
              Math.floor((bytes.length * 3) / 4) -
              (bytes.match(/=+$/)?.[0].length ?? 0),
          });
          return "";
        },
      );
      if (attachments.length) text = text.trim();
    }
    const messageTurn = childId ? (t.childTurns[childId] ?? 0) : t.turn;
    const streamId = messageId ?? `${childId ?? "root"}:${role}:${messageTurn}`;
    const replayKey = JSON.stringify([childId, role, streamId]);
    if (childId && messageId && t.replayMessageIds?.includes(replayKey)) {
      t.replayMessageIds = t.replayMessageIds.filter((key) => key !== replayKey);
      // Native parent history can contain a worker's saved final message. Its
      // first replay chunk replaces that stream; subsequent chunks append normally.
      const previous = t.messages.findIndex((m) => m.childId === childId && m.role === role && m.streamId === streamId);
      if (previous >= 0) {
        t.replayActiveMessageIds = [...(t.replayActiveMessageIds ?? []), replayKey];
        t.messages = t.messages.map((m, index) => index === previous ? { ...m, text } : m);
        return;
      }
    }
    if (childId && messageId && t.replayActiveMessageIds?.includes(replayKey)) {
      t.messages = t.messages.map((m) => m.childId === childId && m.role === role && m.streamId === streamId ? { ...m, text: m.text + text } : m);
      return;
    }
    // Only provider-supplied stable identities can identify a replayed stream.
    // Turn-based fallback IDs are reused after history_reset.
    const restoredOrder=messageId ? t.replayOrdering?.[replayKey] : undefined;
    let lastIndex = t.messages.length - 1;
    while (lastIndex >= 0 && t.messages[lastIndex].childId !== childId)
      lastIndex--;
    const last = t.messages[lastIndex];
    if (attachments.length) {
      const promptText =
        (last?.streamId === streamId && last.role === role ? last.text : "") +
        text;
      const saved = [...t.attachmentMetadata]
        .reverse()
        .find(
          (entry) =>
            entry.childId === childId &&
            entry.text.trim() === promptText.trim(),
        );
      const remaining = [...(saved?.attachments ?? [])];
      for (const attachment of attachments) {
        const index = remaining.findIndex(
          (file) =>
            file.mimeType === attachment.mimeType &&
            file.size === attachment.size,
        );
        if (index >= 0) {
          const [file] = remaining.splice(index, 1);
          if (attachment.name === "Image") attachment.name = file.name;
        }
      }
    }
    // A tool starts a new prose segment. Later tool updates stay at the call's
    // original position and must not split an ongoing text stream.
    const toolBoundary =
      last &&
      Object.values(t.tools).some(
        (tool) =>
          tool.sequence > last.sequence &&
          (childId ? tool.sessionId === childId : !t.children[tool.sessionId]),
      );
    const interactionBoundary =
      last &&
      t.interactions.some(
        (entry) => entry.sequence > last.sequence && entry.childId === childId,
      );
    if (
      last?.streamId === streamId &&
      last.role === role &&
      !toolBoundary &&
      !interactionBoundary
    ) {
      t.messages = t.messages.map((message, index) =>
        index === lastIndex
          ? {
              ...message,
              text: message.text + text,
              ...(attachments.length
                ? {
                    attachments: mergeAttachmentPreviews(message.attachments ?? [], attachments),
                  }
                : {}),
              ...(role === "user"
                ? {
                    commandRanges: commandRanges(
                      message.text + text,
                      childId ? (t.childCommands[childId] ?? []) : t.commands,
                    ),
                  }
                : {}),
              updatedAt: event.timestamp,
            }
          : message,
      );
    } else {
      t.messages = [
        ...t.messages,
        {
          id: `${childId ?? "root"}:${role}:${event.sequence}`,
          streamId,
          sequence: restoredOrder?.sequence ?? event.sequence,
          role,
          text,
          ...(attachments.length ? { attachments } : {}),
          ...(role === "user"
            ? {
                commandRanges: commandRanges(
                  text,
                  childId ? (t.childCommands[childId] ?? []) : t.commands,
                ),
              }
            : {}),
          ...(label ? { label } : {}),
          childId,
          timestamp: restoredOrder?.timestamp ?? event.timestamp,
          updatedAt: event.timestamp,
          turn: messageTurn,
        },
      ];
    }
    // Providers need not echo image bytes. Restore our saved attachment metadata
    // as the replayed prompt text arrives, including images for the lightbox.
    if (role === "user" && event.kind === "session/update") {
      t.messages = t.messages.map((message) => {
        if (
          message.childId !== childId || message.streamId !== streamId ||
          message.role !== role || message.attachments?.length
        ) return message;
        const saved = [...t.attachmentMetadata].reverse().find(
          (entry) => entry.childId === childId && entry.text.trim() === message.text.trim(),
        );
        return saved ? { ...message, attachments: saved.attachments } : message;
      });
    }
  };
  if (event.kind === "worker_message") {
    append("user", str(p.text), undefined, `worker-report:${str(p.reportId)}`, str(p.senderTitle) || "Worker");
    const reportId = t.messages[t.messages.length - 1]?.id;
    t.messages = t.messages.map(m => m.id === reportId ? { ...m, authored: true, authorSessionId: str(p.senderId) } : m);
  }
  if (event.kind === "user_message" || event.kind === "agent_message") {
    if (targetChild)
      t.childTurns = {
        ...t.childTurns,
        [targetChild]: (t.childTurns[targetChild] ?? 0) + 1,
      };
    else t.turn++;
    const authoredStream = event.kind === "agent_message"
      ? `agent-message:${str(p.messageId)}`
      : (p.projectInstructionVersion || t.replayOrdering) ? `user-message:${event.sequence}` : undefined;
    append("user", str(p.text), targetChild, authoredStream, event.kind === "agent_message" ? str(p.label, str(p.senderTitle)) : undefined);
    const authoredId=t.messages.at(-1)?.id;
    t.messages=t.messages.map(m=>m.id===authoredId ? {...m,authored:true,authorSessionId:event.kind==="agent_message" ? str(p.senderId) : undefined} : m);
    if (array(p.attachments).length) {
      const last = t.messages.at(-1)!;
      t.messages = t.messages.map((message) =>
        message === last
          ? {
              ...message,
              attachments: array(p.attachments).map((file) => ({
                name: str(record(file).name),
                mimeType: str(record(file).mimeType),
                size: Number(record(file).size) || 0,
                ...(str(record(file).previewSource) ? { previewSource: str(record(file).previewSource) } : {}),
              })),
            }
          : message,
      );
      t.attachmentMetadata = [
        ...t.attachmentMetadata,
        {
          text: str(p.text),
          childId: targetChild,
          attachments: t.messages.at(-1)!.attachments!,
        },
      ];
    }
  }
  if (event.kind === "parent_relay_chunk" && targetChild)
    append("system", str(p.text), targetChild, str(p.messageId) || undefined);
  if (event.kind === "initialized") {
    t.authMethods = array(p.authMethods).map((v) => {
      const a = record(v);
      return {
        id: str(a.id),
        name: str(a.name),
        description: str(a.description),
      };
    });
  }
  if (event.kind === "request") {
    const request: Interaction = {
      id: p.id as string | number,
      method: str(p.method),
      params: record(p.params),
    };
    const wire = str(request.params.sessionId);
    const childId =
      str(request.params._harborChildId) ||
      (t.children[wire] ? wire : undefined);
    const prompts = t.messages.filter(
      (message) => message.role === "user" && message.childId === childId,
    );
    const prompt = prompts.at(-1);
    t.requests = [
      ...t.requests.filter((entry) => entry.id !== request.id),
      request,
    ];
    // A retransmitted pending ID replaces that request, rather than leaving two
    // actionable cards. IDs may be reused after an answer or a reconnection.
    const previousRequest = t.interactions.find(
      (entry) => entry.status === "pending" && entry.id === request.id,
    );
    t.interactions = [
      ...t.interactions.filter((entry) => entry !== previousRequest),
      {
        ...request,
        sequence: previousRequest?.sequence ?? event.sequence,
        timestamp: previousRequest?.timestamp ?? event.timestamp,
        childId,
        status: "pending" as const,
        ...(prompt
          ? {
              prompt: {
                id: prompt.id,
                text: prompt.text,
                occurrence: prompts.filter(
                  (message) => message.text === prompt.text,
                ).length,
              },
            }
          : {}),
      },
    ];
  }
  if (event.kind === "answered") {
    t.requests = t.requests.filter((request) => request.id !== p.id);
    // Update only the latest occurrence; native request IDs are not global IDs.
    let index = t.interactions.length - 1;
    while (index >= 0 && t.interactions[index].id !== p.id) index--;
    t.interactions = t.interactions.map((entry, i) =>
      i === index ? { ...entry, status: "answered", result: p.result } : entry,
    );
  }
  if (event.kind === "disconnected") {
    interruptInteractions(() => true);
    t.commands = [];
    t.childCommands = {};
    t.requests = [];
    t.tools = Object.fromEntries(
      Object.entries(t.tools).map(([key, tool]) => [
        key,
        ["pending", "in_progress"].includes(tool.status)
          ? { ...tool, status: "interrupted" }
          : tool,
      ]),
    );
    t.children = Object.fromEntries(
      Object.entries(t.children).map(([k, v]) => [
        k,
        {
          ...v,
          state: { type: "unknown" },
          capabilities: { ...record(v.capabilities), harborConnected: false },
        },
      ]),
    );
  }
  if (event.kind === "diagnostic")
    t.diagnostics = [...t.diagnostics, str(p.message)].slice(-100);
  if (event.kind === "turn_complete") {
    interruptInteractions(
      (entry) =>
        !persistentQuestion(entry) &&
        (targetChild ? entry.childId === targetChild : !entry.childId),
    );
    t.messages = t.messages.map((message) =>
      (targetChild ? message.childId === targetChild : !message.childId) &&
      message.workCompletedAt === undefined
        ? { ...message, workCompletedAt: event.timestamp }
        : message,
    );
    t.tools = Object.fromEntries(
      Object.entries(t.tools).map(([id, tool]) => [
        id,
        (targetChild
          ? tool.sessionId === targetChild
          : !t.children[tool.sessionId]) && tool.workCompletedAt === undefined
          ? { ...tool, workCompletedAt: event.timestamp }
          : tool,
      ]),
    );
    if (targetChild)
      t.childTurns = {
        ...t.childTurns,
        [targetChild]: (t.childTurns[targetChild] ?? 0) + 1,
      };
    else t.turn++;
    t.requests = targetChild
      ? t.requests.filter(
          (r) =>
            persistentQuestion(r) || str(r.params.sessionId) !== targetChild,
        )
      : t.requests.filter(
          (r) => persistentQuestion(r) || !!t.children[str(r.params.sessionId)],
        );
  }
  if (event.kind === "session/update") {
    const u = record(p.update);
    const type = str(u.sessionUpdate);
    const reportedWireId = str(p.sessionId);
    const wireId =
      Object.keys(t.children).find((id) => sameWorker(reportedWireId, id)) ??
      reportedWireId;
    const childId = t.children[wireId] ? wireId : undefined;
    if (type === "config_option_update" && childId) {
      const worker = t.children[childId];
      t.children = { ...t.children, [childId]: { ...worker, capabilities: { ...record(worker.capabilities), harborConfigOptions: u.configOptions } as SubagentRecord["capabilities"] } };
    }
    if (type === "available_commands_update") {
      const commands = commandList(u.availableCommands);
      if (childId)
        t.childCommands = { ...t.childCommands, [childId]: commands };
      else t.commands = commands;
    }
    if (
      [
        "agent_message_chunk",
        "user_message_chunk",
        "agent_thought_chunk",
      ].includes(type)
    ) {
      const content = record(u.content);
      if (content.type === "text") {
        const history = record(record(u._meta).harbor);
        // Older persisted imports contain placeholders for unavailable encrypted bodies.
        // Keep real text and receipts; unavailable content has no chat representation.
        if (type === "user_message_chunk" && history.contentUnavailable === true) return t;
        append(
          type === "agent_thought_chunk"
            ? "thought"
            : type === "user_message_chunk"
              ? "user"
              : "assistant",
          str(content.text),
          childId,
          str(u.messageId) || undefined,
          history.sender === "parent" ? "Parent" : undefined,
        );
        if (typeof history.originalSequence==="number" && Number.isFinite(history.originalSequence)) {
          t.messages=t.messages.map(m=>m.childId===childId && m.streamId===u.messageId ? {...m,sequence:history.originalSequence as number,timestamp:typeof history.originalTimestamp==="number" ? history.originalTimestamp : m.timestamp} : m);
        }
        if (childId && isRecordedWorkerHistory(history.source) && history.sender === "parent") {
          const anchor = t.messages.find((m) => m.childId === childId && m.streamId === history.beforeMessageId);
          const nativeTime = typeof history.timestamp === "number" && Number.isFinite(history.timestamp) && history.timestamp > 0 ? history.timestamp : anchor?.timestamp;
          if (nativeTime !== undefined) {
            t.messages = t.messages.map((m) => m.childId === childId && m.streamId === u.messageId ? {...m, timestamp: nativeTime, updatedAt: nativeTime} : m);
          }
          const position = history.position;
          if (anchor && typeof position === "number" && position > 0 && position < 1) {
            t.messages = t.messages.map((m) => m.childId === childId && m.streamId === u.messageId ? {...m, sequence: anchor.sequence - 1 + position, label: "Parent"} : m);
          }
        }
      }
    }
    if (type === "tool_call" || type === "tool_call_update") {
      const id = `${wireId}:${str(u.toolCallId)}`;
      const old = t.tools[id];
      const replayingTool = type === "tool_call" && t.replayToolIds?.includes(id);
      if (replayingTool) t.replayToolIds = t.replayToolIds?.filter((key) => key !== id);
      const meta = record(u._meta);
      const history = record(meta.harbor);
      const providerToolMetadata = recordedBehaviors.flatMap(({ tools }) =>
        tools.responseMetadata === null ? [] : [record(meta[tools.responseMetadata])],
      );
      const providerResponse = providerToolMetadata.map((metadata) => record(metadata.toolResponse));
      const historyAnchor = isRecordedWorkerHistory(history.source) && childId
        ? t.messages.find((m) => m.childId === childId && m.streamId === history.beforeMessageId)
        : undefined;
      const historySequence = historyAnchor && typeof history.position === "number" && history.position > 0 && history.position < 1
        ? historyAnchor.sequence - 1 + history.position
        : event.sequence;
      const terminalInfo = record(meta.terminal_info);
      const terminalDelta = record(
        meta.terminal_output ?? meta.terminal_output_delta,
      );
      const terminalExit = record(meta.terminal_exit);
      const terminalId =
        str(terminalDelta.terminal_id) ||
        str(terminalExit.terminal_id) ||
        str(terminalInfo.terminal_id);
      if (terminalId) {
        // A replay starts a fresh stream instead of appending to cached output.
        if ((!old || replayingTool) && type === "tool_call" && terminalInfo.terminal_id) {
          t.terminals = {
            ...t.terminals,
            [terminalId]: { output: "", truncated: false },
          };
        }
        const terminal = t.terminals[terminalId];
        setTerminalOutput(
          terminalId,
          (terminal?.output ?? "") + str(terminalDelta.data),
          terminalExit.exit_code,
          terminal?.truncated,
        );
      }
      const details = old ?? t.replayToolDetails[id];
      const boundText = (text: string) => {
        if (text.length <= 32768) return text;
        t.trimmed = true;
        return text.slice(0, 32768) + "\n[… full output saved in transcript …]";
      };
      const boundValue = (v: unknown) => {
        if (typeof v === "string") return boundText(v);
        const text = JSON.stringify(v);
        if (text && text.length > 32768) {
          t.trimmed = true;
          return (
            text.slice(0, 32768) + "\n[… full output saved in transcript …]"
          );
        }
        return v;
      };
      let nextContent = u.content ?? details?.content ?? [];
      if (
        terminalId &&
        typeof terminalDelta.data === "string" &&
        !array(nextContent).some((c) => record(c).type === "terminal")
      ) {
        nextContent = [...array(nextContent), { type: "terminal", terminalId }];
      }
      // A replayed success receipt must not discard the recorded file contents.
      if (!array(nextContent).some((c) => record(c).type === "diff")) {
        const diffs =
          details?.content.filter((c) => record(c).type === "diff") ?? [];
        if (diffs.length) nextContent = [...array(nextContent), ...diffs];
      }
      // Bound text inside its envelope, so truncation never turns protocol JSON
      // into user-visible text. Images and file diffs remain intact for their
      // dedicated renderers.
      const boundResult = (value: unknown): unknown => {
        if (typeof value === "string") return boundText(value);
        if (Array.isArray(value)) return value.map(boundResult);
        if (toolImageSource(value)) return value;
        const block = record(value);
        if (
          block.type === "diff" &&
          (typeof block.newText === "string" ||
            typeof block.oldText === "string" ||
            block.newText === null)
        )
          return value;
        if (block.type === "text" && typeof block.text === "string")
          return { ...block, text: boundText(block.text) };
        if (block.type === "content" || Array.isArray(block.content))
          return { ...block, content: boundResult(block.content) };
        const bounded = boundValue(value);
        return typeof bounded === "string"
          ? {
              type: "text",
              text: "Output was truncated. Full output is saved in the transcript.",
            }
          : bounded;
      };
      const content = boundResult(nextContent);
      const rawInput = record(u.rawInput);
      const rawDescription =
        str(rawInput.description) ||
        recordedBehaviors
          .map(({ tools }) =>
            tools.descriptionInput === null
              ? ""
              : str(rawInput[tools.descriptionInput]).trim(),
          )
          .find(Boolean) ||
        "";
      const rawCommand =
        str(rawInput.command) ||
        str(rawInput.cmd) ||
        recordedBehaviors
          .map(({ tools }) =>
            tools.commandInput === null ? "" : str(rawInput[tools.commandInput]),
          )
          .find(Boolean) ||
        "";
      t.tools = {
        ...t.tools,
        [id]: {
          id,
          sequence: old?.sequence ?? t.replayOrdering?.[id]?.sequence ?? (typeof history.originalSequence==="number" ? history.originalSequence : historySequence),
          sessionId: wireId,
          title: str(u.title, old?.title ?? ""),
          status: str(u.status, old?.status ?? "in_progress"),
          kind: str(u.kind, old?.kind ?? "other"),
          content:
            typeof content === "string"
              ? [{ type: "content", content: { type: "text", text: content } }]
              : array(content),
          description: rawDescription
            ? str(boundValue(rawDescription))
            : details?.description,
          command: rawCommand ? str(boundValue(rawCommand)) : details?.command,
          name:
            str(u.name) ||
            providerToolMetadata.map((metadata) => str(metadata.toolName)).find(Boolean) ||
            details?.name,
          locations:
            u.locations === undefined
              ? details?.locations
              : array(u.locations).flatMap((value) => {
                  const location = record(value);
                  return typeof location.path === "string"
                    ? [
                        {
                          path: location.path,
                          line:
                            typeof location.line === "number"
                              ? location.line
                              : undefined,
                        },
                      ]
                    : [];
                }),
          providerResponse: Object.fromEntries(
            ["description", "prompt", "isAsync"].flatMap((key) => {
              const value = providerResponse.map((response) => response[key]).find((entry) => entry != null)
                ?? details?.providerResponse?.[key];
              return typeof value === "string" || typeof value === "boolean"
                ? [[key, boundValue(value)]]
                : [];
            }),
          ),
          rawInput: boundValue(
            u.rawInput == null
              ? details?.rawInput
              : u.rawInput !== null &&
                  typeof u.rawInput === "object" &&
                  !Array.isArray(u.rawInput)
                ? { ...record(details?.rawInput), ...record(u.rawInput) }
                : u.rawInput,
          ),
          rawOutput: boundResult(u.rawOutput ?? old?.rawOutput),
          timestamp: old?.timestamp ?? t.replayOrdering?.[id]?.timestamp ?? event.timestamp,
          updatedAt: event.timestamp,
          turn: old?.turn ?? (childId ? (t.childTurns[childId] ?? 0) : t.turn),
          workCompletedAt: old?.workCompletedAt,
        },
      };
    }
    if (type === "plan") t.plan = array(u.entries);
    if (type === "subagent_update") {
      const announcedId = str(u.sessionId);
      const id =
        Object.keys(t.children).find((id) => sameWorker(announcedId, id)) ??
        announcedId;
      const old = t.children[id];
      // Parent identity is immutable; reject malformed cycles and reparenting.
      let ancestor = wireId;
      const seen = new Set<string>([id]);
      let cycle = false;
      while (ancestor) {
        if (seen.has(ancestor)) {
          cycle = true;
          break;
        }
        seen.add(ancestor);
        ancestor = t.children[ancestor]?.parentId ?? "";
      }
      // Record the first announcement only. A later update, including one
      // replayed after the worker already exists, must not move the card.
      if (id && !cycle && !old && t.childSequences?.[id] === undefined)
        t.childSequences = { ...t.childSequences, [id]: event.sequence };
      if (id && !cycle && (!old || old.parentId === wireId))
        t.children = {
          ...t.children,
          [id]: {
            sessionId: id,
            parentId: wireId,
            title:
              u.title === undefined
                ? (old?.title ?? "Subagent")
                : str(u.title, "Subagent"),
            description:
              u.description === undefined || announcedId !== id
                ? (old?.description ?? null)
                : typeof u.description === "string"
                  ? u.description
                  : null,
            state:
              u.state === undefined
                ? (old?.state ?? { type: "unknown" })
                : (u.state as SubagentRecord["state"]),
            capabilities: record(old?.capabilities).harborHistoryLoaded === true && ["working", "running", "queued"].includes(str(record(u.state).type))
              ? {...record(u.capabilities === undefined ? old?.capabilities : workerCapabilitiesPatch(old?.capabilities,u.capabilities)), harborHistoryDirty: true}
              : u.capabilities === undefined ? old?.capabilities ?? {} : workerCapabilitiesPatch(old?.capabilities,u.capabilities),
          },
        };
    }
    if (["session_message", "session_message_chunk"].includes(type)) {
      const messageId = str(u.messageId);
      const blocks = Array.isArray(u.content) ? u.content : [u.content];
      const text = blocks
        .map(record)
        .filter((block) => block.type === "text")
        .map((block) => str(block.text))
        .join("");
      const incoming = str(u.recipientSessionId) === wireId;
      const label = incoming
        ? childId
          ? "Message from parent"
          : "Message from worker"
        : childId
          ? "Message to parent"
          : messageToWorkerLabel;
      if (
        text &&
        !(
          type === "session_message" &&
          messageId &&
          t.messages.some(
            (message) =>
              message.streamId === messageId && message.childId === childId,
          )
        )
      )
        append(
          incoming ? "user" : "assistant",
          text,
          childId,
          messageId || undefined,
          label,
        );
    }
  }
  // Keep the complete logical transcript. The UI virtualizes offscreen turns
  // instead of deleting old messages, tools, or workers from the data model.
  return t;
}
export const statusLabel = (s: string) =>
  ({
    idle: "Ready",
    working: "Working",
    needs_input: "Needs you",
    completed: "Finished",
    error: "Interrupted",
    disconnected: "Disconnected",
    connecting: "Connecting",
    terminal: "In terminal",
    cleanup_pending: "Cleanup needed",
    archiving: "Archiving",
    archived: "Archived",
  })[s] ?? s;

const SESSION_LOADING = new Set(["working", "connecting", "archiving"]);
const SESSION_ATTENTION = new Set(["needs_input", "error", "cleanup_pending"]);

/** Agent is in progress — the sidebar shows a spinner, not a settled row. */
export function sessionIsLoading(status: string) {
  return SESSION_LOADING.has(status);
}

/** The chat is waiting for the user to act. */
export function sessionNeedsAttention(status: string) {
  return SESSION_ATTENTION.has(status);
}

export type SessionAgentActivity = "running" | "waiting" | "idle";

/** Whether an agent is actively running or waiting for user input. */
export function sessionAgentActivity(status: string): SessionAgentActivity {
  if (status === "needs_input") return "waiting";
  if (status === "working" || status === "connecting") return "running";
  return "idle";
}

export function isActiveSessionStatus(status: string): boolean {
  return sessionAgentActivity(status) !== "idle";
}

/** Shared ordering and meaning for the home dashboard and project tasks. */
export function sessionActivityGroup(status: string) {
  if (sessionNeedsAttention(status)) return "attention";
  if (status === "working" || status === "connecting") return "working";
  if (status === "completed" || status === "idle") return "success";
  return undefined;
}

export interface SessionMark {
  loading?: string;
  attention?: string;
  /** Errors are danger; a request or cleanup is warning. */
  attentionTone?: "warning" | "danger";
  /** A finished turn the user has not opened yet. */
  unseen?: string;
}

/** One conversation, or a collapsed parent's summary of hidden children.
 *  Attention wins over loading, and both win over an unseen finish: a row
 *  that needs the user is the one to open. */
export function summarizeSessionMarks(
  statuses: string[],
  unseenCount = 0,
): SessionMark {
  const attention = statuses.filter(sessionNeedsAttention);
  if (attention.length === 1) {
    return {
      attention: statusLabel(attention[0]),
      attentionTone: attention[0] === "error" ? "danger" : "warning",
    };
  }
  if (attention.length > 1) {
    return {
      attention: `${attention.length} need attention`,
      attentionTone: attention.some((status) => status === "error")
        ? "danger"
        : "warning",
    };
  }
  const loading = statuses.filter(sessionIsLoading);
  if (loading.length === 1) return { loading: statusLabel(loading[0]) };
  if (loading.length > 1) return { loading: `${loading.length} loading` };
  if (unseenCount === 1) return { unseen: "Unread" };
  if (unseenCount > 1) return { unseen: `${unseenCount} unread` };
  return {};
}
export function elapsed(since: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - since) / 60000));
  return minutes < 1
    ? "Just now"
    : minutes < 60
      ? `${minutes}m`
      : minutes < 1440
        ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
        : `${Math.floor(minutes / 1440)}d`;
}

export type TimelineEntry =
  | { type: "message"; sequence: number; message: Message }
  | { type: "tool"; sequence: number; tool: Tool }
  | { type: "subagent"; sequence: number; worker: SubagentRecord };

/** Positions that still belong to a child transcript after the parent is wiped. */
function nestedChildSequences(transcript: Transcript) {
  const kept = Object.fromEntries(
    Object.entries(transcript.childSequences ?? {}).filter(([id]) => {
      const parent = transcript.children[id]?.parentId;
      return (
        !!parent &&
        Object.keys(transcript.children).some(
          (other) => other !== id && sameWorker(parent, other),
        )
      );
    }),
  );
  return Object.keys(kept).length ? kept : undefined;
}

/** Child session named by a spawn tool receipt. */
function spawnedWorkerIds(tool: Tool): string[] {
  const raw = record(tool.rawOutput);
  const meta = record(raw.metadata);
  const fromMeta = str(meta.sessionID) || str(meta.sessionId);
  if (fromMeta) return [fromMeta];
  const direct = str(raw.subagent_id);
  if (direct) return [direct];
  const ids: string[] = [];
  const collect = (value: unknown) => {
    const result = record(value);
    const task = str(result.task_id);
    if (task && str(result.command).startsWith("[subagent:")) ids.push(task);
  };
  collect(raw.Result);
  for (const result of array(record(raw.MultiResult).results)) collect(result);
  return ids;
}

/** Recover titles from transcripts where the provider announced unnamed workers. */
export function workersWithSpawnTitles({
  children,
  tools,
}: Pick<Transcript, "children" | "tools">): Transcript["children"] {
  const unnamed = Object.values(children).filter((worker) => worker.title === "Subagent");
  if (!unnamed.length) return children;

  const receipts = Object.values(tools).flatMap((tool) => {
    const title = tool.description?.trim();
    if (!title) return [];
    const ids = spawnedWorkerIds(tool);
    return ids.length ? [{ ids, title, parentId: tool.sessionId, sequence: tool.sequence }] : [];
  }).sort((a, b) => a.sequence - b.sequence);
  let workers = children;
  for (const worker of unnamed) {
    const spawn = receipts.find(({ ids, parentId }) =>
      sameWorker(parentId, worker.parentId) &&
      ids.some((id) => sameWorker(worker.sessionId, id)),
    );
    if (!spawn) continue;
    if (workers === children) workers = { ...children };
    workers[worker.sessionId] = { ...worker, title: spawn.title };
  }
  return workers;
}

/** The spawn tool's place in this transcript, else the first announcement. */
function workerSequence(
  transcript: Transcript,
  worker: SubagentRecord,
  childId?: string | null,
): number | undefined {
  let sequence: number | undefined;
  for (const tool of Object.values(transcript.tools)) {
    const owned = childId
      ? sameWorker(tool.sessionId, childId)
      : !transcript.children[tool.sessionId];
    if (!owned) continue;
    if (!spawnedWorkerIds(tool).some((id) => sameWorker(id, worker.sessionId)))
      continue;
    if (sequence === undefined || tool.sequence < sequence)
      sequence = tool.sequence;
  }
  return sequence ?? transcript.childSequences?.[worker.sessionId];
}

/** Workers spawned by this conversation, placed on the tool that spawned them. */
export function withSubagents(
  entries: TimelineEntry[],
  transcript: Transcript,
  childId?: string | null,
): TimelineEntry[] {
  const children = Object.values(transcript.children);
  const workers = children.flatMap((worker): TimelineEntry[] => {
    const owned = childId
      ? sameWorker(worker.parentId, childId)
      : !children.some((other) => sameWorker(worker.parentId, other.sessionId));
    if (!owned) return [];
    const sequence = workerSequence(transcript, worker, childId);
    // A worker with no spawn tool and no announcement has nowhere to sit.
    if (sequence === undefined) return [];
    return [{ type: "subagent", sequence, worker }];
  });
  if (!workers.length) return entries;
  return [...entries, ...workers].sort(
    (a, b) =>
      a.sequence - b.sequence ||
      (a.type === "subagent" ? 1 : 0) - (b.type === "subagent" ? 1 : 0),
  );
}

export function timeline(
  transcript: Transcript,
  childId?: string | null,
): TimelineEntry[] {
  return [
    ...transcript.messages
      .filter((message) =>
        childId
          ? sameWorker(message.childId, childId)
          : !message.childId &&
            !(message.role === "assistant" && message.label === messageToWorkerLabel),
      )
      .map((message): TimelineEntry => ({
        type: "message",
        sequence: message.sequence,
        message,
      })),
    ...Object.values(transcript.tools)
      .filter((tool) =>
        childId
          ? sameWorker(tool.sessionId, childId)
          : !transcript.children[tool.sessionId],
      )
      .map((tool): TimelineEntry => ({
        type: "tool",
        sequence: tool.sequence,
        tool,
      })),
  ].sort((a, b) => a.sequence - b.sequence);
}
