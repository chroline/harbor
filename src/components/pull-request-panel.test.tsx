// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { PullRequestPanel } from "./PullRequestPanel";
import type { PullRequestSnapshot } from "../lib/bindings/PullRequestSnapshot";

const call = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => ({ setError: vi.fn(), rememberPullRequest: vi.fn() }));
vi.mock("../lib/api", () => ({ call: (...args: unknown[]) => call(...args) }));
vi.mock("../lib/store", () => ({ useStore: () => store }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const snapshot = (
  details: Partial<NonNullable<PullRequestSnapshot["pullRequest"]>> = {},
): PullRequestSnapshot => ({
  sessionId: "chat",
  repository: "acme/harbor",
  branch: "feature",
  linearIssues: [],
  error: null,
  pullRequest: {
    number: 7,
    title: "Add the thing",
    url: "https://example.test/pull/7",
    mark: "open",
    merged: false,
    checksFailing: false,
    canMerge: true,
    rollup: "passing",
    checks: [],
    comments: [],
    ...details,
  },
});

it("leads with the checks that need attention and says how many there are", () => {
  render(
    <PullRequestPanel
      sessionId="chat"
      snapshot={snapshot({
        canMerge: false,
        checksFailing: true,
        mark: "failing",
        checks: [
          { name: "lint", state: "passing", url: null },
          { name: "deploy preview", state: "pending", url: null },
          { name: "unit tests", state: "failing", url: null },
        ],
        comments: [
          { author: "sam", body: "Needs a test", kind: "review", state: "CHANGES_REQUESTED", url: null },
        ],
      })}
    />,
  );
  expect(screen.getByText("1 of 3 checks failing")).toBeTruthy();
  const rows = screen.getAllByRole("listitem").filter((row) => row.dataset.checkState);
  expect(rows.map((row) => row.textContent)).toEqual([
    "unit testsFailing",
    "deploy previewPending",
    "lintPassing",
  ]);
  expect(screen.getByText(/Changes requested/)).toBeTruthy();
  expect(screen.queryByText(/CHANGES_REQUESTED/)).toBeNull();
});

it("moves focus into the merge prompt, returns it on cancel, and closes the prompt when merging stops being possible", async () => {
  const view = render(<PullRequestPanel sessionId="chat" snapshot={snapshot()} />);
  fireEvent.click(screen.getByRole("button", { name: "Squash and merge" }));
  const confirm = screen.getByRole("button", { name: "Confirm squash merge" });
  expect(document.activeElement).toBe(confirm);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Squash and merge" }));

  fireEvent.click(screen.getByRole("button", { name: "Squash and merge" }));
  view.rerender(
    <PullRequestPanel
      sessionId="chat"
      snapshot={snapshot({ canMerge: false, checksFailing: true, mark: "failing" })}
    />,
  );
  expect(screen.queryByRole("button", { name: "Confirm squash merge" })).toBeNull();
  expect(screen.getByRole("button", { name: "Squash and merge" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("Checks are failing.")).toBeTruthy();
  // The prompt took focus with it. Focus stays beside the reason.
  expect(document.activeElement).toBe(screen.getByRole("region", { name: "Merge" }));
  // Mergeable again: the stale confirmation must not come back by itself.
  view.rerender(<PullRequestPanel sessionId="chat" snapshot={snapshot()} />);
  expect(screen.queryByRole("button", { name: "Confirm squash merge" })).toBeNull();

  view.rerender(
    <PullRequestPanel sessionId="chat" snapshot={snapshot({ canMerge: false, merged: true, mark: "merged" })} />,
  );
  expect(screen.queryByRole("button", { name: "Squash and merge" })).toBeNull();
  expect(screen.getByText("This pull request is already merged.")).toBeTruthy();
});

it("reports a failed merge beside the merge action and keeps the prompt open", async () => {
  call.mockRejectedValueOnce(new Error("merge conflict"));
  render(<PullRequestPanel sessionId="chat" snapshot={snapshot()} />);
  fireEvent.click(screen.getByRole("button", { name: "Squash and merge" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm squash merge" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("merge conflict");
  expect(within(screen.getByRole("region", { name: "Merge" })).getByRole("alert")).toBe(alert);
  expect(store.setError).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Confirm squash merge" })).toBeTruthy();
});

it("tells a failed load apart from no pull request and retries it", async () => {
  const onRefresh = vi.fn().mockRejectedValueOnce(new Error("gh: not logged in")).mockResolvedValue(undefined);
  const failed = { ...snapshot(), pullRequest: null, error: "gh: command not found" };
  const view = render(<PullRequestPanel sessionId="chat" snapshot={failed} onRefresh={onRefresh} />);
  expect(screen.queryByText("No pull request")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("Could not load the pull request");
  expect(screen.getByRole("alert").textContent).toContain("gh: command not found");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("gh: not logged in"));
  expect(onRefresh).toHaveBeenCalledTimes(1);

  view.rerender(
    <PullRequestPanel sessionId="chat" snapshot={{ ...failed, error: null }} onRefresh={onRefresh} />,
  );
  // A later clean snapshot still shows the retry's failure until a retry succeeds.
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "No pull request" });
  expect(screen.getByText("No open pull request for feature.")).toBeTruthy();
});
