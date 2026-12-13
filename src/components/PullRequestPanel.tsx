import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  CheckCircle,
  CircleAlert,
  Clock,
  ExternalLink,
  GitBranch,
  GitMerge,
  GitPullRequest,
  RefreshCw,
} from "@/lib/icons";
import { rem } from "@/lib/units";
import { call } from "../lib/api";
import { useStore } from "../lib/store";
import type { PullRequestSnapshot } from "../lib/bindings/PullRequestSnapshot";
import type { PullRequestCheck } from "../lib/bindings/PullRequestCheck";
import type { PullRequestDetails } from "../lib/bindings/PullRequestDetails";
import type { PullRequestMark as PullRequestMarkState } from "../lib/bindings/PullRequestMark";
import { Button } from "./ui/button";
import { Tooltip } from "./ui/tooltip";
import { ThinkingIndicatorGlyph } from "./ui/thinking-indicator";

type CheckState = PullRequestCheck["state"];
// Failing first: the checks that need attention lead the list.
const CHECK_STATES: CheckState[] = ["failing", "pending", "passing"];
const CHECK_LABEL = { failing: "Failing", pending: "Pending", passing: "Passing" };
const CHECK_ICON = { failing: CircleAlert, pending: Clock, passing: CheckCircle };

const MARK_LABEL: Record<PullRequestMarkState, string> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  failing: "Checks failing",
  checks_running: "Checks running",
  closed: "Closed",
};

function checkSummary(checks: PullRequestCheck[]) {
  const total = checks.length;
  if (!total) return "No checks";
  const count = (state: CheckState) =>
    checks.filter((check) => check.state === state).length;
  const noun = total === 1 ? "check" : "checks";
  const failing = count("failing");
  if (failing) return `${failing} of ${total} ${noun} failing`;
  const pending = count("pending");
  if (pending) return `${pending} of ${total} ${noun} pending`;
  return total === 1 ? "1 check passing" : `All ${total} checks passing`;
}

