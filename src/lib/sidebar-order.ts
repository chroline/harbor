import { useEffect, useRef, useState, type HTMLAttributes } from "react";
import { ArrowDown, ArrowUp } from "./icons";
import { moveToSlot, slotAtPosition } from "./reorder-slots";

export const SIDEBAR_ORDER_KEY = "harbor.sidebar-order.v1";
export const NO_WORKSPACE_ID = "__no_workspace__";
type Orders = Record<string, string[]>;
type Placement = "before" | "after";
type Drag = {
  group: string;
  id: string;
  label: string;
  ids: string[];
  pointerId: number;
  list: HTMLElement;
  viewport: HTMLElement | null;
  from: number;
  to: number | null;
  groupStart: number;
  rowEnds: number[];
  grabOffset: number;
  x: number;
  y: number;
  active: boolean;
};

export function parseSidebarOrder(raw: string | null): Orders {
  try {
    const value: unknown = JSON.parse(raw ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).flatMap(([group, ids]) =>
        Array.isArray(ids)
          ? [
              [
                group,
                [
                  ...new Set(
                    ids.filter((id): id is string => typeof id === "string"),
                  ),
                ],
              ],
            ]
          : [],
      ),
    );
  } catch {
    return {};
  }
}

export function orderSidebarItems<T>(
  items: T[],
  ids: string[] = [],
  id: (item: T) => string,
): T[] {
  const remaining = new Map(items.map((item) => [id(item), item]));
  const ordered: T[] = [];
  for (const key of ids) {
    const item = remaining.get(key);
    if (item !== undefined) ordered.push(item);
    remaining.delete(key);
  }
  return [...ordered, ...remaining.values()];
}

export function moveSidebarItem(
  ids: string[],
  id: string,
  target: string,
  placement: Placement,
): string[] {
  if (id === target || !ids.includes(id) || !ids.includes(target)) return ids;
  const next = ids.filter((key) => key !== id);
  next.splice(next.indexOf(target) + (placement === "after" ? 1 : 0), 0, id);
  return next;
}

