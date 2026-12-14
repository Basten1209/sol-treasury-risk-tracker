import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { LineChart, RangeProvider, type ChartBand, type ChartMarker, type ChartRef, type ChartSeries, type Pt } from "@/components/chart";
import { NoData } from "@/components/no-data";
import { DecompositionChart } from "@/components/decomposition";
import { OutlookChart } from "@/components/outlook-chart";
import { Card, Status, CohortTag, RiskBadge, Stat, type Tone } from "@/components/kit";
import { getCompany, getOutlook, getTickers, type SeriesPoint } from "@/lib/data";
import { outlookCompanies, outlookFit, solHistory } from "@/lib/outlook-view";
import { bandLabel, coverRisk, drawdownBand } from "@/lib/evidence";
import { COST_SOURCE, ageDays, ageText, chance, costPosition, dateText, num, pct, ratio, rhoText, shortfall, sol, usd, usdCompact, type ValueFormat } from "@/lib/format";

const FALLBACK_TICKERS = ["FWDI", "DFDV", "UPXI", "HSDT"];

export async function generateStaticParams() {
  const tickers = await getTickers();
  return (tickers.length ? tickers : FALLBACK_TICKERS).map((ticker) => ({ ticker }));
}

export async function generateMetadata({ params }: PageProps<"/company/[ticker]">): Promise<Metadata> {
  const { ticker } = await params;
  const symbol = ticker.toUpperCase();
  return {
    title: symbol,
    description: `Track ${symbol}’s SOL holdings, mNAV and debt coverage. See how its share price could respond to changes in SOL.`,
  };
}

const pick = (series: SeriesPoint[], key: keyof SeriesPoint): Pt[] => series.map((p) => [p.t, p[key] as number | null]);

const ANNOUNCE_SOURCE: Record<string, string> = {
  source_url: "press release",
  periodic_report: "10-Q/10-K for that quarter",
  sec_filing: "first 8-K/6-K after",
  fixed_lag: "est. +10 weekdays",
  manual: "manual",
};

const FLAG_TEXT: Record<string, (v: unknown) => string> = {
  shares_age_days: (v) => `share count is ${ageText(Number(v))} old`,
  share_count_implausible: () => "market cap under 0.15× the SOL held: the share count still predates an issuance",
  cash_spent_on_sol: (v) => `$${(Number(v) / 1e6).toFixed(1)}M of SOL bought after the balance-sheet date is taken out of its cash`,
  sol_bought_beyond_cash: (v) =>
    `of that, $${(Number(v) / 1e6).toFixed(1)}M is more than the cash it reported: paid with new shares or debt that no filing shows yet, so net debt and the cover price may be understated`,
  shares_predate_raise: () => "holdings grew more than 3x since the latest share count: market cap and mNAV not computed",
  bs_age_days: (v) => `balance sheet is ${ageText(Number(v))} old`,
  bs_stale: () => "balance sheet older than two quarters: EV not computed",
  bs_currency: (v) => `balance sheet reported in ${v}: EV not computed`,
  cost_age_days: (v) => `cost basis last updated ${ageText(Number(v))} ago`,
  cost_coverage: (v) => `only ${Math.round(Number(v) * 100)}% of SOL bought has a disclosed price`,
  bs_missing_tags: (v) => `no XBRL value this quarter for ${(v as string[]).join(", ")} (counted as 0)`,
  manual_carried_from: (v) => `includes a balance-sheet item entered by hand for ${v} and carried forward: re-check it against the latest filing`,
  mnav_out_of_range: (v) => `mNAV ${v} outside 0.05–20, hidden`,
  ev_nonpositive: () => "cash exceeds market cap plus debt: EV ≤ 0",
  price_missing: () => "no equity price for this session",
  sol_missing: () => "no SOL price within an hour of the close",
  cg_m_nav: (v) => `CoinGecko's own m_nav: ${v} (different definition, reference only)`,
};

type ChartSpec = {
  title: string;
  subtitle: string;
  series: ChartSeries[];
  bands?: ChartBand[];
  refs?: ChartRef[];
  markers?: ChartMarker[];
  format: ValueFormat;
  log?: boolean;
};

