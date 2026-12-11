import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CheckCircle, CircleAlert, Clock, ExternalLink } from "@/lib/icons";
import { rem } from "@/lib/units";
import { call } from "../lib/api";
import { useStore } from "../lib/store";
import type { PullRequestSnapshot } from "../lib/bindings/PullRequestSnapshot";
import type { PullRequestCheck } from "../lib/bindings/PullRequestCheck";
import type { PullRequestDetails } from "../lib/bindings/PullRequestDetails";
import { Button } from "./ui/button";

type CheckState = PullRequestCheck["state"];
// Failing first: the checks that need attention lead the list.
const CHECK_STATES: CheckState[] = ["failing", "pending", "passing"];
const CHECK_LABEL = { failing: "Failing", pending: "Pending", passing: "Passing" };
const CHECK_ICON = { failing: CircleAlert, pending: Clock, passing: CheckCircle };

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
            <h3>
              <CircleAlert size={rem(14)} aria-hidden="true" />
              Could not load the pull request
            </h3>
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
  return (
    <div className="sidebar-section sidebar-pull-request">
      <div className="sidebar-scroll">
        <div className="sidebar-summary">
          <h3>{details.title}</h3>
          <p className="sidebar-meta">
            <button
              type="button"
              className="sidebar-link"
              aria-label={`Open pull request #${details.number} in the browser`}
              onClick={() => open(details.url)}
            >
              #{details.number}
              <ExternalLink size={rem(12)} aria-hidden="true" />
            </button>
            <span>{checkSummary(details.checks)}</span>
          </p>
        </div>
        <section>
          <h3 className="sidebar-label">Checks</h3>
          {checks.length ? (
            <ul className="sidebar-list">
              {checks.map((check) => {
                const Icon = CHECK_ICON[check.state];
                return (
                  <li
                    key={check.name}
                    className="sidebar-check"
                    data-check-state={check.state}
                  >
                    <Icon size={rem(14)} aria-hidden="true" />
                    <span>{check.name}</span>
                    <span className="sidebar-meta">
                      {CHECK_LABEL[check.state]}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="sidebar-note">No checks reported.</p>
          )}
        </section>
        <section>
          <h3 className="sidebar-label">Comments</h3>
          {details.comments.length ? (
            <ul className="sidebar-list">
              {details.comments.map((comment, index) => (
                <li key={`${comment.author}-${index}`}>
                  <span>
                    {comment.author}
                    <span className="sidebar-meta">
                      {" "}
                      · {commentKind(comment.kind, comment.state)}
                    </span>
                  </span>
                  <p>{comment.body}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sidebar-note">No review or issue comments.</p>
          )}
        </section>
        <section>
          <h3 className="sidebar-label">Linear</h3>
          {snapshot?.linearIssues.length ? (
            <ul className="sidebar-list">
              {snapshot.linearIssues.map((issue) => (
                <li key={issue.identifier} className="sidebar-issue">
                  {issue.url ? (
                    <button
                      type="button"
                      className="sidebar-link"
                      aria-label={`Open ${issue.identifier} in Linear`}
                      onClick={() => open(issue.url!)}
                    >
                      {issue.identifier}
                      <ExternalLink size={rem(12)} aria-hidden="true" />
                    </button>
                  ) : (
                    <span className="sidebar-meta">{issue.identifier}</span>
                  )}
                  <span>{issue.title}</span>
                  <span className="sidebar-meta">{issue.state}</span>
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
        ) : (
          <Button
            ref={mergeButton}
            // A blocked merge must not look like the primary action.
            variant={block ? "secondary" : "primary"}
            size="compact"
            disabled={!!block || merging}
            onClick={() => setConfirming(true)}
          >
            Squash and merge
          </Button>
        )}
        {block && <p className="sidebar-meta">{block.reason}</p>}
      </section>
    </div>
  );
}
