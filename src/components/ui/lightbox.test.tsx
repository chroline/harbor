// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LightboxPhoto } from "./lightbox";

beforeAll(() => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  Element.prototype.animate = vi.fn().mockReturnValue({
    cancel() {},
    finish() {},
    onfinish: null,
  });
});

afterEach(cleanup);

function setNaturalSize(img: Element, width: number, height: number) {
  Object.defineProperty(img, "naturalWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(img, "naturalHeight", {
    configurable: true,
    value: height,
  });
}

it("opens before image decode and updates its aspect ratio once loaded", () => {
  render(
    <LightboxPhoto src="blob:preview" alt="preview.png">
      <img src="blob:preview" alt="preview.png" />
    </LightboxPhoto>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Open preview.png" }));

  const frame = document.querySelector<HTMLElement>(
    '[data-slot="lightbox-zoom"]',
  );
  expect(frame).toBeTruthy();
  expect(frame?.style.getPropertyValue("--ratio")).toBe("1");

  const dialogImg = frame?.querySelector("img");
  expect(dialogImg).toBeTruthy();
  setNaturalSize(dialogImg!, 1000, 200);
  fireEvent.load(dialogImg!);

  expect(frame?.style.getPropertyValue("--ratio")).toBe("5");
});

it("uses intrinsic dimensions immediately when the thumbnail is already loaded", () => {
  render(
    <LightboxPhoto src="blob:loaded" alt="wide.png">
      <img src="blob:loaded" alt="wide.png" />
    </LightboxPhoto>,
  );

  const thumb = screen.getByRole("img", { name: "wide.png" });
  setNaturalSize(thumb, 1000, 200);

  fireEvent.click(screen.getByRole("button", { name: "Open wide.png" }));

  const frame = document.querySelector<HTMLElement>(
    '[data-slot="lightbox-zoom"]',
  );
  expect(frame?.style.getPropertyValue("--ratio")).toBe("5");
});

it("falls back to thumbnail bounds when an image has no intrinsic dimensions", () => {
  render(
    <LightboxPhoto src="blob:vector.svg" alt="vector.svg">
      <img src="blob:vector.svg" alt="vector.svg" />
    </LightboxPhoto>,
  );

  const trigger = screen.getByRole("button", { name: "Open vector.svg" });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
    width: 120,
    height: 60,
    top: 0,
    left: 0,
    right: 120,
    bottom: 60,
    x: 0,
    y: 0,
    toJSON() {},
  });

  fireEvent.click(trigger);

  const frame = document.querySelector<HTMLElement>(
    '[data-slot="lightbox-zoom"]',
  );
  expect(frame).toBeTruthy();
  expect(frame?.style.getPropertyValue("--ratio")).toBe("2");
});