export default async function CompanyPage({ params }: PageProps<"/company/[ticker]">) {
  const { ticker } = await params;
  const data = await getCompany(ticker.toUpperCase());
  if (data === null) {
    if ((await getTickers()).length === 0) return <NoData />;
    notFound();
  }
  const { info, latest, series, transactions, validation, filings, build, stats } = data;
  const risk = coverRisk(stats.cover_risk, info.ticker);
  const band = latest.holdings ? drawdownBand(stats.mnav_drawdowns, "mNAV (market cap)", latest.mnav_mcap) : null;
  const adopted = build?.risk_version ?? null;
  const check = (m: string) => validation.find((r) => r.measure === m && r.target === "maxdd_20");
  /** What the drawdown test says about a measure, as a label. */
  const evidence = (m: string, structural = false) => {
    const r = check(m);
    if (structural) return <Status title="The sample has no default, so this cannot be tested against outcomes">structural, not testable yet</Status>;
    if (!r || r.rho == null) return <Status>not tested</Status>;
    if (r.passes)
      return (
        <Status tone="accent" title={`Spearman with the next 20-session max drawdown ${rhoText(r.rho, r.ci_lo, r.ci_hi)}`}>
          anticipated drawdowns · ρ {rhoText(r.rho)}
        </Status>
      );
    return <Status title={`Spearman with the next 20-session max drawdown ${rhoText(r.rho, r.ci_lo, r.ci_hi)}`}>no signal in this sample · ρ {rhoText(r.rho)}</Status>;
  };
  const hasDebt = latest.net_claims != null && latest.net_claims > 0 && latest.cover_px != null;
  const netCash = latest.net_claims != null && latest.net_claims <= 0;
  const below = hasDebt && latest.cover_margin != null && latest.cover_margin < 0;
  const coverTone: Tone = below ? "critical" : hasDebt && latest.cover_margin != null && latest.cover_margin < 0.3 ? "warning" : netCash ? "good" : "neutral";
  const cp = latest.holdings === 0 ? { text: "sold all", tone: "none" as const, hint: "no SOL left" } : costPosition(latest.cost_cushion, latest.unrealized_pct);
  const spsChange = latest.sps_change_63 == null ? null : Math.exp(latest.sps_change_63) - 1;
  const outlook = await getOutlook();
  const oc = outlook ? outlookCompanies(outlook, [info.ticker])[0] : undefined;
  const benchEnd = oc?.paths.benchmark?.at(-1);
  const markers: ChartMarker[] = transactions.filter((t) => t.tx_date >= (series[0]?.t ?? "")).map((t) => ({ time: t.tx_date, kind: t.type }));
  const lastT = series[series.length - 1]?.t ?? latest.session_date;
  const wideBeta = series.some((p) => p.equity_elasticity != null && p.equity_elasticity > 3);

  const charts: ChartSpec[] = [
    {
      title: "mNAV: what the market pays for the SOL",
      subtitle: `Market cap ÷ value of the SOL held, and the same with net debt added (enterprise value), on a log scale. Above 1× on EV the company is valued above its SOL; the gap between the lines is net debt.${
        band?.maxdd_20.p50 != null
          ? ` When market-cap mNAV was ${bandLabel(band)}, as now, the median maximum drawdown over the next 20 sessions was ${pct(band.maxdd_20.p50)} across the core companies.`
          : ""
      }`,
      format: "ratio",
      log: true,
      refs: [{ value: 1, label: "parity" }],
      series: [
        { name: "mNAV (market cap)", color: "--sol", points: pick(series, "mnav_mcap") },
        { name: "mNAV (EV)", color: "--foreground", points: pick(series, "mnav"), width: 1.5 },
      ],
    },
    {
      title: "SOL against the cover price and the average cost",
      subtitle: hasDebt
        ? "Cover price: the SOL price at which the SOL held equals debt + preferred − cash. In the shaded zone the SOL would not repay net debt."
        : netCash
          ? "This company has no net debt, so it has no cover price. Average cost is what it paid per SOL."
          : "No balance sheet in US dollars is available, so no cover price is computed. Average cost is what it paid per SOL.",
      format: "usd",
      series: [
        { name: "SOL at the US close", color: "--sol", points: pick(series, "sol") },
        { name: "Average cost", color: "--chart-3", points: pick(series, "avg_cost"), step: true, width: 1.5 },
        ...(series.some((p) => p.cover_px != null)
          ? [{ name: "Cover price", color: "--high", points: pick(series, "cover_px"), step: true, dashed: true, width: 1.5, fillBelow: true }]
          : []),
      ],
    },
    {
      title: "Share price against SOL per share",
      subtitle: "Close (as traded), the SOL held per share at the SOL price, and enterprise value per share",
      format: "usd",
      series: [
        { name: "Share price", color: "--foreground", points: pick(series, "close") },
        { name: "SOL value per share", color: "--sol", points: pick(series, "nav_ps") },
        { name: "EV per share", color: "--muted-foreground", points: pick(series, "ev_ps"), dashed: true, width: 1.5 },
      ],
    },
    {
      title: "SOL holdings",
      subtitle: "Counted from the session after each announcement or filing",
      format: "sol",
      markers,
      series: [{ name: "SOL held", color: "--chart-2", points: pick(series, "holdings"), step: true }],
    },
    {
      title: "Sensitivity to SOL",
      subtitle: `60-session β with its 95% interval, against EV ÷ market cap: the β the balance sheet implies if mNAV (EV) stayed constant${wideBeta ? " (log scale)" : ""}.`,
      format: "plain",
      log: wideBeta,
      refs: [{ value: 1, label: "β = 1" }],
      bands: [{ name: "95% interval", color: "--sol", lo: pick(series, "beta_lo"), hi: pick(series, "beta_hi") }],
      series: [
        { name: "β60", color: "--sol", points: pick(series, "beta_60") },
        { name: "EV ÷ market cap", color: "--chart-3", points: pick(series, "equity_elasticity"), width: 1.5 },
      ],
    },
  ];
  const flags = Object.entries(latest.flags ?? {}).filter(([k]) => k in FLAG_TEXT);
  const lastSale = transactions.find((t) => t.type === "sell");
  const holdingsAge = ageDays(latest.holdings_as_of, latest.session_date);
  const beyondCash = typeof latest.flags?.sol_bought_beyond_cash === "number" ? latest.flags.sol_bought_beyond_cash : null;
  const readings: { label: string; reading: ReactNode; text: ReactNode; chip: ReactNode }[] = [
    {
      label: "Valuation: mNAV on market cap",
      reading: (
        <>
          {ratio(latest.mnav_mcap)}{" "}
          <span className="text-sm font-normal text-muted-foreground">· {latest.mnav == null ? "no enterprise value" : `${ratio(latest.mnav)} with net debt (EV)`}</span>
        </>
      ),
      text:
        band?.maxdd_20.p50 != null
          ? `When it was ${bandLabel(band)}, the median maximum drawdown over the next 20 sessions was ${pct(band.maxdd_20.p50)} (middle half ${pct(band.maxdd_20.p25)} to ${pct(band.maxdd_20.p75)}; ${band.maxdd_20.n} sessions of the core companies).`
          : "No history at this level to compare with.",
      chip: evidence("mNAV (market cap)"),
    },
    {
      label: "Leverage: SOL against the cover price",
      reading: netCash ? "Net cash" : !hasDebt || latest.cover_margin == null ? "–" : below ? `SOL ${pct(shortfall(latest.cover_margin), 0, false)} under ${usd(latest.cover_px, 2)}` : `${usd(latest.cover_px, 2)} · SOL ${pct(-latest.cover_margin)} away`,
      text: netCash
        ? "Cash exceeds debt and preferred stock, so no SOL price leaves the SOL short of them."
        : risk
          ? `SOL has ${below ? "risen" : "fallen"} that far within 4 weeks ${chance(risk.cover["28"].p)} of the time and within 12 weeks ${chance(risk.cover["84"].p)}, at today's volatility.`
          : "Balance sheet not usable.",
      chip: evidence("solvency", true),
    },
    {
      label: "Dilution: SOL per share over 3 months",
      reading: pct(spsChange),
      text: spsChange == null ? "Share count not comparable over the period." : spsChange < 0 ? "Issuance outpaced SOL purchases: each share now stands for less SOL." : "SOL grew at least as fast as the share count.",
      chip: evidence("dilution"),
    },
    {
      label: "Sensitivity: β to SOL over 60 sessions",
      reading: (
        <>
          {num(latest.beta_60, 2)}
          {latest.beta_60_se != null && <span className="text-sm font-normal text-muted-foreground"> ±{num(1.96 * latest.beta_60_se, 2)}</span>}
        </>
      ),
      text:
        latest.equity_elasticity == null
          ? "No enterprise value to compare with."
          : `${latest.corr_60 == null ? "" : `SOL explained ${Math.round(latest.corr_60 ** 2 * 100)}% of the stock's daily variance over those sessions (R²). `}The balance sheet alone would imply a β of ${num(latest.equity_elasticity, 2)} (EV ÷ market cap)${latest.equity_elasticity > 2 * (latest.beta_60 ?? 1) ? ": the market does not treat the debt as fixed" : ""}. A constant 1 has predicted next quarter's β better than the measured value.`,
      chip: evidence("market sensitivity"),
    },
  ];

  return (
    <div className="space-y-6">
      <section>
        <Link href="/" className="text-xs text-muted-foreground hover:underline">
          ← Overview
        </Link>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="flex items-center gap-3 text-xl">
            <h1>{info.name} <span className="font-mono text-xl text-muted-foreground">{info.ticker}</span></h1>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="figure">{usd(latest.close)}</span>
            <span className="text-sm text-muted-foreground">US close · {dateText(latest.session_date)}</span>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <CohortTag cohort={info.cohort} />
          <span>{info.exchange}</span>
          <span>first SOL purchase {dateText(info.pivot_date)}</span>
          {info.cik && (
            <a className="underline" target="_blank" rel="noreferrer" href={`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${info.cik}`}>
              SEC filings
            </a>
          )}
          {info.xstock_symbol && <span>xStock {info.xstock_symbol}</span>}
          {info.lst_symbol && <span>LST {info.lst_symbol}</span>}
          {adopted && (
            <span className="inline-flex items-center gap-1">
              Risk score {adopted} <RiskBadge score={latest.risk_score} />
            </span>
          )}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="SOL beta · 60 sessions"
          value={
            <>
              {ratio(latest.beta_60)}
              {latest.beta_60_se != null && <span className="text-sm font-normal text-muted-foreground"> ±{num(1.96 * latest.beta_60_se, 2)}</span>}
            </>
          }
          hint={`${latest.corr_60 == null ? "" : `SOL explains ${Math.round(latest.corr_60 ** 2 * 100)}% of its daily moves · `}balance sheet implies ${ratio(latest.equity_elasticity, 1)}`}
        />
        <Stat
          tone="accent"
          label="mNAV on market cap"
          value={
            <>
              {ratio(latest.mnav_mcap)} <span className="text-sm font-normal text-muted-foreground">{latest.mnav == null ? "" : `· ${ratio(latest.mnav)} with net debt`}</span>
            </>
          }
          hint={
            band?.maxdd_20.p50 != null
              ? `At ${bandLabel(band)} the median 20-session max drawdown that followed was ${pct(band.maxdd_20.p50)}`
              : latest.mnav == null
                ? "no enterprise value without a balance sheet"
                : "no history at this level"
          }
        />
        <Stat
          tone={coverTone}
          label="Debt coverage"
          value={latest.net_claims == null ? "–" : netCash ? "Net cash" : `Cover ${usd(latest.cover_px)}`}
          hint={
            latest.net_claims == null
              ? "no usable balance sheet"
              : netCash
                ? "cash exceeds debt and preferred: no SOL price leaves it short"
                : `${below ? `SOL at ${usd(latest.sol)} is ${pct(shortfall(latest.cover_margin as number), 0, false)} under it` : `SOL at ${usd(latest.sol)} is ${pct(-(latest.cover_margin as number))} away`}${
                    risk?.cover["84"].p != null ? ` · SOL has ${below ? "risen" : "fallen"} that far within 12 weeks ${chance(risk.cover["84"].p)} of the time` : ""
                  }`
          }
        />
        <Stat
          label="Benchmark · 20 sessions"
          value={
            benchEnd && oc ? (
              <>
                {usd(benchEnd.px, 2)} <span className="text-sm font-normal text-muted-foreground">{pct(benchEnd.px / oc.close - 1)}</span>
              </>
            ) : (
              "–"
            )
          }
          hint={benchEnd ? `SOL ${usd(benchEnd.sol)} by ${dateText(benchEnd.t)}, the last year's drift; a stated path, not a forecast of SOL` : "no benchmark for this session"}
        />
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
        <span>
          <span className="font-medium text-foreground">{sol(latest.holdings)}</span> held ({usdCompact(latest.nav)}
          {latest.holdings_as_of ? `, ${latest.holdings_source === "xbrl" ? "10-Q/10-K" : "CoinGecko"} ${dateText(latest.holdings_as_of)}` : ""}
          {holdingsAge != null && holdingsAge > 120 ? `, ${ageText(holdingsAge)} old` : ""})
        </span>
        <span>
          SOL vs average cost <span className="font-medium text-foreground">{cp.tone === "none" ? cp.text : pct(latest.unrealized_pct)}</span>
          {latest.avg_cost != null && ` (paid ${usd(latest.avg_cost, 0)}, ${COST_SOURCE[latest.cost_source ?? ""] ?? latest.cost_source})`}
        </span>
        <span>
          SOL per share, 3 months <span className="font-medium text-foreground">{pct(spsChange)}</span>
        </span>
      </div>

      {outlook && oc && (
        <Card
          eyebrow={`20-session scenarios · ${dateText(outlook.origin)} close`}
          title={`How ${info.ticker} responds to SOL`}
          subtitle={
            <>
              {outlook.fit && "The benchmark extends SOL’s average drift over the past year. "}
              Compare the share price if SOL rises or falls 20%.{" "}
              <Link href="/stress" className="underline">
                Every SOL path
              </Link>
            </>
          }
          action={<span className="font-mono">{outlook.modelVer}</span>}
        >
          <OutlookChart origin={outlook.origin} sol0={outlook.sol0} solHistory={solHistory(outlook)} companies={[oc]} fixed fit={outlookFit(outlook)} backtest={outlook.backtest} />
        </Card>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        {outlook?.history[info.ticker] && (
          <Card
            eyebrow="What is mNAV doing?"
            title="What moved the share price"
            subtitle="Share price = SOL price × SOL per share × mNAV, exactly, so its change splits into the three. When mNAV falls with SOL the stock falls more than SOL: that is the leverage."
          >
            <DecompositionChart companies={[{ ticker: info.ticker, points: outlook.history[info.ticker] }]} periods />
          </Card>
        )}
        <Card
          eyebrow="Risky or safe?"
          title="Four readings, and what the tests say about each"
          subtitle={
            <>
              Each measure was tested against the maximum drawdown of the next 20 sessions across the core companies.{" "}
              {adopted ? `Composite score ${adopted} passed and is shown above.` : "No composite score passed, so none is shown."}{" "}
              <Link href="/methodology#validation" className="underline">
                Validation
              </Link>
            </>
          }
        >
          {!latest.holdings && (
            <p className="mb-3 border-l-2 border-sol pl-4 text-sm leading-relaxed">
              {info.name} holds no SOL as of this session{lastSale ? ` (last sale ${dateText(lastSale.tx_date)})` : ""}. It stays on the dashboard so
              that the sample is not limited to companies that kept their treasury; the readings below no longer apply.
            </p>
          )}
          <dl className={`divide-y divide-border/70 ${latest.holdings ? "" : "opacity-50"}`}>
            {readings.map((r) => (
              <div key={r.label} className="py-3 first:pt-0 last:pb-0">
                <dt className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <span className="text-xs font-medium text-muted-foreground">{r.label}</span>
                  {r.chip}
                </dt>
                <dd className="mt-1">
                  <div className="text-base font-semibold">{r.reading}</div>
                  <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{r.text}</p>
                </dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>

      <RangeProvider anchor={lastT} label={`History from the first SOL purchase (${dateText(info.pivot_date)}); every point uses only what was public at that close.`}>
        <div className="grid gap-4 lg:grid-cols-2">
          {charts.map((c, i) => (
            <Card key={c.title} title={c.title} subtitle={c.subtitle} className={i === charts.length - 1 && charts.length % 2 ? "lg:col-span-2" : ""}>
              <LineChart ranged series={c.series} bands={c.bands} refs={c.refs} markers={c.markers} format={c.format} log={c.log} />
            </Card>
          ))}
        </div>
      </RangeProvider>

      <div className="grid gap-4 lg:grid-cols-[1fr_1.7fr]">
        <Card title="Enterprise value and net debt" subtitle={latest.bs_as_of ? `Balance sheet as of ${dateText(latest.bs_as_of)} (carrying amounts)` : "No usable balance sheet"}>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm tabular-nums">
            <dt className="text-muted-foreground">Market cap</dt>
            <dd className="text-right">{usdCompact(latest.market_cap)}</dd>
            <dt className="text-muted-foreground">+ Debt</dt>
            <dd className="text-right">{usdCompact(latest.debt)}</dd>
            <dt className="text-muted-foreground">+ Preferred</dt>
            <dd className="text-right">{usdCompact(latest.preferred)}</dd>
            <dt className="text-muted-foreground">− Cash</dt>
            <dd className="text-right">{usdCompact(latest.cash)}</dd>
            <dt className="border-t border-border pt-1.5 font-medium">Enterprise value</dt>
            <dd className="border-t border-border pt-1.5 text-right font-medium">{usdCompact(latest.ev)}</dd>
            <dt className="text-muted-foreground">÷ SOL value</dt>
            <dd className="text-right">{usdCompact(latest.nav)}</dd>
            <dt className="font-medium">= mNAV (EV)</dt>
            <dd className="text-right font-medium">{ratio(latest.mnav)}</dd>

            <dt className="mt-3 border-t border-border pt-2 text-muted-foreground">Net debt (debt + preferred − cash)</dt>
            <dd className="mt-3 border-t border-border pt-2 text-right">{usdCompact(latest.net_claims)}</dd>
            <dt className="text-muted-foreground">÷ SOL held</dt>
            <dd className="text-right">{sol(latest.holdings)}</dd>
            <dt className="font-medium">= Cover price</dt>
            <dd className={`text-right font-medium ${below ? "text-high" : ""}`}>{latest.net_claims == null ? "–" : netCash ? "net cash" : usd(latest.cover_px, 2)}</dd>
            {beyondCash != null && latest.net_claims != null && latest.holdings ? (
              <>
                <dt className="text-muted-foreground" title="SOL bought since the balance sheet beyond the cash it showed. If that was borrowed rather than raised by selling shares, net debt is higher by this amount.">
                  if the {usdCompact(beyondCash)} of SOL bought since was borrowed
                </dt>
                <dd className="text-right text-medium">up to {usd((Math.max(latest.net_claims, 0) + beyondCash) / latest.holdings, 2)}</dd>
              </>
            ) : null}
            {hasDebt && latest.locked_share != null && latest.locked_share > 0 && (
              <>
                <dt className="text-muted-foreground">with unlocked SOL only ({pct(1 - latest.locked_share, 0, false)})</dt>
                <dd className="text-right">{usd(latest.cover_px_liquid, 2)}</dd>
              </>
            )}
            {risk && (
              <>
                <dt className="text-muted-foreground">
                  SOL has {risk.cover.direction === "recover" ? "risen" : "fallen"} that far within 4 / 12 weeks
                  <Link href="/methodology#cover-risk" className="ml-1 underline">
                    how
                  </Link>
                </dt>
                <dd className="text-right">
                  {chance(risk.cover["28"].p)} / {chance(risk.cover["84"].p)}
                </dd>
                {risk.cover_liquid && (
                  <>
                    <dt className="text-muted-foreground">same, to the unlocked-SOL cover price</dt>
                    <dd className="text-right">
                      {chance(risk.cover_liquid["28"].p)} / {chance(risk.cover_liquid["84"].p)}
                    </dd>
                  </>
                )}
              </>
            )}
            <dt className="text-muted-foreground">Net debt ÷ SOL value</dt>
            <dd className={`text-right ${latest.ltv != null && latest.ltv > 1 ? "font-medium text-high" : ""}`}>{latest.ltv == null ? "–" : netCash ? "net cash" : ratio(latest.ltv)}</dd>

            <dt className="mt-3 border-t border-border pt-2 text-muted-foreground">Shares</dt>
            <dd className="mt-3 border-t border-border pt-2 text-right">{num(latest.shares)}</dd>
            <dt className="text-muted-foreground">EV ÷ market cap (implied β) vs β60</dt>
            <dd className="text-right">
              {num(latest.equity_elasticity, 2)} vs {num(latest.beta_60, 2)}
            </dd>
          </dl>
          <p className="mt-2 text-xs text-muted-foreground">
            Shares from {latest.shares_source ?? "–"}, {dateText(latest.shares_as_of)}.
          </p>
          {flags.length > 0 && (
            <div className="mt-3 border-t border-border pt-3">
              <div className="text-xs font-medium">Data notes</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                {flags.map(([k, v]) => (
                  <li key={k}>{FLAG_TEXT[k](v)}</li>
                ))}
              </ul>
            </div>
          )}
        </Card>

        <Card title="Purchases and sales" subtitle="From CoinGecko's transaction history. Each one counts from the session after its announcement.">
          <div className="max-h-[26rem] overflow-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <thead className="sticky top-0 bg-card">
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pl-4 pr-2 font-medium sm:pl-0">Date</th>
                  <th className="px-2 text-right font-medium">Change (SOL)</th>
                  <th className="px-2 text-right font-medium">Balance</th>
                  <th className="px-2 text-right font-medium">Price</th>
                  <th className="px-2 pr-4 font-medium sm:pr-0">Known to the market</th>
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
                    <td className="px-2 text-right">
                      <span aria-hidden className={`mr-1 text-[9px] ${t.type === "sell" ? "text-high" : "text-low"}`}>
                        {t.type === "sell" ? "▼" : "▲"}
                      </span>
                      {t.holding_net_change > 0 ? "+" : ""}
                      {num(t.holding_net_change)}
                    </td>
                    <td className="px-2 text-right">
                      {num(t.holding_balance)}
                      {t.unattributed_change != null && Math.abs(t.unattributed_change) > 100 && (
                        <div className="text-xs text-medium" title="The balance moved more than the reported change">
                          {t.unattributed_change > 0 ? "+" : ""}
                          {num(t.unattributed_change)} unexplained
                        </div>
                      )}
                    </td>
                    <td className="px-2 text-right">{t.value_usd ? usd(t.value_usd / Math.abs(t.holding_net_change), 2) : <span className="text-muted-foreground">not disclosed</span>}</td>
                    <td className="px-2 pr-4 text-xs text-muted-foreground sm:pr-0">
                      {t.announced_date_source === "fixed_lag" && t.first_seen && t.announced_date && t.first_seen <= t.announced_date
                        ? `${t.first_seen} · first listed by CoinGecko`
                        : `${t.announced_date} · ${ANNOUNCE_SOURCE[t.announced_date_source ?? ""] ?? "unknown"}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        {filings.length > 0 && (
          <Card
            id="filings"
            className="scroll-mt-20 lg:col-span-2"
            title="What the filings say"
            subtitle="Quarter ends from SEC XBRL (CryptoAsset* tags) and 10-Q text. A filing cost is used only when the same filing counts the SOL it covers; each value counts from the session after the filing date."
          >
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="py-2 pl-4 pr-2 font-medium sm:pl-0">Quarter end</th>
                    <th className="px-2 text-right font-medium">SOL in filing</th>
                    <th className="px-2 text-right font-medium">CoinGecko</th>
                    <th className="px-2 text-right font-medium">Cost per SOL</th>
                    <th className="px-2 text-right font-medium">Locked</th>
                    <th className="px-2 pr-4 font-medium sm:pr-0">Filed</th>
                  </tr>
                </thead>
                <tbody>
                  {filings.map((q) => {
                    const differs = q.units_source === "xbrl" && q.cg_holdings && q.sol_units && Math.abs(q.sol_units / q.cg_holdings - 1) > 0.05;
                    return (
                      <tr key={q.period_end} className="border-b border-border/60 whitespace-nowrap last:border-0">
                        <td className="py-1.5 pl-4 pr-2 sm:pl-0">{q.period_end}</td>
                        <td className="px-2 text-right">{q.units_source === "xbrl" ? num(q.sol_units) : <span className="text-muted-foreground">not counted</span>}</td>
                        <td className="px-2 text-right text-muted-foreground" title={differs ? "CoinGecko's balance differs from the filing by more than 5%" : undefined}>
                          {num(q.cg_holdings)}
                          {differs && <span className="ml-1 text-medium">◆</span>}
                        </td>
                        <td className="px-2 text-right">
                          {q.cost_per_sol == null ? (
                            <span className="text-muted-foreground">–</span>
                          ) : q.cost_usable ? (
                            <>
                              {usd(q.cost_per_sol, 2)}
                              {q.cost_source === "manual" && <span className="ml-1 text-xs text-muted-foreground">from text</span>}
                            </>
                          ) : (
                            <span className="text-muted-foreground" title="the filing does not count the SOL behind this cost">
                              not used
                            </span>
                          )}
                        </td>
                        <td className="px-2 text-right">{q.locked_share == null ? "–" : pct(q.locked_share, 0, false)}</td>
                        <td className="px-2 pr-4 text-xs text-muted-foreground sm:pr-0">
                          {q.source_url ? (
                            <a className="underline" href={q.source_url} target="_blank" rel="noreferrer">
                              {q.filed_at}
                            </a>
                          ) : (
                            q.filed_at
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">◆ CoinGecko&apos;s balance differs from the filing by more than 5%; the filing is used.</p>
          </Card>
        )}
      </div>
    </div>
  );
}
