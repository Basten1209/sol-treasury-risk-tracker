"use client";

import { Slider } from "@base-ui/react/slider";
import ArrowRight from "@carbon/icons-react/es/ArrowRight";
import ArrowUpRight from "@carbon/icons-react/es/ArrowUpRight";
import { scaleLinear } from "d3-scale";
import Link from "next/link";
import { useState } from "react";
import { briefUrl } from "@/lib/brief";
import { money, pct, usd } from "@/lib/format";
import { readGrid, type CompanyOutlook } from "@/lib/outlook";

export type StressPreviewData = {
  session: string;
  sol: number;
  companies: Pick<CompanyOutlook, "ticker" | "close" | "grid" | "coverPx">[];
};

const ticks = [-40, -20, 0, 20, 40];
const position = scaleLinear([-40, 40], [0, 100]);

export function StressPreview({ data, large = false }: { data: StressPreviewData; large?: boolean }) {
  const [move, setMove] = useState(-20);
  const price = data.sol * (1 + move / 100);
  const below = data.companies.filter((c) => c.coverPx != null && price < c.coverPx);
  const color = move === 0 ? "var(--muted-foreground)" : move < 0 ? "var(--high)" : "var(--low)";
  const rows = data.companies.map((c) => {
    const px = readGrid(c.grid, move / 100)!;
    return { ticker: c.ticker, px, change: px / c.close - 1 };
  });

  // Use one symmetric scale across companies and moves. Zero stays put while dragging.
  const max = Math.max(0.4, ...data.companies.flatMap((c) => c.grid.map(({ px }) => Math.abs(px / c.close - 1))));
  const returns = scaleLinear([-max, max], [0, 100]);
  const guides = large ? returns.ticks(3).filter((v) => returns(v) > 3 && returns(v) < 97) : [];
  const columns =
    "grid grid-cols-[3em_minmax(0,1fr)_4.1em_4.6em] items-center gap-x-[.55em]" + (large ? " sm:grid-cols-[5em_minmax(0,1fr)_4.1em_4.6em]" : "");
  const labelSize = large ? "text-[.875em]" : "text-xs";
  const sliderText = `${pct(move / 100)}, SOL at ${usd(price)}`;
  return (
    <div
      className={`flex h-full flex-col justify-between tabular-nums ${large ? "gap-[min(2vh,24px)] text-base sm:text-[clamp(1.125rem,3vh,1.5rem)]" : "gap-3 text-sm"}`}
    >
      <div>
        {!large && (
          <div className="flex min-h-8 items-center justify-between gap-3">
            <h2 className="section-heading">SOL stress test</h2>
            <Link href="/stress" className="flex items-center gap-1 text-sol hover:underline">
              All scenarios <ArrowUpRight aria-hidden />
            </Link>
          </div>
        )}
        <div className="flex items-center gap-3">
          {large && <span>SOL</span>}
          <output className="quote" style={{ color }}>
            {pct(move / 100)}
          </output>
          <ArrowRight aria-hidden size={24} className="text-muted-foreground" />
          <span className="quote">{usd(price)}</span>
        </div>
        <Slider.Root min={-40} max={40} step={1} value={move} onValueChange={setMove} thumbAlignment="center" className="mx-2">
          <Slider.Control className="relative flex h-8 w-full cursor-ew-resize touch-none items-center select-none">
            <Slider.Track className="relative h-0.5 w-full bg-axis">
              <span
                aria-hidden
                className="absolute inset-y-0"
                style={{ left: `${Math.min(50, position(move))}%`, width: `${Math.abs(position(move) - 50)}%`, background: color }}
              />
              {ticks.map((v) => (
                <span
                  key={v}
                  className={`absolute top-1/2 w-px -translate-y-1/2 ${v === 0 ? "h-3 bg-foreground" : "h-2 bg-mark-muted"}`}
                  style={{ left: `${position(v)}%` }}
                />
              ))}
            </Slider.Track>
            <Slider.Thumb
              aria-label="SOL price change over 20 sessions"
              aria-valuetext={sliderText}
              className="stress-slider size-4 rounded-full bg-foreground outline-offset-4 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-sol"
            />
          </Slider.Control>
        </Slider.Root>
        <div className={`${labelSize} grid grid-cols-[1fr_0_2fr_0_1fr] text-muted-foreground`}>
          {ticks.map((v) => (
            <button
              type="button"
              key={v}
              onClick={() => setMove(v)}
              aria-label={`Set SOL move to ${pct(v / 100)}`}
              className="w-max justify-self-center py-0.5 hover:text-foreground first:justify-self-start last:justify-self-end"
              style={move === v ? { color } : undefined}
            >
              {pct(v / 100)}
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className={`${columns} border-b pb-2 text-muted-foreground`}>
          {large ? (
            <>
              <span className="text-[.875em]">Company</span>
              <span aria-hidden className="relative hidden items-center sm:flex">
                {guides.map((v) => (
                  <span key={v} className="absolute -translate-x-1/2 text-[.75em]" style={{ left: `${returns(v)}%` }}>
                    {pct(v)}
                  </span>
                ))}
              </span>
              <span className="sm:hidden" />
            </>
          ) : (
            <span className="col-span-2 text-xs">20-session median</span>
          )}
          <span className={`text-right ${labelSize}`}>Price</span>
          <span className={`text-right ${labelSize}`}>Return</span>
        </div>
        <ul aria-live="polite" aria-atomic="true">
          {rows.map(({ ticker, px, change }) => (
            <li key={ticker} className={`${columns} font-mono ${large ? "h-[2.25em] sm:h-[min(6vh,60px)]" : "h-8"}`}>
              <span className="font-medium">{ticker}</span>
              <span className="relative flex h-full items-center before:absolute before:left-1/2 before:h-full before:w-px before:bg-axis" aria-hidden>
                {guides.map(
                  (v) => v !== 0 && <span key={v} className="absolute hidden h-full w-px bg-grid sm:block" style={{ left: `${returns(v)}%` }} />,
                )}
                <span
                  className="absolute h-[.75em] motion-safe:transition-[background,width,left] motion-safe:duration-150"
                  style={{
                    left: `${Math.min(50, returns(change)).toFixed(3)}%`,
                    width: `${Math.abs(returns(change) - 50).toFixed(3)}%`,
                    background: change < 0 ? "var(--high)" : "var(--low)",
                  }}
                />
              </span>
              <span className="text-right">{money(px)}</span>
              <span className={`text-right ${Math.abs(change) < 0.0005 ? "text-muted-foreground" : change < 0 ? "text-high" : "text-low"}`}>
                {Math.abs(change) < 0.0005 ? "0.0%" : pct(change, 1)}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 border-t pt-3 text-muted-foreground">
        Below cover
        <span className={below.length ? "font-medium text-high" : "font-medium text-low"}>
          {below.length ? below.map((c) => c.ticker).join(", ") : "None"}
        </span>
        {!large && (
          <Link href={briefUrl(data.session, move)} prefetch={false} className="ml-auto flex items-center gap-1 text-sol hover:underline">
            Share brief <ArrowUpRight aria-hidden />
          </Link>
        )}
      </div>
    </div>
  );
}
