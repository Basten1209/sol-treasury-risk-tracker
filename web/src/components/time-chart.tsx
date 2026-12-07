"use client";

import {
  ColorType,
  createChart,
  createSeriesMarkers,
  LineSeries,
  LineStyle,
  LineType,
  type IChartApi,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
} from "lightweight-charts";
import { useEffect, useRef } from "react";

export type ChartLine = {
  name: string;
  color: string; // a CSS variable name such as "--accent", or a color
  points: [string, number | null][];
  dashed?: boolean;
  step?: boolean;
  scale?: "left" | "right";
};

export type ChartMarker = {
  time: string;
  kind: "buy" | "sell";
  text?: string;
};

type Props = {
  lines: ChartLine[];
  markers?: ChartMarker[];
  baseline?: number;
  height?: number;
  format?: "usd" | "ratio" | "sol" | "count" | "plain";
  intraday?: boolean;
};

/** "YYYY-MM-DD" stays a business day; an ISO timestamp becomes UTC seconds. */
function toTime(t: string): Time {
  return (t.includes("T") ? Math.floor(Date.parse(t) / 1000) : t) as Time;
}

function cssColor(name: string): string {
  if (!name.startsWith("--")) return name;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
}

function formatter(format: Props["format"]) {
  return (p: number) => {
    const a = Math.abs(p);
    if (format === "usd")
      return a >= 1e9 ? `$${(p / 1e9).toFixed(1)}B` : a >= 1e6 ? `$${(p / 1e6).toFixed(1)}M` : a >= 100 ? `$${p.toFixed(0)}` : `$${p.toFixed(2)}`;
    if (format === "sol" || format === "count") return a >= 1e6 ? `${(p / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(p / 1e3).toFixed(0)}K` : p.toFixed(0);
    if (format === "ratio") return `${p.toFixed(2)}×`;
    return p.toFixed(2);
  };
}

export function TimeChart({ lines, markers = [], baseline, height = 260, format = "plain", intraday = false }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const text = cssColor("--muted");
    const grid = cssColor("--border");
    const chart: IChartApi = createChart(el, {
      height,
      width: el.clientWidth,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: text, fontSize: 11 },
      grid: { vertLines: { visible: false }, horzLines: { color: grid } },
      rightPriceScale: { borderVisible: false, visible: lines.some((l) => (l.scale ?? "right") === "right") },
      leftPriceScale: { borderVisible: false, visible: lines.some((l) => l.scale === "left") },
      timeScale: { borderVisible: false, timeVisible: intraday, secondsVisible: false },
      crosshair: { horzLine: { labelVisible: true }, vertLine: { labelVisible: true } },
      localization: { priceFormatter: formatter(format), locale: "en-US" },
      handleScroll: false,
      handleScale: false,
    });
    const series: ISeriesApi<"Line">[] = lines.map((line) => {
      const s = chart.addSeries(LineSeries, {
        color: cssColor(line.color),
        lineWidth: 2,
        lineStyle: line.dashed ? LineStyle.Dashed : LineStyle.Solid,
        lineType: line.step ? LineType.WithSteps : LineType.Simple,
        priceScaleId: line.scale ?? "right",
        priceLineVisible: false,
        lastValueVisible: true,
        title: "",
      });
      s.setData(
        line.points
          .filter((p): p is [string, number] => p[1] != null && Number.isFinite(p[1]))
          .map(([time, value]) => ({ time: toTime(time), value })),
      );
      return s;
    });
    if (baseline != null && series[0]) {
      series[0].createPriceLine({
        price: baseline,
        color: cssColor("--muted"),
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: "",
      });
    }
    if (markers.length && series[0]) {
      const ms: SeriesMarker<Time>[] = markers
        .slice()
        .sort((a, b) => a.time.localeCompare(b.time))
        .map((m) => ({
          time: toTime(m.time),
          position: m.kind === "buy" ? "belowBar" : "aboveBar",
          color: cssColor(m.kind === "buy" ? "--low" : "--high"),
          shape: m.kind === "buy" ? "arrowUp" : "arrowDown",
          text: m.text,
        }));
      createSeriesMarkers(series[0], ms);
    }
    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [lines, markers, baseline, height, format, intraday]);

  return (
    <div>
      <div ref={ref} style={{ height }} />
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {lines.filter((l) => l.name.trim()).map((l) => (
          <span key={l.name} className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-0.5 w-4"
              style={{ background: l.color.startsWith("--") ? `var(${l.color})` : l.color, opacity: l.dashed ? 0.6 : 1 }}
            />
            {l.name}
          </span>
        ))}
        {baseline != null && <span>dotted line = {baseline}</span>}
      </div>
    </div>
  );
}
