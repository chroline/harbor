import { ThinkingIndicator } from "./ui/thinking-indicator";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type ReactNode,
  type CSSProperties,
  type FocusEventHandler,
} from "react";
import { useReducedMotion } from "motion/react";
import { flushSync } from "react-dom";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
  useMessageScrollerScrollable,
} from "./ui/message-scroller";

import { ChatMinimap, type ChatMinimapItem } from "./ui/chat-minimap";

const OVERLAP_CLEARANCE = 8;
const GUTTER_CLEARANCE = 12;
const REVEAL_TURN_EVENT = "harbor:reveal-turn";
const TURN_OVERSCAN = 1200;
const FOLLOW_GLIDE_TAU_MS = 50;
const SCROLL_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
  " ",
]);
const prefersReducedMotion = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function minimapOverlapsContent(root: HTMLElement) {
  const content = root.querySelector<HTMLElement>(".conversation-content");
  const minimap = root.querySelector<HTMLElement>(".chat-minimap");
  if (!content || !minimap) return false;
  const padding =
    Number.parseFloat(getComputedStyle(content).paddingInlineStart) || 0;
  // Compare against the text and bubbles, not the column's empty padding.
  return (
    content.getBoundingClientRect().left + padding <
    minimap.getBoundingClientRect().right + OVERLAP_CLEARANCE
  );
}

function pointerInMinimapGutter(root: HTMLElement, clientX: number) {
  const minimap = root.querySelector<HTMLElement>(".chat-minimap");
  if (!minimap) return false;
  const rootLeft = root.getBoundingClientRect().left;
  return (
    clientX - rootLeft <=
    minimap.getBoundingClientRect().right - rootLeft + GUTTER_CLEARANCE
  );
}

type VirtualLayoutChange = (
  row: HTMLElement,
  delta: number,
  reason: "mount" | "resize",
) => void;

const TranscriptScrollerContext = createContext<VirtualLayoutChange | null>(
  null,
);
const TranscriptHeightsContext = createContext<Map<string, number> | null>(
  null,
);
export const useTranscriptScroller = () =>
  useContext(TranscriptScrollerContext) !== null;

export function TranscriptRow({
  id,
  anchor = false,
  user = false,
  className,
  children,
  ref,
  style,
  onFocusCapture,
  onBlurCapture,
  virtualMounted,
}: {
  id: string;
  anchor?: boolean;
  user?: boolean;
  className?: string;
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
  style?: CSSProperties;
  onFocusCapture?: FocusEventHandler<HTMLDivElement>;
  onBlurCapture?: FocusEventHandler<HTMLDivElement>;
  virtualMounted?: boolean;
}) {
  const inScroller = useTranscriptScroller();
  const rowClassName =
    [user && "transcript-turn", className].filter(Boolean).join(" ") ||
    undefined;
  return inScroller ? (
    <MessageScrollerItem
      ref={ref}
      style={style}
      onFocusCapture={onFocusCapture}
      onBlurCapture={onBlurCapture}
      data-virtual-mounted={virtualMounted}
      messageId={id}
      scrollAnchor={anchor}
      className={rowClassName}
    >
      {children}
    </MessageScrollerItem>
  ) : (
    <div
      ref={ref}
      style={style}
      onFocusCapture={onFocusCapture}
      onBlurCapture={onBlurCapture}
      data-virtual-mounted={virtualMounted}
      data-transcript-row={id}
      className={rowClassName}
    >
      {children}
    </div>
  );
}

/** Keep stable scroll targets while unmounting expensive offscreen markdown,
 * images, and tool output. Virtualize whole turns to preserve sticky prompts. */
