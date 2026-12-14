// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { RichText } from "./shared";
import { MessageImageContext } from "./MessageImage";
import { call } from "../lib/api";

vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<typeof import("@tauri-apps/api/core")>()), isTauri: vi.fn(() => true) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../lib/api", () => ({ call: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../lib/store", () => ({ useStore: () => ({ setError: vi.fn() }) }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("keeps fenced source and blank lines intact with a copy action", () => {
  const source = "const n = 1;\n\n\nconst empty = '';\n";
  const { container } = render(
    <RichText text={`Use \`n\`.\n\n\`\`\`typescript\n${source}\`\`\``} />,
  );
  expect(container.querySelector("pre > code")?.textContent).toBe(source);
  expect(container.querySelector("p > code")?.textContent).toBe("n");
  expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
  expect(container.querySelector("figure")).toBeNull();
  expect(container.querySelector('[data-slot="file-diff"]')).toBeNull();
});

it("preserves partial fences as source while a response streams", () => {
  const view = render(<RichText text={"```python\nprint("} />);
  expect(view.container.querySelector("pre > code")?.textContent).toBe(
    "print(\n",
  );
  view.rerender(<RichText text={'```python\nprint("hello")\n\n```'} />);
  expect(view.container.querySelector("pre > code")?.textContent).toBe(
    'print("hello")\n\n',
  );
  expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
});

it("opens chat web links in the system browser in the desktop app", async () => {
  const { fireEvent } = await import("@testing-library/react");
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  const open = vi.mocked(openUrl);
  render(<RichText text="[Example](https://example.com/path)" />);
  fireEvent.click(screen.getByRole("link", { name: "Example" }));
  expect(open).toHaveBeenCalledWith("https://example.com/path");
});

it("opens local file:// and path links through the conversation file opener", async () => {
  const { fireEvent } = await import("@testing-library/react");
  render(
    <MessageImageContext.Provider value={{ sessionId: "chat", childId: null }}>
      <RichText
        text={
          "Open [verify-headings.png](file:///Users/example/.gemini/antigravity-cli/brain/s1/verify-headings.png) or [Chat.tsx](file:///workspace/src/Chat.tsx#L10-L20) or [shot.png](/tmp/shot.png)"
        }
      />
    </MessageImageContext.Provider>,
  );
  fireEvent.click(screen.getByRole("link", { name: "verify-headings.png" }));
  expect(call).toHaveBeenCalledWith("open_message_file", {
    sessionId: "chat",
    childId: null,
    source:
      "/Users/example/.gemini/antigravity-cli/brain/s1/verify-headings.png",
  });
  fireEvent.click(screen.getByRole("link", { name: "Chat.tsx" }));
  expect(call).toHaveBeenCalledWith("open_message_file", {
    sessionId: "chat",
    childId: null,
    source: "/workspace/src/Chat.tsx",
  });
  fireEvent.click(screen.getByRole("link", { name: "shot.png" }));
  expect(call).toHaveBeenCalledWith("open_message_file", {
    sessionId: "chat",
    childId: null,
    source: "/tmp/shot.png",
  });
});

it("opens relative working-directory file, image, and line-number links without file://", async () => {
  const { fireEvent } = await import("@testing-library/react");
  render(
    <MessageImageContext.Provider value={{ sessionId: "chat", childId: null }}>
      <RichText
        text={
          "See [image.png](image.png), [my shot](shots/my%20shot.png), [notes.md](notes.md:10), and [Chat.tsx](src/Chat.tsx:42:5)"
        }
      />
    </MessageImageContext.Provider>,
  );
  fireEvent.click(screen.getByRole("link", { name: "image.png" }));
  expect(call).toHaveBeenCalledWith("open_message_file", {
    sessionId: "chat",
    childId: null,
    source: "image.png",
  });
  fireEvent.click(screen.getByRole("link", { name: "my shot" }));
  expect(call).toHaveBeenCalledWith("open_message_file", {
    sessionId: "chat",
    childId: null,
    source: "shots/my shot.png",
  });
  fireEvent.click(screen.getByRole("link", { name: "notes.md" }));
  expect(call).toHaveBeenCalledWith("open_message_file", {
    sessionId: "chat",
    childId: null,
    source: "notes.md:10",
  });
  fireEvent.click(screen.getByRole("link", { name: "Chat.tsx" }));
  expect(call).toHaveBeenCalledWith("open_message_file", {
    sessionId: "chat",
    childId: null,
    source: "src/Chat.tsx:42:5",
  });
});

it("opens local folder links through the conversation file opener", async () => {
  const { fireEvent } = await import("@testing-library/react");
  render(
    <MessageImageContext.Provider value={{ sessionId: "chat", childId: null }}>
      <RichText
        text={
          "Open [mockups/](file:///Users/example/.gemini/antigravity-cli/brain/s1/scratch/mockups/) or [components](src/components/)"
        }
      />
    </MessageImageContext.Provider>,
  );
  fireEvent.click(screen.getByRole("link", { name: "mockups/" }));
  expect(call).toHaveBeenCalledWith("open_message_file", {
    sessionId: "chat",
    childId: null,
    source:
      "/Users/example/.gemini/antigravity-cli/brain/s1/scratch/mockups/",
  });
  fireEvent.click(screen.getByRole("link", { name: "components" }));
  expect(call).toHaveBeenCalledWith("open_message_file", {
    sessionId: "chat",
    childId: null,
    source: "src/components/",
  });
});

it("keeps unsafe link protocols stripped", () => {
  render(
    <RichText text="[Bad](javascript:alert(1)) and [Remote](file://evil.com/share/doc.txt)" />,
  );
  expect(screen.getByText("Bad").closest("a")?.getAttribute("href")).toBe("");
  expect(screen.getByText("Remote").closest("a")?.getAttribute("href")).toBe(
    "",
  );
});
