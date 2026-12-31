import { useLayoutEffect, useRef, type CSSProperties } from "react";

const EDGE_GAP_PX = 4;
const ARROW_INSET_PX = 8;

function findClipRect(element: HTMLElement): { left: number; right: number } {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (getComputedStyle(node).overflowX !== "visible") {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    }
  }
  return { left: 0, right: document.documentElement.clientWidth };
}

export function HealthBucketTooltip({
  text,
  index,
  count,
  className = "node-health-hover-tooltip",
}: {
  text: string | null;
  index: number | null;
  count: number;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const visible = Boolean(text) && index != null && count > 0;
  const position = visible ? ((index! + 0.5) / count) * 100 : 50;

  useLayoutEffect(() => {
    const bubble = ref.current;
    const parent = bubble?.offsetParent;
    if (!bubble || !(parent instanceof HTMLElement) || !visible) return;
    const parentRect = parent.getBoundingClientRect();
    const clip = findClipRect(bubble);
    const width = bubble.offsetWidth;
    const half = width / 2;
    const center = (position / 100) * parentRect.width;
    const minCenter = clip.left - parentRect.left + EDGE_GAP_PX + half;
    const maxCenter = clip.right - parentRect.left - EDGE_GAP_PX - half;
    const left =
      minCenter <= maxCenter ? Math.min(Math.max(center, minCenter), maxCenter) : center;
    const arrow = Math.min(Math.max(center - left + half, ARROW_INSET_PX), width - ARROW_INSET_PX);
    bubble.style.left = `${left}px`;
    bubble.style.setProperty("--health-tooltip-arrow-x", `${arrow}px`);
  }, [position, text, visible]);

  if (!visible) return null;

  const style = { left: `${position}%` } as CSSProperties;
  return (
    <span ref={ref} className={className} style={style} role="status">
      {text}
    </span>
  );
}
