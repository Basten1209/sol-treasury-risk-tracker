"use client";

import Checkmark from "@carbon/icons-react/es/Checkmark";
import { scaleLinear, scaleUtc } from "d3-scale";
import { area, line } from "d3-shape";
import { useEffect, useRef, useState } from "react";
import { dateText, pct, usd } from "@/lib/format";

export type CoverLine = { ticker: string; price: number; color: string };
export type PricePoint = [date: string, price: number];

const WINDOW = { "1M": 21, "3M": 63, "6M": 126, "1Y": 252 };
type Period = keyof typeof WINDOW;

/** Compare historical US closes with today's fixed debt thresholds. Only the two closest
 * thresholds start enabled so a distant cover price doesn't flatten the price series. */
export function SolCoverage({ history, covers, large = false }: { history: PricePoint[]; covers: CoverLine[]; large?: boolean }) {
  const [period, setPeriod] = useState<Period>("3M");
  const [visible, setVisible] = useState(() => covers.slice(0, 2).map((c) => c.ticker));
  const points = history.slice(-WINDOW[period] - 1);
  const last = points.at(-1);
  const change = points.length > 1 && last && points[0][1] > 0 ? last[1] / points[0][1] - 1 : null;
  return (
    <div className="flex flex-1 flex-col gap-3">
      <div>
        <div className="flex items-center justify-between gap-2">
          <h2 className="section-heading">SOL / USD</h2>
          <div role="group" aria-label="SOL price history" className="switcher">
            {(Object.keys(WINDOW) as Period[]).map((p) => (
              <button key={p} aria-pressed={period === p} disabled={history.length <= WINDOW[p] && p !== "3M"} onClick={() => setPeriod(p)}>
                {p}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 tabular-nums">
          <span className="quote">{usd(last?.[1])}</span>
          {change != null && (
            <span className={`font-mono ${large ? "text-xl" : "text-base"} ${change < 0 ? "text-high" : "text-low"}`}>
              {pct(change, 1)}
              <span className="ml-2 font-sans text-[.875em] text-muted-foreground max-sm:sr-only">since {dateText(points[0][0], period === "1Y")}</span>
            </span>
          )}
        </div>
      </div>
      {points.length > 1 ? (
        <PricePlot key={period} points={points} lines={covers.filter((c) => visible.includes(c.ticker))} large={large} />
      ) : (
        <p className="py-16 text-center text-sm text-muted-foreground">No price history for this session.</p>
      )}
      <div
        className={`flex flex-wrap items-center gap-x-3 gap-y-1 sm:gap-x-5 ${large ? "sm:text-lg text-sm" : "text-sm"}`}
        role="group"
        aria-label="Show current cover prices"
      >
        <span className="text-muted-foreground">Cover prices</span>
        {covers.map(({ ticker, color, price }) => {
          const on = visible.includes(ticker);
          return (
            <button
              key={ticker}
              title={`${ticker} · ${usd(price)} per SOL`}
              aria-pressed={on}
              onClick={() => setVisible(on ? visible.filter((t) => t !== ticker) : [...visible, ticker])}
              className="flex items-center gap-1.5 py-1 text-muted-foreground hover:text-foreground aria-pressed:text-foreground"
            >
              <span className="grid size-4 place-items-center border" style={{ background: on ? color : "none", borderColor: on ? color : "var(--axis)" }}>
                {on && <Checkmark aria-hidden className="size-3.5 text-background" />}
              </span>
              {ticker}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PricePlot({ points, lines, large }: { points: PricePoint[]; lines: CoverLine[]; large: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 780, height: 224 });
  const [hover, setHover] = useState<number | null>(null);

  // Let the plot take the space left by the headline, controls and legend.
  // Read its actual dimensions so SVG text stays at 1:1 even if a caption wraps.
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setSize({ width: Math.round(width), height: Math.round(height) });
    });
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const narrow = width < 480;
  const font = large && !narrow ? (height < 200 ? 14 : 16) : 12;
  const left = font * 3.4;
  const right = font * (narrow ? 8.6 : 9.4);
  const bottom = height - font * 2.1;
  const dates = points.map(([t]) => Date.parse(t));
  const values = [...points.map(([, v]) => v), ...lines.map((c) => c.price)];
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = (high - low || high) * 0.1;
  const lo = Math.max(0, low - pad);
  const hi = high + pad;
  const t0 = dates[0];
  const last = dates.length - 1;
  const pw = width - left - right;
  const endX = left + pw;
  const x = scaleUtc().domain([t0, dates[last]]).range([left, endX]);
  const y = scaleLinear().domain([lo, hi]).range([bottom, 6]);
  // D3 snaps to calendar intervals, which can give twice as many labels as requested.
  const candidates = x.ticks(Math.max(2, Math.floor(pw / (font * 6))));
  const stride = Math.max(1, Math.ceil((candidates.length * font * 5.8) / pw));
  const spaced = candidates.filter((_, i) => i % stride === 0);
  const ticks = spaced.length > 1 ? spaced : [new Date(t0), new Date(dates[last])];
  const xPoint = (_: PricePoint, i: number) => x(dates[i]);
  const yPoint = ([, v]: PricePoint) => y(v);
  const path = line<PricePoint>().x(xPoint).y(yPoint)(points);
  const fill = area<PricePoint>().x(xPoint).y0(bottom).y1(yPoint)(points);
  const close = points[last][1];
  // Mark the latest close that crossed below a currently selected level. This is
  // a comparison to the fixed line, not an inference about historical liabilities.
  const threshold = lines.find((line) => line.price > close);
  const crossing = threshold ? points.findLastIndex(([, v]) => v >= threshold.price) + 1 : 0;
  const markX = x(dates[crossing]);
  const markY = y(points[crossing][1]);
  // Put the annotation above the high point under its text, away from the price path.
  const halfLabel = font * 6.6;
  const labelX = Math.min(endX - halfLabel, Math.max(left + halfLabel, markX + halfLabel * 0.65));
  const labelY = Math.min(markY - font * 2.85, ...points.flatMap(([, v], i) => (Math.abs(x(dates[i]) - labelX) <= halfLabel ? [y(v) - font] : [])));
  const annotate = crossing > 0 && markX < endX - font && labelY > font && !narrow && hover == null;

  // Labels move independently of their lines, including when SOL crosses a threshold.
  const labels = [...lines, { ticker: "", price: close, color: "var(--sol)" }].map((c) => ({ ...c, cy: y(c.price) })).sort((a, b) => a.cy - b.cy);
  const gap = Math.min(font * 2.2, bottom / labels.length);
  for (let i = 0; i < labels.length; i++) labels[i].cy = Math.max(labels[i].cy, i ? labels[i - 1].cy + gap : gap / 2);
  for (let i = labels.length - 1; i >= 0; i--) labels[i].cy = Math.min(labels[i].cy, labels[i + 1] ? labels[i + 1].cy - gap : bottom - gap / 2);

  return (
    <div ref={box} className={large ? "relative min-h-36 flex-1" : "relative min-h-56 flex-1"}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        className="absolute inset-0 h-full w-full touch-pan-y select-none"
        aria-label={`SOL at US close from ${dateText(points[0][0])} to ${dateText(points[last][0])}, ${usd(points[0][1])} to ${usd(close)}. ${lines.map((c) => c.ticker + " cover " + usd(c.price)).join(", ")}`}
        onPointerLeave={() => setHover(null)}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const pos = ((e.clientX - r.left) * width) / r.width;
          setHover(dates.reduce((best, t, i) => (Math.abs(pos - x(t)) < Math.abs(pos - x(dates[best])) ? i : best), 0));
        }}
      >
        <g fill="var(--muted-foreground)" fontSize={font} className="tabular-nums">
          {y.ticks(5).map((v) => (
            <g key={v}>
              <text x={left - 9} y={y(v) + 4} textAnchor="end">
                ${v}
              </text>
              <line x1={left} x2={endX} y1={y(v)} y2={y(v)} stroke="var(--grid)" />
            </g>
          ))}
          {ticks.map((t) => (
            <text key={t.getTime()} x={x(t)} y={height - 4} textAnchor="middle">
              {dateText(t.toISOString(), false)}
            </text>
          ))}
        </g>
        <path d={fill ?? ""} fill="var(--sol)" fillOpacity=".055" />
        {labels.map(({ ticker, color, price, cy }) => (
          <g key={ticker}>
            {ticker && <path d={`M${left},${y(price)}H${endX}`} stroke={color} opacity=".78" strokeDasharray="5 5" />}
            <path d={`M${endX},${y(price)}L${endX + 10},${cy}`} stroke={color} opacity=".75" />
            <text x={endX + 15} y={cy + font * 0.35} fontSize={font} fontWeight="500" fill={color} className="tabular-nums">
              {ticker || "SOL"}
            </text>
            <text x={width - 1} y={cy + font * 0.35} fontSize={font} textAnchor="end" fill={color} className="font-mono">
              {usd(price)}
            </text>
          </g>
        ))}
        <path d={path ?? ""} stroke="var(--sol)" fill="none" strokeWidth={large ? 3 : 2.25} strokeLinejoin="round" strokeLinecap="round" />
        {annotate && threshold && (
          <g>
            <path d={`M${markX},${markY}V${labelY + font * 0.45}`} stroke={threshold.color} strokeDasharray="3 3" />

            <circle cx={markX} cy={markY} r={font * 0.36} stroke="var(--card)" strokeWidth="1.5" fill={threshold.color} />
            <text
              x={labelX}
              y={labelY}
              fontSize={font}
              textAnchor="middle"
              fill={threshold.color}
              fontWeight={600}
              stroke="var(--card)"
              strokeWidth={4}
              paintOrder="stroke"
            >
              {dateText(points[crossing][0], false)} · Below {threshold.ticker} cover
            </text>
          </g>
        )}

        <circle cx={endX} cy={y(close)} r="4" fill="var(--sol)" stroke="var(--card)" strokeWidth="1.5" />
        {hover != null && (
          <g>
            <path d={`M${x(dates[hover])},4V${bottom}`} stroke="var(--muted-foreground)" strokeDasharray="3 3" />
            <circle cx={x(dates[hover])} cy={y(points[hover][1])} r="5" fill="var(--sol)" stroke="var(--card)" strokeWidth="2" />
          </g>
        )}
      </svg>
      {hover != null && (
        <div
          className="pointer-events-none absolute top-1 border bg-popover px-3 py-2 text-sm shadow-md"
          style={{ left: Math.max(0, Math.min(width - 128, x(dates[hover]) + (x(dates[hover]) < width / 2 ? 12 : -130))) }}
        >
          <div className="text-xs text-muted-foreground">{dateText(points[hover][0])}</div>
          <strong>{usd(points[hover][1])}</strong>
        </div>
      )}
    </div>
  );
}
