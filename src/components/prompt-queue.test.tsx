// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

it("shows steer, edit before remove, and no overflow menu", () => {
  const edit = vi.fn(),
    steer = vi.fn(),
    remove = vi.fn();
  render(
    <PromptQueue
      queue={queue}
      {...noActions}
      onEdit={edit}
      onSteer={steer}
      onRemove={remove}
    />,
  );

  const steerButton = screen.getByRole("button", {
    name: "Steer with queued message: First",
  });
  const editButton = screen.getByRole("button", {
    name: "Edit queued message: First",
  });
  const removeButton = screen.getByRole("button", {
    name: "Remove queued message: First",
  });

  expect(
    editButton.compareDocumentPosition(removeButton) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", {
      name: "More actions for queued message: First",
    }),
  ).toBeNull();

  fireEvent.click(steerButton);
  fireEvent.click(editButton);
  fireEvent.click(removeButton);

  expect(edit).toHaveBeenCalledWith("a");
  expect(steer).toHaveBeenCalledWith("a");
  expect(remove).toHaveBeenCalledWith("a");
  expect(screen.getByText("Second").title).toBe("Second\nMore details");
  expect(screen.getByText("notes.md")).toBeTruthy();
});

it("identifies the message being edited and pauses reordering during the edit", () => {
  const editingQueue = {
    ...queue,
    items: [queue.items[0], { ...queue.items[1], editing: true }],
  };
  const { container } = render(
    <PromptQueue
      queue={editingQueue}
      {...noActions}
      onEdit={() => {}}
      editing
    />,
  );
  expect(screen.getByText("Editing")).toBeTruthy();
  expect(container.querySelector("[data-draggable]")).toBeNull();
  expect(
    screen.queryByRole("button", {
      name: "Edit queued message: Second",
    }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", {
      name: "Remove queued message: Second",
    }),
  ).toBeNull();
  expect(
    (
      screen.getByRole("button", {
        name: "Edit queued message: First",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

it("never renders a Resume control for a paused queue", () => {
  render(<PromptQueue queue={{ ...queue, paused: true }} {...noActions} />);
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
});

it("collapses extra attachments into a count chip and omits placeholder text on attachment-only rows", () => {
  const edgeQueue: QueueSnapshot = {
    ...queue,
    items: [
      {
        senderTitle: null,
        id: "multi",
        text: "Review these files",
        attachments: ["openapi.yaml", "schema.json", "rate-limit.test.ts"],
        intent: "send",
        editing: false,
      },
      {
        senderTitle: null,
        id: "files-only",
        text: "   \n  ",
        attachments: ["screenshot.png"],
        intent: "send",
        editing: false,
      },
      {
        senderTitle: "Worker",
        id: "agent",
        text: "Done with migration",
        attachments: [],
        intent: "send",
        editing: false,
      },
    ],
  };

  render(
    <PromptQueue
      queue={edgeQueue}
      {...noActions}
      onEdit={() => {}}
      onSteer={() => {}}
    />,
  );

  expect(screen.getByText("openapi.yaml")).toBeTruthy();
  const overflow = screen.getByText("+2").parentElement;
  expect(overflow?.title).toBe("schema.json\nrate-limit.test.ts");
  expect(
    screen.getByText("2 more attached files: schema.json, rate-limit.test.ts"),
  ).toBeTruthy();

  expect(screen.getByText("screenshot.png")).toBeTruthy();
  expect(screen.queryByText("Attached files")).toBeNull();
  expect(
    screen.getByRole("button", {
      name: "Edit queued message: screenshot.png",
    }),
  ).toBeTruthy();

  expect(screen.getByRole("img", { name: "From Worker" }).title).toBe("Worker");
  expect(
    screen.queryByRole("button", {
      name: "Edit queued message: Done with migration",
    }),
  ).toBeNull();
  expect(
    screen.getByRole("button", {
      name: "Remove queued message: Done with migration",
    }),
  ).toBeTruthy();
});
