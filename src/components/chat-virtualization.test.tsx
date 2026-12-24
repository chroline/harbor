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

const observers: {
  target?: Element;
  callback: IntersectionObserverCallback;
}[] = [];
const resizeObservers: {
  target?: Element;
  callback: ResizeObserverCallback;
}[] = [];
beforeEach(() => {
  observers.length = 0;
  resizeObservers.length = 0;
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
      entry: (typeof resizeObservers)[number];
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback };
        resizeObservers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.target = target;
      }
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
  const tool = { id: "terminal" };
  const chat = (output: object) => (
    <ChatScroller
      ready
      readOutput={() => [tool, output]}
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

  // Opening a saved chat replaces estimates with measured historical rows.
  // That correction should stay pinned rather than gliding through history.
  const old = container.querySelector<HTMLElement>('[data-message-id="old"]')!;
  vi.spyOn(old, "getBoundingClientRect").mockReturnValue({
    top: -400,
    bottom: 140,
    width: 800,
    height: 540,
  } as DOMRect);
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: 1300,
  });
  const observer = observers.find((o) => o.target === old)!;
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
  // Preserve the bottom synchronously while cold-opening, before any glide runs.
  expect(Element.prototype.scrollTo).toHaveBeenLastCalledWith({
    top: 700,
    behavior: "instant",
  });

  // Live terminal output changes even when the tool itself stays the same.
  rerender(chat({ text: "New reply" }));
  const live = container.querySelector<HTMLElement>('[data-message-id="live"]')!;
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({
    top: 0,
    bottom: 600,
    width: 800,
    height: 600,
  } as DOMRect);
  vi.spyOn(live, "getBoundingClientRect").mockReturnValue({
    top: 200,
    bottom: 650,
    width: 800,
    height: 450,
  } as DOMRect);
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: 1000,
  });
  viewport.scrollTop = 300;
  const liveRo = [...resizeObservers].reverse().find((o) => o.target === live)!;
  viewport.setAttribute("data-autoscrolling", "");
  // Live turn growth via ResizeObserver must not abort or bypass the rAF glide.
  act(() => {
    liveRo.callback([], {} as ResizeObserver);
  });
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
});

it("evaluates estimateHeight at most once per unmeasured turn across streaming rerenders", () => {
  const estimateHeight = vi.fn(() => 480);
  const { rerender } = render(
    <ChatScroller ready onScrollPosition={() => {}} minimapItems={[]}>
      <VirtualTranscriptTurn id="old" estimateHeight={estimateHeight}>
        <p>Historical</p>
      </VirtualTranscriptTurn>
      <VirtualTranscriptTurn id="live" live>
        <p>Chunk 1</p>
      </VirtualTranscriptTurn>
    </ChatScroller>,
  );
  expect(estimateHeight).toHaveBeenCalledTimes(1);
  for (let i = 2; i <= 5; i++) {
    rerender(
      <ChatScroller ready onScrollPosition={() => {}} minimapItems={[]}>
        <VirtualTranscriptTurn id="old" estimateHeight={estimateHeight}>
          <p>Historical</p>
        </VirtualTranscriptTurn>
        <VirtualTranscriptTurn id="live" live>
          <p>Chunk {i}</p>
        </VirtualTranscriptTurn>
      </ChatScroller>,
    );
  }
  expect(estimateHeight).toHaveBeenCalledTimes(1);
});

