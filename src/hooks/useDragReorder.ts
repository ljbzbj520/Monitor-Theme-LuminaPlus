import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

const MOUSE_DRAG_THRESHOLD_PX = 5;
const TOUCH_LONG_PRESS_MS = 320;
const TOUCH_MOVE_TOLERANCE_PX = 8;
const REORDER_ANIMATION_MS = 160;
const SWAP_HYSTERESIS_PX = 6;
const CLICK_SUPPRESS_MS = 400;
const EDGE_SCROLL_ZONE_PX = 28;
const EDGE_SCROLL_STEP_PX = 10;

interface PendingPress {
  code: string;
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  grabX: number;
  grabY: number;
  timer: number | null;
}

interface ActiveDrag {
  code: string;
  pointerId: number;
  grabX: number;
  grabY: number;
  x: number;
  y: number;
}

type Point = { left: number; top: number };

function moveItem(list: readonly string[], from: number, to: number): string[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((code, index) => code === right[index]);
}

function reconcileOrder(order: readonly string[], codes: readonly string[]): string[] {
  const available = new Set(codes);
  const kept = order.filter((code) => available.has(code));
  const keptSet = new Set(kept);
  return [...kept, ...codes.filter((code) => !keptSet.has(code))];
}

/**
 * 首页标签栏直接拖动排序（地区栏、分组栏共用）：鼠标按住拖，触屏长按 320ms 再拖。
 */
