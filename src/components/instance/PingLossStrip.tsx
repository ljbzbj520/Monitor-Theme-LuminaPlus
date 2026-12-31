import { useEffect, useRef } from "react";
import { lossHeatColor } from "@/utils/metricTone";
import { resolveLossCellSpans } from "@/utils/pingMetrics";

/**
 * Ping 延迟图上方的丢包色带（每条可见线路一行，横轴与 uPlot 逐像素对齐）。
 * 色阶与首页卡片共用 lossHeatColor（0% 绿 → 黄橙 → 20%+ 红）；无采样时段露出底色轨道。
 */

const ROW_HEIGHT = 6;

export interface PingLossRow {
  id: number;
  label: string;
  /** 与 times 等长；null = 该时段没有采样。 */
  loss: Array<number | null>;
}

export function PingLossStrip({
  times,
  xRange,
  rows,
  chartWidth,
  gutter,
  rightPad,
  isDark,
  fillEnd,
  cursorLeft,
}: {
  times: number[];
  xRange: [number, number] | null;
  rows: PingLossRow[];
  chartWidth: number;
  gutter: number;
  rightPad: number;
  isDark: boolean;
  fillEnd: boolean;
  cursorLeft: number | null;
}) {
  const trackWidth = Math.max(0, chartWidth - gutter - rightPad);
  if (rows.length === 0 || times.length === 0 || trackWidth <= 0) return null;

  return (
    <div className="ping-loss-strip" style={{ width: chartWidth }}>
      {cursorLeft != null && cursorLeft <= trackWidth && (
        <div className="ping-loss-cursor" style={{ left: gutter + cursorLeft }} aria-hidden />
      )}
      {rows.map((row) => (
        <div className="ping-loss-row" key={row.id}>
          <span className="ping-loss-label" style={{ width: gutter }}>
            {row.label}
          </span>
          <LossRowCanvas
            times={times}
            loss={row.loss}
            xRange={xRange}
            width={trackWidth}
            isDark={isDark}
            fillEnd={fillEnd}
            label={row.label}
          />
        </div>
      ))}
    </div>
  );
}

function LossRowCanvas({
  times,
  loss,
  xRange,
  width,
  isDark,
  fillEnd,
  label,
}: {
  times: number[];
  loss: Array<number | null>;
  xRange: [number, number] | null;
  width: number;
  isDark: boolean;
  fillEnd: boolean;
  label: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.round(ROW_HEIGHT * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, ROW_HEIGHT);

    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(0, 0, width, ROW_HEIGHT, ROW_HEIGHT / 2);
    } else {
      ctx.rect(0, 0, width, ROW_HEIGHT);
    }
    ctx.clip();

    // 轨道底色：无采样时段露出轨道，区分「无数据」与「0% 丢包绿块」
    ctx.fillStyle = isDark ? "rgba(255, 255, 255, 0.07)" : "rgba(24, 24, 27, 0.07)";
    ctx.fillRect(0, 0, width, ROW_HEIGHT);

    const [t0, t1] = xRange ?? [times[0], times[times.length - 1]];
    const span = t1 - t0;
    if (!(span > 0)) {
      const only = loss.find((value) => value != null);
      if (only != null) {
        ctx.fillStyle = lossHeatColor(only);
        ctx.fillRect(0, 0, width, ROW_HEIGHT);
      }
      return;
    }
    const toX = (time: number) => ((time - t0) / span) * width;

    const spans = resolveLossCellSpans(times, loss, {
      start: t0,
      end: fillEnd ? t1 : undefined,
    });
    for (let index = 0; index < times.length; index += 1) {
      const value = loss[index];
      const cellSpan = spans[index];
      if (value == null || !cellSpan) continue;
      const left = Math.max(0, toX(cellSpan[0]));
      const right = Math.min(width, toX(cellSpan[1]));
      const barWidth = Math.max(1, right - left);
      if (right <= 0 || left >= width) continue;
      ctx.fillStyle = lossHeatColor(value);
      ctx.fillRect(left, 0, barWidth, ROW_HEIGHT);
    }
  }, [fillEnd, isDark, loss, times, width, xRange]);

  const measured = loss.filter((value): value is number => value != null);
  const average =
    measured.length > 0
      ? measured.reduce((sum, value) => sum + value, 0) / measured.length
      : null;

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={
        average == null
          ? `${label} 丢包色带：暂无数据`
          : `${label} 丢包色带：平均丢包 ${average.toFixed(1)}%`
      }
      style={{ width, height: ROW_HEIGHT }}
    />
  );
}
