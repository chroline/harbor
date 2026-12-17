// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { ChatScroller, VirtualTranscriptTurn } from "./ChatScroller";
import { conversationOutputKey } from "./Chat";
import { planReviewEntries } from "../lib/plan-review";
import {
  emptyTranscript,
  reduceEvent,
  timeline,
  type RecordedInteraction,
  type TimelineEntry,
} from "../lib/protocol";
import { planRequests, reviewText } from "../../tests/providers/plan-reviews";

const observers: {
  target?: Element;
  callback: IntersectionObserverCallback;
}[] = [];
beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      entry: (typeof observers)[number];
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.target = target;
      }
      disconnect() {}
      unobserve() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  window.matchMedia = vi.fn().mockReturnValue({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  });
  Element.prototype.scrollTo = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("unmounts offscreen content, retains measured space and IDs, and protects focused controls", () => {
  const heightCache = new Map<string, number>();
  const { container, unmount } = render(
    <ChatScroller
      ready
      heightCache={heightCache}
      onScrollPosition={() => {}}
      minimapItems={[]}
    >
      <VirtualTranscriptTurn id="old">
        <button>Old control</button>
      </VirtualTranscriptTurn>
      <VirtualTranscriptTurn id="live" live>
        <p>Streaming reply</p>
      </VirtualTranscriptTurn>
    </ChatScroller>,
  );
  const old = container.querySelector<HTMLElement>('[data-message-id="old"]')!;
  const observer = observers.find((o) => o.target === old)!;
  const visibility = (visible: boolean) =>
    act(() =>
      observer.callback(
        [
          {
            target: old,
            isIntersecting: visible,
          } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      ),
    );
  expect(screen.queryByText("Old control")).toBeNull();
  expect(screen.getByText("Streaming reply")).toBeTruthy();
  expect(old.style.height).toBe("240px");
  vi.spyOn(old, "getBoundingClientRect").mockReturnValue({
    height: 640,
  } as DOMRect);
  visibility(true);
  const button = screen.getByText("Old control");
  fireEvent.focus(button);
  visibility(false);
  expect(screen.getByText("Old control")).toBeTruthy();
  fireEvent.blur(button, { relatedTarget: document.body });
  expect(screen.queryByText("Old control")).toBeNull();
  expect(old.style.height).toBe("640px");
  expect(old.dataset.messageId).toBe("old");
  visibility(true);
  expect(screen.getByText("Old control")).toBeTruthy();
  unmount();
  const restored = render(
    <ChatScroller
      ready
      heightCache={heightCache}
      onScrollPosition={() => {}}
      minimapItems={[]}
    >
      <VirtualTranscriptTurn id="old">
        <button>Old control</button>
      </VirtualTranscriptTurn>
    </ChatScroller>,
  );
  expect(
    restored.container.querySelector<HTMLElement>('[data-message-id="old"]')!
      .style.height,
  ).toBe("640px");
});

it("glides new output and stops when user input or a scroll reset interrupts it", () => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  });
  let frameId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = ++frameId;
    frames.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });

  const saved = { text: "Saved reply" };
  const chat = (latestOutput: object) => (
    <ChatScroller
      ready
      latestOutput={latestOutput}
      onScrollPosition={() => {}}
      minimapItems={[]}
    >
      <VirtualTranscriptTurn id="old">
        <p>Saved reply</p>
      </VirtualTranscriptTurn>
      <VirtualTranscriptTurn id="live" live>
        <p>Streaming reply</p>
      </VirtualTranscriptTurn>
    </ChatScroller>
  );
  const { container, rerender } = render(chat(saved));

  const viewport = container.querySelector<HTMLElement>(
    '[data-slot="message-scroller-viewport"]',
  )!;
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: 1000,
  });
  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    value: 600,
  });
  viewport.scrollTop = 300;
  viewport.setAttribute("data-autoscrolling", "");
  viewport.removeAttribute("data-pending-scroll");

  // An unrelated update leaves this conversation’s last message intact.
  rerender(chat(saved));
  viewport.scrollTo({ top: 400, behavior: "auto" });
  expect(Element.prototype.scrollTo).toHaveBeenLastCalledWith({
    top: 400,
    behavior: "auto",
  });

  rerender(chat({ text: "New reply" }));
  viewport.setAttribute("data-autoscrolling", "");
  viewport.scrollTo({ top: 400, behavior: "auto" });
  // Glide waits for rAF rather than snapping immediately to 400.
  expect(viewport.scrollTop).toBe(300);

  let now = 16;
  for (let i = 0; i < 4 && frames.size > 0; i++) {
    const batch = [...frames.entries()];
    frames.clear();
    for (const [, cb] of batch) cb(now);
    now += 16;
  }
  expect(viewport.scrollTop).toBeGreaterThan(300);
  expect(viewport.scrollTop).toBeLessThan(400);

  // User wheel cancels the active glide immediately.
  fireEvent.wheel(viewport, { deltaY: -100 });
  const stoppedAt = viewport.scrollTop;
  const remaining = [...frames.entries()];
  frames.clear();
  for (const [, cb] of remaining) cb(now + 16);
  expect(viewport.scrollTop).toBe(stoppedAt);

  viewport.setAttribute("data-autoscrolling", "");
  viewport.scrollTo({ top: 400, behavior: "auto" });
  const firstStep = [...frames.values()];
  frames.clear();
  for (const cb of firstStep) cb(now + 32);
  expect(viewport.scrollTop).toBeGreaterThan(stoppedAt);

  // The browser can restore an older position between glide frames.
  viewport.scrollTop = 300;
  const secondStep = [...frames.values()];
  frames.clear();
  for (const cb of secondStep) cb(now + 48);
  expect(Element.prototype.scrollTo).toHaveBeenLastCalledWith({
    top: 400,
    behavior: "instant",
  });
  expect(frames.size).toBe(0);

  // Opening a saved chat replaces estimates with measured historical rows.
  // That correction should stay pinned rather than gliding through history.
  const old = container.querySelector<HTMLElement>('[data-message-id="old"]')!;
  vi.spyOn(old, "getBoundingClientRect").mockReturnValue({
    height: 540,
  } as DOMRect);
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: 1300,
  });
  const observer = observers.find((o) => o.target === old)!;
  viewport.setAttribute("data-autoscrolling", "");
  viewport.setAttribute("data-scrollable", "start");
  act(() => {
    observer.callback(
      [
        {
          target: old,
          isIntersecting: true,
        } as unknown as IntersectionObserverEntry,
      ],
      {} as IntersectionObserver,
    );
  });
  // Preserve the bottom in the same commit, before ResizeObserver can move it.
  expect(Element.prototype.scrollTo).toHaveBeenLastCalledWith({
    top: 700,
    behavior: "instant",
  });
});

