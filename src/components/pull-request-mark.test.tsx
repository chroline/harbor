// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { PullRequestDetails } from "../lib/bindings/PullRequestDetails";
import type { PullRequestMark } from "../lib/bindings/PullRequestMark";
import { SidebarConversationRow } from "./SidebarConversationRow";
import { SidebarMenu } from "./ui/sidebar";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const details = (mark: PullRequestMark): PullRequestDetails => ({
  number: 12,
  title: "Ship the sidebar",
  url: "https://github.com/example/harbor/pull/12",
  mark,
  merged: mark === "merged",
  checksFailing: mark === "failing",
  canMerge: mark === "open",
  rollup: mark === "failing" ? "failing" : mark === "checks_running" ? "pending" : "passing",
  checks: [],
  comments: [],
});

const Icon = () => null;

function row(mark: PullRequestMark, status = "idle") {
  return render(
    <SidebarMenu>
      <SidebarConversationRow
        title="Billing"
        icon={Icon}
        status={status}
        active={false}
        pinned={false}
        pullRequest={details(mark)}
        onOpen={() => {}}
        onTogglePin={() => {}}
        onArchive={() => {}}
      />
    </SidebarMenu>,
  );
}

it.each([
  ["open", "Open pull request #12", "GitPullRequest"],
  ["draft", "Draft pull request #12", "GitPullRequest"],
  ["merged", "Merged pull request #12", "GitMerge"],
  ["failing", "Failing pull request #12", "GitPullRequest"],
  ["closed", "Closed pull request #12", "GitPullRequest"],
  ["checks_running", "Pull request #12, checks running", "GitPullRequest"],
] as const)("renders the %s pull request glyph from a snapshot", (mark, label, icon) => {
  row(mark);
  const glyph = document.querySelector<HTMLElement>(`[data-pull-request-mark="${mark}"]`);
  expect(glyph?.getAttribute("aria-label")).toBe(label);
  const button = glyph?.closest("button");
  expect(button?.getAttribute("title")).toBe(label);
  expect(glyph?.querySelector(`[data-icon='${icon}']`)).toBeTruthy();
  expect(glyph?.querySelector("[data-icon='GitBranch']")).toBeNull();
  expect(glyph?.querySelector(".pr-mark-dot")).toBeNull();
  expect(glyph?.querySelector(".pr-mark-badge")).toBeNull();
  expect(glyph?.querySelector("[data-slot='thinking-indicator-glyph']")).toBeNull();
  const title = screen.getAllByText("Billing").find((node) => node.getAttribute("aria-hidden") !== "true");
  expect(title!.compareDocumentPosition(glyph!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("keeps a working row's status after the title, with the branch mark just before it", () => {
  row("open", "working");
  const button = screen.getByRole("button", { name: /Billing/ });
  expect(button.getAttribute("title")).toBe("Working · Open pull request #12");
  const title = screen.getAllByText("Billing").find((node) => node.getAttribute("aria-hidden") !== "true")!;
  const status = button.querySelector("[data-sidebar='menu-status']");
  expect(status?.getAttribute("data-state")).toBe("loading");
  expect(title.compareDocumentPosition(status!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const glyph = button.querySelector("[data-pull-request-mark='open']");
  expect(glyph?.querySelector("[data-icon='GitPullRequest']")).toBeTruthy();
  expect(glyph?.querySelector(".pr-mark-dot")).toBeNull();
  expect(glyph?.querySelector(".pr-mark-badge")).toBeNull();
  expect(title.compareDocumentPosition(glyph!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(glyph!.compareDocumentPosition(status!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
