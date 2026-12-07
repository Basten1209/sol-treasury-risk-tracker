import Link from "next/link";
import { notFound } from "next/navigation";
import { NoData } from "@/components/no-data";
import { ScenarioExplorer } from "@/components/scenario-explorer";
import { TimeChart, type ChartLine, type ChartMarker } from "@/components/time-chart";
import { Card, CohortTag, ComponentBars, RiskBadge, Stat } from "@/components/ui";
import { getCompany, getCompanyForecast, getTickers, type SeriesPoint } from "@/lib/data";
import { costPosition, num, ratio, sol, usd, usdCompact } from "@/lib/format";

const FALLBACK_TICKERS = ["FWDI", "DFDV", "UPXI", "HSDT"];

export async function generateStaticParams() {
  const tickers = await getTickers();
  return (tickers.length ? tickers : FALLBACK_TICKERS).map((ticker) => ({ ticker }));
}

const pick = (series: SeriesPoint[], key: keyof SeriesPoint): [string, number | null][] =>
  series.map((p) => [p.t, p[key] as number | null]);

const ANNOUNCE_SOURCE: Record<string, string> = {
  source_url: "press release date",
  sec_filing: "first 8-K/6-K after the purchase",
  fixed_lag: "purchase date + 10 weekdays",
  manual: "manual",
};

const FLAG_TEXT: Record<string, (v: unknown) => string> = {
  shares_age_days: (v) => `share count is ${v} days old`,
  share_count_implausible: () => "market cap under 0.15× the SOL held: the share count still predates an issuance",
  cash_spent_on_sol: (v) => `cash reduced by $${(Number(v) / 1e6).toFixed(1)}M spent on SOL after the balance-sheet date`,
  shares_predate_raise: () => "holdings grew more than 3x since the latest share count: market cap and mNAV not computed",
  bs_age_days: (v) => `balance sheet is ${v} days old`,
  bs_stale: () => "balance sheet older than two quarters: EV not computed",
  bs_currency: (v) => `balance sheet reported in ${v}: EV not computed`,
  cost_age_days: (v) => `cost basis last updated ${v} days ago`,
  cost_coverage: (v) => `only ${Math.round(Number(v) * 100)}% of SOL bought has a disclosed price`,
  bs_missing_tags: (v) => `no XBRL value this quarter for ${(v as string[]).join(", ")} (counted as 0)`,
  mnav_out_of_range: (v) => `mNAV ${v} outside 0.05–20, hidden`,
  ev_nonpositive: () => "cash exceeds market cap plus debt: EV ≤ 0",
  price_missing: () => "no equity price for this session",
  sol_missing: () => "no SOL price within an hour of the close",
  cg_m_nav: (v) => `CoinGecko's own m_nav: ${v} (different definition, reference only)`,
};