it("compensates scrollTop when above-viewport turns mount or resize without jumping in-view edits", () => {
  const heightCache = new Map<string, number>();
  const { container } = render(
    <ChatScroller
      ready
      heightCache={heightCache}
      onScrollPosition={() => {}}
      minimapItems={[]}
    >
      <VirtualTranscriptTurn id="above" estimateHeight={() => 240} user>
        <p>Long historical reply</p>
      </VirtualTranscriptTurn>
      <VirtualTranscriptTurn id="visible" estimateHeight={() => 300} user>
        <p>Currently reading</p>
      </VirtualTranscriptTurn>
      <VirtualTranscriptTurn id="below" estimateHeight={() => 240} user>
        <p>Below viewport</p>
      </VirtualTranscriptTurn>
      <VirtualTranscriptTurn id="live" live user>
        <p>Latest turn</p>
      </VirtualTranscriptTurn>
    </ChatScroller>,
  );

  const viewport = container.querySelector<HTMLElement>(
    '[data-slot="message-scroller-viewport"]',
  )!;
  const above = container.querySelector<HTMLElement>('[data-message-id="above"]')!;
  const visible = container.querySelector<HTMLElement>('[data-message-id="visible"]')!;
  const below = container.querySelector<HTMLElement>('[data-message-id="below"]')!;

  viewport.removeAttribute("data-pending-scroll");
  viewport.setAttribute("data-scrollable", "start end");
  viewport.scrollTop = 1000;
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({
    top: 100,
    bottom: 700,
    width: 800,
    height: 600,
  } as DOMRect);

  // 1. Mounting a turn above the viewport expands it from 240px to 1440px (+1200px).
  let aboveWidth = 800;
  let aboveHeight = 1440;
  let aboveTop = -1400;
  vi.spyOn(above, "getBoundingClientRect").mockImplementation(
    () =>
      ({
        top: aboveTop,
        bottom: aboveTop + aboveHeight,
        width: aboveWidth,
        height: aboveHeight,
      }) as DOMRect,
  );
  const aboveIo = observers.find((o) => o.target === above)!;
  act(() => {
    aboveIo.callback(
      [{ target: above, isIntersecting: true } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  });
  expect(viewport.scrollTop).toBe(2200);

  // 2. Async resize of that mounted turn while strictly above the viewport (+300px).
  aboveHeight = 1740;
  const aboveRo = [...resizeObservers].reverse().find((o) => o.target === above)!;
  act(() => {
    aboveRo.callback([], {} as ResizeObserver);
  });
  expect(viewport.scrollTop).toBe(2500);

  // 2b. Hidden pane (0x0 rect, e.g. display: none) must not poison cached height or scrollTop.
  aboveWidth = 0;
  aboveHeight = 0;
  act(() => {
    aboveRo.callback([], {} as ResizeObserver);
  });
  expect(viewport.scrollTop).toBe(2500);
  expect(heightCache.get("above")).toBe(1740);
  aboveWidth = 800;
  aboveHeight = 1740;

  // 3. Mounting a turn below the viewport must not shift scrollTop.
  vi.spyOn(below, "getBoundingClientRect").mockReturnValue({
    top: 900,
    bottom: 1600,
    width: 800,
    height: 700,
  } as DOMRect);
  const belowIo = observers.find((o) => o.target === below)!;
  act(() => {
    belowIo.callback(
      [{ target: below, isIntersecting: true } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  });
  expect(viewport.scrollTop).toBe(2500);

  // 4. Resizing a turn that straddles the top of the viewport (e.g. user expands an activity)
  // must not jump scrollTop away from the clicked control.
  let visibleHeight = 300;
  vi.spyOn(visible, "getBoundingClientRect").mockImplementation(
    () =>
      ({
        top: 20,
        bottom: 20 + visibleHeight,
        width: 800,
        height: visibleHeight,
      }) as DOMRect,
  );
  const visibleIo = observers.find((o) => o.target === visible)!;
  act(() => {
    visibleIo.callback(
      [{ target: visible, isIntersecting: true } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  });
  const topBeforeExpand = viewport.scrollTop;
  visibleHeight = 750;
  const visibleRo = [...resizeObservers].reverse().find((o) => o.target === visible)!;
  act(() => {
    visibleRo.callback([], {} as ResizeObserver);
  });
  expect(viewport.scrollTop).toBe(topBeforeExpand);

  // 5. Scrolling up while data-autoscrolling is still active must not yank back to bottom.
  vi.mocked(Element.prototype.scrollTo).mockClear();
  viewport.setAttribute("data-autoscrolling", "");
  viewport.setAttribute("data-scrollable", "start");
  fireEvent.wheel(viewport, { deltaY: -80 });
  aboveTop = -2000;
  aboveHeight = 1940;
  act(() => {
    aboveRo.callback([], {} as ResizeObserver);
  });
  expect(Element.prototype.scrollTo).not.toHaveBeenCalled();
  expect(viewport.scrollTop).toBe(topBeforeExpand + 200);
});
