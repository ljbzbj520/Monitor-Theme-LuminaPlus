import { useEffect, useMemo, useRef, useState } from "react";
import UplotReact from "uplot-react";
import type uPlot from "uplot";
import { Eye, EyeOff, RefreshCw, SlidersHorizontal } from "lucide-react";
import { usePingRecords } from "@/hooks/useRecords";
import { InstancePanel, InstanceChartLoading } from "./InstancePanel";
import {
  buildChartTooltipHooks,
  colorForSeries,
  createTimeAxisFormatter,
  getAxisColors,
  toChartSeconds,
  useResponsiveChartSize,
  type ChartTooltipState,
} from "./chartShared";
import { ChartTooltip, SwitchToggle } from "./ChartParts";
import { RangeSlider } from "./RangeSlider";
import { alignPingChartRecords } from "./pingChartData";
import {
  cutPeakValues,
  detectTypicalIntervalSeconds,
  downsampleAligned,
  downsampleWeightedAligned,
  insertMetricGapSentinels,
  smoothByCount,
} from "./chartData";
import { latencyHeatColor, lossHeatColor } from "@/utils/metricTone";
import { historyChartRangeSeconds, historyCoverageLabel } from "@/utils/historyRange";
import {
  resolvePingChartInterval,
  resolvePingSampleCounts,
} from "@/utils/pingMetrics";
import { usePreferences } from "@/hooks/usePreferences";
import type { PingRecord, PingTaskStats } from "@/types/models";

interface WeightedLatency {
  value: number;
  weight: number;
}

function valueAtWeightedIndex(sorted: WeightedLatency[], index: number) {
  let offset = 0;
  for (const sample of sorted) {
    offset += sample.weight;
    if (index < offset) return sample.value;
  }
  return sorted[sorted.length - 1]?.value ?? null;
}

function percentileFromWeighted(sorted: WeightedLatency[], ratio: number) {
  const total = sorted.reduce((sum, sample) => sum + sample.weight, 0);
  if (total <= 0) return null;
  const index = (total - 1) * ratio;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const lowerValue = valueAtWeightedIndex(sorted, lower);
  const upperValue = valueAtWeightedIndex(sorted, upper);
  if (lowerValue == null || upperValue == null) return null;
  if (lower === upper) return lowerValue;
  const weight = index - lower;
  return lowerValue + (upperValue - lowerValue) * weight;
}

export function summarizePingRecords(records: PingRecord[]) {
  const samples = records.map((record) => ({
    record,
    ...resolvePingSampleCounts(record),
  }));
  const valid = samples
    .filter(({ record, valid: count }) => record.value >= 0 && count > 0)
    .map(({ record, valid: count }) => ({ value: record.value, weight: count }))
    .sort((a, b) => a.value - b.value);
  const total = samples.reduce((sum, sample) => sum + sample.total, 0);
  const lost = samples.reduce((sum, sample) => sum + sample.lost, 0);
  const validCount = valid.reduce((sum, sample) => sum + sample.weight, 0);

  let latest: number | null = null;
  for (let index = samples.length - 1; index >= 0; index -= 1) {
    const { record, valid: count } = samples[index];
    if (record.value >= 0 && count > 0) {
      latest = record.value;
      break;
    }
  }

  return {
    latest,
    avg:
      validCount > 0
        ? valid.reduce((sum, sample) => sum + sample.value * sample.weight, 0) / validCount
        : null,
    min: valid[0]?.value ?? null,
    max: valid[valid.length - 1]?.value ?? null,
    p50: percentileFromWeighted(valid, 0.5),
    p95: percentileFromWeighted(valid, 0.95),
    p99: percentileFromWeighted(valid, 0.99),
    total,
    lost,
    loss: total > 0 ? (lost / total) * 100 : 0,
  };
}

const EMPTY_PING_STATS: PingTaskStats[] = [];
const MAX_RENDER_POINTS = 160;
// 1 即关闭平滑(smoothByCount 对 <=1 原样返回);保留常量便于调参,非削峰模式当前不平滑。
const SMOOTH_WINDOW_POINTS = 1;
const SMOOTH_WINDOW_POINTS_PEAK = 13;

const PING_YRANGE_STORAGE_KEY = "monitor-luminaplus:ping-yrange";

interface StoredYRange {
  min: number | null;
  max: number | null;
}

function readStoredYRange(): StoredYRange {
  try {
    const raw = window.localStorage.getItem(PING_YRANGE_STORAGE_KEY);
    if (!raw) return { min: null, max: null };
    const parsed = JSON.parse(raw);
    return {
      min:
        typeof parsed.min === "number" && Number.isFinite(parsed.min) && parsed.min >= 0
          ? parsed.min
          : null,
      max:
        typeof parsed.max === "number" && Number.isFinite(parsed.max) && parsed.max > 0
          ? parsed.max
          : null,
    };
  } catch {
    return { min: null, max: null };
  }
}

