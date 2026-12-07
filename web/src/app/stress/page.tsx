import Link from "next/link";
import { NoData } from "@/components/no-data";
import { Card } from "@/components/ui";
import { getStress } from "@/lib/data";

const COLUMNS = ["stress_-40", "stress_-20", "stress_-10", "stress_+0", "stress_+10", "stress_+20", "stress_+40"];

function heat(v: number): string {
  const a = Math.min(1, Math.abs(v) / 0.5);
  const color = v < 0 ? "var(--high)" : "var(--low)";
  return `color-mix(in srgb, ${color} ${Math.round(a * 35)}%, transparent)`;
}

export default async function StressPage() {
  const data = await getStress();
  if (!data || data.cells.length === 0) return <NoData />;
  const tickers = [...new Set(data.cells.map((c) => c.ticker))];
  const cell = (t: string, s: string) => data.cells.find((c) => c.ticker === t && c.scenario === s);
  const solOrigin = data.cells[0].sol_origin;

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Stress test: what if SOL moves?</h1>
        <p className="max-w-3xl text-sm text-muted">
          Each cell is the median 20-session share price change when SOL follows a straight path (in log terms) to the
          column&apos;s level, from ${solOrigin.toFixed(2)} at the {data.origin} close.{" "}
          {data.model_ver.includes("+beta")
            ? "The forecast averages Chronos-2 with a β line (last price + β × the SOL move), which beat Chronos-2 alone in the backtest."
            : "The forecast is from Chronos-2."}{" "}
          The small line is the median mNAV at the end of the path. Debt does not fall with SOL, so mNAV usually rises when SOL falls.
        </p>
      </section>

      <Card title="Median share price change after 20 sessions" subtitle={`Forecast origin ${data.origin} · ${data.model_ver}`}>
        <div className="-mx-4 overflow-x-auto sm:mx-0">
          <table className="w-full min-w-[44rem] text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-muted">
                <th className="py-2 pl-4 pr-2 text-left font-medium sm:pl-0">SOL in 20 sessions →</th>
                {COLUMNS.map((c) => {
                  const v = Number(c.slice(7));
                  return (
                    <th key={c} className="px-2 text-right font-medium">
                      {v === 0 ? "flat" : `${v > 0 ? "+" : "−"}${Math.abs(v)}%`}
                      <div className="font-normal">${(solOrigin * (1 + v / 100)).toFixed(0)}</div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {tickers.map((t) => {
                const base = cell(t, "stress_+0");
                return (
                  <tr key={t} className="border-b border-border/60 last:border-0">
                    <td className="py-2 pl-4 pr-2 sm:pl-0">
                      <Link href={`/company/${t}`} className="font-semibold hover:underline">
                        {t}
                      </Link>
                      <div className="text-xs text-muted">
                        ${base?.close.toFixed(2)} · mNAV {base?.mnav_now?.toFixed(2) ?? "–"}
                        {base?.cover_px != null && <> · cover ${base.cover_px.toFixed(0)}</>}
                      </div>
                    </td>
                    {COLUMNS.map((s) => {
                      const c = cell(t, s);
                      if (!c) return <td key={s} />;
                      const ch = c.px_q50 / c.close - 1;
                      const underwater = c.cover_px != null && c.sol_price < c.cover_px;
                      return (
                        <td
                          key={s}
                          className={`px-2 py-2 text-right ${underwater ? "outline-2 -outline-offset-2 outline-high" : ""}`}
                          style={{ background: heat(ch) }}
                          title={underwater ? `SOL at $${c.sol_price.toFixed(0)} is below the $${c.cover_px?.toFixed(0)} cover price: the SOL held is worth less than net debt` : undefined}
                        >
                          <div className="font-medium">{`${ch >= 0 ? "+" : "−"}${Math.abs(ch * 100).toFixed(0)}%`}</div>
                          <div className="text-xs text-muted">{c.mnav_q50 != null ? `mNAV ${c.mnav_q50.toFixed(2)}` : "–"}</div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="How to read this">
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
          <li>
            The share price elasticity to SOL is roughly the slope across a row. A company whose row moves more than SOL itself
            amplifies SOL moves; the rolling β on each company page measures the same thing from history.
          </li>
          <li>
            These are conditional forecasts. The SOL model ({data.solMethod === "random_walk" ? "a random walk, because LightGBM did not beat it in cross-validation" : data.solMethod})
            does not predict SOL&apos;s direction, so the dashboard shows a grid of SOL paths instead of a single forecast.
          </li>
          <li>
            A red outline marks paths that end with SOL below the company&apos;s cover price, where the SOL held would be worth less
            than its debt and preferred stock net of cash. The forecast model does not know about this threshold.
          </li>
          <li>Not financial advice. Backtest accuracy for each variant is on the Methodology page.</li>
        </ul>
      </Card>
    </div>
  );
}
