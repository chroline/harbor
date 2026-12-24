"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { motion, MotionConfigContext, useReducedMotion } from "framer-motion";
import { ChevronRight } from "@/lib/icons";
import { enterFallbackMs, exitFallbackMs, spring } from "@/lib/springs";
import { rem } from "@/lib/units";
import { cn } from "@/lib/utils";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./collapsible";

const FluidCollapsibleOpenContext = createContext(false);

// MotionConfigContext defaults to reducedMotion="never" when no MotionConfig is
// mounted, so we treat "always" as an explicit override and otherwise follow OS
// prefers-reduced-motion.
function useReduceMotion() {
  const { reducedMotion } = useContext(MotionConfigContext);
  const systemReduced = useReducedMotion() ?? false;
  return reducedMotion === "always" || systemReduced;
}

export function FluidCollapsible({
  open,
  defaultOpen = false,
  onOpenChange,
  ...props
}: Omit<ComponentProps<typeof Collapsible>, "asChild">) {
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const expanded = open ?? localOpen;
  return (
    <FluidCollapsibleOpenContext.Provider value={expanded}>
      <Collapsible
        open={expanded}
        onOpenChange={(next) => {
          setLocalOpen(next);
          onOpenChange?.(next);
        }}
        {...props}
      />
    </FluidCollapsibleOpenContext.Provider>
  );
}

export const FluidCollapsibleTrigger = CollapsibleTrigger;

export function FluidChevron({
  open: openProp,
  size,
  className,
}: {
  open?: boolean;
  size: number;
  className?: string;
}) {
  const contextOpen = useContext(FluidCollapsibleOpenContext);
  const open = openProp ?? contextOpen;
  const reduceMotion = useReduceMotion();
  return (
    <motion.span
      className={cn("inline-flex shrink-0 items-center justify-center", className)}
      aria-hidden="true"
      initial={false}
      animate={{ rotate: open ? 90 : 0 }}
      transition={reduceMotion ? { duration: 0 } : spring.fast}
    >
      <ChevronRight size={rem(size)} aria-hidden="true" />
    </motion.span>
  );
}

type Phase = "closed" | "opening" | "open" | "closing";

export function FluidCollapsibleContent({
  open: openProp,
  className,
  tier = "fast",
  children,
}: {
  open?: boolean;
  className?: string;
  tier?: "fast" | "moderate";
  children: ReactNode;
}) {
  const contextOpen = useContext(FluidCollapsibleOpenContext);
  const open = openProp ?? contextOpen;
  const reduceMotion = useReduceMotion();

  const [prevOpen, setPrevOpen] = useState(open);
  const [phase, setPhase] = useState<Phase>(open ? "open" : "closed");
  if (prevOpen !== open) {
    setPrevOpen(open);
    setPhase(
      reduceMotion
        ? open
          ? "open"
          : "closed"
        : open
          ? "opening"
          : "closing",
    );
  } else if (reduceMotion && (phase === "opening" || phase === "closing")) {
    setPhase(open ? "open" : "closed");
  }

  const springTier = spring[tier];
  useEffect(() => {
    if (phase !== "opening" && phase !== "closing") return;
    const delay =
      phase === "opening"
        ? enterFallbackMs(springTier)
        : exitFallbackMs(springTier);
    const id = setTimeout(() => {
      setPhase(phase === "opening" ? "open" : "closed");
    }, delay);
    return () => clearTimeout(id);
  }, [phase, springTier]);

  const hidden = phase === "closed";
  const animating = phase === "opening" || phase === "closing";
  const opacityEnter = tier === "fast" ? 0.06 : 0.1;
  const opacityExit = tier === "fast" ? 0.04 : 0.08;

  return (
    <CollapsibleContent forceMount asChild hidden={hidden}>
      <div
        inert={!open ? true : undefined}
        aria-hidden={!open || undefined}
        className="min-w-0"
      >
        <motion.div
          data-fluid-disclosure="panel"
          className={cn(
            phase === "open" ? "overflow-visible" : "overflow-hidden",
            className,
          )}
          initial={false}
          animate={{ height: open ? "auto" : 0, opacity: open ? 1 : 0 }}
          transition={
            reduceMotion || !animating
              ? { duration: 0 }
              : phase === "opening"
                ? { ...springTier, opacity: { duration: opacityEnter } }
                : { ...springTier.exit, opacity: { duration: opacityExit } }
          }
          onAnimationComplete={() => {
            if (phase === "opening") setPhase("open");
            else if (phase === "closing") setPhase("closed");
          }}
        >
          <div className="min-w-0">{!hidden && children}</div>
        </motion.div>
      </div>
    </CollapsibleContent>
  );
}