function writeStoredYRange(range: StoredYRange): void {
  try {
    if (range.min == null && range.max == null) {
      window.localStorage.removeItem(PING_YRANGE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PING_YRANGE_STORAGE_KEY, JSON.stringify(range));
    }
  } catch {
    // 忽略 localStorage 不可用异常
  }
}

export function resolvePingYRange({
  autoMin,
  autoMax,
  customMin,
  customMax,
}: {
  autoMin: number;
  autoMax: number;
  customMin?: number | null;
  customMax?: number | null;
}): [number, number] {
  let min = autoMin;
  let max = autoMax;
  if (max === Number.NEGATIVE_INFINITY || max <= 0) max = 100;
  if (min === Number.POSITIVE_INFINITY) min = 0;

  const delta = max - min;
  const span = Math.max(15, delta);
  const padding = Math.max(3, span * 0.15);

  let yMin = min - padding;
  if (min <= 25 || yMin <= 0) {
    yMin = 0;
  } else {
    yMin = Math.max(0, Math.floor(yMin / 5) * 5);
  }

  let yMax = max + Math.max(5, padding);
  yMax = Math.ceil(yMax / 5) * 5;
  if (yMax <= yMin) yMax = yMin + 20;

  const finalMin = customMin != null ? Math.max(0, customMin) : yMin;
  let finalMax = customMax != null ? Math.max(finalMin + 5, customMax) : yMax;
  if (finalMax <= finalMin) finalMax = finalMin + 20;

  return [finalMin, finalMax];
}

