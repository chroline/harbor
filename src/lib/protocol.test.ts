import { describe, it, expect } from "vitest";
import {
  emptyTranscript,
  reduceEvent,
  options,
  values,
  timeline,
  withSubagents,
  workersWithSpawnTitles,
  sessionIsLoading,
  sessionNeedsAttention,
  sessionAgentActivity,
  isActiveSessionStatus,
  summarizeSessionMarks,
} from "./protocol";
import type { SessionEvent } from "./bindings/SessionEvent";
let sequence = 0;
const event = (kind: string, payload: unknown): SessionEvent => ({
  sequence: ++sequence,
  sessionId: "chat",
  kind,
  payload: payload as SessionEvent["payload"],
  timestamp: Date.now(),
});
const update = (u: unknown, id = "root") =>
  event("session/update", { sessionId: id, update: u });

it("keeps recent message IDs stable when older turns are filled in", () => {
  const older = [
    event("user_message", { text: "Older" }),
    event("turn_complete", {}),
  ];
  const recent = [
    event("user_message", { text: "Recent" }),
    update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Reply" },
    }),
  ];
  const preview = recent.reduce(reduceEvent, emptyTranscript());
  const full = [...older, ...recent].reduce(reduceEvent, emptyTranscript());
  expect(full.messages.slice(-2).map((m) => m.id)).toEqual(
    preview.messages.map((m) => m.id),
  );
});

it("retains older tool calls and worker identities in a full conversation", () => {
  let t = emptyTranscript();
  for (let i = 0; i < 150; i++) {
    t = reduceEvent(
      t,
      update({
        sessionUpdate: "tool_call",
        toolCallId: `tool-${i}`,
        title: `Read ${i}`,
        status: "completed",
        kind: "read",
        content: [],
      }),
    );
  }
  for (let i = 0; i < 300; i++) {
    t = reduceEvent(
      t,
      update({
        sessionUpdate: "subagent_update",
        sessionId: `worker-${i}`,
        title: `Worker ${i}`,
        state: { type: "completed" },
      }),
    );
  }
  expect(Object.keys(t.tools)).toHaveLength(150);
  expect(t.tools["root:tool-0"].title).toBe("Read 0");
  expect(Object.keys(t.children)).toHaveLength(300);
  expect(t.children["worker-0"].title).toBe("Worker 0");
});

it("bounds terminal output while retaining the trailing error", () => {
  const t = reduceEvent(
    emptyTranscript(),
    event("tool_terminal", {
      terminalId: "large",
      output: "x".repeat(40000) + "\nfatal: trailing error",
      exitStatus: { exitCode: 2 },
    }),
  );
  expect(t.terminals.large.output.length).toBe(32768);
  expect(t.terminals.large.output.endsWith("fatal: trailing error")).toBe(true);
  expect(t.terminals.large.truncated).toBe(true);
});

it("retains terminal errors before the tool reference arrives and across history replay", () => {
  let t = reduceEvent(
    emptyTranscript(),
    event("tool_terminal", {
      terminalId: "exec-1",
      output: "fatal: bad revision",
      exitStatus: { exitCode: 128 },
      truncated: false,
    }),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "tool_call",
      toolCallId: "exec",
      content: [{ type: "terminal", terminalId: "exec-1" }],
      status: "failed",
    }),
  );
  t = reduceEvent(t, event("history_reset", {}));
  expect(t.terminals["exec-1"]).toEqual({
    output: "fatal: bad revision",
    exitCode: 128,
    truncated: false,
  });
  // A late reader snapshot must not erase the process's recorded exit status.
  t = reduceEvent(
    t,
    event("tool_terminal", {
      terminalId: "exec-1",
      output: "fatal: bad revision\n",
      truncated: false,
    }),
  );
  expect(t.terminals["exec-1"].exitCode).toBe(128);
});

it("renders adapter terminal output chunks and their final exit status, including replay", () => {
  let t = emptyTranscript();
  const replay = () => {
    t = reduceEvent(
      t,
      update({
        sessionUpdate: "tool_call",
        toolCallId: "exec-2",
        kind: "execute",
        content: [{ type: "terminal", terminalId: "exec-2" }],
        _meta: { terminal_info: { terminal_id: "exec-2" } },
      }),
    );
    t = reduceEvent(
      t,
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "exec-2",
        _meta: { terminal_output: { terminal_id: "exec-2", data: "fatal: " } },
      }),
    );
    t = reduceEvent(
      t,
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "exec-2",
        _meta: {
          terminal_output_delta: {
            terminal_id: "exec-2",
            data: "bad revision\n",
          },
          terminal_exit: { terminal_id: "exec-2", exit_code: 1 },
        },
        status: "failed",
      }),
    );
  };
  replay();
  expect(t.terminals["exec-2"]).toEqual({
    output: "fatal: bad revision\n",
    truncated: false,
    exitCode: 1,
  });
  t = reduceEvent(t, event("history_reset", {}));
  replay();
  expect(t.terminals["exec-2"].output).toBe("fatal: bad revision\n");
});
it("keeps attachments on file-only user messages and subsequent streamed text", () => {
  const attachments = [{ name: "notes.txt", mimeType: "text/plain", size: 5 }];
  let t = reduceEvent(
    emptyTranscript(),
    event("user_message", { text: "", attachments }),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "echo" },
    }),
  );
  expect(t.messages[0]).toMatchObject({
    role: "user",
    attachments,
    text: "echo",
  });
});
it("replays inline image data as a preview before bounding message text", () => {
  const data = "aGVsbG8=".repeat(12000);
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "user_message_chunk",
      content: {
        type: "text",
        text: `Review this screenshot\n[@image](data:image/png;base64,${data})`,
      },
    }),
  );
  expect(t.messages[0]).toMatchObject({
    role: "user",
    text: "Review this screenshot",
    attachments: [{ name: "Image", mimeType: "image/png" }],
  });
  expect(t.trimmed).toBe(false);
  expect(t.messages[0].text).not.toContain(data);
  expect(t.messages[0].attachments?.[0].previewUrl).toBe(
    `data:image/png;base64,${data}`,
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "\nKeep the caption." },
    }),
  );
  expect(t.messages[0].text).toBe("Review this screenshot\nKeep the caption.");
  expect(t.messages[0].attachments).toHaveLength(1);
});