it("tracks live terminal, request, and plan updates while keeping derived last entries stable", () => {
  // 1. Live tool_terminal updates end the opening hold for visible tools,
  //    while unrelated terminal updates keep the key unchanged.
  let transcript = emptyTranscript();
  transcript = reduceEvent(transcript, {
    sequence: 1,
    sessionId: "chat",
    timestamp: 1000,
    kind: "session/update",
    payload: {
      sessionId: "root",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Run tests",
        status: "in_progress",
        content: [{ type: "terminal", terminalId: "term-1" }],
      },
    },
  });
  transcript = reduceEvent(transcript, {
    sequence: 2,
    sessionId: "chat",
    timestamp: 1001,
    kind: "tool_terminal",
    payload: { terminalId: "term-1", output: "running...\n" },
  });
  const baseEntries = timeline(transcript);
  expect(baseEntries).toHaveLength(1);
  const baseKey = conversationOutputKey({
    entries: baseEntries,
    terminals: transcript.terminals,
    requests: [],
    plan: transcript.plan,
  });

  // Unrelated terminal update should not change the key.
  const withOtherTerminal = reduceEvent(transcript, {
    sequence: 3,
    sessionId: "chat",
    timestamp: 1002,
    kind: "tool_terminal",
    payload: { terminalId: "other-worker-term", output: "noise\n" },
  });
  expect(
    conversationOutputKey({
      entries: timeline(withOtherTerminal),
      terminals: withOtherTerminal.terminals,
      requests: [],
      plan: withOtherTerminal.plan,
    }),
  ).toBe(baseKey);

  // Visible tool's terminal update changes the key even though tool object is unchanged.
  const withLiveTerminal = reduceEvent(withOtherTerminal, {
    sequence: 4,
    sessionId: "chat",
    timestamp: 1003,
    kind: "tool_terminal",
    payload: { terminalId: "term-1", output: "running...\npassed\n" },
  });
  expect(timeline(withLiveTerminal)[0]).toEqual(baseEntries[0]);
  expect(
    conversationOutputKey({
      entries: timeline(withLiveTerminal),
      terminals: withLiveTerminal.terminals,
      requests: [],
      plan: withLiveTerminal.plan,
    }),
  ).not.toBe(baseKey);

  // Permission request or plan update changes the key.
  expect(
    conversationOutputKey({
      entries: timeline(transcript),
      terminals: transcript.terminals,
      requests: [{ id: "req-1", method: "session/request_permission", params: {} }],
      plan: transcript.plan,
    }),
  ).not.toBe(baseKey);

  expect(
    conversationOutputKey({
      entries: timeline(transcript),
      terminals: transcript.terminals,
      requests: [],
      plan: [{ content: "Step 1", status: "in_progress" }],
    }),
  ).not.toBe(baseKey);

  // 2. Derived last entries (plan review, post-plan remainder, starting prompt,
  //    remapped subagent) stay stable across rebuilds.
  const interaction: RecordedInteraction = {
    ...planRequests.codex,
    sequence: 10,
    timestamp: 2000,
    status: "answered",
    result: { outcome: { outcome: "selected", optionId: "approve" } },
  };
  const planBase: TimelineEntry[] = [
    {
      type: "message",
      sequence: 9,
      message: {
        id: "m1",
        streamId: "m1",
        sequence: 9,
        role: "assistant",
        text: reviewText,
        timestamp: 1999,
      },
    },
  ];
  const rebuiltPlanA = planReviewEntries(planBase, [interaction]);
  const rebuiltPlanB = planReviewEntries(planBase, [interaction]);
  expect(rebuiltPlanA.at(-1)).not.toBe(rebuiltPlanB.at(-1));
  expect(
    conversationOutputKey({
      entries: rebuiltPlanA,
      terminals: {},
      requests: [],
      plan: [],
    }),
  ).toBe(
    conversationOutputKey({
      entries: rebuiltPlanB,
      terminals: {},
      requests: [],
      plan: [],
    }),
  );

  // Post-plan remainder rebuilds a new message object each time.
  const remainderBase: TimelineEntry[] = [
    {
      type: "message",
      sequence: 9,
      message: {
        id: "m2",
        streamId: "m2",
        sequence: 9,
        role: "assistant",
        text: `${reviewText}\nContinuing after approval.`,
        timestamp: 1999,
      },
    },
  ];
  const remainderA = planReviewEntries(remainderBase, [interaction]);
  const remainderB = planReviewEntries(remainderBase, [interaction]);
  expect(remainderA.at(-1)).not.toBe(remainderB.at(-1));
  expect(
    conversationOutputKey({
      entries: remainderA,
      terminals: {},
      requests: [],
      plan: [],
    }),
  ).toBe(
    conversationOutputKey({
      entries: remainderB,
      terminals: {},
      requests: [],
      plan: [],
    }),
  );

  // Starting prompt rebuilds a new message object each time.
  const makeStarting = (): TimelineEntry[] => [
    {
      type: "message",
      sequence: Number.MAX_SAFE_INTEGER,
      message: {
        id: "starting-prompt",
        streamId: "starting-prompt",
        sequence: Number.MAX_SAFE_INTEGER,
        role: "user",
        text: "Fix the bug",
        timestamp: 3000,
      },
    },
  ];
  expect(
    conversationOutputKey({
      entries: makeStarting(),
      terminals: {},
      requests: [],
      plan: [],
    }),
  ).toBe(
    conversationOutputKey({
      entries: makeStarting(),
      terminals: {},
      requests: [],
      plan: [],
    }),
  );

  // Remapped subagent object stays stable when visible fields are unchanged.
  const makeSubagent = (): TimelineEntry[] => [
    {
      type: "subagent",
      sequence: 5,
      worker: {
        sessionId: "worker-1",
        parentId: "root",
        title: "Explore codebase",
        description: "Find files",
        state: { type: "completed" },
        capabilities: {},
      },
    },
  ];
  expect(
    conversationOutputKey({
      entries: makeSubagent(),
      terminals: {},
      requests: [],
      plan: [],
    }),
  ).toBe(
    conversationOutputKey({
      entries: makeSubagent(),
      terminals: {},
      requests: [],
      plan: [],
    }),
  );
});
