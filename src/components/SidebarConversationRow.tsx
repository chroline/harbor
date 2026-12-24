import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Archive, Pin, PinOff } from "@/lib/icons";
import type { IconComponent } from "../lib/icon-context";
import { useFeatureFlags } from "../lib/feature-flags";
import { summarizeSessionMarks } from "../lib/protocol";
import type { SidebarReorderRow } from "../lib/sidebar-order";
import type { PullRequestDetails } from "../lib/bindings/PullRequestDetails";
import { PullRequestMark, pullRequestLabel } from "./PullRequestMark";
import { ReorderableSidebarItem, SidebarRowMenu } from "./SidebarRowMenu";
import { SidebarMenuItem, SidebarMenuSubItem, SidebarMenuButton, SidebarMenuSubButton } from "./ui/sidebar";

/** How long an archived row takes to collapse. */
export const ROW_LEAVE_MS = 240;

/** The same conversation row and interaction surface for chats and native workers. */
export function SidebarConversationRow({
  title, icon, status, unseen = false, active, topLevel = false, pinned, leaving = false,
  pullRequest: request = null, onOpen, onTogglePin, onArchive, reorder, children,
}: {
  title: string; icon: IconComponent; status: string; unseen?: boolean; active: boolean;
  topLevel?: boolean; pinned: boolean;
  /** Archived: collapse the row so the rows below slide up into its place. */
  leaving?: boolean;
  /** Pull request for this chat. The branch mark sits at the trailing edge. */
  pullRequest?: PullRequestDetails | null;
  onOpen: () => void; onTogglePin: () => void;
  onArchive: () => void; reorder?: SidebarReorderRow; children?: ReactNode;
}) {
  const Row = topLevel ? SidebarMenuItem : SidebarMenuSubItem;
  const RowButton = topLevel ? SidebarMenuButton : SidebarMenuSubButton;
  const mark = summarizeSessionMarks([status], unseen ? 1 : 0);
  const { sidebarPullRequestIconsEnabled } = useFeatureFlags();
  const pullRequest = sidebarPullRequestIconsEnabled ? request : null;
  const pullLabel = pullRequest ? pullRequestLabel(pullRequest) : "";
  const statusLabel = mark.loading ?? mark.attention ?? mark.unseen;
  const row = useRef<HTMLLIElement>(null);
  const collapse = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const node = row.current;
    if (!node?.animate) return;
    if (leaving) {
      // The context menu hands focus back to its row; don't ring a row that is leaving.
      if (node.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      // Ease in and out so the rows below visibly slide; the row's own content
      // fades in the first half so it never shows through the rows taking its place.
      collapse.current = node.animate(
        [
          { height: `${node.offsetHeight}px`, opacity: 1, overflow: "hidden" },
          { opacity: 0, offset: 0.5 },
          { height: "0px", opacity: 0, overflow: "hidden" },
        ],
        { duration: reduced ? 0 : ROW_LEAVE_MS, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" },
      );
    } else if (collapse.current) {
      // Archiving failed: open the row back up.
      const animation = collapse.current;
      collapse.current = null;
      animation.onfinish = () => animation.cancel();
      animation.reverse();
    }
  }, [leaving]);
  const contents = <>
    <SidebarRowMenu label={title} actions={[
      {label: pinned ? "Unpin conversation" : "Pin conversation", icon: pinned ? PinOff : Pin, onSelect: onTogglePin},
      {label: "Archive conversation…", icon: Archive, onSelect: onArchive, destructive: true},
    ]}>
      <RowButton asChild icon={icon} isActive={active} loading={mark.loading} attention={mark.attention} attentionTone={mark.attentionTone} unseen={mark.unseen} title={[statusLabel, pullLabel].filter(Boolean).join(" · ") || undefined} suffix={pullRequest ? <PullRequestMark details={pullRequest} /> : undefined}>
        <button {...(leaving ? undefined : reorder?.props)} onClick={onOpen}>{title}</button>
      </RowButton>
    </SidebarRowMenu>
    {children}
  </>;
  const rowProps = { ref: row, inert: leaving, "aria-hidden": leaving || undefined };
  return reorder
    ? <ReorderableSidebarItem {...rowProps} nested={!topLevel} position={reorder.position}>{contents}</ReorderableSidebarItem>
    : <Row {...rowProps}>{contents}</Row>;
}