export default async function CompanyPage({ params }: PageProps<"/company/[ticker]">) {
  const { ticker } = await params;
  const data = await getCompany(ticker.toUpperCase());
  if (data === null) {
    if ((await getTickers()).length === 0) return <NoData />;
    notFound();
  }
  const { info, latest, series, transactions } = data;
  const fc = await getCompanyForecast(info.ticker);
  const markers: ChartMarker[] = transactions
    .filter((t) => t.tx_date >= (series[0]?.t ?? ""))
    .map((t) => ({ time: t.tx_date, kind: t.type, text: t.type === "sell" ? "sell" : undefined }));
  const charts: { title: string; subtitle: string; lines: ChartLine[]; format: "usd" | "ratio" | "sol"; baseline?: number; markers?: ChartMarker[] }[] = [
    {
      title: "Share price vs SOL per share",
      subtitle: "Close (as traded) against the SOL NAV and the EV per share",
      format: "usd",
      lines: [
        { name: "Share price", color: "--foreground", points: pick(series, "close") },
        { name: "SOL NAV per share", color: "--accent", points: pick(series, "nav_ps") },
        { name: "EV per share", color: "--muted", points: pick(series, "ev_ps"), dashed: true },
      ],
    },
    {
      title: "mNAV",
      subtitle: "Below 1 the company trades under the value of its SOL",
      format: "ratio",
      baseline: 1,
      lines: [
        { name: "mNAV (EV)", color: "--accent", points: pick(series, "mnav") },
        { name: "mNAV (market cap)", color: "--muted", points: pick(series, "mnav_mcap"), dashed: true },
      ],
    },
    {
      title: "SOL holdings",
      subtitle: "As announced; arrows mark purchases and sales",
      format: "sol",
      markers,
      lines: [{ name: "SOL held", color: "--accent-2", points: pick(series, "holdings"), step: true }],
    },
    {
      title: "SOL vs average cost",
      subtitle: "SOL at the US close against the cost basis per SOL",
      format: "usd",
      lines: [
        { name: "SOL", color: "--accent", points: pick(series, "sol") },
        { name: "Average cost", color: "--accent-3", points: pick(series, "avg_cost"), step: true },
      ],
    },
    {
      title: "Leverage to SOL",
      subtitle: "60-session β of daily log returns, US close to US close",
      format: "ratio",
      baseline: 1,
      lines: [
        { name: "β60", color: "--accent", points: pick(series, "beta_60") },
        { name: "Downside β60", color: "--high", points: pick(series, "downside_beta_60"), dashed: true },
      ],
    },
  ];
  const flags = Object.entries(latest.flags ?? {}).filter(([k]) => k in FLAG_TEXT);

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <Link href="/" className="text-xs text-muted hover:underline">
            ← Overview
          </Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">
            {info.name} <span className="text-muted">· {info.ticker}</span>
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
            <CohortTag cohort={info.cohort} />
            <span>{info.exchange}</span>
            <span>first SOL purchase {info.pivot_date}</span>
            {info.cik && (
              <a className="underline" target="_blank" rel="noreferrer" href={`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${info.cik}`}>
                SEC filings
              </a>
            )}
            {info.xstock_symbol && <span>xStock {info.xstock_symbol}</span>}
            {info.lst_symbol && <span>LST {info.lst_symbol}</span>}
          </div>
        </div>
        <div className="text-right">
          <div className="text-xs uppercase tracking-wide text-muted">Risk score</div>
          <div className="mt-1 text-3xl">
            <RiskBadge score={latest.risk_score} />
          </div>
          <div className="mt-1 text-xs text-muted">as of {latest.session_date}</div>
        </div>
      </section>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <Stat label="SOL held" value={sol(latest.holdings)} hint={latest.holdings_as_of ? `since ${latest.holdings_as_of}` : undefined} />
        <Stat label="SOL value" value={usdCompact(latest.nav)} hint={`at ${usd(latest.sol)}`} />
        <Stat label="mNAV (EV)" value={ratio(latest.mnav)} hint={`market cap only ${ratio(latest.mnav_mcap)}`} />
        <Stat label="Avg cost" value={usd(latest.avg_cost, 0)} hint={latest.cost_source ?? undefined} />
        <Stat
          label="SOL vs cost"
          value={costPosition(latest.cost_cushion, latest.unrealized_pct).text}
          hint={costPosition(latest.cost_cushion, latest.unrealized_pct).hint ?? "cost basis not reliable"}
        />
        <Stat label="Beta 60d / downside" value={`${num(latest.beta_60, 2)} / ${num(latest.downside_beta_60, 2)}`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {charts.map((c) => (
          <Card key={c.title} title={c.title} subtitle={c.subtitle}>
            <TimeChart lines={c.lines} markers={c.markers} baseline={c.baseline} format={c.format} />
          </Card>
        ))}
        <Card title="Risk components" subtitle="Fixed bands, weights v1. Forecast downside joins once forecasts are published.">
          <ComponentBars
            parts={[
              { label: "Cost cushion", score: latest.score_cushion, weight: 30 },
              { label: "Leverage (β)", score: latest.score_leverage, weight: 25 },
              { label: "mNAV gap", score: latest.score_mnav, weight: 15 },
              { label: "SOL per share", score: latest.score_dilution, weight: 15 },
              { label: "Forecast downside", score: latest.score_forecast, weight: 15 },
            ]}
          />
        </Card>
      </div>

      {fc && (
        <Card
          title="SOL scenarios, next 20 sessions"
          subtitle={
            <>
              Chronos-2 share-price quantiles conditioned on each SOL path, from the {fc.origin} close ({fc.model_ver}). In the
              backtest these conditional forecasts are much more accurate when the SOL path is right (oracle) than a random walk,
              so read them as &ldquo;if SOL does X&rdquo;, not as a prediction of SOL. See <Link href="/methodology" className="underline">Methodology</Link>.
            </>
          }
        >
          <ScenarioExplorer
            ticker={info.ticker}
            rows={fc.rows}
            history={fc.history}
            close={fc.close}
            sol={fc.sol}
            mnavNow={latest.mnav}
            origin={fc.origin}
          />
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_2fr]">
        <Card title="Enterprise value" subtitle={latest.bs_as_of ? `Balance sheet as of ${latest.bs_as_of} (carrying amounts)` : "No usable balance sheet"}>
          <dl className="grid grid-cols-[1fr_auto] gap-y-1.5 text-sm">
            <dt className="text-muted">Market cap</dt>
            <dd className="text-right">{usdCompact(latest.market_cap)}</dd>
            <dt className="text-muted">+ Debt</dt>
            <dd className="text-right">{usdCompact(latest.debt)}</dd>
            <dt className="text-muted">+ Preferred</dt>
            <dd className="text-right">{usdCompact(latest.preferred)}</dd>
            <dt className="text-muted">− Cash</dt>
            <dd className="text-right">{usdCompact(latest.cash)}</dd>
            <dt className="border-t border-border pt-1.5 font-medium">EV</dt>
            <dd className="border-t border-border pt-1.5 text-right font-medium">{usdCompact(latest.ev)}</dd>
            <dt className="text-muted">Shares</dt>
            <dd className="text-right">
              {num(latest.shares)} <span className="text-xs text-muted">({latest.shares_source}, {latest.shares_as_of})</span>
            </dd>
          </dl>
          {flags.length > 0 && (
            <ul className="mt-4 space-y-1 border-t border-border pt-3 text-xs text-muted">
              {flags.map(([k, v]) => (
                <li key={k}>• {FLAG_TEXT[k](v)}</li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Purchases and sales" subtitle="From CoinGecko's transaction history. Each one counts from the session after its announcement.">
          <div className="-mx-4 max-h-96 overflow-auto sm:mx-0">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="sticky top-0 bg-surface">
                <tr className="border-b border-border text-left text-xs text-muted">
                  <th className="py-2 pl-4 pr-2 font-medium sm:pl-0">Date</th>
                  <th className="px-2 font-medium text-right">Change</th>
                  <th className="px-2 font-medium text-right">Balance</th>
                  <th className="px-2 font-medium text-right">Price</th>
                  <th className="px-2 pr-4 font-medium sm:pr-0">Announced</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((t) => (
                  <tr key={`${t.tx_date}-${t.holding_balance}`} className="border-b border-border/60 whitespace-nowrap last:border-0">
                    <td className="py-1.5 pl-4 pr-2 sm:pl-0">
                      {t.source_url ? (
                        <a className="underline decoration-border underline-offset-2 hover:decoration-current" href={t.source_url} target="_blank" rel="noreferrer">
                          {t.tx_date}
                        </a>
                      ) : (
                        t.tx_date
                      )}
                    </td>
                    <td className={`px-2 text-right ${t.type === "sell" ? "text-high" : "text-low"}`}>
                      {t.holding_net_change > 0 ? "+" : ""}
                      {num(t.holding_net_change)}
                    </td>
                    <td className="px-2 text-right">
                      {num(t.holding_balance)}
                      {t.unattributed_change != null && Math.abs(t.unattributed_change) > 100 && (
                        <span className="ml-1 text-xs text-medium" title="balance moved more than the reported change">
                          ({t.unattributed_change > 0 ? "+" : ""}
                          {num(t.unattributed_change)} unexplained)
                        </span>
                      )}
                    </td>
                    <td className="px-2 text-right">{t.value_usd ? usd(t.value_usd / Math.abs(t.holding_net_change), 2) : <span className="text-muted">n/d</span>}</td>
                    <td className="px-2 pr-4 text-xs text-muted sm:pr-0">
                      {t.announced_date} · {ANNOUNCE_SOURCE[t.announced_date_source ?? ""] ?? "unknown"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </div>
  );
}
