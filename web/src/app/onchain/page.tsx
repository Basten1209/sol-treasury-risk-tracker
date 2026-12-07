import { NoData } from "@/components/no-data";
import { TimeChart } from "@/components/time-chart";
import { Card, Stat } from "@/components/ui";
import { getOnchain } from "@/lib/data";
import { usdCompact } from "@/lib/format";

export default async function OnchainPage() {
  const data = await getOnchain();
  if (!data) return <NoData />;
  const { xstock, lst, solMinute, solMinuteVolume } = data;
  const lastX = xstock.hourly.at(-1)?.[1] ?? null;
  const lastEq = xstock.equity.at(-1);
  const gap = lastX != null && lastEq?.[1] ? lastX / lastEq[1] - 1 : null;

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Onchain: Solana</h1>
        <p className="max-w-3xl text-sm text-muted">
          Treasury companies also live on Solana. DFDVx is a tokenized DFDV share that trades around the clock on Solana DEXes,
          so it prices the stock while Nasdaq is closed. dfdvSOL and fwdSOL are liquid staking tokens issued with DeFi
          Development and Forward Industries; their SOL value is read directly from the stake pool accounts over Solana RPC.
        </p>
      </section>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="DFDVx last trade" value={lastX != null ? `$${lastX.toFixed(2)}` : "–"} hint={xstock.lastTs ? `${xstock.lastTs.slice(0, 16).replace("T", " ")} UTC` : undefined} />
        <Stat label="DFDV Nasdaq close" value={lastEq?.[1] != null ? `$${lastEq[1].toFixed(2)}` : "–"} hint={lastEq?.[0]} />
        <Stat label="DFDVx vs last close" value={gap != null ? `${gap >= 0 ? "+" : "−"}${Math.abs(gap * 100).toFixed(1)}%` : "–"} hint="24/7 price vs the last Nasdaq close" />
        <Stat label="SOL/USDC 24h DEX volume" value={usdCompact(solMinuteVolume)} hint="Orca pool, 1-minute candles" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="DFDVx (Solana) vs DFDV (Nasdaq)" subtitle="Daily close of the largest DFDVx/SOL pool against the Nasdaq close">
          <TimeChart
            format="usd"
            lines={[
              { name: "DFDV on Nasdaq", color: "--foreground", points: xstock.equity },
              { name: "DFDVx onchain", color: "--accent", points: xstock.daily },
            ]}
          />
        </Card>
        <Card title="DFDVx, hourly (30 days)" subtitle="Trades on weekends and overnight; gaps are hours with no trade. Pool liquidity is thin, so single trades move it.">
          <TimeChart intraday format="usd" lines={[{ name: "DFDVx hourly close", color: "--accent", points: xstock.hourly }]} />
        </Card>
        <Card title="SOL/USDC, 1-minute (last 24 hours)" subtitle="Orca pool candles, the minute-level SOL price used instead of an always-on collector">
          <TimeChart intraday format="usd" lines={[{ name: "SOL (DEX)", color: "--accent-2", points: solMinute }]} />
        </Card>
        <Card title="Treasury liquid staking tokens" subtitle="total_lamports ÷ pool_token_supply from each stake pool account">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted">
                <th className="py-2 font-medium">Token</th>
                <th className="font-medium">Company</th>
                <th className="text-right font-medium">SOL per token</th>
                <th className="text-right font-medium">Epoch</th>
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
                  <td className="text-right text-muted">{l.epoch}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-xs text-muted">
            The rate rises as staking rewards accrue; its growth is the treasury&apos;s staking yield. CoinGecko&apos;s aggregated
            dfdvSOL price has not updated since 2026-10-19 and DEX trading is too thin, so prices are not used for this.
          </p>
        </Card>
      </div>
    </div>
  );
}
