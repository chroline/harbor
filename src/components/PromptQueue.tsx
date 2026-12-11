import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  AnimatePresence,
  motion,
  useIsPresent,
  useReducedMotion,
} from "framer-motion";
import { GripVertical, ListEnd } from "lucide-react";
import {
  ArrowDown,
  ArrowUp,
  CornerDownRight,
  Ellipsis,
  Paperclip,
  Pencil,
  Trash2,
} from "../lib/icons";
import type { QueuedPrompt } from "../lib/bindings/QueuedPrompt";
import type { QueueSnapshot } from "../lib/bindings/QueueSnapshot";
import { spring } from "../lib/springs";
import { moveToSlot, slotAtPosition } from "../lib/reorder-slots";
import { Button } from "./ui/button";
import { DropdownContent, DropdownMenu, DropdownTrigger } from "./ui/dropdown";
import { MenuItem } from "./ui/menu-item";
import "./prompt-queue.css";

interface QueueActions {
  onRemove: (id: string) => void;
  onEdit?: (id: string) => void;
  onSteer?: (id: string) => void;
  editing?: boolean;
}

interface QueueDrag {
  list: HTMLOListElement;
  pointerId: number;
  signature: string;
  ids: string[];
  rowEnds: number[];
  from: number;
  to: number;
  grabOffset: number;
  startY: number;
  pointerY: number;
  frame: number | null;
  lastFrame: number;
}

