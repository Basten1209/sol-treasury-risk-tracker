"use client";

import Copy from "@carbon/icons-react/es/Copy";
import Download from "@carbon/icons-react/es/Download";
import Link from "next/link";
import { useRef, useState } from "react";
import { briefUrl, type Brief } from "@/lib/brief";
import { dateText, num, pct, usd } from "@/lib/format";
import { Graphic, saveChart } from "./graphic";
import { scenario } from "./scenario";

type Props = { data: Brief; offline: boolean; initialMove: number; initialExclude: boolean };

export function BriefView({ data, offline, initialMove, initialExclude }: Props) {
  const [move, setMove] = useState(initialMove);
  const [exclude, setExclude] = useState(initialExclude);
  const [notice, setNotice] = useState("");
  const [manual, setManual] = useState("");
  const svg = useRef<SVGSVGElement>(null);
  const report = scenario(data, move, exclude);
  const locks = data.companies.filter((c) => c.lockedShare != null && c.lockedShare > 0);

  function update(next: number, omit: boolean) {
    setMove(next);
    setExclude(omit);
    setNotice("");
    setManual("");
    window.history.replaceState(null, "", briefUrl(data.date, next, omit));
  }

  async function copy() {
    const url = new URL(briefUrl(data.date, move, exclude), location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setManual("");
      setNotice("Link copied");
    } catch {
      setManual(url);
      setNotice("Select the link below to copy it.");
    }
  }

  async function save() {
    if (!svg.current) return;
    setManual("");
    try {
      await saveChart(svg.current, `NAVRIFT-${data.date}-SOL${move >= 0 ? "+" : ""}${move}${exclude ? "-unlocked" : ""}.png`);
      setNotice("PNG ready");
    } catch {
      setNotice("Image export failed. Try copying the link.");
    }
  }

  return (
    <article className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1>SOL stress brief</h1>
        <span className="text-sm text-muted-foreground">
          {offline && "Recorded example · "}US close · {dateText(data.date)}
        </span>
      </header>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_17rem] xl:gap-8">
        <div className="min-w-0">
          <div className="hidden sm:block">
            <Graphic ref={svg} report={report} />
          </div>
          <section className="space-y-3 border-t-2 border-sol pt-3 sm:sr-only">
            <h2 className="section-heading">{report.headline}</h2>
            <p>
              SOL {pct(move / 100)} · {usd(data.sol)} → {usd(report.price)}
            </p>
            <table className="w-full text-right text-xs tabular-nums">
              <caption className="sr-only">Debt coverage and conditional stock prices at 20 sessions</caption>
              <thead>
                <tr className="text-muted-foreground">
                  <th className="text-left">Ticker</th>
                  <th>Cover</th>
                  <th>USD gap</th>
                  <th>Stock</th>
                  <th>Return</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.ticker} className="border-t">
                    <th scope="row" className="py-3 text-left">
                      {r.ticker}
                    </th>
                    <td>{r.cover}</td>
                    <td className={r.gap == null ? "" : r.gap < 0 ? "text-high" : "text-low"}>{r.balance}</td>
                    <td>{r.share}</td>
                    <td>{r.change}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
        <div className="space-y-5 border-t pt-4 text-sm">
          <div>
            <label htmlFor="shock" className="flex items-baseline justify-between">
              <span className="font-medium">SOL over 20 sessions</span>
              <span className="font-mono text-xl text-sol">{pct(move / 100)}</span>
            </label>
            <input
              id="shock"
              type="range"
              min="-40"
              max="40"
              step="1"
              value={move}
              aria-valuetext={pct(move / 100)}
              className="my-1 h-8 w-full cursor-ew-resize accent-sol"
              onChange={(e) => update(e.target.valueAsNumber, exclude)}
            />
            <div className="flex justify-between text-muted-foreground">
              {[-40, -20, 0, 20, 40].map((v) => (
                <button
                  key={v}
                  className="py-1 hover:text-sol aria-pressed:text-foreground"
                  aria-pressed={move === v}
                  onClick={() => update(v, exclude)}
                >
                  {pct(v / 100)}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-2 border-y py-4">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input type="checkbox" className="size-4 accent-sol" checked={exclude} onChange={(e) => update(move, e.target.checked)} />
              Exclude disclosed locks
            </label>
            <p className="leading-relaxed text-muted-foreground">
              {locks.length
                ? `Locked SOL · ${locks.map((c) => c.ticker + " " + pct(c.lockedShare, 1, false)).join(", ")}. `
                : "No disclosed locks. "}
              Only coverage changes. When no lock is reported, the full balance counts.
            </p>
          </div>
          <div className="space-y-2">
            <button className="action-button w-full" onClick={save}>
              Save PNG <Download size={18} aria-hidden />
            </button>
            <button className="flex h-10 w-full items-center justify-between border border-sol px-4 text-sol hover:bg-muted" onClick={copy}>
              Copy scenario link <Copy size={18} aria-hidden />
            </button>
            <p role="status" className="text-muted-foreground">
              {notice}
            </p>
            {manual && (
              <input aria-label="Scenario link" readOnly value={manual} onFocus={(e) => e.target.select()} className="w-full border p-1" />
            )}
          </div>
        </div>
      </div>
      <div className="grid gap-4 border-t pt-4 text-sm leading-relaxed text-muted-foreground sm:grid-cols-2 sm:gap-8">
        <p>
          <strong className="font-medium text-foreground">How to read the gap</strong>
          <br />
          Multiply the SOL balance by the stressed price and subtract debt and preferred stock, net of cash. A negative gap means SOL alone
          falls short. It does not imply default.
        </p>
        <p>
          <strong className="font-medium text-foreground">What stays fixed</strong>
          <br />
          Holdings and net debt stay at the selected close. Stock prices are conditional medians from the 20-session grid.{" "}
          <Link href={offline ? "https://navrift.vercel.app/" : "/methodology#metrics"} className="text-sol hover:underline">
            {offline ? "Open the live dashboard" : "Methodology"}
          </Link>
        </p>
      </div>
      <details className="border-t pt-4 text-sm">
        <summary className="cursor-pointer font-medium hover:text-sol">Check the inputs and filings</summary>
        <p className="mt-3 leading-relaxed text-muted-foreground">
          At {usd(report.price, 6)} per SOL, the gap equals the SOL counted times the price, less net claims. We apply the last disclosed
          lock percentage to the holdings at this close. Quantities below are rounded for display. Open a ticker for its filing history.
        </p>
        <div className="mt-4 grid gap-x-8 gap-y-5 sm:grid-cols-2 xl:grid-cols-4">
          {data.companies.map((company, i) => {
            const rows = [
              ["Holdings at close", num(company.holdings) + " SOL"],
              ["Disclosed lock", company.lockedShare == null ? "Unreported" : pct(company.lockedShare, 2, false)],
              ["SOL counted", num(report.rows[i].units)],
              ["Net claims", usd(company.netClaims, 0)],
              ["Gap", usd(report.rows[i].gap, 0)],
            ];
            return (
              <section key={company.ticker} className="space-y-2 border-t pt-3 tabular-nums">
                <h2 className="text-base font-medium">
                  <Link
                    className="text-sol hover:underline"
                    prefetch={false}
                    href={`${offline ? "https://navrift.vercel.app" : ""}/company/${company.ticker}#filings`}
                  >
                    {company.ticker} ↗
                  </Link>
                </h2>
                <dl className="space-y-1">
                  {rows.map(([label, value]) => (
                    <div key={label} className="flex flex-wrap justify-between gap-x-2">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            );
          })}
        </div>
        <p className="mt-4 leading-relaxed text-muted-foreground">
          Net claims include preferred stock. A negative figure means cash exceeds debt and preferred stock.{" "}
          <Link
            className="text-sol hover:underline"
            href={offline ? "https://navrift.vercel.app/methodology#data-quality" : "/methodology#data-quality"}
          >
            Latest data checks
          </Link>
        </p>
      </details>
    </article>
  );
}