it("retains inline image names and surrounding text without stripping ordinary links", () => {
  const t = reduceEvent(
    emptyTranscript(),
    event("user_message", {
      text: "Before ![screen.png](data:image/png;base64,aGVsbG8=) between [@image](data:image/jpeg;base64,aGVsbG8=) after [docs](https://example.com).",
    }),
  );
  expect(t.messages[0]).toMatchObject({
    text: "Before  between  after [docs](https://example.com).",
    attachments: [
      { name: "screen.png", mimeType: "image/png", size: 5 },
      { name: "Image", mimeType: "image/jpeg", size: 5 },
    ],
  });
});
it("preserves the saved attachment filename across provider history replay", () => {
  let t = reduceEvent(
    emptyTranscript(),
    event("user_message", {
      text: "Review this",
      attachments: [{ name: "No name.png", mimeType: "image/png", size: 5 }],
    }),
  );
  t = reduceEvent(t, event("history_reset", {}));
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "Review this" },
    }),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "user_message_chunk",
      content: {
        type: "text",
        text: "[@image](data:image/png;base64,aGVsbG8=)",
      },
    }),
  );
  expect(t.messages[0].attachments?.[0]).toMatchObject({
    name: "No name.png",
    previewUrl: "data:image/png;base64,aGVsbG8=",
  });
});
it("retains worker-composer replies when only the parent history is replayed", () => {
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "subagent_update",
      sessionId: "child",
      title: "Worker",
    }),
  );
  t = reduceEvent(t, event("user_message", { text: "Parent question" }));
  t = reduceEvent(
    t,
    event("user_message", { childId: "child", text: "Worker question" }),
  );
  t = reduceEvent(
    t,
    event("parent_relay_chunk", {
      childId: "child",
      messageId: "reply",
      text: "Actual worker reply",
    }),
  );
  t = reduceEvent(t, event("history_reset", {}));
  expect(timeline(t)).toHaveLength(0);
  expect(
    timeline(t, "child").map((e) => e.type === "message" && e.message.text),
  ).toEqual(["Worker question", "Actual worker reply"]);
  expect(t.children.child.title).toBe("Worker");
  t = reduceEvent(t, event("child_history_reset", { childId: "child" }));
  expect(timeline(t, "child")).toHaveLength(0);
});
it("keeps imported worker history and tool results across parent reconnects", () => {
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "subagent_update",
      sessionId: "child",
      title: "Worker",
    }),
  );
  for (const [type, text] of [
    ["user_message_chunk", "Original task"],
    ["agent_message_chunk", "Saved worker reply"],
  ]) {
    t = reduceEvent(
      t,
      update(
        {
          sessionUpdate: type,
          messageId: text,
          content: { type: "text", text },
        },
        "child",
      ),
    );
  }
  t = reduceEvent(
    t,
    update(
      {
        sessionUpdate: "tool_call",
        toolCallId: "read",
        title: "read",
        kind: "read",
        status: "completed",
      },
      "child",
    ),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Parent reply" },
    }),
  );
  t = reduceEvent(t, event("history_reset", {}));
  expect(t.messages.map((m) => m.text)).toEqual([
    "Original task",
    "Saved worker reply",
  ]);
  expect(t.tools["child:read"].status).toBe("completed");
  expect(timeline(t)).toHaveLength(0);
  t = reduceEvent(t, event("child_history_reset", { childId: "child" }));
  expect(timeline(t, "child")).toHaveLength(0);
});
it("shows actual worker communications once and separately from their summary", () => {
  let t = reduceEvent(
    emptyTranscript(),
    update({ sessionUpdate: "subagent_update", sessionId: "child" }),
  );
  const sent = {
    sessionUpdate: "session_message",
    senderSessionId: "child",
    recipientSessionId: "root",
    messageId: "send-1",
    direction: "sent",
    label: "Message to parent",
    content: [
      { type: "text", text: "CHILD_READY_713\nHARBOR_CHILD_ORIGIN_713" },
    ],
  };
  t = reduceEvent(t, update(sent, "child"));
  t = reduceEvent(
    t,
    update(
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Replied to parent. Standing by." },
      },
      "child",
    ),
  );
  t = reduceEvent(t, update(sent, "child"));
  expect(t.messages).toHaveLength(2);
  expect(t.messages[0]).toMatchObject({
    childId: "child",
    role: "assistant",
    label: "Message to parent",
    text: "CHILD_READY_713\nHARBOR_CHILD_ORIGIN_713",
  });
  expect(t.messages[1].text).toBe("Replied to parent. Standing by.");
  expect(timeline(t)).toHaveLength(0);
});
it("keeps resumed worker generations in the original conversation", () => {
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "subagent_update",
      sessionId: "child",
      description: "Original task",
    }),
  );
  t = reduceEvent(
    t,
    event("child_connected", { childId: "child", viaParent: true }),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "subagent_update",
      sessionId: "child:generation:2",
      description: "Follow-up",
      state: { type: "working" },
      capabilities: {},
    }),
  );
  t = reduceEvent(
    t,
    update(
      {
        sessionUpdate: "tool_call",
        toolCallId: "resumed-read",
        title: "Worker lookup",
      },
      "child:generation:2",
    ),
  );
  t = reduceEvent(
    t,
    update(
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Retained context" },
      },
      "child:generation:2",
    ),
  );
  t = reduceEvent(t, event("turn_complete", { childId: "child" }));
  t = reduceEvent(
    t,
    event("parent_relay_chunk", {
      childId: "child",
      text: "Deferred reply",
      messageId: "deferred",
    }),
  );
  expect(Object.keys(t.children)).toEqual(["child"]);
  expect(t.children.child).toMatchObject({
    description: "Original task",
    capabilities: { harborConnected: true, harborViaParent: true },
  });
  expect(
    timeline(t, "child").map((e) =>
      e.type === "message" ? e.message.text : "tool",
    ),
  ).toEqual(["tool", "Retained context", "Deferred reply"]);
  expect(timeline(t)).toHaveLength(0);
});
it("labels relayed replies separately and retains the live relay across provider patches", () => {
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "subagent_update",
      sessionId: "child",
      capabilities: {},
    }),
  );
  t = reduceEvent(
    t,
    event("child_connected", { childId: "child", viaParent: true }),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "subagent_update",
      sessionId: "child",
      capabilities: {},
      state: { type: "idle" },
    }),
  );
  t = reduceEvent(
    t,
    event("parent_relay_chunk", {
      childId: "child",
      text: "Actual reply relayed by parent",
    }),
  );
  expect(t.children.child.capabilities).toMatchObject({
    harborConnected: true,
    harborViaParent: true,
  });
  expect(t.messages[0]).toMatchObject({ role: "system", childId: "child" });
  expect(t.turn).toBe(0);
});
it("isolates child input, replay and completion from the parent", () => {
  let t = reduceEvent(
    emptyTranscript(),
    event("user_message", { text: "parent" }),
  );
  t = reduceEvent(
    t,
    update({ sessionUpdate: "subagent_update", sessionId: "child" }),
  );
  t = reduceEvent(
    t,
    event("user_message", { text: "child question", childId: "child" }),
  );
  t = reduceEvent(
    t,
    update(
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "child answer" },
      },
      "child",
    ),
  );
  t = reduceEvent(t, event("turn_complete", { childId: "child" }));
  expect(t.messages.filter((m) => !m.childId).map((m) => m.text)).toEqual([
    "parent",
  ]);
  expect(
    t.messages.filter((m) => m.childId === "child").map((m) => m.text),
  ).toEqual(["child question", "child answer"]);
  expect(t.messages[0].workCompletedAt).toBeUndefined();
  t = reduceEvent(t, event("child_history_reset", { childId: "child" }));
  expect(t.messages.map((m) => m.text)).toEqual(["parent"]);
});
describe("ACP transcript routing", () => {
  it("restores written contents when Pi replays only the tool receipt", () => {
    const input = { path: "/tmp/write.txt", content: "written contents\n" };
    const diff = {
      type: "diff",
      path: input.path,
      newText: input.content,
      oldText: null,
    };
    let t = reduceEvent(
      emptyTranscript(),
      update({
        sessionUpdate: "tool_call",
        toolCallId: "write",
        title: "write",
        kind: "edit",
        status: "pending",
        rawInput: input,
      }),
    );
    t = reduceEvent(
      t,
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "write",
        status: "completed",
        content: [diff],
      }),
    );
    for (let replay = 0; replay < 2; replay++) {
      t = reduceEvent(t, event("history_reset", {}));
      expect(timeline(t)).toEqual([]);
      // The same tool ID in another session must not inherit this write.
      t = reduceEvent(
        t,
        update(
          {
            sessionUpdate: "tool_call",
            toolCallId: "write",
            title: "write",
            kind: "edit",
            status: "completed",
            rawInput: null,
          },
          "other",
        ),
      );
      expect(t.tools["other:write"].rawInput).toBeUndefined();
      const start = update({
        sessionUpdate: "tool_call",
        toolCallId: "write",
        title: "write",
        kind: "edit",
        status: "completed",
        rawInput: null,
      });
      t = reduceEvent(t, start);
      t = reduceEvent(
        t,
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: "write",
          status: "completed",
          content: [
            {
              type: "content",
              content: { type: "text", text: "Successfully wrote 17 bytes" },
            },
          ],
        }),
      );
      t = reduceEvent(t, event("connected", {}));
      expect(t.tools["root:write"].rawInput).toEqual(input);
      expect(t.tools["root:write"].content).toContainEqual(diff);
      expect(t.tools["root:write"].sequence).toBe(start.sequence);
    }
  });
  it("retains the entire history for the virtualized transcript", () => {
    let t = emptyTranscript();
    for (let i = 0; i < 1000; i++) {
      t = reduceEvent(t, event("user_message", { text: `message ${i}` }));
      t = reduceEvent(
        t,
        update({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "reply" },
        }),
      );
    }
    expect(t.messages.length).toBe(2000);
    expect(t.messages[0].text).toBe("message 0");
    expect(t.messages[1000].text).toBe("message 500");
    expect(t.trimmed).toBe(false);
    expect(t.messages.at(-1)?.text).toBe("reply");
  });
  it("assembles user history chunks and separates worker tools", () => {
    let t = reduceEvent(
      emptyTranscript(),
      update({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "Hello" },
      }),
    );
    t = reduceEvent(
      t,
      update({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: " world" },
      }),
    );
    expect(t.messages[0].text).toBe("Hello world");
    t = reduceEvent(
      t,
      update(
        { sessionUpdate: "tool_call", toolCallId: "tool", title: "Read" },
        "child",
      ),
    );
    expect(t.tools["child:tool"].sessionId).toBe("child");
  });
  it("assembles chunks and ignores duplicate event delivery", () => {
    let t = emptyTranscript();
    t = reduceEvent(t, event("user_message", { text: "Hello" }));
    const e = update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Hi" },
    });
    t = reduceEvent(t, e);
    t = reduceEvent(t, e);
    t = reduceEvent(
      t,
      update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: " there" },
      }),
    );
    expect(t.messages.map((m) => m.text)).toEqual(["Hello", "Hi there"]);
  });
  it("routes nested children without reparenting or cycles", () => {
    let t = emptyTranscript();
    t = reduceEvent(
      t,
      update({
        sessionUpdate: "subagent_update",
        sessionId: "child",
        title: "Scout",
      }),
    );
    t = reduceEvent(
      t,
      update(
        {
          sessionUpdate: "subagent_update",
          sessionId: "grandchild",
          title: "Test",
        },
        "child",
      ),
    );
    t = reduceEvent(
      t,
      update(
        {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Child report" },
        },
        "grandchild",
      ),
    );
    expect(t.messages[0].childId).toBe("grandchild");
    t = reduceEvent(
      t,
      update(
        { sessionUpdate: "subagent_update", sessionId: "child" },
        "grandchild",
      ),
    );
    expect(t.children.child.parentId).toBe("root");
  });
  it("applies nullable subagent patches and unknown state on disconnect", () => {
    let t = reduceEvent(
      emptyTranscript(),
      update({
        sessionUpdate: "subagent_update",
        sessionId: "child",
        title: "Scout",
        capabilities: { cancel: {} },
      }),
    );
    t = reduceEvent(
      t,
      update({
        sessionUpdate: "subagent_update",
        sessionId: "child",
        capabilities: null,
      }),
    );
    expect(t.children.child.capabilities).toBe(null);
    t = reduceEvent(t, event("disconnected", {}));
    expect(t.children.child.state).toEqual({ type: "unknown" });
  });
  it("preserves child permission routing and resolves only the matching request", () => {
    let t = reduceEvent(
      emptyTranscript(),
      event("request", {
        id: 1,
        method: "session/request_permission",
        params: { sessionId: "child" },
      }),
    );
    t = reduceEvent(
      t,
      event("request", {
        id: 2,
        method: "elicitation/create",
        params: { message: "Choose a plan" },
      }),
    );
    t = reduceEvent(t, event("answered", { id: 1 }));
    expect(t.requests.map((r) => r.id)).toEqual([2]);
  });
  it("replaces history on successful replay without duplicates", () => {
    let t = reduceEvent(
      emptyTranscript(),
      event("user_message", { text: "Old" }),
    );
    t = reduceEvent(t, event("history_reset", {}));
    t = reduceEvent(
      t,
      update({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "Restored" },
      }),
    );
    expect(t.messages).toHaveLength(1);
    expect(t.messages[0].text).toBe("Restored");
  });
  it("handles grouped model options and unknown option types", () => {
    const opts = options([
      {
        id: "model",
        type: "select",
        options: [
          {
            group: "best",
            name: "Best",
            options: [{ value: "m", name: "Model" }],
          },
        ],
      },
      { id: "future", type: "unknown" },
    ]);
    expect(opts).toHaveLength(1);
    expect(values(opts[0])[0].value).toBe("m");
  });
});

