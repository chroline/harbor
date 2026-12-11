import type { ReactNode } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { Button } from "./ui/button";

/** The top-bar conversation tab, also used by the right sidebar's sections. */
export function TaskTab({
  value,
  title,
  label,
  active,
  icon,
  status,
  onClick,
  id,
  controls,
  tabIndex,
}: {
  value: string;
  title: string;
  label?: string;
  active: boolean;
  icon?: ReactNode;
  status?: string;
  onClick?: () => void;
  /** With `controls`, links the tab to a panel rendered outside Tabs.Content. */
  id?: string;
  controls?: string;
  /** Overrides the roving tab stop, for a tab list that manages its own place in the Tab order. */
  tabIndex?: number;
}) {
  // Radix names a Tabs.Content panel by default. Callers that render their
  // own panel pass both ids; `controls` is only set while that panel exists.
  const link = id ? { id, "aria-controls": controls } : null;
  const stop = tabIndex === undefined ? null : { tabIndex };
  return (
    <Tabs.Trigger value={value} title={title} asChild {...link} {...stop}>
      <Button
        variant={active ? "primary" : "ghost"}
        size="compact"
        className="task-tab"
        onClick={onClick}
      >
        {icon}
        <span className="task-tab-label" data-label={label ?? title}>
          {label ?? title}
        </span>
        {status && (
          <span className="task-tab-status" data-status={status} aria-hidden="true" />
        )}
      </Button>
    </Tabs.Trigger>
  );
}
