import Link from "next/link";
import { AnswerTable, type AnswerRow } from "@/components/answer-table";
import { DecompositionChart } from "@/components/decomposition";
import { Card, type Tone } from "@/components/kit";
import { LivePrice } from "@/components/live-price";
import { NoData } from "@/components/no-data";
import { OutlookChart } from "@/components/outlook-chart";
import { RiskMap } from "@/components/risk-map";
import { getOutlook, getOverview, type CompanyRow } from "@/lib/data";
import { coverRisk, leadValuation } from "@/lib/evidence";
import { chance, dateText, num, pct, rhoText, sol, usd, usdCompact } from "@/lib/format";
import { readGrid } from "@/lib/outlook";
import { ago, drawdownBands, outlookCompanies, outlookFit, riskMapCompanies, solHistory } from "@/lib/outlook-view";

const HOLDERS_SHOWN = 10;

/** Closest to (or furthest below) the cover price first; net cash next; companies without a balance sheet last. */
function bySolvency(a: CompanyRow, b: CompanyRow) {
  const rank = (c: CompanyRow) => (c.net_claims == null ? 3 : c.net_claims <= 0 ? 2 : c.cover_margin == null ? 3 : 1);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (rank(a) === 1) return (a.cover_margin as number) - (b.cover_margin as number);
  return (b.nav ?? 0) - (a.nav ?? 0);
}