/** Pointer sorting works in the desktop webview without native HTML drag interception. */
export function useSidebarOrder(sessionIds?: ReadonlySet<string>) {
  const [orders, setOrders] = useState<Orders>(() => {
    try {
      return parseSidebarOrder(localStorage.getItem(SIDEBAR_ORDER_KEY));
    } catch {
      return {};
    }
  });
  useEffect(() => {
    if (!sessionIds) return;
    setOrders((current) => {
      let changed = false;
      const next = Object.fromEntries(
        Object.entries(current).map(([group, ids]) => {
          const valid =
            group === "pinned" || group.startsWith("chats:")
              ? ids.filter((id) => sessionIds.has(id))
              : ids;
          if (valid.length !== ids.length) changed = true;
          return [group, valid];
        }),
      );
      return changed ? next : current;
    });
  }, [sessionIds]);
  const [announcement, setAnnouncement] = useState("");
  const [dragging, setDragging] = useState<{
    group: string;
    id: string;
    to: number | null;
    order: string[];
  } | null>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_ORDER_KEY, JSON.stringify(orders));
    } catch {
      /* Keep reordering usable when storage is unavailable. */
    }
  }, [orders]);

  const move = (
    group: string,
    ids: string[],
    id: string,
    label: string,
    target: string,
    placement: Placement,
  ) => {
    const next = moveSidebarItem(ids, id, target, placement);
    if (next.every((key, index) => key === ids[index])) return;
    setOrders((current) => ({ ...current, [group]: next }));
    setAnnouncement(
      `${label} moved to position ${next.indexOf(id) + 1} of ${next.length}.`,
    );
  };
  const moveRef = useRef(move);
  moveRef.current = move;

  useEffect(() => {
    let frame = 0;
    let pointerX = 0;
    let pointerY = 0;
    let lastScrollTime = 0;
    const previewSlot = (current: Drag) => {
      const listRect = current.list.getBoundingClientRect();
      const position = pointerY - listRect.top + current.list.scrollTop;
      const inside =
        pointerX >= listRect.left &&
        pointerX <= listRect.right &&
        position >= current.groupStart &&
        position <= current.rowEnds.at(-1)!;
      const to = inside
        ? slotAtPosition(current.rowEnds, position + current.grabOffset)
        : null;
      current.to = to;
      setDragging((previous) =>
        previous?.group === current.group &&
        previous.id === current.id &&
        previous.to === to
          ? previous
          : {
              group: current.group,
              id: current.id,
              to,
              order:
                to === null
                  ? current.ids
                  : moveToSlot(current.ids, current.from, to),
            },
      );
    };
    const scroll = (time: number) => {
      const elapsed = Math.min(1000, Math.max(0, time - lastScrollTime));
      lastScrollTime = time;
      const current = drag.current;
      if (!current?.active) return;
      const { viewport } = current;
      if (viewport) {
        const rect = viewport.getBoundingClientRect();
        if (pointerX >= rect.left && pointerX <= rect.right) {
          const delta =
            pointerY < rect.top + 32 ? -8 : pointerY > rect.bottom - 32 ? 8 : 0;
          if (delta) {
            // Keep the same speed on high-refresh displays and throttled frames.
            viewport.scrollTop += Math.sign(delta) * elapsed * 0.48;
            previewSlot(current);
          }
        }
      }
      frame = requestAnimationFrame(scroll);
    };
    const finish = (cancelled: boolean) => {
      const current = drag.current;
      drag.current = null;
      cancelAnimationFrame(frame);
      setDragging(null);
      if (!current?.active) return;
      suppressClick.current = true;
      if (current.list.hasPointerCapture?.(current.pointerId))
        current.list.releasePointerCapture(current.pointerId);
      if (
        !cancelled &&
        current.list.isConnected &&
        current.to !== null &&
        current.to !== current.from
      )
        moveRef.current(
          current.group,
          current.ids,
          current.id,
          current.label,
          current.ids[current.to],
          current.to < current.from ? "before" : "after",
        );
    };
    const pointerMove = (event: PointerEvent) => {
      const current = drag.current;
      if (!current || event.pointerId !== current.pointerId) return;
      pointerX = event.clientX;
      pointerY = event.clientY;
      if (!current.active) {
        if (Math.hypot(pointerX - current.x, pointerY - current.y) < 6) return;
        current.active = true;
        // Capturing on the list keeps pointer ownership when a keyed row moves.
        current.list.setPointerCapture?.(current.pointerId);
        lastScrollTime = performance.now();
        frame = requestAnimationFrame(scroll);
      }
      event.preventDefault();
      previewSlot(current);
    };
    const pointerUp = (event: PointerEvent) => {
      if (event.pointerId === drag.current?.pointerId)
        finish(event.type === "pointercancel");
    };
    const lostCapture = (event: PointerEvent) => {
      const current = drag.current;
      if (
        current &&
        current.pointerId === event.pointerId &&
        current.list === event.target
      )
        finish(true);
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && drag.current) {
        event.preventDefault();
        finish(true);
      }
    };
    const blur = () => finish(true);
    const pointerDown = () => {
      suppressClick.current = false;
    };
    const click = (event: MouseEvent) => {
      if (!suppressClick.current || event.detail === 0) return;
      suppressClick.current = false;
      event.preventDefault();
      // Catch gap clicks before Fluid can delegate one to a nearby row.
      event.stopImmediatePropagation();
    };
    window.addEventListener("pointerdown", pointerDown, true);
    window.addEventListener("click", click, true);
    window.addEventListener("pointermove", pointerMove, { passive: false });
    window.addEventListener("pointerup", pointerUp);
    window.addEventListener("pointercancel", pointerUp);
    window.addEventListener("lostpointercapture", lostCapture);
    window.addEventListener("keydown", keyDown);
    window.addEventListener("blur", blur);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", pointerDown, true);
      window.removeEventListener("click", click, true);
      window.removeEventListener("pointermove", pointerMove);
      window.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", pointerUp);
      window.removeEventListener("lostpointercapture", lostCapture);
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("blur", blur);
      drag.current = null;
    };
  }, []);

  return {
    announcement,
    sort: <T>(group: string, items: T[], id: (item: T) => string) =>
      orderSidebarItems(
        items,
        dragging?.group === group ? dragging.order : orders[group],
        id,
      ),
    row: (group: string, id: string, label: string, ids: string[]) => {
      const index = ids.indexOf(id);
      const shift = (direction: -1 | 1) =>
        move(
          group,
          ids,
          id,
          label,
          ids[index + direction],
          direction < 0 ? "before" : "after",
        );
      const props: HTMLAttributes<HTMLElement> & Record<string, unknown> = {
        "data-reorder-id": id,
        "data-reorder-group": group,
        "data-reorder-dragging":
          dragging?.group === group && dragging.id === id ? "true" : undefined,
        "aria-describedby": ids.length > 1 ? "sidebar-reorder-help" : undefined,
        onPointerDown: (event) => {
          // Touch keeps native scrolling and long-press menus; those menus also offer move actions.
          if (
            event.button !== 0 ||
            event.pointerType === "touch" ||
            ids.length < 2 ||
            index < 0 ||
            drag.current
          )
            return;
          const button = event.currentTarget;
          const list = (button.closest("li") ?? button).parentElement;
          if (!list) return;
          const buttons = new Map(
            [...list.querySelectorAll<HTMLElement>("[data-reorder-id]")]
              .filter((row) => row.dataset.reorderGroup === group)
              .map((row) => [row.dataset.reorderId, row]),
          );
          if (!ids.every((key) => buttons.has(key))) return;
          const viewport = list.closest<HTMLElement>(
            '[data-slot="scroll-area-viewport"]',
          );
          // Use layout offsets so a workspace, including its chats, has a stable slot while it animates.
          const rows = ids.map((key) => {
            const row = buttons.get(key)!;
            return row.closest("li") ?? row;
          });
          const pointerInList =
            event.clientY - list.getBoundingClientRect().top + list.scrollTop;
          drag.current = {
            group,
            id,
            label,
            ids,
            pointerId: event.pointerId,
            list,
            viewport,
            from: index,
            to: null,
            groupStart: rows[0].offsetTop,
            rowEnds: rows.map((row) => row.offsetTop + row.offsetHeight),
            grabOffset:
              rows[index].offsetTop + button.offsetHeight / 2 - pointerInList,
            x: event.clientX,
            y: event.clientY,
            active: false,
          };
        },
        onDragStart: (event) => event.preventDefault(),
        onKeyDownCapture: (event) => {
          if (
            !event.altKey ||
            (event.key !== "ArrowUp" && event.key !== "ArrowDown")
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          const direction = event.key === "ArrowUp" ? -1 : 1;
          if (ids[index + direction]) shift(direction);
        },
      };
      return {
        props,
        position: index,
        actions: [
          ...(index > 0
            ? [{ label: "Move up", icon: ArrowUp, onSelect: () => shift(-1) }]
            : []),
          ...(index >= 0 && index < ids.length - 1
            ? [
                {
                  label: "Move down",
                  icon: ArrowDown,
                  onSelect: () => shift(1),
                },
              ]
            : []),
        ],
      };
    },
  };
}
