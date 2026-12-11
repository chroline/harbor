// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Review } from "./Review";
import { call } from "../lib/api";

vi.mock("../lib/api", () => ({ call: vi.fn() }));
vi.mock("../lib/store", () => ({ useStore: () => ({ setError: vi.fn() }) }));
beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("uses the file diff for unified, split, and individual tracked-file review", async () => {
  vi.mocked(call).mockResolvedValue({
    files: ["a.ts"],
    status: " M a.ts\0",
    diff: "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -8 +8,2 @@\n-old\n+new\n+next\n",
  });
  const { container } = render(<Review sessionId="test" />);
  await screen.findByText("2 added, 1 removed");
  expect(container.querySelectorAll('[data-slot="file-diff"]')).toHaveLength(1);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Split" }), {
    button: 0,
    ctrlKey: false,
  });
  // Each side names itself and numbers only its own lines.
  await screen.findByText("Before");
  expect(screen.getByText("After")).toBeTruthy();
  expect(container.querySelectorAll('[data-slot="file-diff"]')).toHaveLength(2);
  expect(screen.getByText("1 removed")).toBeTruthy();
  expect(screen.getByText("2 added")).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Unified" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(screen.getByRole("button", { name: "a.ts" }));
  expect(screen.getByText("2 added, 1 removed")).toBeTruthy();
  expect(
    vi.mocked(call).mock.calls.some(([command]) => command === "read_file"),
  ).toBe(false);
});

it("loads an untracked file as additions and reports read errors as errors", async () => {
  vi.mocked(call).mockImplementation(async (...[command]) => {
    if (command === "get_review")
      return {
        files: ["new.txt", "failed.txt"],
        status: "?? new.txt\0?? failed.txt\0",
        diff: "",
      } as never;
    if (command === "read_file") return "new file\n" as never;
    throw new Error("unexpected command");
  });
  render(<Review sessionId="test" />);
  fireEvent.click(await screen.findByRole("button", { name: "new.txt" }));
  expect(await screen.findByText("1 added, 0 removed")).toBeTruthy();
  vi.mocked(call).mockRejectedValueOnce(
    new Error("Cannot preview binary file"),
  );
  fireEvent.click(screen.getByRole("button", { name: "failed.txt" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain(
      "Cannot preview binary file",
    ),
  );
  expect(screen.queryByText("1 added, 0 removed")).toBeNull();
});

it("keeps the last loaded changes and offers a retry in place when a refresh fails", async () => {
  const review = {
    files: ["a.ts"],
    status: " M a.ts\0",
    diff: "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -8 +8,2 @@\n-old\n+new\n+next\n",
  };
  vi.mocked(call).mockResolvedValueOnce(review);
  render(<Review sessionId="test" />);
  await screen.findByText("2 added, 1 removed");
  vi.mocked(call).mockRejectedValueOnce(new Error("worktree is locked"));
  fireEvent.click(screen.getByRole("button", { name: "Refresh changes" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Could not refresh changes");
  expect(alert.textContent).toContain("worktree is locked");
  // The earlier diff stays, labelled as the last loaded one.
  expect(alert.textContent).toContain("Showing the last loaded changes.");
  expect(screen.getByText("2 added, 1 removed")).toBeTruthy();
  vi.mocked(call).mockResolvedValueOnce({ files: [], status: "", diff: "" });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("A clean starting point");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("ignores an older refresh that resolves after a newer one", async () => {
  const pending: ((value: unknown) => void)[] = [];
  vi.mocked(call).mockImplementation(
    () => new Promise((resolve) => pending.push(resolve)) as never,
  );
  render(<Review sessionId="first" />).rerender(<Review sessionId="second" />);
  await waitFor(() => expect(pending).toHaveLength(2));
  pending[1]({ files: [], status: "", diff: "" });
  await screen.findByText("A clean starting point");
  pending[0]({ files: ["stale.txt"], status: "?? stale.txt\0", diff: "" });
  await Promise.resolve();
  expect(screen.queryByRole("button", { name: "stale.txt" })).toBeNull();
});

it("offers no file list or layout switch when there is nothing to review", async () => {
  vi.mocked(call).mockResolvedValue({ files: [], status: "", diff: "" });
  render(<Review sessionId="test" />);
  await screen.findByText("A clean starting point");
  expect(screen.queryByText("All changes")).toBeNull();
  expect(screen.queryByRole("tablist", { name: "Diff layout" })).toBeNull();
  expect(screen.getByRole("button", { name: "Refresh changes" })).toBeTruthy();
});

it("keeps Split unavailable, with the reason, while the column is too narrow for two", async () => {
  let report: (width: number) => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private notify: (entries: unknown[]) => void) {}
      observe(node: Element) {
        if (node.classList.contains("review-body"))
          report = (width) => this.notify([{ contentRect: { width } }]);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.mocked(call).mockResolvedValue({
    files: ["a.ts"],
    status: " M a.ts\0",
    diff: "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -8 +8,2 @@\n-old\n+new\n+next\n",
  });
  const { container } = render(<Review sessionId="test" />);
  await screen.findByText("2 added, 1 removed");
  act(() => report(384));
  const split = screen.getByRole("tab", { name: "Split" });
  expect(split.getAttribute("aria-disabled")).toBe("true");
  expect(split.title).toContain("Widen the sidebar");
  fireEvent.mouseDown(split, { button: 0, ctrlKey: false });
  expect(container.querySelectorAll('[data-slot="file-diff"]')).toHaveLength(1);
  act(() => report(640));
  expect(split.getAttribute("aria-disabled")).toBeNull();
  fireEvent.mouseDown(split, { button: 0, ctrlKey: false });
  expect(container.querySelectorAll('[data-slot="file-diff"]')).toHaveLength(2);
  // Narrowing again falls back to one column without losing the choice.
  act(() => report(384));
  expect(container.querySelectorAll('[data-slot="file-diff"]')).toHaveLength(1);
});
