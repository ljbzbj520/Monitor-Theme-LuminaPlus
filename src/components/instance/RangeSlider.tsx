import { useCallback, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { RotateCcw } from "lucide-react";

type DragMode = "left" | "right" | "window";

interface RangeSliderProps {
  label: string;
  min: number;
  max: number;
  valueStart: number;
  valueEnd: number;
  minSpan?: number;
  step?: number;
  formatValue: (value: number) => string;
  isModified: boolean;
  onChange: (nextStart: number, nextEnd: number) => void;
  onReset: () => void;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

function snap(v: number, step?: number) {
  if (!step || step <= 0) return v;
  return Math.round(v / step) * step;
}

export function RangeSlider({
  label,
  min,
  max,
  valueStart,
  valueEnd,
  minSpan = 1,
  step,
  formatValue,
  isModified,
  onChange,
  onReset,
}: RangeSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    mode: DragMode;
    startClientX: number;
    initStart: number;
    initEnd: number;
    trackWidth: number;
  } | null>(null);

  const totalSpan = Math.max(1e-6, max - min);
  const safeSpan = Math.min(totalSpan, Math.max(minSpan, totalSpan * 0.02));
  const clampedStart = clamp(valueStart, min, max - safeSpan);
  const clampedEnd = clamp(valueEnd, clampedStart + safeSpan, max);

  const leftPct = ((clampedStart - min) / totalSpan) * 100;
  const rightPct = ((clampedEnd - min) / totalSpan) * 100;
  const widthPct = Math.max(0.5, rightPct - leftPct);

  const beginDrag = useCallback(
    (mode: DragMode) => (e: ReactPointerEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const track = trackRef.current;
      if (!track) return;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;

      dragRef.current = {
        mode,
        startClientX: e.clientX,
        initStart: clampedStart,
        initEnd: clampedEnd,
        trackWidth: rect.width,
      };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    [clampedStart, clampedEnd],
  );

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const state = dragRef.current;
      if (!state) return;
      const deltaPx = e.clientX - state.startClientX;
      const deltaVal = (deltaPx / state.trackWidth) * totalSpan;

      if (state.mode === "left") {
        let nextStart = snap(state.initStart + deltaVal, step);
        nextStart = clamp(nextStart, min, state.initEnd - safeSpan);
        onChange(nextStart, state.initEnd);
      } else if (state.mode === "right") {
        let nextEnd = snap(state.initEnd + deltaVal, step);
        nextEnd = clamp(nextEnd, state.initStart + safeSpan, max);
        onChange(state.initStart, nextEnd);
      } else {
        const winLen = state.initEnd - state.initStart;
        let nextStart = snap(state.initStart + deltaVal, step);
        nextStart = clamp(nextStart, min, max - winLen);
        onChange(nextStart, nextStart + winLen);
      }
    },
    [max, min, onChange, safeSpan, step, totalSpan],
  );

  const endDrag = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if ((e.currentTarget as HTMLElement).hasPointerCapture?.(e.pointerId)) {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    }
  }, []);

  return (
    <div className="instance-axis-slider" onDoubleClick={onReset}>
      <span className="instance-axis-slider-label">{label}</span>
      <div
        ref={trackRef}
        className="instance-axis-slider-track"
        role="group"
        aria-label={`${label}范围调节`}
      >
        <span className="instance-axis-slider-edge is-left">
          {formatValue(clampedStart)}
        </span>
        <span className="instance-axis-slider-edge is-right">
          {formatValue(clampedEnd)}
        </span>

        <div
          className="instance-axis-slider-window"
          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
          onPointerDown={beginDrag("window")}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          title="拖动平移区间，双击恢复默认"
        />

        <button
          type="button"
          className="instance-axis-slider-handle is-left"
          style={{ left: `${leftPct}%` }}
          onPointerDown={beginDrag("left")}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          aria-label={`调节${label}起点`}
          title={`起点：${formatValue(clampedStart)}`}
        >
          <span className="instance-axis-slider-grip" aria-hidden />
        </button>

        <button
          type="button"
          className="instance-axis-slider-handle is-right"
          style={{ left: `${rightPct}%` }}
          onPointerDown={beginDrag("right")}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          aria-label={`调节${label}终点`}
          title={`终点：${formatValue(clampedEnd)}`}
        >
          <span className="instance-axis-slider-grip" aria-hidden />
        </button>
      </div>

      <button
        type="button"
        className="instance-axis-slider-reset"
        disabled={!isModified}
        onClick={onReset}
        title="恢复默认范围"
        aria-label={`恢复${label}默认范围`}
      >
        <RotateCcw size={12} aria-hidden />
      </button>
    </div>
  );
}
