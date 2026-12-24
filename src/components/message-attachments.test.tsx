// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MessageImageContext } from "./MessageImage";
import { MessageAttachments } from "./MessageAttachments";
import { call } from "../lib/api";
import { clearMessageImageCache } from "../lib/message-image";
vi.mock("../lib/api", () => ({ call: vi.fn() }));
afterEach(() => {
  cleanup();
  clearMessageImageCache();
  vi.resetAllMocks();
});
it("loads a saved screenshot without a provider echo and exposes the lightbox", async () => {
  const image = "data:image/png;base64,iVBORw0KGgo=";
  vi.mocked(call).mockResolvedValue(image);
  render(
    <MessageImageContext.Provider
      value={{ sessionId: "grok-chat", childId: null }}
    >
      <MessageAttachments
        files={[
          {
            name: "screen.png",
            mimeType: "image/png",
            size: 8,
            previewSource: "harbor-attachment:batch/0-screen.png",
          },
        ]}
      />
    </MessageImageContext.Provider>,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("img", { name: "screen.png" }).getAttribute("src"),
    ).toBe(image),
  );
  expect(call).toHaveBeenCalledWith("read_message_image", {
    sessionId: "grok-chat",
    childId: null,
    source: "harbor-attachment:batch/0-screen.png",
  });
  expect(
    screen
      .getByRole("button", { name: "Open screen.png" })
      .getAttribute("aria-haspopup"),
  ).toBe("dialog");
});

it("shows a document as a name and size, separate from image previews", () => {
  render(
    <MessageAttachments
      files={[
        {
          name: "OpenUsage-0.7.16.dmg",
          mimeType: "application/octet-stream",
          size: 23_278_387,
        },
      ]}
    />,
  );
  expect(screen.getByText("OpenUsage-0.7.16.dmg")).toBeTruthy();
  expect(screen.getByText("22.2 MB")).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
});

it("falls back to a file chip when a saved image cannot be previewed", async () => {
  vi.mocked(call).mockRejectedValue("Unsupported image format");
  render(
    <MessageImageContext.Provider value={{ sessionId: "chat", childId: null }}>
      <MessageAttachments
        files={[
          {
            name: "IMG_0001.HEIC",
            mimeType: "image/heic",
            size: 4_493_732,
            previewSource: "harbor-attachment:batch/0-IMG_0001.HEIC",
          },
        ]}
      />
    </MessageImageContext.Provider>,
  );
  await waitFor(() => expect(screen.getByText("IMG_0001.HEIC")).toBeTruthy());
  expect(screen.getByText("4.3 MB")).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
});

it("renders cached saved attachment previews synchronously on remount", async () => {
  const image = "data:image/png;base64,iVBORw0KGgo=";
  vi.mocked(call).mockResolvedValue(image);
  const file = {
    name: "cached.png",
    mimeType: "image/png",
    size: 8,
    previewSource: "harbor-attachment:batch/cached.png",
  };
  const first = render(
    <MessageImageContext.Provider value={{ sessionId: "chat", childId: null }}>
      <MessageAttachments files={[file]} />
    </MessageImageContext.Provider>,
  );
  await waitFor(() =>
    expect(screen.getByRole("img", { name: "cached.png" }).getAttribute("src")).toBe(
      image,
    ),
  );
  expect(call).toHaveBeenCalledTimes(1);
  first.unmount();

  render(
    <MessageImageContext.Provider value={{ sessionId: "chat", childId: null }}>
      <MessageAttachments files={[file]} />
    </MessageImageContext.Provider>,
  );
  expect(screen.getByRole("img", { name: "cached.png" }).getAttribute("src")).toBe(
    image,
  );
  expect(call).toHaveBeenCalledTimes(1);
});