it("invalidates process-bound requests and unfinished tools on disconnect", () => {
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "tool_call",
      toolCallId: "running",
      title: "Question",
      status: "in_progress",
    }),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "tool_call",
      toolCallId: "done",
      title: "Read",
      status: "completed",
    }),
  );
  t = reduceEvent(
    t,
    event("request", {
      id: 7,
      method: "session/request_permission",
      params: { sessionId: "child" },
    }),
  );
  t = reduceEvent(t, event("disconnected", {}));
  expect(t.requests).toEqual([]);
  expect(t.tools["root:running"].status).toBe("interrupted");
  expect(t.tools["root:done"].status).toBe("completed");
});

it("keeps tools between streamed messages and updates them in place", () => {
  let t = emptyTranscript();
  const message = (text: string, id = "root") =>
    update(
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      id,
    );
  t = reduceEvent(t, message("Inspecting"));
  t = reduceEvent(t, message(" the file."));
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "tool_call",
      toolCallId: "read",
      title: "Read file",
      status: "in_progress",
    }),
  );
  t = reduceEvent(t, message("Found the issue."));
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "read",
      status: "completed",
    }),
  );
  t = reduceEvent(t, message(" Fixed it."));
  expect(
    timeline(t).map((entry) =>
      entry.type === "message" ? entry.message.text : entry.type === "tool" ? entry.tool.title : entry.worker.title,
    ),
  ).toEqual([
    "Inspecting the file.",
    "Read file",
    "Found the issue. Fixed it.",
  ]);
  expect(timeline(t)[1]).toMatchObject({
    type: "tool",
    tool: { status: "completed" },
  });
  expect(new Set(t.messages.map((m) => m.id)).size).toBe(2);
});
it("isolates child tool ordering and rebuilds it from replay", () => {
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "subagent_update",
      sessionId: "child",
      title: "Worker",
    }),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Parent" },
    }),
  );
  t = reduceEvent(
    t,
    update(
      {
        sessionUpdate: "tool_call",
        toolCallId: "child-read",
        title: "Worker read",
      },
      "child",
    ),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: " continued" },
    }),
  );
  expect(timeline(t)).toHaveLength(1);
  expect(t.messages[0].text).toBe("Parent continued");
  expect(timeline(t, "child")[0]).toMatchObject({
    type: "tool",
    tool: { title: "Worker read" },
  });
  t = reduceEvent(t, event("history_reset", {}));
  expect(timeline(t)).toEqual([]);
});