export function VirtualTranscriptTurn({
  id,
  anchor = false,
  user = false,
  className,
  live = false,
  estimateHeight,
  children,
}: {
  id: string;
  anchor?: boolean;
  user?: boolean;
  className?: string;
  live?: boolean;
  estimateHeight?: () => number;
  children: ReactNode;
}) {
  const onVirtualLayoutChange = useContext(TranscriptScrollerContext);
  const enabled =
    onVirtualLayoutChange !== null &&
    typeof IntersectionObserver !== "undefined";
  const heights = useContext(TranscriptHeightsContext);
  const row = useRef<HTMLDivElement>(null);
  const [estimatedHeight] = useState(
    () => heights?.get(id) ?? estimateHeight?.() ?? 240,
  );
  const lastHeight = useRef(estimatedHeight);
  const [nearby, setNearby] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [focused, setFocused] = useState(false);
  const mounted = !enabled || nearby || revealed || live || focused;
  const placeholderHeight = mounted
    ? undefined
    : (heights?.get(id) ?? lastHeight.current);

  useLayoutEffect(() => {
    const element = row.current;
    if (!element || !enabled) return;
    const root = element.closest<HTMLElement>(
      '[data-slot="message-scroller-viewport"]',
    );
    const observer = new IntersectionObserver(
      ([entry]) => setNearby(entry.isIntersecting),
      { root, rootMargin: `${TURN_OVERSCAN}px 0px` },
    );
    let revealFrame = 0;
    const reveal = () => {
      setRevealed(true);
      cancelAnimationFrame(revealFrame);
      // Hold premeasured content until the jump's intersection observations
      // arrive, then let visibility own it again (including unused overscan).
      revealFrame = requestAnimationFrame(() => {
        revealFrame = requestAnimationFrame(() => setRevealed(false));
      });
    };
    element.addEventListener(REVEAL_TURN_EVENT, reveal);
    observer.observe(element);
    return () => {
      element.removeEventListener(REVEAL_TURN_EVENT, reveal);
      observer.disconnect();
      cancelAnimationFrame(revealFrame);
    };
  }, [enabled]);

  useLayoutEffect(() => {
    const element = row.current;
    if (!element || !mounted) return;
    const measure = (reason: "mount" | "resize") => {
      const rect = element.getBoundingClientRect();
      // Ignore hidden panes (e.g. display: none while viewing another tab).
      if (rect.width === 0 && rect.height === 0) return;
      const previousHeight = lastHeight.current;
      const nextHeight = rect.height;
      lastHeight.current = nextHeight;
      heights?.set(id, nextHeight);
      const delta = nextHeight - previousHeight;
      if (enabled && Math.abs(delta) >= 0.01)
        onVirtualLayoutChange?.(element, delta, reason);
    };
    measure("mount");
    const observer = new ResizeObserver(() => measure("resize"));
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, mounted, heights, id, onVirtualLayoutChange]);

  return (
    <TranscriptRow
      ref={row}
      id={id}
      anchor={anchor}
      user={user}
      className={className}
      style={
        placeholderHeight === undefined
          ? undefined
          : { height: placeholderHeight }
      }
      virtualMounted={mounted}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setFocused(false);
      }}
    >
      {mounted && children}
    </TranscriptRow>
  );
}