export function PingChart({
  uuid,
  hours,
  active = true,
}: {
  uuid: string;
  hours: number;
  active?: boolean;
}) {
  const {
    data,
    isError,
    isFetching,
    isLoading,
    refetch: refetchRecords,
  } = usePingRecords(uuid, hours, active);
  // stats 随 records 同一次请求返回(getPingRecords includeStats),不再单独发起查询。
  const pingStats = data?.stats ?? EMPTY_PING_STATS;
  // monitor 的窗口丢包率(任务 id → 百分比):逐桶 loss 不能平均,窗口值只能用它。
  const windowLossByTask = useMemo(
    () =>
      new Map(
        Object.entries(data?.windowLoss ?? {}).map(
          ([taskId, loss]) => [Number(taskId), loss] as const,
        ),
      ),
    [data?.windowLoss],
  );
  const { resolvedAppearance } = usePreferences();
  const { w, h, ref: chartSizeRef } = useResponsiveChartSize("wide");
  const [hiddenTasks, setHiddenTasks] = useState<Set<number>>(new Set());
  const [chartMetric, setChartMetric] = useState<"latency" | "loss">("latency");
  const [connectNulls, setConnectNulls] = useState(false);
  const [cutPeak, setCutPeak] = useState(false);
  const [customYRange, setCustomYRange] = useState<StoredYRange>(() => readStoredYRange());
  const [xZoom, setXZoom] = useState<[number, number] | null>(null);
  const [isYRangeOpen, setIsYRangeOpen] = useState(false);

  useEffect(() => {
    setXZoom(null);
  }, [uuid, hours]);
  const [minInput, setMinInput] = useState<string>(() =>
    customYRange.min != null ? String(customYRange.min) : "",
  );
  const [maxInput, setMaxInput] = useState<string>(() =>
    customYRange.max != null ? String(customYRange.max) : "",
  );

  const hasCustomYRange = customYRange.min != null || customYRange.max != null;

  const applyRange = (min: number | null, max: number | null) => {
    const next = { min, max };
    setCustomYRange(next);
    writeStoredYRange(next);
    setMinInput(min != null ? String(min) : "");
    setMaxInput(max != null ? String(max) : "");
  };

  const handleApplyCustom = () => {
    const parsedMin = minInput.trim() !== "" ? Number(minInput.trim()) : null;
    const parsedMax = maxInput.trim() !== "" ? Number(maxInput.trim()) : null;

    const validMin =
      parsedMin != null && Number.isFinite(parsedMin) && parsedMin >= 0 ? parsedMin : null;
    let validMax =
      parsedMax != null && Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : null;

    if (validMin != null && validMax != null && validMax <= validMin) {
      validMax = validMin + 20;
      setMaxInput(String(validMax));
    }

    applyRange(validMin, validMax);
  };
  const chartRef = useRef<uPlot.AlignedData>([[]]);
  const latencyLossRef = useRef<Array<Array<number | null | undefined>>>([]);
  const [tooltip, setTooltip] = useState<ChartTooltipState>({
    show: false,
    left: 0,
    top: 0,
    rows: [],
    time: "",
  });
  const isDark = resolvedAppearance === "dark";
  // API 顺序与后台任务权重一致，响应本身不一定包含可重排的权重。
  const tasks = useMemo(() => [...(data?.tasks ?? [])], [data]);
  const taskLabels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      const label = task.name || `任务 #${task.id}`;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return new Map(
      tasks.map((task) => {
        const baseLabel = task.name || `任务 #${task.id}`;
        const label = (counts.get(baseLabel) ?? 0) > 1 ? `${baseLabel} #${task.id}` : baseLabel;
        return [task.id, label] as const;
      }),
    );
  }, [tasks]);
  const taskColors = useMemo(
    () => new Map(tasks.map((task, index) => [task.id, colorForSeries(index, tasks.length)] as const)),
    [tasks],
  );
  const taskKeySet = useMemo(() => new Set(tasks.map((task) => String(task.id))), [tasks]);
  const taskKeys = useMemo(() => tasks.map((task) => String(task.id)), [tasks]);
  const taskIndexById = useMemo(
    () => new Map(tasks.map((task, index) => [task.id, index] as const)),
    [tasks],
  );
  const visibleTasks = useMemo(
    () => tasks.filter((task) => !hiddenTasks.has(task.id)),
    [hiddenTasks, tasks],
  );
  const visibleTaskIds = useMemo(
    () => new Set(visibleTasks.map((task) => task.id)),
    [visibleTasks],
  );

  useEffect(() => {
    setHiddenTasks(new Set());
  }, [uuid]);

  useEffect(() => {
    setHiddenTasks((prev) => {
      const validTaskIds = new Set(tasks.map((task) => task.id));
      const next = new Set([...prev].filter((taskId) => validTaskIds.has(taskId)));
      return next.size === prev.size ? prev : next;
    });
  }, [tasks]);

  // 只依赖 data:切换削峰等开关时不重跑解析/排序。
  const sortedRecords = useMemo(
    () =>
      (data?.records ?? [])
        .map((record) => ({
          record,
          time: toChartSeconds(record.time),
        }))
        .filter(({ time }) => time > 0)
        .sort((left, right) => left.time - right.time),
    [data],
  );

  const chartPoints = useMemo(() => {
    if (!data?.records.length || !tasks.length) return null;
    const taskIntervals = tasks
      .map((task) => task.interval)
      .filter((value): value is number => typeof value === "number" && value > 0);
    const detectedInterval = detectTypicalIntervalSeconds(
      sortedRecords.map(({ time }) => time),
      60,
    );
    const fallbackInterval = resolvePingChartInterval(
      data.intervalSeconds,
      taskIntervals.length > 0 ? Math.min(...taskIntervals) : null,
      detectedInterval,
    );
    const tolerance = Math.min(6, Math.max(0.8, fallbackInterval * 0.25));

    const gapOptions = {
      intervals: new Map(
        tasks.map((task) => [
          String(task.id),
          resolvePingChartInterval(data.intervalSeconds, task.interval, fallbackInterval),
        ] as const),
      ),
      defaultInterval: fallbackInterval,
      matchToleranceRatio: 0.25,
    };

    return {
      ...alignPingChartRecords(sortedRecords, taskKeySet, tolerance),
      gapOptions,
    };
  }, [data, sortedRecords, taskKeySet, tasks]);

  // 对齐结果独立缓存；仅对当前指标执行断点处理和降采样，削峰不影响丢包率。
  const latencyResult = useMemo(() => {
    if (!chartPoints || chartMetric !== "latency") return null;
    let points = chartPoints.latencyPoints;
    if (cutPeak && taskKeys.length > 0) {
      points = cutPeakValues(points, taskKeys);
    }
    points = insertMetricGapSentinels(points, chartPoints.gapOptions);
    const times = points.map((point) => point.time);
    // undefined 表示错相采样，null 表示真实断点。
    const perTask = taskKeys.map((taskKey) =>
      points.map((point) => point[taskKey]),
    );
    const lossByTime = new Map(
      chartPoints.lossPoints.map((point) => [point.time, point] as const),
    );
    const lossPerTask = taskKeys.map((taskKey) =>
      points.map((point) => {
        const value = lossByTime.get(point.time)?.[taskKey];
        return typeof value === "number" && Number.isFinite(value) ? value : undefined;
      }),
    );
    const lossWeights = taskKeys.map((taskKey) =>
      points.map((point) => chartPoints.lossWeightMap.get(point.time)?.[taskKey] ?? 1),
    );

    const reduced = downsampleAligned(times, perTask, MAX_RENDER_POINTS, !cutPeak);
    const reducedLoss = downsampleWeightedAligned(
      times,
      lossPerTask,
      lossWeights,
      MAX_RENDER_POINTS,
    );
    const smoothed = smoothByCount(
      reduced.perTask,
      cutPeak ? SMOOTH_WINDOW_POINTS_PEAK : SMOOTH_WINDOW_POINTS,
    );

    return {
      data: [reduced.times, ...smoothed] as uPlot.AlignedData,
      loss: reducedLoss.perTask,
    };
  }, [chartMetric, chartPoints, cutPeak, taskKeys]);
  const latencyChart = latencyResult?.data ?? null;

  const lossChart = useMemo(() => {
    if (!chartPoints || chartMetric !== "loss") return null;
    const lossPoints = insertMetricGapSentinels(
      chartPoints.lossPoints,
      chartPoints.gapOptions,
    );
    const lossTimes = lossPoints.map((point) => point.time);
    const lossPerTask = taskKeys.map((taskKey) =>
      lossPoints.map((point) => point[taskKey]),
    );
    const lossWeights = taskKeys.map((taskKey) =>
      lossPoints.map((point) => chartPoints.lossWeightMap.get(point.time)?.[taskKey]),
    );
    const reducedLoss = downsampleWeightedAligned(
      lossTimes,
      lossPerTask,
      lossWeights,
      MAX_RENDER_POINTS,
    );
    return [reducedLoss.times, ...reducedLoss.perTask] as uPlot.AlignedData;
  }, [chartMetric, chartPoints, taskKeys]);

  const chart = chartMetric === "loss" ? lossChart : latencyChart;

  useEffect(() => {
    if (chart) chartRef.current = chart;
    latencyLossRef.current = latencyResult?.loss ?? [];
  }, [chart, latencyResult]);

  const requestedXRange = useMemo(() => historyChartRangeSeconds(data), [data]);
  const coverageMeta = useMemo(() => {
    if (!data) return null;
    const taskIntervals = tasks
      .map((task) => task.interval)
      .filter((value) => Number.isFinite(value) && value > 0);
    return {
      rangeStartMs: data.rangeStartMs,
      rangeEndMs: data.rangeEndMs,
      intervalSeconds:
        data.intervalSeconds ??
        (taskIntervals.length > 0 ? Math.min(...taskIntervals) : undefined),
    };
  }, [data, tasks]);
  const coverageLabel = useMemo(() => {
    const times = chart?.[0];
    if (!times?.length) return null;
    return historyCoverageLabel(coverageMeta, times[0], times[times.length - 1]);
  }, [chart, coverageMeta]);

  const fullXRange = useMemo<[number, number] | null>(() => {
    if (requestedXRange) return requestedXRange;
    const times = chart?.[0];
    if (!times || times.length < 2) return null;
    const first = times[0];
    const last = times[times.length - 1];
    if (!Number.isFinite(first) || !Number.isFinite(last) || last <= first) return null;
    return [first, last];
  }, [chart, requestedXRange]);

  const effectiveXRange = useMemo<[number, number] | null>(() => {
    if (xZoom && fullXRange) {
      const s = Math.max(fullXRange[0], Math.min(xZoom[0], fullXRange[1]));
      const e = Math.max(s + 1, Math.min(xZoom[1], fullXRange[1]));
      return [s, e];
    }
    return requestedXRange;
  }, [fullXRange, requestedXRange, xZoom]);

  const dataLatencyBounds = useMemo(() => {
    if (!chart) return { min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY, allMax: 100 };
    const times = chart[0];
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let allMax = 0;
    for (let index = 0; index < tasks.length; index += 1) {
      if (!visibleTaskIds.has(tasks[index].id)) continue;
      const series = chart[index + 1] as Array<number | null | undefined> | undefined;
      if (!series) continue;
      for (let i = 0; i < series.length; i += 1) {
        const value = series[i];
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
        if (value > allMax) allMax = value;
        if (xZoom && times) {
          const ts = times[i];
          if (ts < xZoom[0] || ts > xZoom[1]) continue;
        }
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }
    return { min, max, allMax: allMax > 0 ? allMax : 100 };
  }, [chart, tasks, visibleTaskIds, xZoom]);

  const yRange = useMemo<[number | null, number | null]>(() => {
    if (!chart) return [null, null];
    const { min, max } = dataLatencyBounds;
    if (chartMetric === "loss") {
      if (max === Number.NEGATIVE_INFINITY || max <= 5) return [0, 5];
      if (max <= 10) return [0, 10];
      if (max <= 25) return [0, 25];
      if (max <= 50) return [0, 50];
      return [0, 100];
    }
    return resolvePingYRange({
      autoMin: min,
      autoMax: max,
      customMin: customYRange.min,
      customMax: customYRange.max,
    });
  }, [chart, chartMetric, customYRange.max, customYRange.min, dataLatencyBounds]);

  const ySliderMax = useMemo(() => {
    const base = Math.max(dataLatencyBounds.allMax * 1.15, customYRange.max ?? 0, 60);
    return Math.max(100, Math.ceil(base / 50) * 50);
  }, [customYRange.max, dataLatencyBounds.allMax]);

  const formatSliderTime = useMemo(() => {
    const showDate = hours > 24;
    return (sec: number) => {
      const d = new Date(sec * 1000);
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      if (!showDate) return `${hh}:${mm}`;
      const mo = String(d.getMonth() + 1).padStart(2, "0");
      const da = String(d.getDate()).padStart(2, "0");
      return `${mo}-${da} ${hh}:${mm}`;
    };
  }, [hours]);

  const p95ByTask = useMemo(() => {
    const map = new Map<number, number | null>();
    if (!chart) return map;
    const times = chart[0];
    for (let index = 0; index < tasks.length; index += 1) {
      const series = chart[index + 1] as Array<number | null | undefined> | undefined;
      if (!series) {
        map.set(tasks[index].id, null);
        continue;
      }
      const vals: number[] = [];
      for (let i = 0; i < series.length; i += 1) {
        const value = series[i];
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
        if (xZoom && times) {
          const ts = times[i];
          if (ts < xZoom[0] || ts > xZoom[1]) continue;
        }
        vals.push(value);
      }
      if (vals.length === 0) {
        map.set(tasks[index].id, null);
      } else {
        vals.sort((a, b) => a - b);
        const pos = (vals.length - 1) * 0.95;
        const lo = Math.floor(pos);
        const hi = Math.ceil(pos);
        map.set(tasks[index].id, lo === hi ? vals[lo] : vals[lo] + (vals[hi] - vals[lo]) * (pos - lo));
      }
    }
    return map;
  }, [chart, tasks, xZoom]);

  const baseOptions = useMemo<Omit<uPlot.Options, "width" | "height"> | null>(() => {
    if (!chart) return null;
    const { grid, text } = getAxisColors(isDark);
    const tooltipHooks = buildChartTooltipHooks({
      dataRef: chartRef,
      rangeHours: hours,
      estimatedWidth: chartMetric === "latency" ? 276 : 196,
      setTooltip,
      buildRows: (idx) =>
        visibleTasks
          .map((task) => {
            const taskIndex = taskIndexById.get(task.id) ?? 0;
            const raw = chartRef.current[taskIndex + 1]?.[idx] as number | null | undefined;
            const lossAtPoint =
              chartMetric === "latency"
                ? latencyLossRef.current[taskIndex]?.[idx]
                : null;
            return {
              taskId: task.id,
              label: taskLabels.get(task.id) ?? `任务 #${task.id}`,
              raw: typeof raw === "number" && Number.isFinite(raw) ? raw : null,
              lossAtPoint:
                typeof lossAtPoint === "number" && Number.isFinite(lossAtPoint) && lossAtPoint > 0
                  ? lossAtPoint
                  : null,
              color: taskColors.get(task.id) ?? colorForSeries(taskIndex, tasks.length),
            };
          })
          .sort((a, b) => {
            if (a.raw == null) return b.raw == null ? 0 : 1;
            if (b.raw == null) return -1;
            return b.raw - a.raw;
          })
          .map(({ taskId, label, raw, lossAtPoint, color }) => {
            const p95 = p95ByTask.get(taskId);
            const lossSuffix = lossAtPoint != null ? ` · 丢${Math.round(lossAtPoint)}%` : "";
            return {
              label,
              value:
                raw == null
                  ? lossAtPoint != null
                    ? `丢包 ${Math.round(lossAtPoint)}%`
                    : "—"
                  : chartMetric === "loss"
                    ? `${raw.toFixed(1)}%`
                    : p95 != null
                      ? `${raw.toFixed(1)} ms${lossSuffix} · P95 ${Math.round(p95)}`
                      : `${raw.toFixed(1)} ms${lossSuffix}`,
              color,
            };
          }),
    });
    return {
      padding: [10, 14, 12, 2],
      cursor: { drag: { x: true, y: false } },
      legend: { show: false },
      scales: {
        x: effectiveXRange
          ? { time: true, auto: false, range: () => effectiveXRange }
          : { time: true },
        y: { auto: false, range: yRange },
      },
      axes: [
        {
          stroke: text,
          grid: { stroke: grid, width: 1 },
          ticks: { stroke: grid },
          size: 36,
          values: createTimeAxisFormatter(hours),
        },
        {
          stroke: text,
          grid: { stroke: grid, width: 1 },
          ticks: { stroke: grid },
          size: 54,
          values: (_self, splits) =>
            splits.map((value) =>
              chartMetric === "loss"
                ? `${Number(value.toFixed(1))}%`
                : value === 0
                  ? ""
                  : `${Math.round(value)} ms`,
            ),
        },
      ],
      series: [
        { label: "time" },
        ...tasks.map((task, index) => ({
          label: taskLabels.get(task.id) ?? `任务 #${task.id}`,
          stroke: taskColors.get(task.id) ?? colorForSeries(index, tasks.length),
          width: 1.7,
          spanGaps: connectNulls,
          show: !hiddenTasks.has(task.id),
          points: { show: false },
        })),
      ],
      hooks: {
        init: [
          (u) => {
            u.root.setAttribute("role", "img");
            u.root.setAttribute(
              "aria-label",
              `Ping ${chartMetric === "loss" ? "丢包率" : "延迟"}历史图表，共 ${tasks.length} 条线路`,
            );
          },
          tooltipHooks.onInit,
        ],
        destroy: [tooltipHooks.onDestroy],
        setCursor: [tooltipHooks.onSetCursor],
        draw:
          chartMetric === "latency"
            ? [
                (u) => {
                  const lossSeries = latencyResult?.loss ?? [];
                  const times = u.data[0];
                  if (!times || times.length === 0 || lossSeries.length === 0) return;
                  const { left, top, width, height } = u.bbox;
                  if (width <= 0 || height <= 0) return;
                  const xMin = u.scales.x.min;
                  const xMax = u.scales.x.max;
                  if (xMin == null || xMax == null) return;

                  const dpr = window.devicePixelRatio || 1;
                  const ctx = u.ctx;
                  const barW = Math.max(2 * dpr, Math.min(3.5 * dpr, (width / Math.max(60, times.length)) * 0.55));
                  const bottomY = top + height;

                  ctx.save();
                  ctx.beginPath();
                  ctx.rect(left, top, width, height);
                  ctx.clip();

                  for (let taskIndex = 0; taskIndex < tasks.length; taskIndex += 1) {
                    const task = tasks[taskIndex];
                    if (hiddenTasks.has(task.id)) continue;
                    const taskLoss = lossSeries[taskIndex];
                    const taskLatency = u.data[taskIndex + 1];
                    if (!taskLoss) continue;
                    const strokeColor =
                      taskColors.get(task.id) ?? colorForSeries(taskIndex, tasks.length);

                    for (let i = 0; i < times.length; i += 1) {
                      const ts = times[i];
                      if (ts < xMin || ts > xMax) continue;
                      const lossPct = taskLoss[i];
                      if (typeof lossPct !== "number" || !Number.isFinite(lossPct) || lossPct <= 0) {
                        continue;
                      }
                      const cx = u.valToPos(ts, "x", true);
                      if (!Number.isFinite(cx)) continue;

                      // 底部红色半透明丢包竖条，一眼区分丢包时段与严重程度
                      const barH = Math.max(
                        4 * dpr,
                        Math.min(1, lossPct / 100) * height * 0.22,
                      );
                      ctx.fillStyle = "rgba(239, 68, 68, 0.36)";
                      ctx.fillRect(cx - barW / 2, bottomY - barH, barW, barH);

                      // 在对应折线点位叠一个小型红点，标明是哪条线路发生了丢包
                      const lat = taskLatency?.[i];
                      if (typeof lat === "number" && Number.isFinite(lat)) {
                        const cy = u.valToPos(lat, "y", true);
                        if (Number.isFinite(cy)) {
                          const radius = (lossPct >= 50 ? 3.1 : 2.3) * dpr;
                          ctx.beginPath();
                          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
                          ctx.fillStyle = "#ef4444";
                          ctx.fill();
                          ctx.lineWidth = 1.1 * dpr;
                          ctx.strokeStyle = strokeColor;
                          ctx.stroke();
                        }
                      }
                    }
                  }

                  ctx.restore();
                },
              ]
            : undefined,
      },
    };
  }, [chart, chartMetric, connectNulls, effectiveXRange, hiddenTasks, hours, isDark, latencyResult, p95ByTask, taskColors, taskIndexById, taskLabels, tasks, visibleTasks, yRange]);

  const options = useMemo<uPlot.Options | null>(
    () => (baseOptions ? { ...baseOptions, width: w, height: h } : null),
    [baseOptions, w, h],
  );

  const taskStats = useMemo(() => {
    const grouped = new Map<number, PingRecord[]>();
    // 复用已按时间升序的 sortedRecords,分组后桶内天然有序,免去逐桶重排序和重复 Date.parse。
    for (const { record } of sortedRecords) {
      const bucket = grouped.get(record.task_id);
      if (bucket) bucket.push(record);
      else grouped.set(record.task_id, [record]);
    }

    const serverStats = new Map(
      pingStats
        .filter((stat) => !stat.client || stat.client === uuid)
        .map((stat) => [stat.taskId, stat] as const),
    );

    return tasks.map((task, index) => {
      const records = grouped.get(task.id) ?? [];
      const server = serverStats.get(task.id);
      // server stats 命中时跳过本地全量统计(排序/分位数不便宜)。
      const fallback = server ? null : summarizePingRecords(records);
      const latest = server ? server.latest : fallback?.latest ?? null;
      const avg = server ? server.avg : fallback?.avg ?? null;
      const min = server ? server.min : fallback?.min ?? null;
      const max = server ? server.max : fallback?.max ?? null;
      const p50 = server ? server.p50 : fallback?.p50 ?? null;
      const p99 = server ? server.p99 : fallback?.p99 ?? null;
      const fallbackVolatility =
        p50 != null && p99 != null
          ? Math.max(0, p99 - p50) / Math.min(50, Math.max(10, p50))
          : null;
      const volatility =
        server && Number.isFinite(server.p99P50Ratio)
          ? server.p99P50Ratio
          : fallbackVolatility;
      const total = server?.total ?? fallback?.total ?? 0;
      const lost = server
        ? Math.max(0, server.total - server.valid)
        : fallback?.lost ?? 0;
      // monitor 只给窗口丢包率(逐桶 loss 的分母已经丢了,平均它们会低估丢包),所以它在
      // 本地统计之前。
      const windowLoss = windowLossByTask.get(task.id);
      const loss =
        server?.loss ?? windowLoss ?? (total > 0 ? fallback?.loss ?? 0 : task.loss);
      return {
        ...task,
        latest,
        avg,
        min,
        max,
        p50,
        p99,
        volatility,
        total,
        lost,
        loss,
        color: taskColors.get(task.id) ?? colorForSeries(index, tasks.length),
      };
    });
  }, [pingStats, sortedRecords, taskColors, tasks, uuid, windowLossByTask]);

  const refetchAll = () => {
    void refetchRecords();
  };

  const toggleTask = (taskId: number) => {
    setHiddenTasks((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  };

  const toggleAll = () => {
    setHiddenTasks((prev) => (prev.size === 0 ? new Set(tasks.map((task) => task.id)) : new Set()));
  };

  if (isLoading) {
    return <InstanceChartLoading title="Ping 图表" />;
  }

  if (isError && !data?.records.length) {
    return (
      <InstancePanel title="Ping 图表">
        <div className="instance-empty">
          <span>延迟历史加载失败</span>
          <button
            type="button"
            className="instance-toggle-button"
            onClick={refetchAll}
            disabled={isFetching}
            aria-busy={isFetching}
          >
            {isFetching ? "重试中" : "重试"}
          </button>
        </div>
      </InstancePanel>
    );
  }

  if (!data?.records.length) {
    return (
      <InstancePanel title="Ping 图表">
        <div className="instance-empty">暂无延迟记录</div>
      </InstancePanel>
    );
  }

  return (
    <InstancePanel title="Ping 图表" description={coverageLabel ?? undefined}>
      <div className="instance-ping-toolbar">
        <div className="instance-segmented instance-ping-metric-switch" aria-label="Ping 图表指标">
          <button
            type="button"
            data-active={chartMetric === "latency" ? "true" : "false"}
            aria-pressed={chartMetric === "latency"}
            onClick={() => setChartMetric("latency")}
          >
            延迟
          </button>
          <button
            type="button"
            data-active={chartMetric === "loss" ? "true" : "false"}
            aria-pressed={chartMetric === "loss"}
            onClick={() => setChartMetric("loss")}
          >
            丢包率
          </button>
        </div>
        {chartMetric === "latency" && (
          <SwitchToggle
            label="削峰平滑"
            active={cutPeak}
            onToggle={() => setCutPeak((value) => !value)}
            title="对尖峰值做轻度平滑，仅影响图线显示"
          />
        )}
        <SwitchToggle
          label="断点连线"
          active={connectNulls}
          onToggle={() => setConnectNulls((value) => !value)}
          title="关闭：如实显示中断/丢包断点；开启：跨过所有空缺连成完整曲线（更好看，但看不出掉线）。注：偶尔漏一两次采样的小空缺始终自动桥接，不受此开关影响。"
        />
        {chartMetric === "latency" && (
          <button
            type="button"
            className="instance-toggle-button"
            data-active={hasCustomYRange ? "true" : isYRangeOpen ? "true" : "false"}
            onClick={() => setIsYRangeOpen((prev) => !prev)}
            title="手动设置纵坐标最高值和最低值，防止突发尖峰压扁曲线"
          >
            <SlidersHorizontal size={14} aria-hidden />
            {hasCustomYRange
              ? `量程: ${customYRange.min ?? 0}~${customYRange.max ?? "自动"}ms`
              : "纵轴量程"}
          </button>
        )}
        <button type="button" className="instance-toggle-button" onClick={toggleAll}>
          {hiddenTasks.size === 0 ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
          {hiddenTasks.size === 0 ? "隐藏全部" : "显示全部"}
        </button>
        <button
          type="button"
          className="instance-toggle-button"
          onClick={refetchAll}
          disabled={isFetching}
          aria-busy={isFetching}
        >
          <RefreshCw size={14} aria-hidden />
          {isFetching ? "刷新中" : isError ? "刷新失败，重试" : "刷新"}
        </button>
      </div>

      {chartMetric === "latency" && isYRangeOpen && (
        <div className="instance-yrange-panel">
          <div className="instance-yrange-row">
            <span className="instance-yrange-title">快速上限：</span>
            <div className="instance-yrange-presets">
              <button
                type="button"
                className={`instance-yrange-chip ${!hasCustomYRange ? "is-active" : ""}`}
                onClick={() => applyRange(null, null)}
              >
                自动
              </button>
              {[30, 50, 100, 150, 200, 300, 500].map((presetMax) => {
                const active = customYRange.min === 0 && customYRange.max === presetMax;
                return (
                  <button
                    key={presetMax}
                    type="button"
                    className={`instance-yrange-chip ${active ? "is-active" : ""}`}
                    onClick={() => applyRange(0, presetMax)}
                  >
                    {presetMax} ms
                  </button>
                );
              })}
            </div>
          </div>

          <div className="instance-yrange-row instance-yrange-custom-row">
            <span className="instance-yrange-title">精确范围：</span>
            <div className="instance-yrange-inputs">
              <label className="instance-yrange-field">
                <span className="instance-yrange-field-desc">最低</span>
                <input
                  type="number"
                  min={0}
                  placeholder="0 (自动)"
                  value={minInput}
                  onChange={(e) => setMinInput(e.target.value)}
                  className="instance-yrange-input"
                />
                <span className="instance-yrange-unit">ms</span>
              </label>
              <span className="instance-yrange-sep">至</span>
              <label className="instance-yrange-field">
                <span className="instance-yrange-field-desc">最高</span>
                <input
                  type="number"
                  min={1}
                  placeholder="自动"
                  value={maxInput}
                  onChange={(e) => setMaxInput(e.target.value)}
                  className="instance-yrange-input"
                />
                <span className="instance-yrange-unit">ms</span>
              </label>
              <button
                type="button"
                className="instance-yrange-btn is-primary"
                onClick={handleApplyCustom}
              >
                确定
              </button>
              {hasCustomYRange && (
                <button
                  type="button"
                  className="instance-yrange-btn is-reset"
                  onClick={() => applyRange(null, null)}
                >
                  恢复自动
                </button>
              )}
            </div>
          </div>
          <p className="instance-yrange-tip">
            手动限制最高值（如 100 ms）后，超出上限的高毛刺将被顶部截断，日常 30~50 ms 的轻微波动将被放大展示。
          </p>
        </div>
      )}

      <div className="instance-ping-tasks">
        {taskStats.map((task) => {
          const visible = !hiddenTasks.has(task.id);
          return (
            <button
              key={task.id}
              type="button"
              className="instance-ping-task"
              data-visible={visible ? "true" : "false"}
              aria-pressed={visible}
              onClick={() => toggleTask(task.id)}
              style={{ borderColor: visible ? task.color : "var(--border-subtle)" }}
              title={[
                taskLabels.get(task.id) ?? `任务 #${task.id}`,
                `当前 ${task.latest != null ? `${task.latest.toFixed(1)} ms` : "—"} | 均值 ${task.avg != null ? `${task.avg.toFixed(1)} ms` : "—"} | 丢包 ${task.loss.toFixed(1)}%`,
                `p99 ${task.p99 != null ? `${task.p99.toFixed(0)} ms` : "—"} | 抖动 ${task.volatility != null ? task.volatility.toFixed(2) : "—"}`,
                `min ${task.min != null ? `${task.min.toFixed(0)} ms` : "—"} | max ${task.max != null ? `${task.max.toFixed(0)} ms` : "—"} | 样本 ${task.total ?? 0} | 间隔 ${task.interval}s`,
              ].join("\n")}
            >
              <span className="instance-ping-task-dot" style={{ background: task.color }} aria-hidden />
              <span className="instance-ping-task-name">{taskLabels.get(task.id) ?? `任务 #${task.id}`}</span>
              <span
                className="instance-ping-task-primary"
                style={{
                  color:
                    task.latest != null
                      ? latencyHeatColor(task.latest)
                      : "var(--text-tertiary)",
                }}
              >
                {task.latest != null ? `${task.latest.toFixed(1)} ms` : "—"}
              </span>
              <span
                className="instance-ping-task-loss"
                style={{ color: lossHeatColor(task.loss) }}
              >
                {task.loss.toFixed(1)}%
              </span>
            </button>
          );
        })}
      </div>

      <div className="instance-ping-chart-row">
        {chart && visibleTasks.length > 0 && chartMetric === "latency" && (
          <RangeSlider
            label="纵轴"
            orientation="vertical"
            min={0}
            max={ySliderMax}
            valueStart={customYRange.min ?? (yRange[0] ?? 0)}
            valueEnd={customYRange.max ?? (yRange[1] ?? ySliderMax)}
            minSpan={5}
            step={1}
            formatValue={(v) => `${Math.round(v)}`}
            isModified={hasCustomYRange}
            onChange={(s, e) => applyRange(Math.round(s), Math.round(e))}
            onReset={() => applyRange(null, null)}
          />
        )}
        <div ref={chartSizeRef} className="instance-uplot-wrap is-large">
          {chart && options && visibleTasks.length > 0 ? (
            <>
              <UplotReact
                key={`${uuid}-${hours}-${chartMetric}-${cutPeak ? "smooth" : "raw"}-${connectNulls ? "span" : "gap"}`}
                options={options}
                data={chart}
              />
              <ChartTooltip tooltip={tooltip} />
            </>
          ) : (
            <div className="instance-empty">当前已隐藏全部线路，点击上方按钮可恢复显示</div>
          )}
        </div>
      </div>

      {chart && visibleTasks.length > 0 && fullXRange && (
        <div className={`instance-axis-sliders ${chartMetric === "latency" ? "has-vslider" : ""}`}>
          <RangeSlider
            label="时间"
            min={fullXRange[0]}
            max={fullXRange[1]}
            valueStart={effectiveXRange ? effectiveXRange[0] : fullXRange[0]}
            valueEnd={effectiveXRange ? effectiveXRange[1] : fullXRange[1]}
            minSpan={Math.max(60, Math.round((fullXRange[1] - fullXRange[0]) * 0.03))}
            formatValue={formatSliderTime}
            isModified={xZoom != null}
            onChange={(s, e) => {
              const span = fullXRange[1] - fullXRange[0];
              if (s <= fullXRange[0] + span * 0.005 && e >= fullXRange[1] - span * 0.005) {
                setXZoom(null);
              } else {
                setXZoom([s, e]);
              }
            }}
            onReset={() => setXZoom(null)}
          />
        </div>
      )}
    </InstancePanel>
  );
}