it("records activity timing from persisted events and freezes each finished turn", () => {
  const timed = (e: SessionEvent, timestamp: number) => ({ ...e, timestamp });
  const events = [
    timed(event("user_message", { text: "Inspect the handler" }), 1000),
    timed(
      update({
        sessionUpdate: "tool_call",
        toolCallId: "timed",
        title: "Read handler",
        status: "in_progress",
      }),
      2000,
    ),
    timed(
      update({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Checking " },
      }),
      3000,
    ),
    timed(
      update({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "retries." },
      }),
      4000,
    ),
    timed(
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "timed",
        status: "completed",
      }),
      6000,
    ),
    timed(event("turn_complete", {}), 7000),
  ];
  const replay = () => events.reduce(reduceEvent, emptyTranscript());
  const transcript = replay();
  expect(transcript.tools["root:timed"]).toMatchObject({
    timestamp: 2000,
    updatedAt: 6000,
    workCompletedAt: 7000,
  });
  expect(transcript.messages.find((m) => m.role === "thought")).toMatchObject({
    timestamp: 3000,
    updatedAt: 4000,
    workCompletedAt: 7000,
  });
  expect(replay()).toEqual(transcript);
  const nextTurn = reduceEvent(
    reduceEvent(
      transcript,
      timed(event("user_message", { text: "Next task" }), 10000),
    ),
    timed(event("turn_complete", {}), 15000),
  );
  expect(nextTurn.tools["root:timed"].workCompletedAt).toBe(7000);
});

it("replaces command catalogs, isolates workers, and preserves sent highlighting across updates and replay", () => {
  const rootCommands = [{ name: "review", description: "Review" }];
  const workerCommands = [{ name: "$build", description: "Build" }];
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "available_commands_update",
      availableCommands: rootCommands,
    }),
  );
  t = reduceEvent(
    t,
    update({ sessionUpdate: "subagent_update", sessionId: "child" }),
  );
  t = reduceEvent(
    t,
    update(
      {
        sessionUpdate: "available_commands_update",
        availableCommands: workerCommands,
      },
      "child",
    ),
  );
  expect(t.commands).toEqual(rootCommands);
  expect(t.childCommands.child).toEqual(workerCommands);
  t = reduceEvent(t, event("user_message", { text: "/review changes" }));
  t = reduceEvent(
    t,
    event("user_message", { childId: "child", text: "$build now" }),
  );
  expect(t.messages.map((m) => m.commandRanges)).toEqual([
    [{ start: 0, end: 7 }],
    [{ start: 0, end: 6 }],
  ]);
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "available_commands_update",
      availableCommands: [],
    }),
  );
  expect(t.commands).toEqual([]);
  expect(t.messages[0].commandRanges).toEqual([{ start: 0, end: 7 }]);
  t = reduceEvent(t, event("history_reset", {}));
  expect(t.childCommands.child).toEqual(workerCommands);
  t = reduceEvent(t, event("child_disconnected", { childId: "child" }));
  expect(t.childCommands.child).toEqual([]);
});

it("preserves a complete long user message and its invocation ranges", () => {
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "available_commands_update",
      availableCommands: [
        { name: "review", description: "Review" },
        { name: "$build", description: "Build" },
      ],
    }),
  );
  t = reduceEvent(
    t,
    event("user_message", { text: "/review " + "x".repeat(70000) + " $build" }),
  );
  const message = t.messages[0];
  expect(t.trimmed).toBe(false);
  expect(message.text).toBe("/review " + "x".repeat(70000) + " $build");
  expect(
    message.commandRanges?.map((range) =>
      message.text.slice(range.start, range.end),
    ),
  ).toEqual(["/review", "$build"]);
});

it("classifies sidebar loading and attention, with attention winning a mixed summary", () => {
  expect(sessionIsLoading("working")).toBe(true);
  expect(sessionIsLoading("connecting")).toBe(true);
  expect(sessionIsLoading("archiving")).toBe(true);
  expect(sessionIsLoading("needs_input")).toBe(false);
  expect(sessionNeedsAttention("needs_input")).toBe(true);
  expect(sessionNeedsAttention("error")).toBe(true);
  expect(sessionNeedsAttention("cleanup_pending")).toBe(true);
  expect(sessionNeedsAttention("working")).toBe(false);
  expect(sessionAgentActivity("working")).toBe("running");
  expect(sessionAgentActivity("connecting")).toBe("running");
  expect(sessionAgentActivity("needs_input")).toBe("waiting");
  expect(sessionAgentActivity("idle")).toBe("idle");
  expect(sessionAgentActivity("completed")).toBe("idle");
  expect(isActiveSessionStatus("working")).toBe(true);
  expect(isActiveSessionStatus("connecting")).toBe(true);
  expect(isActiveSessionStatus("needs_input")).toBe(true);
  expect(isActiveSessionStatus("idle")).toBe(false);
  expect(isActiveSessionStatus("completed")).toBe(false);
  expect(summarizeSessionMarks(["idle", "completed"])).toEqual({});
  expect(summarizeSessionMarks(["connecting"])).toEqual({
    loading: "Connecting",
  });
  expect(summarizeSessionMarks(["working", "archiving"])).toEqual({
    loading: "2 loading",
  });
  expect(summarizeSessionMarks(["error"])).toEqual({
    attention: "Interrupted",
    attentionTone: "danger",
  });
  expect(summarizeSessionMarks(["needs_input", "working"])).toEqual({
    attention: "Needs you",
    attentionTone: "warning",
  });
  expect(
    summarizeSessionMarks(["cleanup_pending", "error", "working"]),
  ).toEqual({
    attention: "2 need attention",
    attentionTone: "danger",
  });
  expect(summarizeSessionMarks(["completed"], 1)).toEqual({ unseen: "Unread" });
  expect(summarizeSessionMarks(["idle"], 2)).toEqual({ unseen: "2 unread" });
  expect(summarizeSessionMarks(["working"], 1)).toEqual({ loading: "Working" });
});

