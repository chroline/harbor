import { useState } from "react";
import { Archive } from "@/lib/icons";
import { sessionAgentActivity } from "@/lib/protocol";
import type { SessionRecord } from "@/lib/bindings/SessionRecord";
import type { WorktreeRecord } from "@/lib/bindings/WorktreeRecord";
import {
  CompactModal,
  CompactModalContent,
  CompactModalDescription,
  CompactModalFooter,
  CompactModalHeader,
  CompactModalTitle,
} from "./CompactModal";
import { Button } from "./ui/button";
import { Banner, BannerDescription, BannerTitle } from "./ui/banner";

export type ArchiveConfirmation = {
  session: SessionRecord;
  /** True only when git status was checked and confirmed uncommitted changes. */
  confirmedDirty: boolean;
};

type ArchiveBanner = {
  title: string;
  description: string;
};

type ArchiveView = {
  title: string;
  description: string;
  confirmLabel: string;
  banner: ArchiveBanner | null;
};

function normalizeFolder(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed || (path ? "/" : "");
}

function sameFolder(a: string, b: string): boolean {
  if (!a || !b) return false;
  return normalizeFolder(a) === normalizeFolder(b);
}

function sameArchiveView(a: ArchiveView, b: ArchiveView | null): boolean {
  if (!b) return false;
  return (
    a.title === b.title &&
    a.description === b.description &&
    a.confirmLabel === b.confirmLabel &&
    a.banner?.title === b.banner?.title &&
    a.banner?.description === b.banner?.description
  );
}

function describeArchive(
  confirmation: ArchiveConfirmation,
  worktrees: readonly WorktreeRecord[],
  sessions: readonly SessionRecord[],
): ArchiveView {
  const { session, confirmedDirty } = confirmation;
  const activity = sessionAgentActivity(session.status);
  const worktree = session.worktreeId
    ? worktrees.find((item) => item.id === session.worktreeId)
    : undefined;
  const managedWorktree = Boolean(
    worktree?.owned && worktree.state !== "archived",
  );
  const sharedWorktree =
    managedWorktree &&
    sessions.some(
      (other) =>
        other.id !== session.id &&
        !other.archived &&
        (other.worktreeId === session.worktreeId ||
          sameFolder(other.cwd, session.cwd)),
    );

  const reasons: string[] = [];
  if (activity === "running") {
    reasons.push("The agent is still running");
  } else if (activity === "waiting") {
    reasons.push("The agent is waiting for your input");
  }
  if (confirmedDirty) {
    reasons.push(
      reasons.length > 0
        ? "this worktree has uncommitted changes"
        : "This worktree has uncommitted changes",
    );
  }

  const actionSentence =
    activity !== "idle"
      ? reasons.length > 1
        ? "Archiving stops the agent and moves this conversation to Archives."
        : "Archiving stops it and moves this conversation to Archives."
      : "Archiving moves this conversation to Archives.";

  const lead =
    reasons.length > 0
      ? `${reasons.join(" and ")}. ${actionSentence}`
      : "This conversation will be moved to Archives.";

  const banner: ArchiveBanner | null = managedWorktree
    ? sharedWorktree
      ? {
          title: "Worktree stays active",
          description:
            "Another conversation still uses this worktree. Its files will be backed up and removed only after all conversations using it are archived.",
        }
      : {
          title: confirmedDirty
            ? "Uncommitted changes are backed up first"
            : "Worktree files are backed up before removal",
          description:
            "Tracked, untracked, and ignored files are saved and can be restored anytime from Archives.",
        }
    : null;

  return {
    title: `Archive “${session.title}”?`,
    description: managedWorktree ? lead : `${lead} Your files won’t be changed.`,
    confirmLabel:
      activity !== "idle" ? "Stop and archive" : "Archive conversation",
    banner,
  };
}

export function ArchiveDialog({
  confirmation,
  worktrees,
  sessions,
  onCancel,
  onConfirm,
}: {
  confirmation: ArchiveConfirmation | null;
  worktrees: readonly WorktreeRecord[];
  sessions: readonly SessionRecord[];
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const nextView = confirmation
    ? describeArchive(confirmation, worktrees, sessions)
    : null;
  // Retain the full derived view while closing so title, description, and
  // banner stay stable throughout the exit animation even if store state changes.
  const [cachedView, setCachedView] = useState<ArchiveView | null>(nextView);
  if (nextView && !sameArchiveView(nextView, cachedView)) {
    setCachedView(nextView);
  }

  const view = nextView ?? cachedView;
  if (!view) return null;

  return (
    <CompactModal
      open={Boolean(confirmation)}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <CompactModalContent>
        <CompactModalHeader>
          <CompactModalTitle>{view.title}</CompactModalTitle>
          <CompactModalDescription>{view.description}</CompactModalDescription>
        </CompactModalHeader>
        {view.banner && (
          <div className="mt-4">
            <Banner icon={Archive} role="note">
              <BannerTitle>{view.banner.title}</BannerTitle>
              <BannerDescription>{view.banner.description}</BannerDescription>
            </Banner>
          </div>
        )}
        <CompactModalFooter>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" onClick={onConfirm}>
            {view.confirmLabel}
          </Button>
        </CompactModalFooter>
      </CompactModalContent>
    </CompactModal>
  );
}
