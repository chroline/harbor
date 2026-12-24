# Harbor — Agent Instructions

## Thermo-nuclear code quality review

Before opening a PR (and again after subsequent diff changes while within the round budget), run `.agents/skills/thermo-nuclear-code-quality-review/SKILL.md` in a fresh subagent. Pass only: the skill path, this repo path, an instruction to review the working tree against `origin/main` (or the PR's base branch) including staged, unstaged, and untracked files without editing files, and on later runs the earlier findings verbatim with per-finding dispositions (how each was addressed, or a concise reason why not). Leave out plans, PR body, and upfront rationale or justifications for the overall change. If you cannot start a subagent, stop and say the review did not run.

Fix all presumptive P0 blockers before opening the PR. Run up to 3 review rounds per PR across diff revisions; only exceed 3 rounds to re-verify fixes when the previous round reported a P0 blocker. Stop as soon as a round reports no P0 blockers for the current diff, and record any lower-severity findings in the PR description instead of running extra rounds.