it("shows worker assignments in the worker conversation and keeps replies in the parent chat", () => {
  let t = reduceEvent(
    emptyTranscript(),
    update({ sessionUpdate: "subagent_update", sessionId: "child" }),
  );
  const receipt = {
    sessionUpdate: "session_message",
    messageId: "message-1",
    senderSessionId: "root",
    recipientSessionId: "child",
    content: [{ type: "text", text: "Continue the existing task" }],
  };
  t = reduceEvent(t, update(receipt));
  t = reduceEvent(t, update(receipt, "child"));
  t = reduceEvent(t, update(receipt, "child"));
  t = reduceEvent(t, update({
    ...receipt,
    messageId: "message-2",
    senderSessionId: "child",
    recipientSessionId: "root",
    content: [{ type: "text", text: "Review complete" }],
  }));
  expect(timeline(t, "child")).toMatchObject([
    {
      message: {
        childId: "child",
        role: "user",
        label: "Message from parent",
        text: "Continue the existing task",
      },
    },
  ]);
  expect(timeline(t)).toMatchObject([
    { message: { label: "Message from worker", text: "Review complete" } },
  ]);
});

it("keeps native async questions answerable after final output and history replay", () => {
  const question = {
    id: "harbor:codex-question:thread:call",
    method: "elicitation/create",
    params: {
      sessionId: "root",
      _meta: { harborCodexAsyncQuestion: true },
      requestedSchema: {
        type: "object",
        properties: { color: { type: "string" } },
      },
    },
  };
  let t = reduceEvent(
    emptyTranscript(),
    event("user_message", { text: "Ask a dummy question" }),
  );
  t = reduceEvent(t, event("request", question));
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "I've sent a question." },
    }),
  );
  t = reduceEvent(t, event("turn_complete", {}));
  expect(t.requests).toHaveLength(1);
  expect(t.interactions.at(-1)?.status).toBe("pending");
  t = reduceEvent(t, event("history_reset", {}));
  expect(t.requests).toHaveLength(1);
  t = reduceEvent(
    t,
    event("answered", {
      id: question.id,
      result: { action: "accept", content: { color: "Blue" } },
    }),
  );
  expect(t.requests).toHaveLength(0);
  expect(t.interactions.at(-1)?.status).toBe("answered");
});

it("preserves large image read results while bounding accompanying text", () => {
  const image = {
    type: "image",
    mimeType: "image/png",
    data: "a".repeat(40000),
  };
  const t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "tool_call",
      toolCallId: "image-read",
      kind: "read",
      content: [
        { type: "content", content: image },
        { type: "content", content: { type: "text", text: "x".repeat(40000) } },
      ],
    }),
  );
  const content = t.tools["root:image-read"].content;
  expect(content[0]).toEqual({ type: "content", content: image });
  expect(JSON.stringify(content[1]).length).toBeLessThan(33000);
  expect(t.trimmed).toBe(true);
});

it("preserves large file diff blocks while still bounding accompanying text", () => {
  const filler = Array.from({ length: 600 }, (_, i) => `const line_${i} = "${"x".repeat(40)}";`).join("\n");
  const diff = {
    type: "diff",
    path: "/repo/src/lib/protocol.ts",
    oldText: `${filler}\nconst changed = false;\n`,
    newText: `${filler}\nconst changed = true;\nconst added = 1;\n`,
  };
  expect(JSON.stringify(diff).length).toBeGreaterThan(32768);
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "tool_call",
      toolCallId: "large-edit",
      name: "edit_file",
      kind: "edit",
      title: "File ../../../repo/src/lib/protocol.ts",
      status: "in_progress",
      locations: [{ path: diff.path }],
      rawInput: {
        Path: diff.path,
        Target: "const changed = false;",
        Replacement: "const changed = true;\nconst added = 1;",
      },
    }),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "large-edit",
      status: "completed",
      content: [
        diff,
        { type: "content", content: { type: "text", text: "y".repeat(40000) } },
      ],
      rawOutput: {},
    }),
  );
  const content = t.tools["root:large-edit"].content;
  expect(content[0]).toEqual(diff);
  expect(JSON.stringify(content[1]).length).toBeLessThan(33000);
  expect(t.trimmed).toBe(true);
  // A history replay with a bare receipt must also retain the large diff.
  t = reduceEvent(t, event("history_reset", {}));
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "tool_call",
      toolCallId: "large-edit",
      name: "edit_file",
      kind: "edit",
      title: "File ../../../repo/src/lib/protocol.ts",
      status: "completed",
      content: [],
    }),
  );
  expect(t.tools["root:large-edit"].content).toContainEqual(diff);
});

it("retains tool identity, locations, descriptions and curated worker metadata across updates and replay", () => {
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "tool_call",
      toolCallId: "metadata",
      title: "Read File",
      rawInput: { file_path: "src/a.ts", description: "Read workflow" },
      locations: [{ path: "src/a.ts", line: 20 }],
      _meta: {
        claudeCode: {
          toolName: "Read",
          toolResponse: {
            description: "Map workflow",
            prompt: "Inspect the flow",
            isAsync: true,
            agentId: "do-not-retain",
          },
        },
      },
    }),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "metadata",
      rawInput: { limit: 8 },
      _meta: { claudeCode: { toolResponse: { isAsync: false } } },
    }),
  );
  const saved = t.tools["root:metadata"];
  expect(saved.name).toBe("Read");
  expect(saved.rawInput).toMatchObject({
    file_path: "src/a.ts",
    description: "Read workflow",
    limit: 8,
  });
  expect(saved.providerResponse).toEqual({
    description: "Map workflow",
    prompt: "Inspect the flow",
    isAsync: false,
  });
  t = reduceEvent(t, event("history_reset", {}));
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "tool_call",
      toolCallId: "metadata",
      title: "Read File",
      status: "completed",
      rawInput: null,
    }),
  );
  expect(t.tools["root:metadata"]).toMatchObject({
    name: "Read",
    locations: saved.locations,
    rawInput: saved.rawInput,
    providerResponse: saved.providerResponse,
  });
});

it("preserves command descriptions even when the input payload exceeds the display limit", () => {
  const t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "tool_call",
      toolCallId: "large-command",
      title: "Terminal",
      kind: "execute",
      rawInput: {
        command: "x".repeat(40000),
        description: "Rebuild the pipeline visualization",
      },
      _meta: { claudeCode: { toolName: "Bash" } },
    }),
  );
  expect(t.trimmed).toBe(true);
  expect(t.tools["root:large-command"].description).toBe(
    "Rebuild the pipeline visualization",
  );
  expect(t.tools["root:large-command"].command).toContain(
    "full output saved in transcript",
  );
});

