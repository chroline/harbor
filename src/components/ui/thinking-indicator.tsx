"use client";

import {
  forwardRef,
  useState,
  useEffect,
  type HTMLAttributes,
} from "react";
import { Orb } from "@yogesharc/thinking-orbs";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";
import { rem } from "@/lib/units";
import { fontWeights } from "@/lib/font-weight";
import { useSize, typeClass, type SizeVariant } from "@/lib/size-context";

// The label moves to the next word every 4000ms.
const defaultWords = ["Thinking", "Moonwalking", "Planning", "Refining"];

/** Working is the default loader. Reasoning is thinking. Background is a subagent. */
export type ActivityOrbState = "working" | "reasoning" | "background";

// The orb reads matchMedia and IntersectionObserver. jsdom tests do not
// provide either, and a missing one throws inside the orb's effect.
if (typeof globalThis.matchMedia !== "function") {
  globalThis.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    }) as MediaQueryList;
}
if (typeof globalThis.IntersectionObserver !== "function") {
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
    root = null;
    rootMargin = "";
    thresholds = [];
  } as unknown as typeof IntersectionObserver;
}

/** Shared activity glyph, including when an existing control supplies the label. */
export function ThinkingIndicatorGlyph({
  size,
  className,
  state = "working",
  strokeWidth: _strokeWidth,
  ...props
}: Omit<HTMLAttributes<HTMLSpanElement>, "size"> & {
  size?: SizeVariant | number | string;
  strokeWidth?: number;
  state?: ActivityOrbState;
}) {
  const compact =
    useSize(size === "compact" || size === "default" ? size : undefined)
      .variant === "compact";
  const dimension =
    size == null || size === "compact" || size === "default"
      ? rem(compact ? 18 : 20)
      : rem(size);
  return (
    <span
      data-slot="thinking-indicator-glyph"
      data-state={state}
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center [&>svg]:h-full [&>svg]:w-full",
        className,
      )}
      {...props}
      style={{ width: dimension, height: dimension, ...props.style }}
    >
      {/* Drawn at 20px and scaled in the box, so the dot pattern stays the one tuned for that size. */}
      <Orb state={state} size={20} className="size-full" />
    </span>
  );
}

interface ThinkingIndicatorProps extends HTMLAttributes<HTMLDivElement> {
  /** Show the activity glyph before the label. Set to `false`
   *  for a text-only indicator (e.g. inline before a streamed reply). */
  showIcon?: boolean;
  /** Harbor: a truthful, stable provider activity label. */
  label?: string;
  /** Step on the size ladder. Wins over the surrounding SizeProvider. */
  size?: SizeVariant;
}

const ThinkingIndicator = forwardRef<HTMLDivElement, ThinkingIndicatorProps>(
  ({ className, showIcon = true, size, label, ...props }, ref) => {
    const words = label ? [label] : defaultWords;
    const compactStep = useSize(size).variant === "compact";
    const [index, setIndex] = useState(0);
    // Reduced motion holds the orb still and stops the word cycling. A
    // static glyph and label carry the same meaning without the movement.
    const reduceMotion = useReducedMotion() ?? false;

    useEffect(() => {
      if (reduceMotion || label) return;
      const interval = setInterval(() => {
        setIndex((i) => (i + 1) % words.length);
      }, 4000);
      return () => clearInterval(interval);
    }, [reduceMotion, label]);

    return (
      <div
        ref={ref}
        role="status"
        className={cn("flex items-center gap-2 px-3 py-2", className)}
        {...props}
      >
        {/* Static announcement — the cycling word display below is aria-hidden
          so screen readers hear one "Thinking…" instead of a re-announcement
          every 4 seconds. */}
        <span className="sr-only">{label ?? "Thinking…"}</span>
        {showIcon && (
          <ThinkingIndicatorGlyph
            size={size}
            state={label ? "working" : "reasoning"}
            className="text-muted-foreground"
          />
        )}
        {/* Every word sits in the same grid cell. overflow-hidden clips them
          as they roll in from below and out the top, like a slot. */}
        <span
          aria-hidden="true"
          className={cn(
            "inline-grid overflow-hidden",
            typeClass("body", compactStep ? "compact" : "default"),
          )}
          style={{ fontVariationSettings: fontWeights.normal }}
        >
          {/* An invisible copy of the longest word reserves the width, so the
            cycle never shifts what sits next to the indicator.
            `shimmer-text` ships with this component's CSS: transparent text
            over a 300%-wide gradient clipped to the letters, sweeping every
            1.5s. Its colors are light-dark() pairs, so the bright band
            inverts per theme. */}
          <span className="col-start-1 row-start-1 invisible shimmer-text">
            {words.reduce((a, b) => (a.length >= b.length ? a : b))}
          </span>
          {reduceMotion || label ? (
            <span className="col-start-1 row-start-1 shimmer-text">
              {words[0]}
            </span>
          ) : (
            // popLayout lets the outgoing word leave layout at once, so both
            // words overlap in the cell. The exit (0.16s) is quicker than the
            // entrance (0.24s): the old word clears before the new one lands.
            // initial={false}: the first word is already there on mount.
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={words[index]}
                className="col-start-1 row-start-1 shimmer-text"
                initial={{ y: "80%", opacity: 0 }}
                animate={{
                  y: 0,
                  opacity: 1,
                  transition: { duration: 0.24, ease: [0.4, 0, 0.2, 1] },
                }}
                exit={{
                  y: "-80%",
                  opacity: 0,
                  transition: { duration: 0.16, ease: [0.4, 0, 0.2, 1] },
                }}
              >
                {words[index]}
              </motion.span>
            </AnimatePresence>
          )}
        </span>
      </div>
    );
  },
);

ThinkingIndicator.displayName = "ThinkingIndicator";

export { ThinkingIndicator };
export type { ThinkingIndicatorProps };
export default ThinkingIndicator;
