import ArrowDownRight from "@carbon/icons-react/es/ArrowDownRight";
import ArrowUpRight from "@carbon/icons-react/es/ArrowUpRight";
import WarningAlt from "@carbon/icons-react/es/WarningAlt";
import type { Metadata, ResolvingMetadata } from "next";
import Link from "next/link";
import { AnswerTable, type AnswerRow } from "@/components/answer-table";
import { DecompositionChart } from "@/components/decomposition";
import { Card } from "@/components/kit";
import { NoData } from "@/components/no-data";
import { OutlookChart } from "@/components/outlook-chart";
import { Presenter } from "@/components/presenter";
import { RiskMap } from "@/components/risk-map";
import { SolCoverage, type CoverLine } from "@/components/sol-coverage";
import { StressPreview } from "@/components/stress-preview";
import { completeGrid } from "@/lib/brief";
import { getOutlook, getOverview, type CompanyRow } from "@/lib/data";
import { coverRisk, leadValuation } from "@/lib/evidence";
import { chance, dateText, num, pct, rhoText, sol, usd, usdCompact } from "@/lib/format";
import { readGrid } from "@/lib/outlook";
import { ago, drawdownBands, outlookCompanies, outlookFit, riskMapCompanies, solHistory } from "@/lib/outlook-view";

// Vercel can serve crawlers from /index. Keep shared links on the public root.
export async function generateMetadata(_props: PageProps<"/">, parent: ResolvingMetadata): Promise<Metadata> {
  const { openGraph } = await parent;
  return {
    alternates: { canonical: "/" },
    openGraph: { ...openGraph, url: "/" },
  };
}

/** Closest to (or furthest below) the cover price first, followed by net cash and missing data. */
function bySolvency(a: CompanyRow, b: CompanyRow) {
  const rank = (c: CompanyRow) => (c.net_claims == null ? 3 : c.net_claims <= 0 ? 2 : c.cover_margin == null ? 3 : 1);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (rank(a) === 1) return (a.cover_margin as number) - (b.cover_margin as number);
  return (b.nav ?? 0) - (a.nav ?? 0);
}

function coverage(c: CompanyRow, reach?: number | null): AnswerRow["status"] {
  if (c.net_claims != null && c.net_claims <= 0) {
    return { tone: "good", label: "Net cash", detail: "Cash covers debt and preferred stock" };
  }
  if (c.net_claims == null || c.cover_px == null || c.cover_margin == null) {
    return { tone: "neutral", label: "Unavailable", detail: "No usable cover price" };
  }
  const below = c.cover_margin < 0;
  const move = pct(-c.cover_margin);
  return {
    tone: below ? "critical" : c.cover_margin < 0.3 ? "warning" : "neutral",
    label: below ? "Below cover" : c.cover_margin === 0 ? "At cover" : `${pct(c.cover_margin, 0, false)} buffer`,
    detail: `${usd(c.cover_px)}${below ? ` (${move})` : ""}${reach != null ? ` · ${chance(reach)} in 12 weeks` : ""}`,
  };
}