/** GitHub review states arrive as constants, e.g. CHANGES_REQUESTED. */
function commentKind(kind: string, state: string | null) {
  if (!state) return kind === "review" ? "Review" : "Comment";
  const words = state.replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function commentTone(state: string | null): "success" | "error" | "neutral" {
  const normalized = state?.toUpperCase();
  if (normalized === "APPROVED") return "success";
  if (normalized === "CHANGES_REQUESTED") return "error";
  return "neutral";
}

function authorInitial(author: string) {
  return author.trim().charAt(0).toUpperCase() || "?";
}

/** Why the merge button is unavailable, or null when the pull request can merge. */
function mergeBlock(details: PullRequestDetails) {
  if (details.merged || details.mark === "merged")
    return { settled: true, reason: "This pull request is already merged." };
  if (details.mark === "closed")
    return { settled: true, reason: "This pull request is closed." };
  if (details.canMerge) return null;
  return {
    settled: false,
    reason:
      details.checksFailing || details.mark === "failing"
        ? "Checks are failing."
        : details.mark === "draft"
          ? "This pull request is a draft."
          : details.mark === "checks_running" || details.rollup === "pending"
            ? "Checks are still running."
            : "This pull request cannot be merged yet.",
  };
}

export function PullRequestPanel({
  sessionId,
  snapshot,
  onRefresh,
}: {
  sessionId: string;
  snapshot: PullRequestSnapshot | undefined;
  /** Loads the pull request again. Offered when the last load failed. */
  onRefresh?: () => Promise<unknown>;
}) {
  const store = useStore();
  const setError = store.setError ?? (() => {});
  const rememberPullRequest = store.rememberPullRequest ?? (() => {});
  const [confirming, setConfirming] = useState(false);
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState("");
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState("");
  const details = snapshot?.pullRequest ?? null;
  const block = details ? mergeBlock(details) : null;
  // Derived, so the prompt closes by itself if the pull request stops being
  // mergeable while it is open.
  const prompting = confirming && !block;
  const confirmButton = useRef<HTMLButtonElement>(null);
  const mergeButton = useRef<HTMLButtonElement>(null);
  const mergeSection = useRef<HTMLElement>(null);
  const returnFocus = useRef(false);
  const prompted = useRef(false);
  useEffect(() => {
    // The two buttons replace each other, so focus has to follow by hand.
    if (prompting) confirmButton.current?.focus();
    else if (returnFocus.current) mergeButton.current?.focus();
    // The prompt closed by itself (merged, or no longer mergeable) and took
    // focus with it: stay on the merge area, where the reason is.
    else if (prompted.current && document.activeElement === document.body)
      mergeSection.current?.focus();
    returnFocus.current = false;
    prompted.current = prompting;
  }, [prompting]);
  useEffect(() => {
    if (block) setConfirming(false);
  }, [!!block]);
  useEffect(() => {
    setRetryError("");
  }, [sessionId, snapshot?.pullRequest]);
  const open = (url: string) =>
    void openUrl(url).catch((error) =>
      setError(`Could not open link: ${String(error)}`),
    );
  const cancel = () => {
    returnFocus.current = true;
    setConfirming(false);
  };
  const merge = async () => {
    setMerging(true);
    setMergeError("");
    try {
      rememberPullRequest(
        await call<PullRequestSnapshot>("merge_pull_request", { sessionId }),
      );
      setConfirming(false);
    } catch (error) {
      setMergeError(String(error));
    } finally {
      setMerging(false);
    }
  };
  const retry = async () => {
    if (!onRefresh) return;
    setRetrying(true);
    setRetryError("");
    try {
      await onRefresh();
    } catch (error) {
      setRetryError(String(error));
    } finally {
      setRetrying(false);
    }
  };
  if (!details) {
    const failure = retryError || snapshot?.error;
    return (
      <div className="sidebar-section">
        {failure ? (
          <div className="empty-panel" data-tone="error" role="alert">
            <span className="empty-panel-icon" aria-hidden="true">
              <CircleAlert size={rem(16)} />
            </span>
            <h3>Could not load the pull request</h3>
            <p className="sidebar-error-detail">{failure}</p>
            {onRefresh && (
              <Button
                variant="secondary"
                size="compact"
                disabled={retrying}
                onClick={() => void retry()}
              >
                {retrying ? "Trying again…" : "Try again"}
              </Button>
            )}
          </div>
        ) : (
          <div className="empty-panel">
            <span className="empty-panel-icon" aria-hidden="true">
              <GitPullRequest size={rem(16)} />
            </span>
            <h3>No pull request</h3>
            <p>
              {snapshot?.branch
                ? `No open pull request for ${snapshot.branch}.`
                : "This chat has no pull request yet."}
            </p>
          </div>
        )}
      </div>
    );
  }
  const checks = CHECK_STATES.flatMap((state) =>
    details.checks.filter((check) => check.state === state),
  );
  const failingCount = checks.filter((c) => c.state === "failing").length;
  const pendingCount = checks.filter((c) => c.state === "pending").length;
  const passingCount = checks.filter((c) => c.state === "passing").length;
  const StatusIcon = details.mark === "merged" ? GitMerge : GitPullRequest;

  return (
    <div className="sidebar-section sidebar-pull-request">
      <div className="sidebar-scroll pr-body">
        <div className="sidebar-summary pr-header">
          <div className="pr-header-top">
            <span className="pr-status-pill" data-mark={details.mark}>
              <StatusIcon size={rem(12)} aria-hidden="true" />
              <span>{MARK_LABEL[details.mark]}</span>
            </span>
            <button
              type="button"
              className="sidebar-link pr-number-link"
              aria-label={`Open pull request #${details.number} in the browser`}
              onClick={() => open(details.url)}
            >
              #{details.number}
              <ExternalLink size={rem(11)} aria-hidden="true" />
            </button>
            {onRefresh && (
              <Tooltip content="Refresh pull request" side="left">
                <Button
                  size="icon-compact"
                  variant="ghost"
                  className="icon-button pr-refresh"
                  aria-label="Refresh pull request"
                  disabled={retrying}
                  onClick={() => void retry()}
                >
                  {retrying ? (
                    <ThinkingIndicatorGlyph size={rem(13)} />
                  ) : (
                    <RefreshCw size={rem(13)} />
                  )}
                </Button>
              </Tooltip>
            )}
          </div>
          <h3 className="pr-title">{details.title}</h3>
          {snapshot?.branch && (
            <div className="pr-branch-row">
              <span className="pr-branch-chip" title={snapshot.branch}>
                <GitBranch size={rem(12)} aria-hidden="true" />
                <span>{snapshot.branch}</span>
              </span>
            </div>
          )}
          {retryError && (
            <div className="pr-refresh-error" role="alert">
              <CircleAlert size={rem(13)} aria-hidden="true" />
              <span>{retryError}</span>
            </div>
          )}
        </div>

        <section className="pr-section">
          <div className="pr-section-header">
            <h3 className="sidebar-label">Checks</h3>
            <span
              className="pr-check-summary"
              data-state={
                failingCount
                  ? "failing"
                  : pendingCount
                    ? "pending"
                    : passingCount
                      ? "passing"
                      : "none"
              }
            >
              {checkSummary(details.checks)}
            </span>
          </div>
          {checks.length ? (
            <div className="pr-card">
              <div className="pr-check-overview" aria-hidden="true">
                <div className="pr-check-meter">
                  {passingCount > 0 && (
                    <span
                      className="pr-check-meter-seg"
                      data-state="passing"
                      style={{ flexGrow: passingCount }}
                    />
                  )}
                  {pendingCount > 0 && (
                    <span
                      className="pr-check-meter-seg"
                      data-state="pending"
                      style={{ flexGrow: pendingCount }}
                    />
                  )}
                  {failingCount > 0 && (
                    <span
                      className="pr-check-meter-seg"
                      data-state="failing"
                      style={{ flexGrow: failingCount }}
                    />
                  )}
                </div>
                <div className="pr-check-legend">
                  {passingCount > 0 && (
                    <span className="pr-check-legend-item" data-state="passing">
                      <span className="pr-check-dot" />
                      {passingCount} passing
                    </span>
                  )}
                  {pendingCount > 0 && (
                    <span className="pr-check-legend-item" data-state="pending">
                      <span className="pr-check-dot" />
                      {pendingCount} pending
                    </span>
                  )}
                  {failingCount > 0 && (
                    <span className="pr-check-legend-item" data-state="failing">
                      <span className="pr-check-dot" />
                      {failingCount} failing
                    </span>
                  )}
                </div>
              </div>
              <ul className="sidebar-list pr-card-list">
                {checks.map((check) => {
                  const Icon = CHECK_ICON[check.state];
                  return (
                    <li
                      key={check.name}
                      className="sidebar-check"
                      data-check-state={check.state}
                    >
                      <Icon size={rem(14)} aria-hidden="true" />
                      {check.url ? (
                        <button
                          type="button"
                          className="sidebar-check-link"
                          onClick={() => open(check.url!)}
                        >
                          {check.name}
                        </button>
                      ) : (
                        <span>{check.name}</span>
                      )}
                      <span
                        className="sidebar-meta pr-check-badge"
                        data-check-state={check.state}
                      >
                        {CHECK_LABEL[check.state]}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="sidebar-note">No checks reported.</p>
          )}
        </section>

        <section className="pr-section">
          <div className="pr-section-header">
            <h3 className="sidebar-label">Comments</h3>
            {details.comments.length > 0 && (
              <span className="pr-section-count" aria-hidden="true">
                {details.comments.length}
              </span>
            )}
          </div>
          {details.comments.length ? (
            <ul className="sidebar-list pr-comments-list">
              {details.comments.map((comment, index) => (
                <li key={`${comment.author}-${index}`} className="pr-comment-card">
                  <div className="pr-comment-header">
                    <span className="pr-comment-avatar" aria-hidden="true">
                      {authorInitial(comment.author)}
                    </span>
                    <span className="pr-comment-author">{comment.author}</span>
                    <span
                      className="pr-comment-kind"
                      data-tone={commentTone(comment.state)}
                    >
                      {commentKind(comment.kind, comment.state)}
                    </span>
                  </div>
                  <p className="pr-comment-body">{comment.body}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sidebar-note">No review or issue comments.</p>
          )}
        </section>

        <section className="pr-section">
          <div className="pr-section-header">
            <h3 className="sidebar-label">Linear</h3>
            {(snapshot?.linearIssues.length ?? 0) > 0 && (
              <span className="pr-section-count" aria-hidden="true">
                {snapshot!.linearIssues.length}
              </span>
            )}
          </div>
          {snapshot?.linearIssues.length ? (
            <ul className="sidebar-list pr-issues-list">
              {snapshot.linearIssues.map((issue) => (
                <li key={issue.identifier} className="sidebar-issue pr-issue-card">
                  <div className="pr-issue-top">
                    {issue.url ? (
                      <button
                        type="button"
                        className="sidebar-link pr-issue-id"
                        aria-label={`Open ${issue.identifier} in Linear`}
                        onClick={() => open(issue.url!)}
                      >
                        {issue.identifier}
                        <ExternalLink size={rem(11)} aria-hidden="true" />
                      </button>
                    ) : (
                      <span className="pr-issue-id">{issue.identifier}</span>
                    )}
                    <span className="pr-issue-state">{issue.state}</span>
                  </div>
                  <span className="pr-issue-title">{issue.title}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sidebar-note">No linked Linear issues.</p>
          )}
        </section>
      </div>
      <section
        ref={mergeSection}
        className="sidebar-merge"
        aria-label="Merge"
        tabIndex={-1}
      >
        {mergeError && (
          <p className="sidebar-error" role="alert">
            Could not merge. {mergeError}
          </p>
        )}
        {block?.settled ? null : prompting ? (
          <div
            className="sidebar-merge-confirm"
            role="group"
            aria-label={`Squash and merge #${details.number}?`}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !merging) cancel();
            }}
          >
            <p>Squash and merge #{details.number}?</p>
            <div className="sidebar-merge-confirm-actions">
              <Button
                ref={confirmButton}
                size="compact"
                disabled={merging}
                onClick={() => void merge()}
              >
                {merging ? "Merging…" : "Confirm squash merge"}
              </Button>
              <Button
                variant="ghost"
                size="compact"
                disabled={merging}
                onClick={cancel}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            ref={mergeButton}
            // A blocked merge must not look like the primary action.
            variant={block ? "secondary" : "primary"}
            size="compact"
            leadingIcon={GitMerge}
            disabled={!!block || merging}
            onClick={() => setConfirming(true)}
          >
            Squash and merge
          </Button>
        )}
        {block && (
          <p
            className="sidebar-meta sidebar-merge-reason"
            data-settled={block.settled || undefined}
          >
            {block.settled ? (
              <StatusIcon size={rem(13)} aria-hidden="true" />
            ) : (
              <CircleAlert size={rem(13)} aria-hidden="true" />
            )}
            <span>{block.reason}</span>
          </p>
        )}
      </section>
    </div>
  );
}