function PromptQueuePanel({
  children,
  reduceMotion,
}: {
  children: ReactNode;
  reduceMotion: boolean | null;
}) {
  const isPresent = useIsPresent();
  const [height, setHeight] = useState(0);
  // Measure the contents independently of the height animated around them.
  const measure = useCallback((panel: HTMLElement | null) => {
    if (!panel) return;
    const update = () => setHeight(panel.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);
  const collapsed = { height: 0, opacity: 0 };

  return (
    <motion.div
      className="prompt-queue-region"
      inert={!isPresent}
      initial={collapsed}
      animate={{ height, opacity: 1 }}
      exit={collapsed}
      transition={reduceMotion ? { duration: 0 } : spring.moderate}
    >
      <section
        ref={measure}
        className="prompt-queue"
        aria-label="Message queue"
      >
        {children}
      </section>
    </motion.div>
  );
}

function PromptQueueRow({
  ref,
  item,
  onRemove,
  onEdit,
  onSteer,
  editing,
  showMove,
  canMove,
  isDragged,
  moveUp,
  moveDown,
  onGrab,
  reduceMotion,
}: QueueActions & {
  ref?: Ref<HTMLLIElement>;
  item: QueuedPrompt;
  showMove: boolean;
  canMove: boolean;
  isDragged: boolean;
  moveUp?: () => void;
  moveDown?: () => void;
  onGrab?: (event: ReactPointerEvent<HTMLSpanElement>) => void;
  reduceMotion: boolean | null;
}) {
  const isPresent = useIsPresent();
  const label = item.text
    ? item.text.trim().split(/\r?\n/, 1)[0]
    : "Attached files";
  const edit = item.senderTitle ? undefined : onEdit;
  const attachments = item.attachments.join(", ");

  return (
    <motion.li
      ref={ref}
      className="prompt-queue-row"
      data-dragged={isDragged || undefined}
      layout="position"
      inert={!isPresent}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={
        reduceMotion
          ? { duration: 0 }
          : { ...spring.moderate, opacity: { duration: 0.12 } }
      }
    >
      <span
        className="prompt-queue-grip"
        data-draggable={canMove || undefined}
        aria-hidden="true"
        onPointerDown={onGrab}
      >
        {showMove ? <GripVertical size={14} /> : <ListEnd size={14} />}
      </span>
      <div className="prompt-queue-copy">
        {item.senderTitle && (
          <span className="prompt-queue-meta" title={item.senderTitle}>
            {item.senderTitle}
          </span>
        )}
        <span className="prompt-queue-text" title={item.text || label}>
          {label}
        </span>
        {attachments && (
          <span className="prompt-queue-attachments prompt-queue-meta">
            <Paperclip size={12} aria-hidden="true" />
            <span title={attachments}>{attachments}</span>
          </span>
        )}
      </div>
      {item.editing ? (
        <span className="prompt-queue-editing">
          <Pencil size={12} aria-hidden="true" /> Editing
        </span>
      ) : (
        <div className="prompt-queue-actions">
          {onSteer && (
            <Button
              variant="ghost"
              size="compact"
              leadingIcon={CornerDownRight}
              disabled={editing}
              aria-label={`Steer with queued message: ${label}`}
              onClick={() => onSteer(item.id)}
            >
              Steer
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-compact"
            className="prompt-queue-remove"
            title="Remove queued message"
            aria-label={`Remove queued message: ${label}`}
            onClick={() => onRemove(item.id)}
          >
            <Trash2 size={14} aria-hidden="true" />
          </Button>
          {(edit || showMove) && (
            <DropdownMenu size="compact">
              <DropdownTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-compact"
                    aria-label={`More actions for queued message: ${label}`}
                  >
                    <Ellipsis size={16} aria-hidden="true" />
                  </Button>
                }
              />
              <DropdownContent align="end" side="top" className="w-36">
                {edit && (
                  <MenuItem
                    index={0}
                    icon={Pencil}
                    label="Edit"
                    disabled={editing}
                    onSelect={() => edit(item.id)}
                  />
                )}
                {showMove && (
                  <>
                    <MenuItem
                      index={1}
                      icon={ArrowUp}
                      label="Move up"
                      disabled={!moveUp}
                      onSelect={moveUp}
                    />
                    <MenuItem
                      index={2}
                      icon={ArrowDown}
                      label="Move down"
                      disabled={!moveDown}
                      onSelect={moveDown}
                    />
                  </>
                )}
              </DropdownContent>
            </DropdownMenu>
          )}
        </div>
      )}
    </motion.li>
  );
}

export function PromptQueue({
  queue,
  onMove,
  ...actions
}: QueueActions & {
  queue: QueueSnapshot;
  onMove: (id: string, anchorId: string, after: boolean) => Promise<void>;
}) {
  const reduceMotion = useReducedMotion();
  const items = new Map(queue.items.map((item) => [item.id, item]));
  const ids = [...items.keys()];
  const signature = JSON.stringify(ids);
  const listRef = useRef<HTMLOListElement>(null);
  const drag = useRef<QueueDrag | null>(null);
  const [preview, setPreview] = useState<{
    signature: string;
    order: string[];
    draggedId: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const showMove = ids.length > 1;
  const canMove =
    showMove &&
    !saving &&
    !actions.editing &&
    !queue.items.some((item) => item.editing || item.intent === "steer");
  const activePreview = preview?.signature === signature ? preview : null;
  const order = activePreview?.order ?? ids;
  const draggedId = canMove ? activePreview?.draggedId : undefined;
  const dragging = draggedId !== undefined;

  const stopDrag = useCallback(() => {
    const current = drag.current;
    if (!current) return null;
    drag.current = null;
    if (current.frame !== null) cancelAnimationFrame(current.frame);
    if (current.list.hasPointerCapture(current.pointerId)) {
      current.list.releasePointerCapture(current.pointerId);
    }
    return current;
  }, []);

  useEffect(
    () => () => {
      stopDrag();
    },
    [stopDrag],
  );
  useEffect(() => {
    if (drag.current && (!canMove || drag.current.signature !== signature)) {
      stopDrag();
      setPreview(null);
    }
  }, [canMove, signature, stopDrag]);

  const move = async (id: string, anchorId: string, after: boolean) => {
    setSaving(true);
    try {
      await onMove(id, anchorId, after);
    } finally {
      setSaving(false);
      setPreview(null);
    }
  };

  const startDrag = (id: string, event: ReactPointerEvent<HTMLSpanElement>) => {
    const list = listRef.current;
    if (!list || drag.current || event.button !== 0 || !event.isPrimary) return;
    const rows = [
      ...list.querySelectorAll<HTMLLIElement>(".prompt-queue-row:not([inert])"),
    ];
    const from = ids.indexOf(id);
    const row = rows[from];
    if (!row || rows.length !== ids.length) return;

    event.preventDefault();
    list.setPointerCapture(event.pointerId);
    const pointerInList =
      event.clientY - list.getBoundingClientRect().top + list.scrollTop;
    // Keep the original slot edges fixed so moving a taller row can't shift the drag thresholds.
    drag.current = {
      list,
      pointerId: event.pointerId,
      signature,
      ids,
      rowEnds: rows.map((row) => row.offsetTop + row.offsetHeight),
      from,
      to: from,
      grabOffset: row.offsetTop + row.offsetHeight / 2 - pointerInList,
      startY: event.clientY,
      pointerY: event.clientY,
      frame: null,
      lastFrame: 0,
    };
    setPreview({ signature, order: ids, draggedId: id });
  };

  const snapToSlot = (current: QueueDrag, listTop: number) => {
    const position =
      current.pointerY - listTop + current.list.scrollTop + current.grabOffset;
    const to = slotAtPosition(current.rowEnds, position);
    if (to !== current.to) {
      current.to = to;
      setPreview({
        signature: current.signature,
        order: moveToSlot(current.ids, current.from, to),
        draggedId: current.ids[current.from],
      });
    }
  };

  const updateDrag = (time: number) => {
    const current = drag.current;
    if (!current) return;
    const { list, pointerY } = current;
    const bounds = list.getBoundingClientRect();
    const edge = Math.min(24, bounds.height / 4);
    const overflow =
      Math.min(0, pointerY - bounds.top - edge) +
      Math.max(0, pointerY - bounds.bottom + edge);
    const speed = edge ? Math.max(-1, Math.min(1, overflow / edge)) : 0;
    if (speed) list.scrollTop += speed * Math.min(time - current.lastFrame, 32);
    current.lastFrame = time;
    snapToSlot(current, bounds.top);
    current.frame = requestAnimationFrame(updateDrag);
  };

  const movePointer = (event: ReactPointerEvent<HTMLOListElement>) => {
    const current = drag.current;
    if (current?.pointerId !== event.pointerId) return;
    current.pointerY = event.clientY;
    if (
      current.frame === null &&
      Math.abs(current.pointerY - current.startY) >= 4
    ) {
      current.lastFrame = performance.now();
      current.frame = requestAnimationFrame(updateDrag);
    }
  };

  const finishDrag = (event: ReactPointerEvent<HTMLOListElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    const current = stopDrag();
    if (
      event.type === "pointerup" &&
      current?.signature === signature &&
      canMove
    ) {
      current.pointerY = event.clientY;
      if (
        current.frame !== null ||
        Math.abs(current.pointerY - current.startY) >= 4
      ) {
        snapToSlot(current, current.list.getBoundingClientRect().top);
      }
      if (current.from !== current.to) {
        void move(
          ids[current.from],
          ids[current.to],
          current.to > current.from,
        );
        return;
      }
    }
    setPreview(null);
  };

  return (
    <AnimatePresence initial={false}>
      {items.size > 0 && (
        <PromptQueuePanel reduceMotion={reduceMotion}>
          <motion.ol
            ref={listRef}
            role="list"
            className="prompt-queue-list"
            layoutScroll
            data-dragging={dragging || undefined}
            onPointerMove={movePointer}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            onLostPointerCapture={finishDrag}
          >
            <AnimatePresence initial={false} mode="popLayout">
              {order.map((id, index) => (
                <PromptQueueRow
                  key={id}
                  item={items.get(id)!}
                  {...actions}
                  showMove={showMove}
                  canMove={canMove}
                  isDragged={id === draggedId}
                  reduceMotion={reduceMotion}
                  moveUp={
                    canMove && !dragging && index > 0
                      ? () => void move(id, order[index - 1], false)
                      : undefined
                  }
                  moveDown={
                    canMove && !dragging && index + 1 < order.length
                      ? () => void move(id, order[index + 1], true)
                      : undefined
                  }
                  onGrab={canMove ? (event) => startDrag(id, event) : undefined}
                />
              ))}
            </AnimatePresence>
          </motion.ol>
        </PromptQueuePanel>
      )}
    </AnimatePresence>
  );
}