it("bounds large text results without exposing serialized ACP envelopes", () => {
  const t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "tool_call",
      toolCallId: "large-result",
      kind: "execute",
      content: [
        {
          type: "content",
          content: { type: "text", text: "Readable output\n".repeat(4000) },
        },
      ],
    }),
  );
  const block = t.tools["root:large-result"].content[0] as {
    content: { text: string };
  };
  expect(block.content.text.startsWith("Readable output\n")).toBe(true);
  expect(block.content.text).toContain("full output saved in transcript");
  expect(t.trimmed).toBe(true);
});

it("does not invent a tool title when only the provider tool name is available", () => {
  const t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "tool_call",
      toolCallId: "provider-name",
      _meta: { claudeCode: { toolName: "SubagentHandback" } },
    }),
  );
  expect(t.tools["root:provider-name"].title).toBe("");
  expect(t.tools["root:provider-name"].name).toBe("SubagentHandback");
});

it("places worker cards where each worker was first announced in its parent conversation", () => {
  const chunk = (text: string, id = "root") =>
    update({ sessionUpdate: "agent_message_chunk", messageId: text, content: { type: "text", text } }, id);
  let t = reduceEvent(emptyTranscript(), chunk("Before"));
  t = reduceEvent(t, update({ sessionUpdate: "subagent_update", sessionId: "child", title: "Worker" }));
  t = reduceEvent(t, chunk("After"));
  t = reduceEvent(t, update({ sessionUpdate: "subagent_update", sessionId: "child", state: { type: "completed" } }));
  t = reduceEvent(t, update({ sessionUpdate: "subagent_update", sessionId: "nested", title: "Nested" }, "child"));
  const label = (entry: ReturnType<typeof timeline>[number]) =>
    entry.type === "message" ? entry.message.text : entry.type === "subagent" ? entry.worker.title : entry.tool.title;
  expect(withSubagents(timeline(t), t).map(label)).toEqual(["Before", "Worker", "After"]);
  expect(withSubagents(timeline(t, "child"), t, "child").map(label)).toEqual(["Nested"]);
  const announced = t.childSequences?.nested;
  t = reduceEvent(t, event("history_reset", {}));
  expect(t.childSequences?.child).toBeUndefined();
  expect(t.childSequences?.nested).toBe(announced);
  expect(withSubagents(timeline(t), t)).toEqual([]);
  expect(withSubagents(timeline(t, "child"), t, "child").map(label)).toEqual(["Nested"]);
});

it("recovers an unnamed worker's first task title from split spawn updates", () => {
  const spawn = (call: string, child: string, title: string, parent = "root") => [
    update({ sessionUpdate: "tool_call_update", toolCallId: call, rawInput: { description: title } }, parent),
    update({ sessionUpdate: "tool_call_update", toolCallId: call, rawOutput: { metadata: { sessionID: child } } }, parent),
  ];
  const t = [
    ...spawn("other", "child", "Wrong parent", "another-session"),
    ...spawn("first", "child", "Review failed checks"),
    update({ sessionUpdate: "subagent_update", sessionId: "child", state: { type: "working" } }),
    ...spawn("later", "child", "Follow up on review"),
    ...spawn("named", "named", "Spawn description"),
    update({ sessionUpdate: "subagent_update", sessionId: "named", title: "Explicit title" }),
    update({ sessionUpdate: "subagent_update", sessionId: "unknown" }),
  ].reduce(reduceEvent, emptyTranscript());

  const workers = workersWithSpawnTitles(t);
  expect(workers.child).toMatchObject({ title: "Review failed checks", state: { type: "working" } });
  expect(workers.named.title).toBe("Explicit title");
  expect(workers.unknown.title).toBe("Subagent");
  expect(t.children.child.title).toBe("Subagent");
});

it("places a worker card on the tool that spawned it and hides a worker with no place", () => {
  const chunk = (text: string) =>
    update({ sessionUpdate: "agent_message_chunk", messageId: text, content: { type: "text", text } });
  const spawn = (status: string) =>
    update({
      sessionUpdate: status === "pending" ? "tool_call" : "tool_call_update",
      toolCallId: "spawn",
      title: "subagent",
      status,
      ...(status === "pending"
        ? {}
        : { rawOutput: { metadata: { sessionID: "child", status: "completed" } } }),
    });
  const label = (entry: ReturnType<typeof timeline>[number]) =>
    entry.type === "message" ? entry.message.text : entry.type === "subagent" ? entry.worker.title : entry.tool.title;
  let t = reduceEvent(emptyTranscript(), chunk("Before"));
  t = reduceEvent(t, spawn("pending"));
  t = reduceEvent(t, update({ sessionUpdate: "subagent_update", sessionId: "child", title: "Worker" }));
  t = reduceEvent(t, spawn("completed"));
  t = reduceEvent(t, chunk("After"));
  t = reduceEvent(t, update({ sessionUpdate: "subagent_update", sessionId: "orphan", title: "Orphan" }));
  expect(withSubagents(timeline(t), t).map(label)).toEqual(["Before", "subagent", "Worker", "After", "Orphan"]);
  t = reduceEvent(t, event("history_reset", {}));
  expect(withSubagents(timeline(t), t)).toEqual([]);
  t = reduceEvent(t, chunk("Before"));
  t = reduceEvent(t, spawn("pending"));
  t = reduceEvent(t, update({ sessionUpdate: "subagent_update", sessionId: "child", state: { type: "idle" } }));
  t = reduceEvent(t, spawn("completed"));
  t = reduceEvent(t, chunk("After"));
  expect(withSubagents(timeline(t), t).map(label)).toEqual(["Before", "subagent", "Worker", "After"]);
  expect(t.childSequences?.child).toBeUndefined();
  expect(t.childSequences?.orphan).toBeUndefined();
});

it("keeps an announced position when reconnect preserves the transcript order", () => {
  const chunk = (text: string, sequence?: number) =>
    update({
      sessionUpdate: "agent_message_chunk",
      messageId: text,
      content: { type: "text", text },
      ...(sequence === undefined ? {} : { _meta: { harbor: { originalSequence: sequence } } }),
    });
  let t = reduceEvent(emptyTranscript(), chunk("Before"));
  t = reduceEvent(t, update({ sessionUpdate: "subagent_update", sessionId: "child", title: "Worker" }));
  const announced = t.childSequences?.child;
  t = reduceEvent(t, chunk("After"));
  const before = t.messages.find((message) => message.text === "Before")!.sequence;
  const after = t.messages.find((message) => message.text === "After")!.sequence;
  t = reduceEvent(t, event("history_reset", { preserveAuthored: true }));
  t = reduceEvent(t, update({ sessionUpdate: "subagent_update", sessionId: "child", title: "Worker", state: { type: "idle" } }));
  t = reduceEvent(t, chunk("Before", before));
  t = reduceEvent(t, chunk("After", after));
  expect(t.childSequences?.child).toBe(announced);
  const label = (entry: ReturnType<typeof timeline>[number]) =>
    entry.type === "message" ? entry.message.text : entry.type === "subagent" ? entry.worker.title : entry.tool.title;
  expect(withSubagents(timeline(t), t).map(label)).toEqual(["Before", "Worker", "After"]);
});

