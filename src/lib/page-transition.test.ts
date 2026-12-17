// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { transitionPage } from "./page-transition";

function createFakeTransition() {
  let resolveFinished!: () => void;
  const finished = new Promise<void>((resolve) => {
    resolveFinished = resolve;
  });
  const skipTransition = vi.fn(() => resolveFinished());
  return {
    ready: Promise.resolve(),
    updateCallbackDone: Promise.resolve(),
    finished,
    skipTransition,
    resolveFinished,
  };
}

describe("transitionPage", () => {
  const originalStart = document.startViewTransition;

  afterEach(() => {
    document.startViewTransition = originalStart;
    document.documentElement.removeAttribute("data-page-transition");
    document.documentElement.style.removeProperty("--page-frame-radius");
  });

  it("marks the document only while a view transition is active", async () => {
    const fake = createFakeTransition();
    document.startViewTransition = vi.fn((cb?: () => void) => {
      // Name must already be active when the browser snapshots the outgoing page.
      expect(document.documentElement.hasAttribute("data-page-transition")).toBe(true);
      cb?.();
      return fake as unknown as ViewTransition;
    });

    const update = vi.fn();
    transitionPage(update);

    expect(update).toHaveBeenCalledTimes(1);
    expect(document.documentElement.hasAttribute("data-page-transition")).toBe(true);

    fake.resolveFinished();
    await fake.finished;
    await Promise.resolve();

    expect(document.documentElement.hasAttribute("data-page-transition")).toBe(false);
  });

  it("keeps the attribute when a newer transition supersedes an older one", async () => {
    const first = createFakeTransition();
    const second = createFakeTransition();
    const queue = [first, second];
    document.startViewTransition = vi.fn((cb?: () => void) => {
      cb?.();
      return queue.shift() as unknown as ViewTransition;
    });

    transitionPage(() => {});
    transitionPage(() => {});

    expect(first.skipTransition).toHaveBeenCalledTimes(1);
    await first.finished;
    await Promise.resolve();
    // Finishing the superseded transition must not strip the active one.
    expect(document.documentElement.hasAttribute("data-page-transition")).toBe(true);

    second.resolveFinished();
    await second.finished;
    await Promise.resolve();
    expect(document.documentElement.hasAttribute("data-page-transition")).toBe(false);
  });

  it("clears the attribute when a direct navigation interrupts a transition", () => {
    const fake = createFakeTransition();
    document.startViewTransition = vi.fn((cb?: () => void) => {
      cb?.();
      return fake as unknown as ViewTransition;
    });

    transitionPage(() => {});
    expect(document.documentElement.hasAttribute("data-page-transition")).toBe(true);

    transitionPage(() => {}, { snapshot: false });
    expect(fake.skipTransition).toHaveBeenCalledTimes(1);
    expect(document.documentElement.hasAttribute("data-page-transition")).toBe(false);
  });
});