function ScrollContent({
  children,
  readOutput,
  onScrollPosition,
  requestId,
  minimapItems,
}: {
  children: ReactNode;
  readOutput?: () => readonly unknown[];
  onScrollPosition: (top: number) => void;
  requestId?: string;
  minimapItems: readonly ChatMinimapItem[];
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const { scrollToMessage, scrollToEnd } = useMessageScroller();
  const virtualLayoutHeight = useRef<number | undefined>(undefined);
  const navigatingRef = useRef(false);
  const shiftGlideRef = useRef<((delta: number) => void) | null>(null);
  const initialOutput = useRef<readonly unknown[] | null>(null);
  const openingObserver = useRef<ResizeObserver | null>(null);
  const finishOpening = useCallback(() => {
    openingObserver.current?.disconnect();
    openingObserver.current = null;
    initialOutput.current = null;
  }, []);
  const onVirtualLayoutChange = useCallback<VirtualLayoutChange>(
    (row, delta, reason) => {
      const element = viewport.current;
      if (
        !element ||
        !delta ||
        navigatingRef.current ||
        element.hasAttribute("data-pending-scroll")
      )
        return;
      const scrollableEnd =
        element.getAttribute("data-scrollable")?.split(" ").includes("end") ??
        false;
      // While cold-opening a conversation, keep the latest edge pinned.
      if (openingObserver.current && !scrollableEnd) {
        virtualLayoutHeight.current = element.scrollHeight;
        scrollToEnd({ behavior: "instant" });
        return;
      }
      const viewRect = element.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      // Only rows above the viewport shift visible content. Leaving in-view
      // growth alone keeps both the live-streaming glide and user-triggered
      // disclosures (e.g. expanding an activity) undisturbed.
      const oldBottom = rowRect.bottom - delta;
      const aboveViewport =
        reason === "mount"
          ? rowRect.top < viewRect.top - 1
          : oldBottom <= viewRect.top + 1;
      if (!aboveViewport) return;
      virtualLayoutHeight.current = element.scrollHeight;
      if (element.scrollTop <= 1) return;
      element.scrollTop = Math.max(0, element.scrollTop + delta);
      shiftGlideRef.current?.(delta);
    },
    [scrollToEnd],
  );
  const scrollFrame = useRef<HTMLDivElement>(null);
  const pointerX = useRef<number | null>(null);
  const [currentItemId, setCurrentItemId] = useState<string | null>(null);
  const [overlaps, setOverlaps] = useState(false);
  const [gutter, setGutter] = useState(false);
  const showMinimap = minimapItems.length > 1;

  useLayoutEffect(() => {
    const root = scrollFrame.current;
    if (!root || !showMinimap) {
      setOverlaps(false);
      return;
    }
    const measure = () => {
      setOverlaps((current) => {
        const next = minimapOverlapsContent(root);
        return current === next ? current : next;
      });
      if (pointerX.current === null) return;
      const inGutter = pointerInMinimapGutter(root, pointerX.current);
      setGutter((current) => (current === inGutter ? current : inGutter));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    const content = root.querySelector(".conversation-content");
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [showMinimap]);

  const trackPointer = (event: { clientX: number }) => {
    const root = scrollFrame.current;
    if (!root) return;
    pointerX.current = event.clientX;
    const inGutter = pointerInMinimapGutter(root, event.clientX);
    setGutter((current) => (current === inGutter ? current : inGutter));
  };

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !minimapItems.length) return;
    const ids = new Set(minimapItems.map((item) => item.id));
    let frame = 0;
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const readingLine = element.getBoundingClientRect().top + 80;
        let current = minimapItems[0].id;
        for (const row of element.querySelectorAll<HTMLElement>(
          "[data-message-id]",
        )) {
          if (
            ids.has(row.dataset.messageId!) &&
            row.getBoundingClientRect().top <= readingLine
          )
            current = row.dataset.messageId!;
        }
        setCurrentItemId(current);
      });
    };
    element.addEventListener("scroll", sync, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    observer?.observe(element);
    if (element.firstElementChild) observer?.observe(element.firstElementChild);
    sync();
    return () => {
      element.removeEventListener("scroll", sync);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [minimapItems]);
  const onPosition = useRef(onScrollPosition);
  onPosition.current = onScrollPosition;
  const liveEdge = useRef(true);
  const lastRequest = useRef(requestId);
  const reducedMotion = useReducedMotion();
  const cleanupViewport = useRef<(() => void) | null>(null);
  const { end } = useMessageScrollerScrollable();

  useLayoutEffect(() => {
    const element = viewport.current;
    const content = element?.firstElementChild;
    if (!element || !content) return;

    // Measure the opening screen before paint instead of waiting for the
    // intersection observers to replace visible placeholders.
    const pin = () => scrollToEnd({ behavior: "instant" });
    pin();
    const top = element.getBoundingClientRect().top - TURN_OVERSCAN;
    let row = element.clientHeight ? content.lastElementChild : null;
    for (; row; row = row.previousElementSibling) {
      if (row.getAttribute("data-virtual-mounted") !== "false") continue;
      if (row.getBoundingClientRect().bottom <= top) break;
      row.dispatchEvent(new Event(REVEAL_TURN_EVENT));
    }

    // Saved content can keep resizing (e.g. images). Only start following
    // with a glide once this chat changes or the reader takes control.
    const observer = new ResizeObserver(pin);
    openingObserver.current = observer;
    observer.observe(element);
    observer.observe(content);
    return finishOpening;
  }, [finishOpening, scrollToEnd]);

  useLayoutEffect(() => {
    if (!openingObserver.current || !readOutput) return;
    const current = readOutput();
    const initial = initialOutput.current;
    if (!initial) initialOutput.current = current;
    else if (
      current.length !== initial.length ||
      current.some((item, i) => item !== initial[i])
    ) finishOpening();
  }, [finishOpening, readOutput]);

  const attachViewport = useCallback((element: HTMLDivElement | null) => {
    // A conversation can switch before the browser dispatches its final scroll
    // event. Save the actual DOM position while its viewport is still attached.
    if (!element && viewport.current) {
      onPosition.current(viewport.current.scrollTop);
    }
    if (viewport.current !== element) {
      cleanupViewport.current?.();
      cleanupViewport.current = null;
    }
    viewport.current = element;
    if (!element || cleanupViewport.current) return;

    // CSS `scroll-behavior: smooth` restarts from zero velocity on every
    // follow-output `scrollTo`, causing sawtooth stutters and lag during long
    // generations. Drive follow-end updates with a continuous rAF glide so
    // growing output updates the target smoothly in-flight.
    const nativeScrollTo =
      typeof element.scrollTo === "function"
        ? element.scrollTo.bind(element)
        : null;
    let glideFrame = 0;
    let gliding = false;
    let targetTop = 0;
    let lastTime = 0;
    let previousTop = -Infinity;

    const stopGlide = () => {
      if (glideFrame) {
        cancelAnimationFrame(glideFrame);
        glideFrame = 0;
      }
      gliding = false;
      lastTime = 0;
      previousTop = -Infinity;
    };

    shiftGlideRef.current = (delta: number) => {
      if (!gliding) return;
      targetTop = Math.max(0, targetTop + delta);
      if (Number.isFinite(previousTop)) previousTop = Math.max(0, previousTop + delta);
    };

    const step = (now: number) => {
      glideFrame = 0;
      const maxTop = Math.max(0, element.scrollHeight - element.clientHeight);
      const goal = Math.min(targetTop, maxTop);
      const top = element.scrollTop;
      const remaining = goal - top;
      // A native scroll adjustment can undo a frame. Hand the destination
      // back to the browser if the glide can no longer advance toward it.
      if (
        remaining <= 0.5 ||
        top <= previousTop ||
        prefersReducedMotion() ||
        element.hasAttribute("data-pending-scroll")
      ) {
        stopGlide();
        if (remaining > 0)
          nativeScrollTo?.({ top: goal, behavior: "instant" });
        return;
      }
      const dt = lastTime ? Math.min(24, Math.max(1, now - lastTime)) : 16.67;
      lastTime = now;
      previousTop = top;
      const alpha = 1 - Math.exp(-dt / FOLLOW_GLIDE_TAU_MS);
      const delta = remaining > 1 ? Math.max(1, remaining * alpha) : remaining;
      element.scrollTop = Math.min(goal, top + delta);
      glideFrame = requestAnimationFrame(step);
    };

    const onWheel = () => stopGlide();
    const onTouchMove = () => stopGlide();
    const onPointerDown = (event: PointerEvent) => {
      if (event.target === element && event.offsetX > element.clientWidth)
        stopGlide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) stopGlide();
    };

    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("touchmove", onTouchMove, { passive: true });
    element.addEventListener("pointerdown", onPointerDown, { passive: true });
    element.addEventListener("keydown", onKeyDown);

    const hasOwnScrollTo = Object.prototype.hasOwnProperty.call(
      element,
      "scrollTo",
    );
    const previousDescriptor = hasOwnScrollTo
      ? Object.getOwnPropertyDescriptor(element, "scrollTo")
      : undefined;

    if (nativeScrollTo) {
      element.scrollTo = ((
        optionsOrX?: ScrollToOptions | number,
        y?: number,
      ) => {
        if (
          typeof optionsOrX === "object" &&
          optionsOrX !== null &&
          typeof optionsOrX.top === "number"
        ) {
          const scrollHeight = element.scrollHeight;
          const maxTop = Math.max(0, scrollHeight - element.clientHeight);
          // Replacing estimates during a virtual mount changes where the
          // existing messages sit. Keep that correction at the live edge.
          const isVirtualCorrection =
            optionsOrX.behavior === "auto" &&
            virtualLayoutHeight.current === scrollHeight;
          virtualLayoutHeight.current = undefined;
          const isFollowEnd =
            !openingObserver.current &&
            !prefersReducedMotion() &&
            !isVirtualCorrection &&
            element.hasAttribute("data-autoscrolling") &&
            !element.hasAttribute("data-pending-scroll") &&
            optionsOrX.behavior !== "instant" &&
            optionsOrX.top >= element.scrollTop - 0.5 &&
            Math.abs(optionsOrX.top - maxTop) <= 2;
          if (isFollowEnd) {
            targetTop = optionsOrX.top;
            if (!gliding) {
              gliding = true;
              lastTime = 0;
              glideFrame = requestAnimationFrame(step);
            }
            return;
          }
          stopGlide();
          nativeScrollTo(optionsOrX);
          return;
        }
        stopGlide();
        nativeScrollTo(optionsOrX as number, y as number);
      }) as typeof element.scrollTo;
    }

    cleanupViewport.current = () => {
      shiftGlideRef.current = null;
      stopGlide();
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("keydown", onKeyDown);
      if (nativeScrollTo) {
        if (previousDescriptor)
          Object.defineProperty(element, "scrollTo", previousDescriptor);
        else delete (element as { scrollTo?: unknown }).scrollTo;
      }
    };
  }, []);

  useEffect(() => {
    liveEdge.current = !end;
  }, [end]);

  useEffect(() => {
    const changed = requestId && requestId !== lastRequest.current;
    lastRequest.current = requestId;
    if (changed && liveEdge.current)
      scrollToMessage(requestId, { align: "nearest", behavior: "auto" });
  }, [requestId, scrollToMessage]);

  return (
    <div
      className="conversation-scroll-frame"
      ref={scrollFrame}
      data-minimap-overlaps={overlaps || undefined}
      data-minimap-gutter={(overlaps && gutter) || undefined}
      onWheelCapture={finishOpening}
      onTouchMoveCapture={finishOpening}
      onPointerDownCapture={finishOpening}
      onKeyDownCapture={finishOpening}
      onPointerMove={showMinimap ? trackPointer : undefined}
      onPointerDown={showMinimap ? trackPointer : undefined}
      onPointerLeave={() => {
        pointerX.current = null;
        setGutter(false);
      }}
    >
      {showMinimap && (
        <ChatMinimap
          items={minimapItems}
          currentItemId={currentItemId}
          onNavigate={(id, options) => {
            const root = viewport.current;
            const target =
              root &&
              Array.from(
                root.querySelectorAll<HTMLElement>("[data-virtual-mounted]"),
              ).find((row) => row.dataset.messageId === id);
            if (!root || !target) {
              return scrollToMessage(id, options);
            }
            const bounds = target.getBoundingClientRect();
            const view = root.getBoundingClientRect();
            if (
              target.dataset.virtualMounted === "true" &&
              bounds.bottom >= view.top - TURN_OVERSCAN &&
              bounds.top <= view.bottom + TURN_OVERSCAN
            )
              return scrollToMessage(id, options);
            // Measure the destination before the primitive calculates its
            // offset. Smoothly traversing unmeasured turns changes that offset
            // mid-animation, so distant virtual jumps use an immediate scroll.
            const candidates = Array.from(
              root.querySelectorAll<HTMLElement>("[data-virtual-mounted]"),
            ).filter((row) => {
              const rect = row.getBoundingClientRect();
              return (
                rect.bottom >= bounds.top - TURN_OVERSCAN &&
                rect.top <= bounds.bottom + root.clientHeight + TURN_OVERSCAN
              );
            });
            navigatingRef.current = true;
            try {
              flushSync(() => {
                for (const row of candidates)
                  row.dispatchEvent(new Event(REVEAL_TURN_EVENT));
              });
            } finally {
              navigatingRef.current = false;
            }
            return scrollToMessage(id, { ...options, behavior: "auto" });
          }}
        />
      )}
      <MessageScroller className="conversation-scroll">
        <MessageScrollerViewport
          ref={attachViewport}
          onScroll={() => {
            const element = viewport.current;
            if (!element) return;
            onScrollPosition(element.scrollTop);
          }}
        >
          <MessageScrollerContent className="conversation-content chat-transcript">
            <TranscriptScrollerContext.Provider value={onVirtualLayoutChange}>
              {children}
            </TranscriptScrollerContext.Provider>
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton
          aria-label="Scroll to latest"
          behavior={reducedMotion ? "auto" : "smooth"}
        />
      </MessageScroller>
    </div>
  );
}

/** Key this component by conversation so each provider has one scroll owner. */
export function ChatScroller({
  ready,
  heightCache,
  ...props
}: {
  ready: boolean;
  readOutput?: () => readonly unknown[];
  heightCache?: Map<string, number>;
  children: ReactNode;
  onScrollPosition: (top: number) => void;
  requestId?: string;
  minimapItems: readonly ChatMinimapItem[];
}) {
  if (!ready)
    return (
      <div className="conversation-scroll flex items-center justify-center">
        <ThinkingIndicator
          label="Loading messages"
          aria-label="Loading messages"
        />
      </div>
    );
  return (
    <MessageScrollerProvider
      autoScroll
      defaultScrollPosition="end"
      scrollEdgeThreshold={100}
    >
      <TranscriptHeightsContext.Provider value={heightCache ?? null}>
        <ScrollContent {...props} />
      </TranscriptHeightsContext.Provider>
    </MessageScrollerProvider>
  );
}