export default async function Home() {
  const [data, outlook] = await Promise.all([getOverview(), getOutlook()]);
  if (!data) return <NoData />;
  const { build, holders, holdersFetchedAt, validation, stats } = data;
  const core = data.companies.filter((c) => c.cohort === "core").sort(bySolvency);
  const tickers = core.map((c) => c.ticker);
  const modeled = new Map(data.companies.map((c) => [c.cg_symbol, c.ticker]));
  const session = core[0]?.session_date ?? "";
  const solClose = core[0]?.sol ?? null;
  const warnings = build?.checks.filter((c) => !c.ok && c.severity === "warn") ?? [];
  const lead = leadValuation(validation);
  const cover = stats.cover_risk;
  const r2 = core.map((c) => c.corr_60).filter((v): v is number => v != null).map((v) => v ** 2);
  const holding = holders.filter((h) => h.total_holdings > 0);
  const totalHeld = holding.reduce((s, h) => s + h.total_holdings, 0);
  const totalValue = holding.reduce((s, h) => s + (h.total_current_value_usd ?? 0), 0);

  const rows: AnswerRow[] = core.map((c) => {
    const o = outlook?.companies[c.ticker];
    const hist = outlook?.history[c.ticker] ?? [];
    const reach = coverRisk(cover, c.ticker)?.cover["84"].p ?? null;
    const hasDebt = c.net_claims != null && c.net_claims > 0 && c.cover_px != null && c.cover_margin != null;
    const status: AnswerRow["status"] =
      c.net_claims == null
        ? { tone: "neutral", label: "No balance sheet", detail: "no usable balance sheet in US dollars" }
        : !hasDebt
          ? { tone: "good", label: "Net cash", detail: "cash exceeds debt and preferred: no cover price" }
          : (c.cover_margin as number) < 0
            ? {
                tone: "critical" as Tone,
                label: "Below its cover price",
                detail: `SOL ${usd(c.sol, 0)} is under ${usd(c.cover_px, 0)}: it must rise ${pct((c.cover_px as number) / (c.sol as number) - 1)}${reach != null ? `, as it did within 12 weeks in ${chance(reach)} of windows` : ""}`,
              }
            : {
                tone: ((c.cover_margin as number) < 0.3 ? "warning" : "neutral") as Tone,
                label: `Cover at SOL ${pct(-(c.cover_margin as number))}`,
                detail: `${usd(c.cover_px, 0)}${reach != null ? ` · SOL fell that far within 12 weeks in ${chance(reach)} of windows` : ""}`,
              };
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
      mnavThen: ago(hist, 63)?.mnav_mcap ?? null,
      spark: hist.slice(-64).map((p) => [p.t, p.mnav_mcap] as [string, number | null]),
      status,
      bench: o && benchEnd ? { px: benchEnd.px, move: benchEnd.px / o.close - 1, belowCover: o.coverPx != null && benchEnd.sol < o.coverPx } : null,
      dn20: o && dn != null ? dn / o.close - 1 : null,
      up20: o && up != null ? up / o.close - 1 : null,
    };
  });
  const horizonDate = outlook ? dateText(Object.values(outlook.companies)[0]?.paths.benchmark?.at(-1)?.t, false) : "";
  const below = rows.filter((r) => r.status.tone === "critical").map((r) => r.ticker);
  const near = rows.filter((r) => r.status.tone === "warning").map((r) => r.ticker);

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="max-w-3xl space-y-3">
          <h1 className="text-3xl font-semibold tracking-tight">SOL treasury companies</h1>
          <p className="text-[15px] leading-relaxed text-muted-foreground">
            How far each company amplifies SOL, what the market pays for its SOL, and how close its debt is to the SOL it holds, as of the{" "}
            {dateText(session)} US close
            {solClose != null && <> (SOL {usd(solClose)})</>}.
            {below.length > 0 && (
              <>
                {" "}
                <span className="text-foreground">{below.join(", ")}</span> {below.length === 1 ? "is" : "are"} below {below.length === 1 ? "its" : "their"} cover price
                {near.length > 0 && (
                  <>
                    ; <span className="text-foreground">{near.join(", ")}</span> {near.length === 1 ? "is" : "are"} within 30% of {near.length === 1 ? "its own" : "their own"}
                  </>
                )}
                .
              </>
            )}
          </p>
          <Identity />
        </div>
        <LivePrice />
      </section>

      <Card
        eyebrow="At a glance"
        title="Four questions, one row per company"
        subtitle={
          <>
            Ordered by distance to the cover price. Every figure below explains one of these cells.{" "}
            {r2.length > 1 && `Over the last 60 sessions SOL explained ${Math.round(Math.min(...r2) * 100)}–${Math.round(Math.max(...r2) * 100)}% of these stocks' daily moves.`}
          </>
        }
        action={
          <Link href="/methodology#data-quality" className="hover:underline">
            {warnings.length} data warning{warnings.length === 1 ? "" : "s"}
          </Link>
        }
      >
        <div className="-mx-1 overflow-x-auto px-1">
          <AnswerTable rows={rows} horizonDate={horizonDate} />
        </div>
      </Card>

      {outlook && (
        <Card
          eyebrow="How it moves with SOL, and where the price could go"
          title="If SOL keeps going as it has"
          subtitle={
            <>
              Nobody can forecast SOL, so the benchmark is a stated assumption: the last year&apos;s drift, from a simple AR(1). Each share price follows
              its SOL path through one line, price × (SOL ratio)<sup>β</sup>; SOL ±20% are drawn beside it for scale.{" "}
              <Link href="/stress" className="underline">
                Every SOL path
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
            initial={tickers.find((t) => rows.find((r) => r.ticker === t)?.status.tone === "warning") ?? tickers[0]}
            fit={outlookFit(outlook)}
            backtest={outlook.backtest}
          />
        </Card>
      )}

      {outlook && (
        <div className="grid gap-6 xl:grid-cols-5">
          <Card
            className="xl:col-span-3"
            eyebrow="Risky or safe?"
            title="Where each company stands, and where it came from"
            subtitle={
              <>
                Right: how far SOL can fall before its SOL only equals the net debt. Up: mNAV on market cap
                {lead?.r20 ? `, which anticipated deeper drawdowns in testing (ρ ${rhoText(lead.r20.rho)}, ${lead.agree20[0]} of ${lead.agree20[1]} companies)` : ""}. Grey tails:
                the last three months, weekly. No composite score passed the same test, so none is drawn.{" "}
                <Link href="/methodology#validation" className="underline">
                  How it was tested
                </Link>
              </>
            }
          >
            <RiskMap companies={riskMapCompanies(outlook, tickers, cover)} bands={drawdownBands(stats.mnav_drawdowns)} sol={solClose ?? NaN} />
          </Card>
          <Card
            className="xl:col-span-2"
            eyebrow="What is mNAV doing?"
            title="What moved each share price"
            subtitle="Share price = SOL price × SOL per share × mNAV, so its change splits exactly into the three. When mNAV falls with SOL, the stock falls more than SOL: that is the leverage."
          >
            <DecompositionChart companies={tickers.map((t) => ({ ticker: t, points: outlook.history[t] ?? [] }))} periods />
          </Card>
        </div>
      )}

      <Card
        title="All public SOL holders"
        subtitle={`${holding.length} companies hold ${sol(totalHeld)} (${usdCompact(totalValue)}), from CoinGecko's public treasury list${holdersFetchedAt ? ` (${holdersFetchedAt.slice(0, 10)})` : ""}. Linked names are modeled above.`}
      >
        <ol className="grid gap-x-8 gap-y-1.5 text-sm md:grid-cols-2">
          {holding.slice(0, HOLDERS_SHOWN).map((h) => {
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
                <span className="h-1.5 rounded-full bg-muted">
                  <span className={`block h-1.5 rounded-full ${ticker ? "bg-sol" : "bg-mark-muted"}`} style={{ width: `${Math.max(1, (h.total_holdings / holding[0].total_holdings) * 100)}%` }} />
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

/** The identity every figure on the page hangs from. */
function Identity() {
  const term = (label: string, hint: string, swatch?: string) => (
    <span className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1">
      {swatch && <span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: swatch }} />}
      <span className="font-medium text-foreground">{label}</span>
      <span className="text-muted-foreground">{hint}</span>
    </span>
  );
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">Share price</span> =
      {term("SOL price", "nobody forecasts it", "var(--sol)")} ×{term("SOL per share", "dilution or buying", "var(--chart-2)")} ×
      {term("mNAV", "the market's premium", "var(--chart-3)")}
      <span className="ml-1">with net debt setting the cover price.</span>
    </div>
  );
}
