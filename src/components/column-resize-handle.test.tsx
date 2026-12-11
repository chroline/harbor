// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ColumnResizeHandle } from "./ColumnResizeHandle";
import { cssLengthToPixels } from "../lib/units";

beforeAll(() => {
  window.matchMedia = vi.fn().mockImplementation(() => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
});
afterEach(cleanup);

function Column({ edge }: { edge: "start" | "end" }) {
  const [width, setWidth] = useState(384);
  return (
    <ColumnResizeHandle
      label="Resize chat sidebar"
      width={width}
      setWidth={(next) => setWidth(cssLengthToPixels(next))}
      active={false}
      setActive={() => {}}
      edge={edge}
      min={330}
      max={() => 420}
    />
  );
}

it("is a labelled separator that reports its width and resizes from the keyboard", () => {
  render(<Column edge="end" />);
  const handle = screen.getByRole("separator", { name: "Resize chat sidebar" });
  const width = () => Number(handle.getAttribute("aria-valuenow"));
  expect(handle.tabIndex).toBe(0);
  expect(width()).toBe(384);
  expect(handle.getAttribute("aria-valuemin")).toBe("330");
  expect(handle.getAttribute("aria-valuemax")).toBe("420");
  // The column is on the right, so moving its divider left widens it.
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(width()).toBe(400);
  fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
  expect(width()).toBe(420);
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(width()).toBe(404);
  fireEvent.keyDown(handle, { key: "Home" });
  expect(width()).toBe(330);
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(width()).toBe(330);
  fireEvent.keyDown(handle, { key: "End" });
  expect(width()).toBe(420);
});

it("does not let a drag select text, and stops blocking once released", () => {
  render(<Column edge="end" />);
  const handle = screen.getByRole("separator", { name: "Resize chat sidebar" });
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 400 });
  const during = new Event("selectstart", { bubbles: true, cancelable: true });
  document.dispatchEvent(during);
  expect(during.defaultPrevented).toBe(true);
  expect(document.body.style.userSelect).toBe("none");

  fireEvent.pointerUp(document, { pointerId: 1 });
  const after = new Event("selectstart", { bubbles: true, cancelable: true });
  document.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
  expect(document.body.style.userSelect).toBe("");
});

it("reverses the arrows for a column on the left", () => {
  render(<Column edge="start" />);
  const handle = screen.getByRole("separator", { name: "Resize chat sidebar" });
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(handle.getAttribute("aria-valuenow")).toBe("400");
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(handle.getAttribute("aria-valuenow")).toBe("384");
});
