// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PromptQueue } from "./PromptQueue";
import type { QueueSnapshot } from "../lib/bindings/QueueSnapshot";

beforeAll(() =>
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  ),
);
afterAll(() => vi.unstubAllGlobals());
afterEach(cleanup);
const queue: QueueSnapshot = {
  sessionId: "chat",
  childId: null,
  revision: 1,
  paused: false,
  steering: false,
  error: null,
  items: [
    {
      senderTitle: null,
      id: "a",
      text: "First",
      attachments: [],
      intent: "send",
      editing: false,
    },
    {
      senderTitle: null,
      id: "b",
      text: "Second\nMore details",
      attachments: ["notes.md"],
      intent: "send",
      editing: false,
    },
  ],
};
const noActions = { onMove: async () => {}, onRemove: () => {} };

it("keeps steer and remove visible and puts edit in the row menu", async () => {
  const edit = vi.fn(),
    steer = vi.fn(),
    remove = vi.fn();
  const user = userEvent.setup();
  render(
    <PromptQueue
      queue={queue}
      {...noActions}
      onEdit={edit}
      onSteer={steer}
      onRemove={remove}
    />,
  );

  fireEvent.click(
    screen.getByRole("button", { name: "Steer with queued message: First" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Remove queued message: First" }),
  );
  screen
    .getByRole("button", { name: "More actions for queued message: First" })
    .focus();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("menuitem", { name: "Edit" }));

  expect(edit).toHaveBeenCalledWith("a");
  expect(steer).toHaveBeenCalledWith("a");
  expect(remove).toHaveBeenCalledWith("a");
  expect(screen.getByText("Second").title).toBe("Second\nMore details");
  expect(screen.getByText("notes.md")).toBeTruthy();
});

it("moves queued messages from the keyboard", async () => {
  const user = userEvent.setup();
  const move = vi.fn().mockResolvedValue(undefined);
  render(<PromptQueue queue={queue} {...noActions} onMove={move} />);

  screen
    .getByRole("button", { name: "More actions for queued message: Second" })
    .focus();
  await user.keyboard("{Enter}");
  expect(
    (await screen.findByRole("menuitem", { name: "Move down" })).getAttribute(
      "aria-disabled",
    ),
  ).toBe("true");
  await user.keyboard("{ArrowDown}{Enter}");

  expect(move).toHaveBeenCalledWith("b", "a", false);
});

it("identifies the message being edited and pauses reordering during the edit", async () => {
  const user = userEvent.setup();
  const editingQueue = {
    ...queue,
    items: [queue.items[0], { ...queue.items[1], editing: true }],
  };
  const { container } = render(
    <PromptQueue queue={editingQueue} {...noActions} />,
  );
  expect(screen.getByText("Editing")).toBeTruthy();
  expect(container.querySelector("[data-draggable]")).toBeNull();
  expect(
    screen.queryByRole("button", {
      name: "More actions for queued message: Second",
    }),
  ).toBeNull();

  screen
    .getByRole("button", { name: "More actions for queued message: First" })
    .focus();
  await user.keyboard("{Enter}");
  expect(
    (await screen.findByRole("menuitem", { name: "Move down" })).getAttribute(
      "aria-disabled",
    ),
  ).toBe("true");
});

it("never renders a Resume control for a paused queue", () => {
  render(<PromptQueue queue={{ ...queue, paused: true }} {...noActions} />);
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
});
