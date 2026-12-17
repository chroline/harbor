import { rem } from "@/lib/units";
import { ExternalLink, GitMerge, GitPullRequest } from "@/lib/icons";
import { Tooltip } from "./ui/tooltip";
import type { PullRequestDetails } from "../lib/bindings/PullRequestDetails";
import type { PullRequestMark as PullRequestMarkState } from "../lib/bindings/PullRequestMark";

/** Tooltip and collapsed-row title for a pull-request glyph. */
export function pullRequestLabel(details: PullRequestDetails) {
  const number = `#${details.number}`;
  switch (details.mark) {
    case "open":
      return `Open pull request ${number}`;
    case "draft":
      return `Draft pull request ${number}`;
    case "merged":
      return `Merged pull request ${number}`;
    case "failing":
      return `Failing pull request ${number}`;
    case "checks_running":
      return `Pull request ${number}, checks running`;
    case "closed":
      return `Closed pull request ${number}`;
  }
}

/** Merged pull requests use the merge glyph. Every other state uses the
 *  pull-request glyph. Status color is on the icon itself. */
function pullRequestIcon(mark: PullRequestMarkState) {
  return mark === "merged" ? GitMerge : GitPullRequest;
}

/** Status-colored pull-request glyph at the trailing edge of a conversation
 *  row. Pull-request number and state stay in the tooltip and the row title. */
export function PullRequestMark({ details }: { details: PullRequestDetails }) {
  const label = pullRequestLabel(details);
  const Icon = pullRequestIcon(details.mark);
  return (
    <Tooltip content={label}>
      <span className="pr-mark" data-pull-request-mark={details.mark} aria-label={label}>
        <Icon size={16} />
      </span>
    </Tooltip>
  );
}

export function PullRequestNumber({
  details,
  label,
  onOpen,
}: {
  details: PullRequestDetails;
  label?: string;
  onOpen: (url: string) => void;
}) {
  return (
    <button
      type="button"
      className="sidebar-link pr-number-link"
      title={label}
      aria-label={label ?? `Open pull request #${details.number} in the browser`}
      onClick={() => onOpen(details.url)}
    >
      #{details.number}
      <ExternalLink size={rem(11)} aria-hidden="true" />
    </button>
  );
}