it("keeps a project agent's subagent transcript separate when reconnecting", () => {
  let t = reduceEvent(emptyTranscript(), event("user_message", { text: "Review the API" }));
  t = reduceEvent(t, update({ sessionUpdate: "subagent_update", sessionId: "native", title: "Check headers" }));
  const reply = { sessionUpdate: "agent_message_chunk", messageId: "reply", content: { type: "text", text: "Headers checked" } };
  t = reduceEvent(t, update(reply, "native"));
  t = reduceEvent(t, event("history_reset", { preserveAuthored: true, preserveSubagents: true }));
  expect(t.children.native.title).toBe("Check headers");
  expect(t.messages.map((m) => m.text)).toEqual(["Review the API", "Headers checked"]);
  t = reduceEvent(t, update(reply, "native"));
  t = reduceEvent(t, event("connected", {}));
  expect(timeline(t, "native")).toMatchObject([{ type: "message", message: { text: "Headers checked" } }]);
  expect(timeline(t)).toMatchObject([{ type: "message", message: { text: "Review the API" } }]);
});

it("replaces replayed worker message streams instead of appending them to saved history", () => {
  let t = reduceEvent(emptyTranscript(), update({ sessionUpdate: "subagent_update", sessionId: "child", title: "Worker" }));
  const chunk = (text: string) => update({ sessionUpdate: "agent_message_chunk", messageId: "native-message", content: { type: "text", text } }, "child");
  t = reduceEvent(t, chunk("Saved worker reply"));
  t = reduceEvent(t, event("history_reset", {}));
  t = reduceEvent(t, chunk("Saved worker "));
  t = reduceEvent(t, chunk("reply"));
  t = reduceEvent(t, event("connected", {}));
  expect(t.messages.filter((m) => m.childId === "child").map((m) => m.text)).toEqual(["Saved worker reply"]);
  t = reduceEvent(t, event("history_reset", {}));
  t = reduceEvent(t, chunk("Saved worker reply"));
  t = reduceEvent(t, event("connected", {}));
  expect(t.messages.filter((m) => m.childId === "child").map((m) => m.text)).toEqual(["Saved worker reply"]);
  t = reduceEvent(t, update({ sessionUpdate: "agent_message_chunk", messageId: "new-message", content: { type: "text", text: "ha" } }, "child"));
  t = reduceEvent(t, update({ sessionUpdate: "agent_message_chunk", messageId: "new-message", content: { type: "text", text: "ha" } }, "child"));
  expect(t.messages.at(-1)?.text).toBe("haha");
});

it("keeps a native worker's human follow-up and tool output once when its history is imported again", () => {
  let t = reduceEvent(emptyTranscript(), update({ sessionUpdate: "subagent_update", sessionId: "child", title: "Worker" }));
  const reply = (id: string, text: string) => update({ sessionUpdate: "agent_message_chunk", messageId: id, content: { type: "text", text } }, "child");
  const tool = () => update({ sessionUpdate: "tool_call", toolCallId: "exec", title: "printf marker", status: "completed", _meta: { terminal_info: { terminal_id: "terminal" } } }, "child");
  const output = () => update({ sessionUpdate: "tool_call_update", toolCallId: "exec", _meta: { terminal_output: { terminal_id: "terminal", data: "marker" } } }, "child");
  t = reduceEvent(t, tool()); t = reduceEvent(t, output());
  t = reduceEvent(t, reply("first", "First worker answer"));
  t = reduceEvent(t, event("child_connected", { childId: "child", viaParent: true, historyLoaded: true }));
  t = reduceEvent(t, event("user_message", { childId: "child", text: "Human follow-up" }));
  t = reduceEvent(t, reply("second", "Second worker answer"));
  t = reduceEvent(t, event("child_history_reset", { childId: "child" }));
  t = reduceEvent(t, tool()); t = reduceEvent(t, output());
  t = reduceEvent(t, reply("first", "First worker "));
  t = reduceEvent(t, reply("first", "answer"));
  t = reduceEvent(t, reply("second", "Second worker answer"));
  t = reduceEvent(t, event("child_connected", { childId: "child", viaParent: true, historyLoaded: true }));
  expect(t.messages.map((m) => m.text)).toEqual(["First worker answer", "Human follow-up", "Second worker answer"]);
  expect(Object.values(t.tools)).toHaveLength(1);
  expect(t.terminals.terminal.output).toBe("marker");
});

it("renders imported parent messages as user bubbles before worker replies and reconciles replay", () => {
  let t = emptyTranscript();
  t.children.worker = {sessionId: "worker", parentId: "root", title: "Worker", description: null, state: {type: "completed"}, capabilities: {harborViaParent: true, harborHistoryLoaded: true}};
  t = reduceEvent(t, update({sessionUpdate: "agent_message_chunk", messageId: "answer", content: {type: "text", text: "Worker response"}}, "worker"));
  const parent = () => update({sessionUpdate: "user_message_chunk", messageId: "native-parent-id", content: {type: "text", text: "Actual parent assignment"}, _meta: {harbor: {source: "codex-native-history", sender: "parent", beforeMessageId: "answer", position: 0.5, timestamp: 150}}}, "worker");
  t = reduceEvent(t, parent());
  expect(t.messages.find(m => m.streamId === "native-parent-id")).toMatchObject({role: "user", label: "Parent", childId: "worker", text: "Actual parent assignment", timestamp: 150, updatedAt: 150});
  expect(timeline(t,"worker").filter(e=>e.type==="message").map(e=>e.type==="message"&&e.message.text)).toEqual(["Actual parent assignment","Worker response"]);
  t = reduceEvent(t,event("child_history_reset",{childId:"worker"}));
  t = reduceEvent(t,parent());
  expect(t.messages.filter(m=>m.streamId==="native-parent-id")).toHaveLength(1);
  expect(t.messages.find(m=>m.streamId==="native-parent-id")?.text).toBe("Actual parent assignment");
});
it("refreshes an attached worker's parent-message history after native continuation", () => {
  let t = emptyTranscript();
  t.children.worker = {sessionId: "worker", parentId: "root", title: "Worker", description: null, state: {type: "completed"}, capabilities: {harborViaParent: true, harborHistoryLoaded: true, harborConnected: true}};
  t = reduceEvent(t,update({sessionUpdate: "subagent_update", sessionId: "worker", state: {type: "working"}}));
  expect(t.children.worker.capabilities).toMatchObject({harborHistoryLoaded:true,harborHistoryDirty:true});
  t = reduceEvent(t,event("child_connected",{childId:"worker",viaParent:true,historyLoaded:true}));
  expect(t.children.worker.capabilities).toMatchObject({harborHistoryLoaded:true,harborHistoryDirty:false});
});

