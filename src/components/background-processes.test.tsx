// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BackgroundProcesses, type ToolProcess } from "./BackgroundProcesses";
const call = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", () => ({ call: (...args: unknown[]) => call(...args) }));
const process: ToolProcess = {
  id: "watch",
  command: "gh pr checks 1916 --watch",
  cwd: "/workspace",
  startedAt: Date.now(),
  wireSessionId: "root",
  output: "Checks pending",
  truncated: false,
  exitCode: null,
  stopped: false,
};
beforeEach(() => {
  call.mockReset();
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
  vi.useRealTimers();
});
it("lists only running processes and opens a terminal from the row", async () => {
  call.mockResolvedValue([
    process,
    { ...process, id: "finished", command: "git status", exitCode: 0 },
    {
      ...process,
      id: "stopped",
      command: "old watcher",
      stopped: true,
      exitCode: 137,
    },
  ]);
  const onOpen = vi.fn();
  render(<BackgroundProcesses sessionId="chat" activeId={null} onOpen={onOpen} />);
  const row = await screen.findByRole("button", { name: process.command });
  expect(screen.queryByRole("button", { name: "git status" })).toBeNull();
  expect(screen.queryByRole("button", { name: "old watcher" })).toBeNull();
  expect(screen.queryByText("Checks pending")).toBeNull();
  fireEvent.click(row);
  expect(onOpen).toHaveBeenCalledWith(process);
});
it("removes a process from the section when it exits", async () => {
  vi.useFakeTimers();
  call
    .mockResolvedValueOnce([process])
    .mockResolvedValue([{ ...process, exitCode: 1 }]);
  render(<BackgroundProcesses sessionId="chat" activeId={null} onOpen={vi.fn()} />);
  await act(async () => {});
  expect(screen.getByRole("button", { name: process.command })).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(screen.queryByRole("button", { name: process.command })).toBeNull();
  expect(screen.getByText("No background processes")).toBeTruthy();
});
it("does not list a process once status can no longer be verified", async () => {
  vi.useFakeTimers();
  call.mockResolvedValueOnce([process]).mockRejectedValue(new Error("offline"));
  render(<BackgroundProcesses sessionId="chat" activeId={null} onOpen={vi.fn()} />);
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(screen.getByText("Process status unavailable")).toBeTruthy();
  expect(screen.queryByRole("button", { name: process.command })).toBeNull();
});
