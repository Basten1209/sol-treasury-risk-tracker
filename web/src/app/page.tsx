import Link from "next/link";
import { LivePrice } from "@/components/live-price";
import { NoData } from "@/components/no-data";
import { Card, CohortTag, RiskBadge, Sparkline, Stat } from "@/components/ui";
import { getOverview } from "@/lib/data";
import { costPosition, num, pct, ratio, sol, usd, usdCompact } from "@/lib/format";

export default async function Home() {
  const data = await getOverview();
  if (!data) return <NoData />;
  const { build, companies, sparklines, holders, holdersFetchedAt } = data;
  const modeled = new Set(companies.map((c) => c.cg_symbol));
  const totalHeld = holders.reduce((s, h) => s + h.total_holdings, 0);
  const totalValue = holders.reduce((s, h) => s + (h.total_current_value_usd ?? 0), 0);
  const holding = holders.filter((h) => h.total_holdings > 0);
  const session = companies[0]?.session_date;
  const solClose = companies[0]?.sol ?? null;
  const warnings = build?.checks.filter((c) => !c.ok && c.severity !== "info") ?? [];

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h1 className="text-2xl font-semibold tracking-tight">How exposed are SOL treasury companies to SOL?</h1>
        <p className="max-w-3xl text-sm text-muted">
          Daily risk metrics for public companies that hold SOL. <strong className="text-foreground">mNAV</strong> is
          enterprise value (market cap + debt + preferred − cash) divided by the value of the SOL held; below 1 the stock
          trades under its SOL. <strong className="text-foreground">SOL vs cost</strong> shows how far SOL can fall before the
          holdings are worth less than they cost, or how far under water they already are. <strong className="text-foreground">β</strong> is the 60-session
          sensitivity of the stock to SOL, measured at the US close.
        </p>
        <LivePrice />
      </section>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="SOL held by public companies" value={sol(totalHeld)} hint={`${holding.length} companies · ${usdCompact(totalValue)}`} />
        <Stat label="SOL at the US close" value={usd(solClose)} hint={session ? `session ${session}` : undefined} />
        <Stat label="Companies modeled" value={companies.length} hint="core 4 · case study · small · CAD filer" />
        <Stat
          label="Data build"
          value={build ? build.as_of_session : "–"}
          hint={build ? `published ${build.finished_at.slice(0, 16)} UTC · ${warnings.length} warnings` : "not published"}
        />
      </div>

      <Card
        title="Risk table"
        subtitle={`As of the ${session} US close. Risk score 0–100 is a weighted heuristic of the components on each company page, not a probability.`}
      >
        <div className="-mx-4 overflow-x-auto sm:mx-0">
          <table className="w-full min-w-[60rem] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted">
                <th className="py-2 pl-4 pr-2 font-medium sm:pl-0">Company</th>
                <th className="px-2 font-medium text-right">Risk</th>
                <th className="px-2 font-medium text-right">SOL held</th>
                <th className="px-2 font-medium text-right">SOL value</th>
                <th className="px-2 font-medium text-right">mNAV (EV)</th>
                <th className="px-2 font-medium text-right">mNAV (mkt cap)</th>
                <th className="px-2 font-medium text-right">Avg cost</th>
                <th className="px-2 font-medium text-right">SOL vs cost</th>
                <th className="px-2 font-medium text-right">β60 / down β</th>
                <th className="px-2 font-medium text-right">SOL/share 3m</th>
                <th className="px-2 pr-4 font-medium sm:pr-0">mNAV 6m</th>
              </tr>
            </thead>
            <tbody>
              {companies.map((c) => (
                <tr key={c.ticker} className="border-b border-border/60 whitespace-nowrap last:border-0">
                  <td className="py-2.5 pl-4 pr-2 sm:pl-0">
                    <Link href={`/company/${c.ticker}`} className="font-semibold hover:underline">
                      {c.ticker}
                    </Link>{" "}
                    <CohortTag cohort={c.cohort} />
                    <div className="max-w-[14rem] truncate text-xs text-muted">{c.name}</div>
                  </td>
                  <td className="px-2 text-right">
                    <RiskBadge score={c.risk_score} />
                  </td>
                  <td className="px-2 text-right">{sol(c.holdings)}</td>
                  <td className="px-2 text-right">{usdCompact(c.nav)}</td>
                  <td className="px-2 text-right font-medium">{ratio(c.mnav)}</td>
                  <td className="px-2 text-right text-muted">{ratio(c.mnav_mcap)}</td>
                  <td className="px-2 text-right">{usd(c.avg_cost, 0)}</td>
                  {(() => {
                    const cp = c.holdings === 0 ? { text: "sold all", tone: "none" as const, hint: "no SOL left" } : costPosition(c.cost_cushion, c.unrealized_pct);
                    return (
                      <td className={`px-2 text-right ${cp.tone === "bad" ? "text-high" : cp.tone === "good" ? "text-low" : "text-muted"}`} title={cp.hint ?? "cost basis not reliable"}>
                        {cp.text}
                      </td>
                    );
                  })()}
                  <td className="px-2 text-right">
                    {num(c.beta_60, 2)} <span className="text-muted">/ {num(c.downside_beta_60, 2)}</span>
                  </td>
                  <td className={`px-2 text-right ${c.sps_change_63 != null && c.sps_change_63 < 0 ? "text-high" : ""}`}>
                    {c.sps_change_63 == null ? "–" : pct(Math.exp(c.sps_change_63) - 1)}
                  </td>
                  <td className="px-2 pr-4 sm:pr-0">
                    <Sparkline points={sparklines[c.ticker] ?? []} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-muted">
          SOL vs cost compares SOL at the close with the average purchase price; n/a means fewer than half of the SOL bought has a disclosed price, so no cost basis is estimated. mNAV (EV) is
          empty when the latest balance sheet is older than two quarters or not in USD.
        </p>
      </Card>

      <Card
        title="All public SOL holders"
        subtitle={`CoinGecko public treasury list${holdersFetchedAt ? `, fetched ${holdersFetchedAt.slice(0, 16)} UTC` : ""}. Bold rows are modeled above.`}
      >
        <div className="-mx-4 overflow-x-auto sm:mx-0">
          <table className="w-full min-w-[36rem] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted">
                <th className="py-2 pl-4 pr-2 font-medium sm:pl-0">Company</th>
                <th className="px-2 font-medium">Listing</th>
                <th className="px-2 font-medium text-right">SOL held</th>
                <th className="px-2 font-medium text-right">Value</th>
                <th className="px-2 pr-4 font-medium text-right sm:pr-0">Share of total</th>
              </tr>
            </thead>
            <tbody>
              {holding.map((h) => (
                <tr key={h.cg_symbol} className={`border-b border-border/60 last:border-0 ${modeled.has(h.cg_symbol) ? "font-medium" : "text-muted"}`}>
                  <td className="py-2 pl-4 pr-2 sm:pl-0">{h.name}</td>
                  <td className="px-2">{h.cg_symbol}</td>
                  <td className="px-2 text-right">{num(h.total_holdings)}</td>
                  <td className="px-2 text-right">{usdCompact(h.total_current_value_usd)}</td>
                  <td className="px-2 pr-4 text-right sm:pr-0">{pct(h.total_holdings / totalHeld, 1, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
