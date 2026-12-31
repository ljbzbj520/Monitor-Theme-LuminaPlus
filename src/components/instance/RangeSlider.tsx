import { useCallback, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { RotateCcw } from "lucide-react";

type DragMode = "start" | "end" | "window";

interface RangeSliderProps {
  label: string;
  orientation?: "horizontal" | "vertical";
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
  orientation = "horizontal",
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
  const isVertical = orientation === "vertical";
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    mode: DragMode;
    startClientPos: number;
    initStart: number;
    initEnd: number;
    trackLength: number;
  } | null>(null);

  const totalSpan = Math.max(1e-6, max - min);
  const safeSpan = Math.min(totalSpan, Math.max(minSpan, totalSpan * 0.02));
  const clampedStart = clamp(valueStart, min, max - safeSpan);
  const clampedEnd = clamp(valueEnd, clampedStart + safeSpan, max);

  const startPct = ((clampedStart - min) / totalSpan) * 100;
  const endPct = ((clampedEnd - min) / totalSpan) * 100;
  const spanPct = Math.max(0.5, endPct - startPct);

  const beginDrag = useCallback(
    (mode: DragMode) => (e: ReactPointerEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const track = trackRef.current;
      if (!track) return;
      const rect = track.getBoundingClientRect();
      const length = isVertical ? rect.height : rect.width;
      if (length <= 0) return;

      dragRef.current = {
        mode,
        startClientPos: isVertical ? e.clientY : e.clientX,
        initStart: clampedStart,
        initEnd: clampedEnd,
        trackLength: length,
      };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    [clampedStart, clampedEnd, isVertical],
  );

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const state = dragRef.current;
      if (!state) return;
      const pos = isVertical ? e.clientY : e.clientX;
      // 竖直模式下，向上拖 (clientY 减小) 表示数值增大
      const deltaPx = isVertical ? state.startClientPos - pos : pos - state.startClientPos;
      const deltaVal = (deltaPx / state.trackLength) * totalSpan;

      if (state.mode === "start") {
        let nextStart = snap(state.initStart + deltaVal, step);
        nextStart = clamp(nextStart, min, state.initEnd - safeSpan);
        onChange(nextStart, state.initEnd);
      } else if (state.mode === "end") {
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
    [isVertical, max, min, onChange, safeSpan, step, totalSpan],
  );

  const endDrag = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if ((e.currentTarget as HTMLElement).hasPointerCapture?.(e.pointerId)) {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    }
  }, []);

  if (isVertical) {
    return (
      <div className="instance-axis-slider is-vertical" onDoubleClick={onReset}>
        <span className="instance-axis-slider-vval" title={`上限：${formatValue(clampedEnd)}`}>
          {formatValue(clampedEnd)}
        </span>
        <div
          ref={trackRef}
          className="instance-axis-slider-track is-vertical"
          role="group"
          aria-label={`${label}范围调节`}
        >
          <div
            className="instance-axis-slider-window is-vertical"
            style={{ bottom: `${startPct}%`, height: `${spanPct}%` }}
            onPointerDown={beginDrag("window")}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            title="上下拖动平移纵轴窗口，双击恢复自动"
          />

          <button
            type="button"
            className="instance-axis-slider-handle is-vertical is-top"
            style={{ bottom: `${endPct}%` }}
            onPointerDown={beginDrag("end")}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            aria-label={`调节${label}上限`}
            title={`上限：${formatValue(clampedEnd)}`}
          >
            <span className="instance-axis-slider-grip is-vertical" aria-hidden />
          </button>

          <button
            type="button"
            className="instance-axis-slider-handle is-vertical is-bottom"
            style={{ bottom: `${startPct}%` }}
            onPointerDown={beginDrag("start")}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            aria-label={`调节${label}下限`}
            title={`下限：${formatValue(clampedStart)}`}
          >
            <span className="instance-axis-slider-grip is-vertical" aria-hidden />
          </button>
        </div>
        <span className="instance-axis-slider-vval" title={`下限：${formatValue(clampedStart)}`}>
          {formatValue(clampedStart)}
        </span>
        <button
          type="button"
          className="instance-axis-slider-reset"
          disabled={!isModified}
          onClick={onReset}
          title="恢复自动纵轴量程"
          aria-label={`恢复${label}默认范围`}
        >
          <RotateCcw size={11} aria-hidden />
        </button>
      </div>
    );
  }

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
          style={{ left: `${startPct}%`, width: `${spanPct}%` }}
          onPointerDown={beginDrag("window")}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          title="拖动平移区间，双击恢复默认"
        />

        <button
          type="button"
          className="instance-axis-slider-handle is-left"
          style={{ left: `${startPct}%` }}
          onPointerDown={beginDrag("start")}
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
          style={{ left: `${endPct}%` }}
          onPointerDown={beginDrag("end")}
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
