import Link from "next/link";
import { LivePrice } from "@/components/live-price";
import { NoData } from "@/components/no-data";
import { Card, CohortTag, RiskBadge, Sparkline, Stat } from "@/components/ui";
import { getOverview, type CompanyRow } from "@/lib/data";
import { COST_SOURCE, ageDays, costPosition, num, pct, ratio, rhoText, sol, usd, usdCompact } from "@/lib/format";

// Inputs older than this are dimmed in the table (they are still used; see the title text).
const STALE_DAYS = 120;

function Cover({ c }: { c: CompanyRow }) {
  if (c.net_claims == null || c.cover_px == null) return <span className="text-muted">–</span>;
  if (c.net_claims <= 0) return <span className="text-low">net cash</span>;
  const below = c.sol != null && c.sol < c.cover_px;
  return (
    <span className={below ? "font-medium text-high" : c.cover_margin != null && c.cover_margin < 0.3 ? "text-medium" : ""}>
      {usd(c.cover_px, 0)}
      <span className="ml-1 text-xs text-muted">{c.cover_margin == null ? "" : below ? "SOL below" : `at SOL ${pct(-c.cover_margin)}`}</span>
    </span>
  );
}

export default async function Home() {
  const data = await getOverview();
  if (!data) return <NoData />;
  const { build, companies, sparklines, holders, holdersFetchedAt, validation } = data;
  const modeled = new Set(companies.map((c) => c.cg_symbol));
  const totalHeld = holders.reduce((s, h) => s + h.total_holdings, 0);
  const totalValue = holders.reduce((s, h) => s + (h.total_current_value_usd ?? 0), 0);
  const holding = holders.filter((h) => h.total_holdings > 0);
  const session = companies[0]?.session_date;
  const solClose = companies[0]?.sol ?? null;
  const warnings = build?.checks.filter((c) => !c.ok && c.severity === "warn") ?? [];
  const adopted = build?.risk_version ?? null;
  const v = (m: string) => validation.find((r) => r.measure === m && r.target === "maxdd_20");
  const mnavCheck = v("mNAV (EV)");
  const scores = ["v1", "v2a", "v2b"].map(v).filter((r) => r != null);
  const stale = (asOf: string | null) => {
    const a = ageDays(asOf, session);
    return a != null && a > STALE_DAYS;
  };

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h1 className="text-2xl font-semibold tracking-tight">How exposed are SOL treasury companies to SOL?</h1>
        <p className="max-w-3xl text-sm text-muted">
          Daily metrics for public companies that hold SOL. <strong className="text-foreground">mNAV</strong> is enterprise
          value (market cap + debt + preferred − cash) divided by the value of the SOL held.{" "}
          <strong className="text-foreground">Cover price</strong> is the SOL price at which the SOL held is worth exactly the
          company&apos;s net debt: below it, selling all the SOL would not repay what the company owes.{" "}
          <strong className="text-foreground">SOL vs cost</strong> compares SOL with the average purchase price.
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
        subtitle={
          adopted ? (
            `As of the ${session} US close. Risk score ${adopted} passed the drawdown validation on the Methodology page; it is a heuristic, not a probability.`
          ) : (
            <>
              As of the {session} US close. No composite risk score is shown: none of the {scores.length} scores tested anticipated
              drawdowns, while the mNAV premium did (Spearman with the next 20-session max drawdown{" "}
              {rhoText(mnavCheck?.rho, mnavCheck?.ci_lo, mnavCheck?.ci_hi)}). Columns are ordered by that evidence.{" "}
              <Link href="/methodology#validation" className="underline">
                Validation
              </Link>
            </>
          )
        }
      >
        <div className="-mx-4 overflow-x-auto sm:mx-0">
          <table className="w-full min-w-[64rem] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted">
                <th className="py-2 pl-4 pr-2 font-medium sm:pl-0">Company</th>
                {adopted && <th className="px-2 font-medium text-right">Risk</th>}
                <th className="px-2 font-medium text-right" title="Validated: higher mNAV preceded larger drawdowns">
                  mNAV (EV) ✓
                </th>
                <th className="px-2 font-medium text-right">mNAV (mkt cap)</th>
                <th className="px-2 font-medium text-right" title="SOL price at which the SOL held equals debt + preferred − cash">
                  Cover price
                </th>
                <th className="px-2 font-medium text-right" title="(debt + preferred − cash) ÷ SOL value">
                  Net debt / SOL
                </th>
                <th className="px-2 font-medium text-right">SOL held</th>
                <th className="px-2 font-medium text-right">Avg cost</th>
                <th className="px-2 font-medium text-right">SOL vs cost</th>
                <th className="px-2 font-medium text-right" title="60-session beta to SOL ± 95% interval">
                  β60
                </th>
                <th className="px-2 font-medium text-right">SOL/share 3m</th>
                <th className="px-2 pr-4 font-medium sm:pr-0">mNAV 6m</th>
              </tr>
            </thead>
            <tbody>
              {companies.map((c) => {
                const cp = c.holdings === 0 ? { text: "sold all", tone: "none" as const, hint: "no SOL left" } : costPosition(c.cost_cushion, c.unrealized_pct);
                return (
                  <tr key={c.ticker} className="border-b border-border/60 whitespace-nowrap last:border-0">
                    <td className="py-2.5 pl-4 pr-2 sm:pl-0">
                      <Link href={`/company/${c.ticker}`} className="font-semibold hover:underline">
                        {c.ticker}
                      </Link>{" "}
                      <CohortTag cohort={c.cohort} />
                      <div className="max-w-[14rem] truncate text-xs text-muted">{c.name}</div>
                    </td>
                    {adopted && (
                      <td className="px-2 text-right">
                        <RiskBadge score={c.risk_score} />
                      </td>
                    )}
                    <td className={`px-2 text-right font-medium ${c.mnav != null && c.mnav > 1.5 ? "text-high" : ""}`}>{ratio(c.mnav)}</td>
                    <td className="px-2 text-right text-muted">{ratio(c.mnav_mcap)}</td>
                    <td className={`px-2 text-right ${stale(c.bs_as_of) ? "opacity-50" : ""}`} title={c.bs_as_of ? `balance sheet as of ${c.bs_as_of}` : "no usable balance sheet"}>
                      <Cover c={c} />
                    </td>
                    <td className={`px-2 text-right ${c.ltv != null && c.ltv > 1 ? "font-medium text-high" : ""}`}>
                      {c.ltv == null ? "–" : c.ltv <= 0 ? <span className="text-muted">≤ 0</span> : ratio(c.ltv)}
                    </td>
                    <td
                      className={`px-2 text-right ${stale(c.holdings_as_of) ? "opacity-50" : ""}`}
                      title={`as of ${c.holdings_as_of} (${c.holdings_source === "xbrl" ? "SEC filing" : "CoinGecko"})`}
                    >
                      {sol(c.holdings)}
                      {c.holdings_source === "xbrl" && <span className="ml-1 text-[10px] text-muted">10-Q</span>}
                    </td>
                    <td
                      className={`px-2 text-right ${stale(c.cost_as_of) ? "opacity-50" : ""}`}
                      title={`${COST_SOURCE[c.cost_source ?? ""] ?? "no cost basis"}${c.cost_as_of ? `, as of ${c.cost_as_of}` : ""}`}
                    >
                      {usd(c.avg_cost, 0)}
                    </td>
                    <td className={`px-2 text-right ${cp.tone === "bad" ? "text-high" : cp.tone === "good" ? "text-low" : "text-muted"}`} title={cp.hint ?? "cost basis not reliable"}>
                      {cp.text}
                    </td>
                    <td className="px-2 text-right">
                      {num(c.beta_60, 2)}
                      {c.beta_60_se != null && <span className="text-xs text-muted"> ±{num(1.96 * c.beta_60_se, 2)}</span>}
                    </td>
                    <td className={`px-2 text-right ${c.sps_change_63 != null && c.sps_change_63 < 0 ? "text-high" : ""}`}>
                      {c.sps_change_63 == null ? "–" : pct(Math.exp(c.sps_change_63) - 1)}
                    </td>
                    <td className="px-2 pr-4 sm:pr-0">
                      <Sparkline points={sparklines[c.ticker] ?? []} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-muted">
          ✓ = validated against later drawdowns. Faded cells use an input more than {STALE_DAYS} days old (hover for the date). SOL vs
          cost is n/a when fewer than half of the SOL bought has a disclosed price and no filing reports the cost. Holdings marked
          10-Q come from the latest SEC filing because CoinGecko&apos;s balance is older. The cover price has not been validated:
          the sample has no defaults, so it is shown as a structural measure.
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
