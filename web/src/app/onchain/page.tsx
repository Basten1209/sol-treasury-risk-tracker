import type { Metadata } from "next";
import Link from "next/link";
import { NoData } from "@/components/no-data";
import { LineChart } from "@/components/chart";
import { ScatterPlot } from "@/components/static-charts";
import { Card, Stat } from "@/components/kit";
import { getOnchain } from "@/lib/data";
import { pct, usd, usdCompact } from "@/lib/format";

export const metadata: Metadata = {
  title: "Solana onchain activity",
  description: "Compare DFDVx on Solana with DFDV on Nasdaq and track staking tokens issued by DeFi Development and Forward Industries.",
};

const lg = (v: number | null | undefined, digits = 1) => (v == null ? "–" : pct(Math.exp(v) - 1, digits));

export default async function OnchainPage() {
  const data = await getOnchain();
  if (!data) return <NoData />;
  const { xstock, lst, solMinute, solMinuteVolume, weekend, weekendStats: ws, lstYield, activity, evidence } = data;
  const cv = (evidence.sol_cv ?? {}) as Record<string, number>;
  const bt = evidence.backtest;
  const loss = (k: string) => (typeof cv[k] === "number" ? cv[k].toFixed(4) : "–");
  const gain = (a: number | undefined, b: number | undefined) => (a && b ? `${b < a ? "−" : "+"}${Math.abs((b / a - 1) * 100).toFixed(0)}%` : "–");
  // a closure without an opening gap yet: computed at the last pipeline build while the market was closed
  const live = weekend.find((w) => w.actual_gap == null);
  const done = weekend.filter((w) => w.actual_gap != null);
  const ci = ws?.full_sample?.ci95.dfdvx_beyond_sol;
  const addsInfo = ci != null && (ci[0] > 0 || ci[1] < 0);
  const yieldOf = (ticker: string) => lstYield.find((y) => y.ticker === ticker);
  const lastX = xstock.hourly.at(-1)?.[1] ?? null;
  const lastEq = xstock.equity.at(-1);
  const gap = lastX != null && lastEq?.[1] ? lastX / lastEq[1] - 1 : null;

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1>Solana onchain activity</h1>
        <p className="max-w-4xl text-base leading-relaxed text-muted-foreground">
          DFDVx, a tokenized DFDV share, trades on Solana even when Nasdaq is closed. Compare the two prices and track the
          staking tokens issued by DeFi Development and Forward Industries.
        </p>
      </section>

      <div className="grid gap-6 min-[360px]:grid-cols-2 lg:grid-cols-4">
        <Stat label="DFDVx last trade" value={lastX != null ? `$${lastX.toFixed(2)}` : "–"} hint={xstock.lastTs ? `${xstock.lastTs.slice(0, 16).replace("T", " ")} UTC` : undefined} />
        <Stat label="DFDV Nasdaq close" value={lastEq?.[1] != null ? `$${lastEq[1].toFixed(2)}` : "–"} hint={lastEq?.[0]} />
        <Stat label="DFDVx vs last close" value={<span className={gap == null ? "" : gap < 0 ? "text-high" : "text-low"}>{pct(gap, 1)}</span>} hint="24/7 price vs the last Nasdaq close" />
        <Stat label="SOL/USDC 24h DEX volume" value={usdCompact(solMinuteVolume)} hint="Orca pool, 1-minute candles" />
      </div>

      <div className="grid gap-8 lg:grid-cols-2">
        <Card title="DFDVx (Solana) vs DFDV (Nasdaq)" subtitle="Daily close of the largest DFDVx/SOL pool against the Nasdaq close (log scale)">
          <LineChart
            format="usd"
            log
            series={[
              { name: "DFDV on Nasdaq", color: "--foreground", points: xstock.equity },
              { name: "DFDVx onchain", color: "--sol", points: xstock.daily, width: 1.5 },
            ]}
          />
        </Card>
        <Card title="DFDVx, hourly (30 days)" subtitle="Gaps mark hours without trades. A single trade can move this thin market.">
          <LineChart intraday format="usd" series={[{ name: "DFDVx hourly close", color: "--sol", points: xstock.hourly, width: 2, fillBelow: true }]} />
        </Card>
        <Card title="SOL/USDC, 1-minute (last 24 hours)" subtitle="Orca pool candles, the minute-level SOL price used instead of an always-on collector">
          <LineChart intraday format="usd" series={[{ name: "SOL (DEX)", color: "--chart-2", points: solMinute, width: 2, fillBelow: true }]} />
        </Card>
        <Card title="Treasury liquid staking tokens" subtitle="SOL per token equals total_lamports ÷ pool_token_supply, read from each stake pool using Solana RPC.">
          <div className="overflow-x-auto">
          <table className="w-full min-w-[24rem] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="py-2 font-medium">Token</th>
                <th className="font-medium">Company</th>
                <th className="text-right font-medium">SOL per token</th>
                <th className="text-right font-medium">Epoch</th>
                <th className="text-right font-medium">Staking yield</th>
              </tr>
            </thead>
            <tbody>
              {lst.map((l) => (
                <tr key={l.mint} className="border-b border-border/60 last:border-0">
                  <td className="py-2">
                    <a className="underline decoration-border underline-offset-2" href={`https://solscan.io/account/${l.stake_pool}`} target="_blank" rel="noreferrer">
                      {l.symbol}
                    </a>
                  </td>
                  <td>{l.ticker}</td>
                  <td className="text-right font-medium">{l.rate.toFixed(6)}</td>
                  <td className="text-right text-muted-foreground">{l.epoch}</td>
                  <td className="text-right" title="annualized change of the exchange rate since the first observation">
                    {(() => {
                      const y = yieldOf(l.ticker);
                      if (y?.apy != null) return `${pct(y.apy, 1, false)} / yr`;
                      return <span className="text-xs text-muted-foreground">{y ? `${y.epochs} epoch so far` : "–"}</span>;
                    })()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            The rate rises as staking rewards accrue; its growth is the treasury&apos;s staking yield, shown once two epochs (about
            four days) have been observed. CoinGecko&apos;s aggregated
            dfdvSOL price has not updated since 2026-10-19 and DEX trading is too thin, so prices are not used for this.
          </p>
        </Card>
      </div>

      <Card
        title="Solana network activity as a forecast input"
        subtitle="Daily Solana DEX volume, chain fees, stablecoin supply and TVL from DefiLlama (7-day averages). Each day counts from 00:00 UTC of the next day, once it is complete. DefiLlama's active-address series is not used: its coverage changed in August 2026."
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {(
            [
              ["dex_volume_usd", "DEX volume", "usd"],
              ["chain_fees_usd", "Chain fees", "usd"],
              ["tvl_usd", "TVL", "usd"],
              ["stablecoins_usd", "Stablecoin supply", "usd"],
            ] as const
          ).map(([k, label, format]) => (
            <div key={k} className="min-w-0">
              <div className="mb-1 text-xs text-muted-foreground">{label}</div>
              <LineChart format={format} height={150} series={[{ name: label, color: "--chart-2", points: activity[k] ?? [], width: 1.5 }]} />
            </div>
          ))}
        </div>
        <div className="mt-4 grid gap-3 text-sm lg:grid-cols-2">
          <p>
            <strong>In the SOL model.</strong> Activity momentum, stablecoin growth and TVL in SOL terms were added to LightGBM. In
            cross-validation its median pinball loss went from {loss("lgbm_0.5")} to {loss("lgbm_onchain_0.5")} (
            {gain(cv["lgbm_0.5"], cv["lgbm_onchain_0.5"])}), but the random walk is still lower ({loss("rw_0.5")}), so SOL scenarios keep
            using the random walk. In the <Link href="/methodology#experiments" className="underline">ablation</Link>, fee momentum and every
            year-over-year form made the model worse, so the model now uses DEX momentum, stablecoin growth and TVL in SOL only.
          </p>
          <p>
            <strong>In the Chronos-2 share-price forecast.</strong> Given the SOL path, adding activity as past covariates changed the
            20-session error from {bt.oracle?.toFixed(4) ?? "–"} to {bt.oracle_onchain?.toFixed(4) ?? "–"}
            {bt.oracle_onchain_known != null && (
              <>
                , and even the activity that actually happened, given as known future values, gave {bt.oracle_onchain_known.toFixed(4)}
              </>
            )}
            . Year-over-year and 30-day forms did no better. {evidence.production?.onchain_covariates ? "The latest forecasts use it." : "So the published forecasts do not use it; the weekly backtest re-checks."}
          </p>
        </div>
      </Card>

      <Card
        title="Weekend signal: does DFDVx anticipate the Monday open?"
        subtitle="For each market closure of three days or more: DFDVx's move on Solana from the Friday close to the last hour before the open, against DFDV's opening gap on Nasdaq. Predictions are out of sample: each is fitted on earlier closures only."
      >
        {live && (
          <div className="mb-4 border-l-2 border-sol pl-4 text-sm">
            <div className="font-medium">
              Closure after the {live.last_session} close · next session {live.next_session}
              {live.dfdvx_ts && <span className="font-normal text-muted-foreground"> · DFDVx as of {live.dfdvx_ts.slice(0, 16)} UTC</span>}
            </div>
            <div className="mt-1 text-muted-foreground">
              DFDVx {lg(live.dfdvx_move)} and SOL {lg(live.sol_move)} since the close (β60 {live.beta.toFixed(2)}).{" "}
              {live.implied_open != null ? (
                <>
                  Model-implied open <strong className="text-foreground">{usd(live.implied_open)}</strong> vs the {usd(live.last_close)} close (
                  {lg(live.pred_gap)}, 90% range {lg(live.pred_lo)} to {lg(live.pred_hi)}).
                </>
              ) : (
                "Not enough earlier closures to fit the model yet."
              )}
            </div>
          </div>
        )}
        {done.length >= 8 && (
          <div className="mb-5 grid gap-x-6 gap-y-4 md:grid-cols-2">
            <figure>
              <ScatterPlot
                diagonal
                points={done.map((w) => ({ x: w.beta * w.sol_move, y: w.actual_gap as number, label: `${w.last_session} → ${w.next_session}` }))}
                xLabel="β × SOL's move while Nasdaq was closed"
                yLabel="DFDV opening gap"
              />
              <figcaption className="mt-1 text-xs text-muted-foreground">
                SOL explains the gap: the points follow the diagonal. Each dot is one closure.
              </figcaption>
            </figure>
            <figure>
              <ScatterPlot
                points={done.map((w) => ({
                  x: w.dfdvx_move - w.beta * w.sol_move,
                  y: (w.actual_gap as number) - w.beta * w.sol_move,
                  label: `${w.last_session} → ${w.next_session}`,
                }))}
                xLabel="DFDVx's move beyond β × SOL"
                yLabel="gap beyond β × SOL"
              />
              <figcaption className="mt-1 text-xs text-muted-foreground">
                What DFDVx adds: if the token knew more than SOL, these points would slope up. They do not, at this sample size.
              </figcaption>
            </figure>
          </div>
        )}
        {ws && ws.closures > 0 && (
          <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
            <div className="space-y-2 text-sm">
              <p>
                Over {ws.closures} closures the DFDVx move and the opening gap correlate at{" "}
                <strong>{ws.corr_dfdvx_gap?.toFixed(2) ?? "–"}</strong> and share a sign {pct(ws.sign_hit ?? null, 0, false)} of the time.
                But regressing the gap on SOL&apos;s move times β and on DFDVx&apos;s move beyond that, the DFDVx term is{" "}
                <strong>{ws.full_sample?.coef.dfdvx_beyond_sol.toFixed(2) ?? "–"}</strong>
                {ci && (
                  <>
                    {" "}
                    (95% interval {ci[0].toFixed(2)} to {ci[1].toFixed(2)})
                  </>
                )}
                .{" "}
                {addsInfo
                  ? "DFDVx adds information beyond SOL."
                  : "At this sample size DFDVx adds nothing measurable beyond SOL: its weekend price helps mainly because it tracks SOL."}
              </p>
              {ws.out_of_sample && (
                <p className="text-muted-foreground">
                  Out of sample ({ws.out_of_sample.n} closures), the mean absolute error of the gap is{" "}
                  {pct(ws.out_of_sample.mae_model, 1, false)} for the model, {pct(ws.out_of_sample.mae_beta_x_sol, 1, false)} for β × SOL
                  alone and {pct(ws.out_of_sample.mae_zero, 1, false)} for no change; {pct(ws.out_of_sample.coverage_90, 0, false)} of
                  gaps fell inside the 90% range.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Thin market: the median DFDVx volume over a closure is {usdCompact(ws.median_volume_usd ?? null)}.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[30rem] text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="py-2 pl-4 pr-2 font-medium sm:pl-0">Closure</th>
                    <th className="px-2 text-right font-medium">DFDVx</th>
                    <th className="px-2 text-right font-medium">β × SOL</th>
                    <th className="px-2 text-right font-medium">Predicted gap</th>
                    <th className="px-2 pr-4 text-right font-medium sm:pr-0">Actual gap</th>
                  </tr>
                </thead>
                <tbody>
                  {done.slice(0, 8).map((w) => (
                    <tr key={w.last_session} className="border-b border-border/60 whitespace-nowrap last:border-0">
                      <td className="py-1.5 pl-4 pr-2 sm:pl-0">
                        {w.last_session.slice(5)} → {w.next_session?.slice(5)}
                      </td>
                      <td className="px-2 text-right">{lg(w.dfdvx_move)}</td>
                      <td className="px-2 text-right text-muted-foreground">{lg(w.beta * w.sol_move)}</td>
                      <td className="px-2 text-right">{w.pred_gap == null ? <span className="text-xs text-muted-foreground">training</span> : lg(w.pred_gap)}</td>
                      <td className="px-2 pr-4 text-right font-medium sm:pr-0">{lg(w.actual_gap)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
