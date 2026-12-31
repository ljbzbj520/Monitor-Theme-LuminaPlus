import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { TOUCH_BUCKET_HOLD_MS } from "./touchBucketPick";

/** 同一时刻只开一个：点了另一项，前一个先收起。 */
let closeActiveTip: (() => void) | null = null;

/**
 * 小卡 / 迷你卡指标行的详情气泡。
 * 鼠标悬停即弹、移开即收；触屏点一下弹，再点或过 2.5 秒后自动收起。
 */
export function useMetricDetailTip() {
  const [open, setOpen] = useState(false);
  const pointerTypeRef = useRef("mouse");
  const timerRef = useRef<number | null>(null);

  const close = useCallback(() => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setOpen(false);
  }, []);

  const show = useCallback(
    (autoHide: boolean) => {
      if (closeActiveTip && closeActiveTip !== close) closeActiveTip();
      closeActiveTip = close;
      setOpen(true);
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
      timerRef.current = autoHide ? window.setTimeout(close, TOUCH_BUCKET_HOLD_MS) : null;
    },
    [close],
  );

  useEffect(
    () => () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
      if (closeActiveTip === close) closeActiveTip = null;
    },
    [close],
  );

  const handlers = {
    onPointerEnter: (event: ReactPointerEvent) => {
      if (event.pointerType === "mouse") show(false);
    },
    onPointerLeave: (event: ReactPointerEvent) => {
      if (event.pointerType === "mouse") close();
    },
    onPointerDown: (event: ReactPointerEvent) => {
      pointerTypeRef.current = event.pointerType;
    },
    onClick: () => {
      if (pointerTypeRef.current === "mouse") return;
      if (open) close();
      else show(true);
    },
  };

  return { open, handlers };
}

export function MetricDetailTip({ text }: { text: string }) {
  return (
    <span className="node-metric-tip" role="status">
      {text}
    </span>
  );
}
