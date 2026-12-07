import Link from "next/link";
import { notFound } from "next/navigation";
import { NoData } from "@/components/no-data";
import { ScenarioExplorer } from "@/components/scenario-explorer";
import { TimeChart, type ChartLine, type ChartMarker } from "@/components/time-chart";
import { Card, CohortTag, ComponentBars, RiskBadge, Stat } from "@/components/ui";
import { getCompany, getCompanyForecast, getTickers, type SeriesPoint } from "@/lib/data";
import { COST_SOURCE, costPosition, num, pct, ratio, rhoText, sol, usd, usdCompact } from "@/lib/format";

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
  const { info, latest, series, transactions, validation, filings, build } = data;
  const adopted = build?.risk_version ?? null;
  const check = (m: string) => validation.find((r) => r.measure === m && r.target === "maxdd_20");
  const noteFor = (m: string) => {
    const r = check(m);
    if (!r || r.rho == null) return "not validated";
    return `${r.passes ? "✓ " : ""}ρ ${rhoText(r.rho)}`;
  };
  const netCash = latest.net_claims != null && latest.net_claims <= 0;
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
      title: "SOL vs average cost and cover price",
      subtitle: "Cover price: the SOL price at which the SOL held equals debt + preferred − cash",
      format: "usd",
      lines: [
        { name: "SOL", color: "--accent", points: pick(series, "sol") },
        { name: "Average cost", color: "--accent-3", points: pick(series, "avg_cost"), step: true },
        { name: "Cover price", color: "--high", points: pick(series, "cover_px"), step: true, dashed: true },
      ],
    },
    {
      title: "Sensitivity to SOL",
      subtitle: "60-session β with its 95% interval, and EV ÷ market cap: the β implied by the balance sheet if mNAV (EV) stayed constant",
      format: "ratio",
      baseline: 1,
      lines: [
        { name: "β60", color: "--accent", points: pick(series, "beta_60") },
        { name: "95% interval", color: "--accent", points: pick(series, "beta_lo"), dashed: true },
        { name: " ", color: "--accent", points: pick(series, "beta_hi"), dashed: true },
        { name: "EV ÷ market cap", color: "--accent-3", points: pick(series, "equity_elasticity") },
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
          {adopted ? (
            <>
              <div className="text-xs uppercase tracking-wide text-muted">Risk score {adopted}</div>
              <div className="mt-1 text-3xl">
                <RiskBadge score={latest.risk_score} />
              </div>
            </>
          ) : (
            <>
              <div className="text-xs uppercase tracking-wide text-muted">SOL cover price</div>
              <div className={`mt-1 text-2xl font-semibold ${!netCash && latest.cover_margin != null && latest.cover_margin < 0 ? "text-high" : ""}`}>
                {latest.net_claims == null ? "–" : netCash ? "net cash" : usd(latest.cover_px, 2)}
              </div>
            </>
          )}
          <div className="mt-1 text-xs text-muted">as of {latest.session_date}</div>
        </div>
      </section>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <Stat
          label="SOL held"
          value={sol(latest.holdings)}
          hint={latest.holdings_as_of ? `${latest.holdings_source === "xbrl" ? "10-Q/10-K" : "CoinGecko"}, ${latest.holdings_as_of}` : undefined}
        />
        <Stat label="SOL value" value={usdCompact(latest.nav)} hint={`at ${usd(latest.sol)}`} />
        <Stat label="mNAV (EV)" value={ratio(latest.mnav)} hint={`market cap only ${ratio(latest.mnav_mcap)}`} />
        <Stat label="Avg cost" value={usd(latest.avg_cost, 0)} hint={latest.cost_source ? `${COST_SOURCE[latest.cost_source] ?? latest.cost_source}${latest.cost_as_of ? `, ${latest.cost_as_of}` : ""}` : undefined} />
        <Stat
          label="SOL vs cost"
          value={costPosition(latest.cost_cushion, latest.unrealized_pct).text}
          hint={costPosition(latest.cost_cushion, latest.unrealized_pct).hint ?? "cost basis not reliable"}
        />
        <Stat
          label="Beta 60d"
          value={
            <>
              {num(latest.beta_60, 2)}
              {latest.beta_60_se != null && <span className="text-sm font-normal text-muted"> ±{num(1.96 * latest.beta_60_se, 2)}</span>}
            </>
          }
          hint={`shrunk ${num(latest.beta_60_shrunk, 2)} · downside ${num(latest.downside_beta_60, 2)}`}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {charts.map((c) => (
          <Card key={c.title} title={c.title} subtitle={c.subtitle}>
            <TimeChart lines={c.lines} markers={c.markers} baseline={c.baseline} format={c.format} />
          </Card>
        ))}
        <Card
          title="Risk components (weights v2a)"
          subtitle={
            <>
              0 = low, 100 = high, fixed bands. The note is each component&apos;s Spearman correlation with the next 20-session
              max drawdown across the core companies (negative = it anticipated drawdowns; ✓ = passed).{" "}
              {adopted ? `Composite ${adopted} adopted.` : "No composite passed, so none is shown."}{" "}
              <Link href="/methodology#validation" className="underline">
                Validation
              </Link>
            </>
          }
        >
          <ComponentBars
            parts={[
              { label: "Premium (mNAV)", score: latest.score_premium, weight: 30, note: noteFor("premium") },
              { label: "Solvency", score: latest.score_solvency, weight: 35, note: noteFor("solvency") },
              { label: "SOL per share", score: latest.score_dilution, weight: 20, note: noteFor("dilution") },
              { label: "Sensitivity (β)", score: latest.score_sensitivity, weight: 15, note: noteFor("market sensitivity") },
            ]}
          />
        </Card>
      </div>

      {fc && (
        <Card
          title="SOL scenarios, next 20 sessions"
          subtitle={
            <>
              Share-price quantiles conditioned on each SOL path, from the {fc.origin} close ({fc.model_ver}):{" "}
              {fc.model_ver.includes("+beta") ? "Chronos-2 averaged with a β line (last price + β × the SOL path)" : "Chronos-2"}. In the
              backtest these conditional forecasts are much more
              accurate when the SOL path is right than a random walk, so read them as &ldquo;if SOL does X&rdquo;, not as a
              prediction of SOL. See <Link href="/methodology#experiments" className="underline">Methodology</Link>.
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
            <dt className="mt-2 border-t border-border pt-1.5 text-muted">Net debt (debt + pref. − cash)</dt>
            <dd className="mt-2 border-t border-border pt-1.5 text-right">{usdCompact(latest.net_claims)}</dd>
            <dt className="text-muted">Net debt ÷ SOL value</dt>
            <dd className={`text-right ${latest.ltv != null && latest.ltv > 1 ? "font-medium text-high" : ""}`}>
              {latest.ltv == null ? "–" : netCash ? "net cash" : ratio(latest.ltv)}
            </dd>
            <dt className="text-muted">SOL cover price</dt>
            <dd className="text-right">
              {netCash ? "–" : usd(latest.cover_px, 2)}
              {!netCash && latest.cover_margin != null && (
                <span className="ml-1 text-xs text-muted">{latest.cover_margin < 0 ? "SOL is below it" : `reached at SOL ${pct(-latest.cover_margin)}`}</span>
              )}
            </dd>
            {latest.locked_share != null && latest.locked_share > 0 && (
              <>
                <dt className="text-muted">Locked SOL ({pct(latest.locked_share, 0, false)})</dt>
                <dd className="text-right">
                  {netCash ? "–" : <>cover {usd(latest.cover_px_liquid, 2)} with unlocked SOL only</>}
                </dd>
              </>
            )}
            <dt className="text-muted">EV ÷ market cap vs β60</dt>
            <dd className="text-right">
              {num(latest.equity_elasticity, 2)} vs {num(latest.beta_60, 2)}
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

        {filings.length > 0 && (
          <Card
            className="lg:col-span-2"
            title="What the filings say"
            subtitle="Quarter ends from SEC XBRL (CryptoAsset* tags) and 10-Q text. A filing cost is used only when the same filing counts the SOL it covers; each value counts from the session after the filing date."
          >
            <div className="-mx-4 overflow-x-auto sm:mx-0">
              <table className="w-full min-w-[40rem] text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted">
                    <th className="py-2 pl-4 pr-2 font-medium sm:pl-0">Quarter end</th>
                    <th className="px-2 font-medium text-right">SOL in filing</th>
                    <th className="px-2 font-medium text-right">CoinGecko</th>
                    <th className="px-2 font-medium text-right">Cost per SOL</th>
                    <th className="px-2 font-medium text-right">Locked</th>
                    <th className="px-2 pr-4 font-medium sm:pr-0">Filed</th>
                  </tr>
                </thead>
                <tbody>
                  {filings.map((q) => (
                    <tr key={q.period_end} className="border-b border-border/60 whitespace-nowrap last:border-0">
                      <td className="py-1.5 pl-4 pr-2 sm:pl-0">{q.period_end}</td>
                      <td className="px-2 text-right">{q.units_source === "xbrl" ? num(q.sol_units) : <span className="text-muted">not counted</span>}</td>
                      <td className={`px-2 text-right ${q.units_source === "xbrl" && q.cg_holdings && q.sol_units && Math.abs(q.sol_units / q.cg_holdings - 1) > 0.05 ? "text-medium" : "text-muted"}`}>
                        {num(q.cg_holdings)}
                      </td>
                      <td className="px-2 text-right">
                        {q.cost_per_sol == null ? (
                          <span className="text-muted">–</span>
                        ) : q.cost_usable ? (
                          <>
                            {usd(q.cost_per_sol, 2)}
                            {q.cost_source === "manual" && <span className="ml-1 text-xs text-muted">from text</span>}
                          </>
                        ) : (
                          <span className="text-muted" title="the filing does not count the SOL behind this cost">
                            not used
                          </span>
                        )}
                      </td>
                      <td className="px-2 text-right">{q.locked_share == null ? "–" : pct(q.locked_share, 0, false)}</td>
                      <td className="px-2 pr-4 text-xs text-muted sm:pr-0">
                        {q.source_url ? (
                          <a className="underline" href={q.source_url} target="_blank" rel="noreferrer">
                            {q.filed_at}
                          </a>
                        ) : (
                          q.filed_at
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