export function useDragReorder({
  codes,
  onReorder,
  axis = "both",
}: {
  codes: readonly string[];
  onReorder?: (codes: string[]) => void;
  axis?: "x" | "both";
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<string, HTMLElement>());
  const [previewOrder, setPreviewOrder] = useState<string[] | null>(null);
  const [draggingCode, setDraggingCode] = useState<string | null>(null);
  const suppressClickUntilRef = useRef(0);
  const flipFromRef = useRef<Map<string, Point> | null>(null);

  const order = useMemo(
    () => (previewOrder ? reconcileOrder(previewOrder, codes) : [...codes]),
    [previewOrder, codes],
  );

  const latestRef = useRef({ order, codes, onReorder, axis });
  useLayoutEffect(() => {
    latestRef.current = { order, codes, onReorder, axis };
  });

  const controller = useMemo(() => {
    let pending: PendingPress | null = null;
    let drag: ActiveDrag | null = null;

    const visualPositions = () => {
      const positions = new Map<string, Point>();
      for (const [code, el] of itemRefs.current) {
        const rect = el.getBoundingClientRect();
        positions.set(code, { left: rect.left, top: rect.top });
      }
      return positions;
    };

    const contentOrigin = (container: HTMLElement) => {
      const box = container.getBoundingClientRect();
      return {
        x: box.left + container.clientLeft - container.scrollLeft,
        y: box.top + container.clientTop - container.scrollTop,
      };
    };

    const positionDragged = () => {
      const container = containerRef.current;
      const el = drag ? itemRefs.current.get(drag.code) : undefined;
      if (!drag || !container || !el) return;
      const origin = contentOrigin(container);
      let left = drag.x - drag.grabX;
      if (latestRef.current.axis === "x") {
        const box = container.getBoundingClientRect();
        const firstItemLeft = Math.min(
          ...Array.from(itemRefs.current.values(), (item) => origin.x + item.offsetLeft),
        );
        const minLeft = Math.max(box.left + container.clientLeft, firstItemLeft);
        const maxLeft = box.left + container.clientLeft + container.clientWidth - el.offsetWidth;
        left = Math.min(Math.max(left, minLeft), Math.max(minLeft, maxLeft));
      }
      const dx = left - (origin.x + el.offsetLeft);
      const dy =
        latestRef.current.axis === "x" ? 0 : drag.y - drag.grabY - (origin.y + el.offsetTop);
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    };

    const scrollNearEdge = () => {
      const container = containerRef.current;
      if (!drag || !container || container.scrollWidth <= container.clientWidth) return;
      const box = container.getBoundingClientRect();
      if (drag.x < box.left + EDGE_SCROLL_ZONE_PX) container.scrollLeft -= EDGE_SCROLL_STEP_PX;
      else if (drag.x > box.right - EDGE_SCROLL_ZONE_PX) container.scrollLeft += EDGE_SCROLL_STEP_PX;
    };

    const updateTarget = () => {
      const container = containerRef.current;
      const el = drag ? itemRefs.current.get(drag.code) : undefined;
      if (!drag || !container || !el) return;
      const current = latestRef.current.order;
      const from = current.indexOf(drag.code);
      if (from === -1) return;

      const origin = contentOrigin(container);
      const shown = el.getBoundingClientRect();
      const centerX =
        latestRef.current.axis === "x"
          ? shown.left + shown.width / 2
          : drag.x - drag.grabX + el.offsetWidth / 2;
      const centerY =
        latestRef.current.axis === "x"
          ? origin.y + el.offsetTop + el.offsetHeight / 2
          : drag.y - drag.grabY + el.offsetHeight / 2;
      const distanceTo = (item: HTMLElement) =>
        Math.hypot(
          centerX - (origin.x + item.offsetLeft + item.offsetWidth / 2),
          centerY - (origin.y + item.offsetTop + item.offsetHeight / 2),
        );

      const ownDistance = distanceTo(el);
      let target = from;
      let best = ownDistance;
      current.forEach((code, index) => {
        if (index === from) return;
        const item = itemRefs.current.get(code);
        if (!item) return;
        const distance = distanceTo(item);
        if (distance + SWAP_HYSTERESIS_PX < ownDistance && distance < best) {
          target = index;
          best = distance;
        }
      });
      if (target === from) return;
      flipFromRef.current = visualPositions();
      setPreviewOrder(moveItem(current, from, target));
    };

    const beginDrag = (press: PendingPress, x: number, y: number) => {
      if (press.timer != null) window.clearTimeout(press.timer);
      pending = null;
      drag = {
        code: press.code,
        pointerId: press.pointerId,
        grabX: press.grabX,
        grabY: press.grabY,
        x,
        y,
      };
      const el = itemRefs.current.get(press.code);
      if (el) el.style.transition = "none";
      window.getSelection()?.removeAllRanges();
      setDraggingCode(press.code);
      setPreviewOrder([...latestRef.current.order]);
      positionDragged();
    };

    const detach = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
      window.removeEventListener("keydown", handleKeyDown);
    };

    const finishDrag = (commit: boolean) => {
      const active = drag;
      drag = null;
      detach();
      if (!active) return;

      const el = itemRefs.current.get(active.code);
      if (el) {
        el.style.transition = `transform ${REORDER_ANIMATION_MS}ms ease`;
        el.style.transform = "";
        window.setTimeout(() => {
          if (drag?.code !== active.code) el.style.transition = "";
        }, REORDER_ANIMATION_MS);
      }
      suppressClickUntilRef.current = performance.now() + CLICK_SUPPRESS_MS;
      setDraggingCode(null);

      const { order: finalOrder, codes: savedOrder, onReorder: save } = latestRef.current;
      if (commit && !sameOrder(finalOrder, savedOrder)) {
        save?.(finalOrder);
      } else if (!sameOrder(finalOrder, savedOrder)) {
        flipFromRef.current = visualPositions();
      }
      setPreviewOrder(null);
    };

    const cancelPending = () => {
      if (pending?.timer != null) window.clearTimeout(pending.timer);
      pending = null;
    };

    function handleMove(event: PointerEvent) {
      if (drag) {
        if (event.pointerId !== drag.pointerId) return;
        drag.x = event.clientX;
        drag.y = event.clientY;
        scrollNearEdge();
        positionDragged();
        updateTarget();
        return;
      }
      if (!pending || event.pointerId !== pending.pointerId) return;
      const moved = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY);
      if (pending.pointerType === "mouse") {
        if (moved > MOUSE_DRAG_THRESHOLD_PX) beginDrag(pending, event.clientX, event.clientY);
      } else if (moved > TOUCH_MOVE_TOLERANCE_PX) {
        cancelPending();
        detach();
      }
    }

    function handleUp(event: PointerEvent) {
      if (drag) {
        if (event.pointerId === drag.pointerId) finishDrag(true);
        return;
      }
      if (pending && event.pointerId === pending.pointerId) {
        cancelPending();
        detach();
      }
    }

    function handleCancel(event: PointerEvent) {
      if (drag) {
        if (event.pointerId === drag.pointerId) finishDrag(false);
        return;
      }
      if (pending && event.pointerId === pending.pointerId) {
        cancelPending();
        detach();
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && drag) finishDrag(false);
    }

    return {
      isDragging: () => drag != null,
      isPressing: () => drag != null || pending != null,
      pointerDown(event: ReactPointerEvent<HTMLElement>, code: string) {
        if (!latestRef.current.onReorder || latestRef.current.codes.length < 2) return;
        if (drag) return;
        if (event.pointerType === "mouse" && event.button !== 0) return;
        cancelPending();
        detach();
        const rect = event.currentTarget.getBoundingClientRect();
        const press: PendingPress = {
          code,
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          startX: event.clientX,
          startY: event.clientY,
          grabX: event.clientX - rect.left,
          grabY: event.clientY - rect.top,
          timer: null,
        };
        if (event.pointerType !== "mouse") {
          press.timer = window.setTimeout(
            () => beginDrag(press, press.startX, press.startY),
            TOUCH_LONG_PRESS_MS,
          );
        }
        pending = press;
        window.addEventListener("pointermove", handleMove);
        window.addEventListener("pointerup", handleUp);
        window.addEventListener("pointercancel", handleCancel);
        window.addEventListener("keydown", handleKeyDown);
      },
      positionDragged,
      dispose() {
        cancelPending();
        drag = null;
        detach();
      },
    };
  }, []);

  useEffect(() => () => controller.dispose(), [controller]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const blockScroll = (event: TouchEvent) => {
      if (controller.isDragging()) event.preventDefault();
    };
    container.addEventListener("touchmove", blockScroll, { passive: false });
    return () => container.removeEventListener("touchmove", blockScroll);
  }, [controller]);

  useLayoutEffect(() => {
    const from = flipFromRef.current;
    flipFromRef.current = null;
    if (from) {
      for (const [code, el] of itemRefs.current) {
        if (code === draggingCode) continue;
        const before = from.get(code);
        if (!before) continue;
        el.style.transition = "none";
        el.style.transform = "";
        const after = el.getBoundingClientRect();
        const dx = before.left - after.left;
        const dy = before.top - after.top;
        if (dx === 0 && dy === 0) {
          el.style.transition = "";
          continue;
        }
        el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
        void el.offsetWidth;
        el.style.transition = `transform ${REORDER_ANIMATION_MS}ms ease`;
        el.style.transform = "";
        window.setTimeout(() => {
          if (el.style.transform === "") el.style.transition = "";
        }, REORDER_ANIMATION_MS);
      }
    }
    controller.positionDragged();
  }, [order, draggingCode, controller]);

  const itemRef = useCallback(
    (code: string) => (el: HTMLElement | null) => {
      if (el) itemRefs.current.set(code, el);
      else itemRefs.current.delete(code);
    },
    [],
  );

  const itemHandlers = useCallback(
    (code: string) => ({
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => controller.pointerDown(event, code),
      onDragStart: (event: { preventDefault: () => void }) => event.preventDefault(),
      onContextMenu: (event: { preventDefault: () => void }) => {
        if (controller.isPressing()) event.preventDefault();
      },
    }),
    [controller],
  );

  const shouldIgnoreClick = useCallback(
    () => performance.now() < suppressClickUntilRef.current,
    [],
  );

  return { containerRef, order, draggingCode, itemRef, itemHandlers, shouldIgnoreClick };
}
