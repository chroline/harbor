// @vitest-environment jsdom
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./sidebar";
import { pixelsToRem } from "@/lib/units";

const ROW = 32;
// jsdom has no layout: give each row button a box from its row's DOM position.
const rowTop = (el: HTMLElement) => {
  if (el.dataset.sidebar !== "menu-button") return 0;
  const row = el.closest('[data-sidebar="menu-item"]');
  const rows = row?.parentElement?.querySelectorAll(':scope > [data-sidebar="menu-item"]');
  return rows && row ? [...rows].indexOf(row) * ROW : 0;
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    return rowTop(this);
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(ROW);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
    return this.parentElement;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const Menu = ({ order, active }: { order: string[]; active: string }) => (
  <SidebarMenu>
    {order.map((id) => (
      <SidebarMenuItem key={id}>
        <SidebarMenuButton isActive={id === active}>{id}</SidebarMenuButton>
      </SidebarMenuItem>
    ))}
  </SidebarMenu>
);

it("keeps the active background on its row when keyed rows are reordered", async () => {
  const { container, rerender } = render(<Menu order={["a", "b", "c"]} active="c" />);
  const background = () => container.querySelector<HTMLElement>(".bg-active");
  await waitFor(() => expect(background()?.style.top).toBe(pixelsToRem(2 * ROW)));
  // The active row moves to the top without remounting.
  rerender(<Menu order={["c", "a", "b"]} active="c" />);
  await waitFor(() => expect(background()?.style.top).toBe(pixelsToRem(0)));
});