it("restores stored image previews when Grok replays only prompt text", () => {
  const attachments = [{ name: "screen.png", mimeType: "image/png", size: 8, previewSource: "harbor-attachment:batch/0-screen.png" }];
  let t = reduceEvent(emptyTranscript(), event("user_message", { text: "Inspect screen", attachments }));
  expect(t.messages[0].attachments).toEqual(attachments);
  t = reduceEvent(t, event("history_reset", {}));
  t = reduceEvent(t, update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Inspect " } }));
  t = reduceEvent(t, update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "screen" } }));
  expect(t.messages[0].attachments).toEqual(attachments);
});

it("does not reuse an older attachment on a new prompt with the same text", () => {
  let t = reduceEvent(emptyTranscript(), event("user_message", { text: "Inspect", attachments: [{ name: "screen.png", mimeType: "image/png", size: 8, previewSource: "harbor-attachment:batch/0-screen.png" }] }));
  t = reduceEvent(t, event("user_message", { text: "Inspect" }));
  expect(t.messages.at(-1)?.attachments).toBeUndefined();
});


it("omits unavailable encrypted parent receipts when rebuilding saved history", () => {
  let t = emptyTranscript();
  t = reduceEvent(t, update({sessionUpdate: "user_message_chunk", messageId: "encrypted-parent", content: {type: "text", text: "Legacy encrypted placeholder"}, _meta: {harbor: {source: "codex-native-history", sender: "parent", contentUnavailable: true}}}));
  expect(t.messages).toEqual([]);
  t = reduceEvent(t, update({sessionUpdate: "user_message_chunk", messageId: "actual-parent", content: {type: "text", text: "Hello again!"}, _meta: {harbor: {source: "codex-native-history", sender: "parent"}}}));
  expect(t.messages.map(m => m.text)).toEqual(["Hello again!"]);
});

it("shows actual worker reports with their sender and no synthetic user input", () => {
  const incoming = event("worker_message", {reportId: "receipt-1", childId: "worker", senderTitle: "Annotate sidebar", text: "Finished the label change."});
  const t = reduceEvent(emptyTranscript(), incoming);
  expect(t.messages).toMatchObject([{role: "user", label: "Annotate sidebar", text: "Finished the label change.", streamId: "worker-report:receipt-1"}]);
  expect(t.messages[0].childId).toBeUndefined();
});


it("keeps human and agent authorship distinct even with identical message text and attachments", () => {
  const files=[{name:"screen.png",mimeType:"image/png",size:8,previewSource:"harbor-attachment:batch/0-screen.png"}];
  let t=reduceEvent(emptyTranscript(),event("user_message",{text:"Check this",attachments:files}));
  t=reduceEvent(t,event("agent_message",{messageId:"m1",senderId:"parent",senderTitle:"Project",label:"Parent",text:"Check this",attachments:files}));
  expect(t.messages).toMatchObject([{role:"user",authored:true,text:"Check this",attachments:files},{role:"user",authored:true,authorSessionId:"parent",label:"Parent",text:"Check this",attachments:files}]);
  expect(t.messages[0].label).toBeUndefined();
});
it("reconnect preserves authored inputs and orders replayed answers around their original messages", () => {
  let t=reduceEvent(emptyTranscript(),event("user_message",{text:"Human input"}));
  const first=update({sessionUpdate:"agent_message_chunk",messageId:"first-answer",content:{type:"text",text:"First answer"}});
  t=reduceEvent(t,first);
  t=reduceEvent(t,event("agent_message",{messageId:"peer",senderId:"other",senderTitle:"Review",label:"Review",text:"Real peer report"}));
  const second=update({sessionUpdate:"agent_message_chunk",messageId:"second-answer",content:{type:"text",text:"Second answer"}});
  t=reduceEvent(t,second);
  t=reduceEvent(t,event("history_reset",{preserveAuthored:true}));
  t=reduceEvent(t,update({sessionUpdate:"agent_message_chunk",messageId:"first-answer",content:{type:"text",text:"First answer"}}));
  t=reduceEvent(t,update({sessionUpdate:"agent_message_chunk",messageId:"second-answer",content:{type:"text",text:"Second answer"}}));
  expect(timeline(t).filter(e=>e.type==="message").map(e=>e.message.text)).toEqual(["Human input","First answer","Real peer report","Second answer"]);
});
it("legacy recording tools do not fabricate duplicate parent messages", () => {
  const t=reduceEvent(emptyTranscript(),update({sessionUpdate:"tool_call",toolCallId:"old",status:"completed",rawInput:{server:"harbor_project",tool:"record_parent_message",arguments:{message:"Human input"}}}));
  expect(t.messages).toEqual([]);
});

it("keeps new human input after the preceding reply when reconnect resets turn counters", () => {
  let t=reduceEvent(emptyTranscript(),event("user_message",{text:"Earlier request"}));
  t=reduceEvent(t,update({sessionUpdate:"agent_message_chunk",messageId:"prior-reply",content:{type:"text",text:"Earlier reply"}}));
  t=reduceEvent(t,event("history_reset",{preserveAuthored:true}));
  t=reduceEvent(t,update({sessionUpdate:"agent_message_chunk",messageId:"prior-reply",content:{type:"text",text:"Earlier reply"}}));
  const sent=event("user_message",{text:"Replace Annotate with Ask AI",attachments:[{name:"reference.png",mimeType:"image/png",size:8}]});
  t=reduceEvent(t,sent);
  t=reduceEvent(t,update({sessionUpdate:"agent_message_chunk",messageId:"new-reply",content:{type:"text",text:"I will update Ask AI"}}));
  const input=t.messages.find(m=>m.text==="Replace Annotate with Ask AI")!;
  expect(input.sequence).toBe(sent.sequence);
  expect(input.label).toBeUndefined();
  expect(input.attachments).toHaveLength(1);
  expect(timeline(t).filter(e=>e.type==="message").map(e=>e.message.text)).toEqual(["Earlier request","Earlier reply","Replace Annotate with Ask AI","I will update Ask AI"]);
});

it("does not merge new input into a preserved human message when replay contains no answer", () => {
  let t=reduceEvent(emptyTranscript(),event("user_message",{text:"Earlier request"}));
  t=reduceEvent(t,event("history_reset",{preserveAuthored:true}));
  t=reduceEvent(t,event("user_message",{text:"New request"}));
  expect(t.messages.map(m=>m.text)).toEqual(["Earlier request","New request"]);
  expect(new Set(t.messages.map(m=>m.streamId)).size).toBe(2);
});

it("extracts Antigravity toolSummary and CommandLine onto reduced tools across updates", () => {
  let t = reduceEvent(
    emptyTranscript(),
    update({
      sessionUpdate: "tool_call",
      toolCallId: "cmd-1",
      name: "run_command",
      kind: "execute",
      status: "in_progress",
      title: "rg -n accent src/",
      rawInput: {
        CommandLine: "rg -n accent src/",
        WaitMsBeforeAsync: 5000,
        toolSummary: "Check theme CSS variables",
      },
    }),
  );
  t = reduceEvent(
    t,
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "cmd-1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "ok" } }],
    }),
  );
  expect(t.tools["root:cmd-1"]).toMatchObject({
    description: "Check theme CSS variables",
    command: "rg -n accent src/",
  });
});