export default async function Home() {
  const [data, outlook] = await Promise.all([getOverview(), getOutlook()]);
  if (!data || !data.companies.length) return <NoData />;
  const { build, holders, holdersFetchedAt, validation, stats } = data;
  const core = data.companies.filter((c) => c.cohort === "core").sort(bySolvency);
  const tickers = core.map((c) => c.ticker);
  const modeled = new Map(data.companies.map((c) => [c.cg_symbol, c.ticker]));
  const session = data.companies[0].session_date;
  const solClose = data.companies[0].sol;
  const warnings = build?.checks.filter((c) => !c.ok && c.severity === "warn") ?? [];
  const lead = leadValuation(validation);
  const cover = stats.cover_risk;
  const r2 = core.flatMap((c) => (c.corr_60 == null ? [] : [c.corr_60 ** 2]));
  const holding = holders.filter((h) => h.total_holdings > 0);
  const totalHeld = holding.reduce((s, h) => s + h.total_holdings, 0);
  const totalValue = holding.reduce((s, h) => s + (h.total_current_value_usd ?? 0), 0);

  // A newer set of closes can be published before its scenario run. Never combine dates.
  const current = outlook?.origin === session ? outlook : null;
  const rows: AnswerRow[] = core.map((c) => {
    const o = current?.companies[c.ticker];
    const hist = current?.history[c.ticker]?.map((p) => [p.t, p.mnav_mcap] as [string, number | null]) ?? data.sparklines[c.ticker] ?? [];
    const status = coverage(c, coverRisk(cover, c.ticker)?.cover["84"].p);
    const benchEnd = o?.paths.benchmark?.at(-1);
    const dn = o ? readGrid(o.grid, -0.2) : null;
    const up = o ? readGrid(o.grid, 0.2) : null;
    return {
      ticker: c.ticker,
      name: c.name,
      close: c.close,
      beta: c.beta_60,
      implied: c.equity_elasticity,
      mnav: c.mnav_mcap,
      mnavThen: ago(hist, 63)?.[1] ?? null,
      spark: hist.slice(-64),
      status,
      bench: o && benchEnd ? { px: benchEnd.px, move: benchEnd.px / o.close - 1, belowCover: o.coverPx != null && benchEnd.sol < o.coverPx } : null,
      dn20: o && dn != null ? dn / o.close - 1 : null,
      up20: o && up != null ? up / o.close - 1 : null,
    };
  });
  const horizonDate = current ? dateText(Object.values(current.companies)[0]?.paths.benchmark?.at(-1)?.t, false) : "";
  const below = rows.filter((r) => r.status.tone === "critical").map((r) => r.ticker);
  const nearest = core.find((c) => c.cover_margin != null && c.cover_margin >= 0 && c.cover_margin < 0.3 && (c.net_claims ?? 0) > 0);
  const covers: CoverLine[] = core
    .flatMap((c) => {
      if (c.cover_px == null || c.cover_px <= 0 || c.cover_margin == null) return [];
      const color = c.cover_margin < 0 ? "var(--high)" : c.cover_margin < 0.3 ? "var(--medium)" : "var(--chart-2)";
      return [{ ticker: c.ticker, price: c.cover_px, color }];
    })
    .sort((a, b) => Math.abs(a.price - (solClose ?? 0)) - Math.abs(b.price - (solClose ?? 0)));
  const scenarios = tickers.flatMap((t) => {
    const o = current?.companies[t];
    if (!o || !completeGrid(o.grid)) return [];
    return [{ ticker: t, close: o.close, grid: o.grid, coverPx: o.coverPx }];
  });
  const stress = scenarios.length && scenarios.length === core.length && solClose ? { session, sol: solClose, companies: scenarios } : null;
  const summary = (
    <>
      {below.length > 0 && (
        <>
          <strong className="font-semibold text-foreground">{below.join(", ")}</strong>{" "}
          {below.length === 1 ? "has more net debt than its SOL is worth" : "are below their cover prices"}.{" "}
        </>
      )}
      {nearest && (
        <>
          <strong className="font-semibold text-foreground">{nearest.ticker}</strong> would reach its cover price if SOL fell{" "}
          {pct(nearest.cover_margin, 0, false)}.
        </>
      )}
      {!below.length && !nearest && "Track how SOL moves affect public companies’ debt coverage and share prices."}
    </>
  );
  const sensitivity =
    r2.length > 1
      ? `SOL explained ${Math.round(Math.min(...r2) * 100)}–${Math.round(Math.max(...r2) * 100)}% of the variation in daily stock returns over 60 sessions.`
      : null;

  return (
    <div className="space-y-5 sm:space-y-6">
      <section className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="max-sm:text-2xl">SOL treasury risk</h1>
        <div className="flex items-center gap-6">
          <span className="hidden text-sm text-muted-foreground sm:block">US close · {dateText(session)}</span>
          <Presenter
            session={session}
            history={data.closes}
            covers={covers}
            rows={rows.map(({ ticker, beta, mnav, status }) => ({ ticker, beta, mnav, status }))}
            stress={stress}
            sensitivity={sensitivity}
          />
        </div>
        <p className="w-full text-sm text-muted-foreground sm:text-base">
          <span className="mb-1 block sm:hidden">US close · {dateText(session)}</span>
          {summary}
        </p>
      </section>
      <div className="dashboard-split">
        <section className="flex min-w-0 flex-col">
          <SolCoverage history={data.closes} covers={covers} />
        </section>
        {stress && (
          <section className="min-w-0">
            <StressPreview data={stress} />
          </section>
        )}
      </div>
      <section>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-heading">Company exposure</h2>
          <div className="flex flex-wrap items-center gap-5 text-sm">
            <Link href="/methodology#data-quality" className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
              {warnings.length > 0 && <WarningAlt className="text-medium" aria-hidden />}
              {warnings.length} data warning{warnings.length === 1 ? "" : "s"}
            </Link>
            {outlook && (
              <a href="#risk-map" className="flex items-center gap-1 text-sol hover:underline">
                Risk map <ArrowDownRight className="size-4" />
              </a>
            )}
          </div>
        </div>
        <AnswerTable rows={rows} horizonDate={horizonDate} />
        <div className="flex flex-wrap gap-x-5 gap-y-1 border-t pt-3 text-sm text-muted-foreground">
          <span>Cover price is where SOL holdings equal net debt. The 12-week figure shows how often SOL moved that far historically.</span>
          <Link href="/methodology#metrics" className="ml-auto inline-flex items-center gap-1 font-medium text-sol hover:underline">
            Metric definitions <ArrowUpRight className="size-3.5" />
          </Link>
        </div>
      </section>

      {outlook && (
        <Card
          eyebrow={`20-session scenarios · ${dateText(outlook.origin)} close`}
          title="How stocks respond to SOL"
          subtitle={
            <>
              {outlook.fit && "The benchmark extends SOL’s average drift over the past year. "}
              Compare the paths if SOL rises or falls 20%. {sensitivity}{" "}
              <Link href="/stress" className="underline">
                All scenarios
              </Link>
            </>
          }
          action={<span className="font-mono">{outlook.modelVer}</span>}
        >
          <OutlookChart
            origin={outlook.origin}
            sol0={outlook.sol0}
            solHistory={solHistory(outlook)}
            companies={outlookCompanies(outlook, tickers)}
            initial={nearest?.ticker ?? tickers[0]}
            fit={outlookFit(outlook)}
            backtest={outlook.backtest}
          />
        </Card>
      )}

      {outlook && (
        <div className="grid gap-8 xl:grid-cols-5">
          <Card
            id="risk-map"
            className="xl:col-span-3"
            title="Risk map"
            subtitle={
              <>
                Companies to the right have more room before SOL reaches their cover price. Higher points have higher market-cap mNAV. Trails show weekly
                moves over three months.{" "}
                {lead?.measure === "mNAV (market cap)" && lead.r20 && `Higher mNAV preceded deeper drawdowns (ρ ${rhoText(lead.r20.rho)}). `}
                <Link href="/methodology#validation" className="underline">
                  Validation
                </Link>
              </>
            }
          >
            <RiskMap companies={riskMapCompanies(outlook, tickers, cover)} bands={drawdownBands(stats.mnav_drawdowns)} sol={solClose ?? NaN} />
          </Card>
          <Card
            className="xl:col-span-2"
            title="What moved each share price"
            subtitle="Share price equals the SOL price multiplied by SOL per share and market-cap mNAV. A fall in both SOL and mNAV compounds the decline."
          >
            <DecompositionChart companies={tickers.map((t) => ({ ticker: t, points: outlook.history[t] ?? [] }))} periods />
          </Card>
        </div>
      )}

      <Card
        title="All public SOL holders"
        subtitle={`${holding.length} companies hold ${sol(totalHeld)} (${usdCompact(totalValue)}), from CoinGecko's public treasury list${holdersFetchedAt ? ` (${holdersFetchedAt.slice(0, 10)})` : ""}. Open a linked company to compare with filings, which may report a newer balance.`}
      >
        <ol className="grid gap-x-8 gap-y-1.5 text-sm md:grid-cols-2">
          {holding.map((h) => {
            const ticker = modeled.get(h.cg_symbol);
            const share = h.total_holdings / totalHeld;
            return (
              <li key={h.cg_symbol} className="grid grid-cols-[minmax(0,11rem)_1fr_4.5rem_3rem] items-center gap-x-3">
                <span className="truncate">
                  {ticker ? (
                    <Link href={`/company/${ticker}`} className="font-medium hover:underline">
                      {h.name}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">{h.name}</span>
                  )}
                </span>
                <span className="h-1.5 bg-muted">
                  <span
                    className={`block h-1.5 ${ticker ? "bg-sol" : "bg-mark-muted"}`}
                    style={{ width: `${Math.max(1, (h.total_holdings / holding[0].total_holdings) * 100)}%` }}
                  />
                </span>
                <span className="text-right tabular-nums">{num(h.total_holdings)}</span>
                <span className="text-right tabular-nums text-muted-foreground">{pct(share, 1, false)}</span>
              </li>
            );
          })}
        </ol>
      </Card>
    </div>
  );
}
