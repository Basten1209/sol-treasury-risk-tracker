import Link from "next/link";
import { LivePrice } from "@/components/live-price";
import { NoData } from "@/components/no-data";
import { RiskBoard } from "@/components/risk-board";
import { StressMatrix } from "@/components/stress-matrix";
import { Card, Chip, Stat } from "@/components/ui";
import { getOverview, getStress, type CompanyRow } from "@/lib/data";
import { bandLabel, coverRisk, drawdownBand, leadValuation, valuationEvidence } from "@/lib/evidence";
import { chance, dateText, num, pct, ratio, rhoText, shortfall, sol, usd, usdCompact } from "@/lib/format";

// Inputs older than this are dimmed in the table (they are still used; see the title text).
const STALE_DAYS = 120;
const HOLDERS_SHOWN = 12;

const list = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/** Closest to (or furthest below) the cover price first; net cash next; companies without a balance sheet last. */
function bySolvency(a: CompanyRow, b: CompanyRow) {
  const rank = (c: CompanyRow) => (c.net_claims == null ? 3 : c.net_claims <= 0 ? 2 : c.cover_margin == null ? 3 : 1);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (rank(a) === 1) return (a.cover_margin as number) - (b.cover_margin as number);
  return (b.nav ?? 0) - (a.nav ?? 0);
}

export default async function Home() {
  const [data, stress] = await Promise.all([getOverview(), getStress()]);
  if (!data) return <NoData />;
  const { build, sparklines, holders, holdersFetchedAt, validation } = data;
  const companies = [...data.companies].sort(bySolvency);
  const core = companies.filter((c) => c.cohort === "core");
  const modeled = new Map(companies.map((c) => [c.cg_symbol, c.ticker]));
  const holding = holders.filter((h) => h.total_holdings > 0);
  const totalHeld = holding.reduce((s, h) => s + h.total_holdings, 0);
  const totalValue = holding.reduce((s, h) => s + (h.total_current_value_usd ?? 0), 0);
  const session = companies[0]?.session_date ?? "";
  const solClose = companies[0]?.sol ?? null;
  const warnings = build?.checks.filter((c) => !c.ok && c.severity === "warn") ?? [];
  const adopted = build?.risk_version ?? null;
  const v = (m: string) => validation.find((r) => r.measure === m && r.target === "maxdd_20");
  const scores = ["v1", "v2a", "v2b"].map(v).filter((r) => r != null);
  const evidence = valuationEvidence(validation);
  const lead = leadValuation(validation);
  const other = evidence.find((e) => e.measure !== lead?.measure && e.passes20);
  const r2 = core.map((c) => c.corr_60).filter((v): v is number => v != null).map((v) => v ** 2);
  const cover = data.stats.cover_risk;
  const drawdowns = data.stats.mnav_drawdowns;
  // the drawdowns that followed today's level of the validated measure, for the legend
  const bandsNow = [...new Map(core.map((c) => drawdownBand(drawdowns, "mNAV (market cap)", c.mnav_mcap)).filter((b) => b?.maxdd_20.p50 != null).map((b) => [b!.lo, b!])).values()];
  const topBand = drawdowns?.measures?.["mNAV (market cap)"]?.filter((b) => b.maxdd_20.p50 != null).at(-1);
  const reach = (ticker: string) => coverRisk(cover, ticker)?.cover["84"].p ?? null;

  // the three findings the page leads with
  const indebted = core.filter((c) => c.net_claims != null && c.net_claims > 0 && c.cover_px != null && c.cover_margin != null);
  const below = indebted.filter((c) => (c.cover_margin as number) < 0);
  const nearest = indebted.filter((c) => (c.cover_margin as number) >= 0).sort((a, b) => (a.cover_margin as number) - (b.cover_margin as number))[0];
  const premium = core.filter((c) => c.mnav != null && c.mnav > 1);
  const discount = core.filter((c) => c.mnav != null && c.mnav <= 1);

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <div className="max-w-3xl space-y-2">
          <h1 className="text-[26px] font-semibold leading-tight tracking-tight">How exposed are SOL treasury companies to SOL?</h1>
          <p className="text-sm leading-relaxed text-muted">
            Public companies that hold SOL as a treasury asset, measured every US close: what the market pays for their SOL (
            <strong className="font-medium text-foreground">mNAV</strong>), the SOL price at which that SOL no longer covers their net debt (
            <strong className="font-medium text-foreground">cover price</strong>), and how their shares move when SOL does.
            {r2.length > 1 && (
              <>
                {" "}
                Over the last 60 sessions SOL explained{" "}
                <strong className="font-medium text-foreground">
                  {Math.round(Math.min(...r2) * 100)}–{Math.round(Math.max(...r2) * 100)}%
                </strong>{" "}
                of the daily moves of the {core.length} core stocks.
              </>
            )}
          </p>
        </div>
        <LivePrice />
      </section>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          tone={below.length ? "critical" : "good"}
          label="Below the cover price"
          chip={below.length ? <Chip tone="critical">solvency</Chip> : <Chip tone="good">none</Chip>}
          value={
            <>
              {below.length} <span className="text-base font-medium text-muted">of {core.length} core</span>
            </>
          }
          hint={
            below.length
              ? below
                  .map(
                    (c) =>
                      `${c.ticker}: its SOL is worth ${pct(shortfall(c.cover_margin as number), 0, false)} less than its net debt (cover price ${usd(c.cover_px, 0)})${reach(c.ticker) != null ? `; SOL has risen that far within 12 weeks ${chance(reach(c.ticker))} of the time` : ""}`,
                  )
                  .join(". ") + "."
              : "Every core company's SOL is worth more than its net debt."
          }
        />
        <Stat
          tone={nearest && (nearest.cover_margin as number) < 0.3 ? "warning" : "neutral"}
          label="Next closest to cover"
          chip={nearest && (nearest.cover_margin as number) < 0.3 ? <Chip tone="warning">watch</Chip> : undefined}
          value={
            nearest ? (
              <>
                {nearest.ticker} <span className="text-base font-medium text-muted">SOL {pct(-(nearest.cover_margin as number))}</span>
              </>
            ) : (
              "–"
            )
          }
          hint={
            nearest
              ? `SOL at ${usd(nearest.cover_px, 0)} would leave ${nearest.ticker}'s SOL equal to its net debt.${reach(nearest.ticker) != null ? ` SOL has fallen that far within 12 weeks ${chance(reach(nearest.ticker))} of the time.` : ""}`
              : "No other core company has net debt."
          }
        />
        <Stat
          tone="accent"
          label="Valued above their SOL"
          value={
            <>
              {premium.length} <span className="text-base font-medium text-muted">of {core.length} core</span>
            </>
          }
          hint={
            <>
              {premium.length ? `${list(premium.map((c) => `${c.ticker} ${ratio(c.mnav)}`))}: market cap plus net debt exceeds the SOL held. ` : ""}
              {discount.length ? `${list(discount.map((c) => c.ticker))} trade below their SOL.` : ""}
            </>
          }
        />
        <Stat
          label="SOL at the US close"
          value={usd(solClose)}
          hint={
            <>
              {dateText(session)} session · every figure below uses this close.{" "}
              <Link href="/methodology#data-quality" className="underline">
                {warnings.length} data warning{warnings.length === 1 ? "" : "s"}
              </Link>
            </>
          }
        />
      </div>

      <Card
        title="Risk board"
        subtitle={
          adopted ? (
            `As of the ${dateText(session)} US close. Risk score ${adopted} passed the drawdown validation on the Methodology page; it is a heuristic, not a probability.`
          ) : (
            <>
              Ordered by distance to the cover price. {lead ? (
                <>
                  In testing, <strong className="font-medium text-foreground">mNAV on {lead.short}</strong> anticipated drawdowns: when it was
                  high for a company, the next 20 sessions saw deeper falls (Spearman {rhoText(lead.r20?.rho, lead.r20?.ci_lo, lead.r20?.ci_hi)},{" "}
                  {lead.agree20[0]} of {lead.agree20[1]} companies{lead.passes60 ? ", also over 60 sessions" : ""}).{" "}
                  {other ? `mNAV on ${other.short} passed at 20 sessions${other.passes60 ? " and 60" : " only"} (${other.agree20[0]} of ${other.agree20[1]}). ` : ""}
                </>
              ) : (
                "No valuation measure passed the drawdown test on this build. "
              )}
              None of the {scores.length} composite scores did, so none is shown.{" "}
              <Link href="/methodology#validation" className="underline">
                How it was tested
              </Link>
            </>
          )
        }
        action={<span className="text-muted">as of the {dateText(session)} close</span>}
      >
        <RiskBoard companies={companies} sparklines={sparklines} session={session} adopted={adopted} staleDays={STALE_DAYS} evidence={evidence} cover={cover} drawdowns={drawdowns} />
        <div className="mt-4 grid gap-x-8 gap-y-2 border-t border-border pt-3 text-xs leading-relaxed text-muted md:grid-cols-2">
          <p>
            <strong className="font-medium text-foreground">mNAV.</strong>{" "}
            <svg width={10} height={10} className="mb-px inline" aria-hidden>
              <circle cx={5} cy={5} r={4} fill="var(--accent)" />
            </svg>{" "}
            market cap ÷ value of the SOL held: what the stock market pays for the equity.{" "}
            <svg width={10} height={10} className="mb-px inline" aria-hidden>
              <rect x={1.5} y={1.5} width={7} height={7} transform="rotate(45 5 5)" fill="var(--foreground)" />
            </svg>{" "}
            adds net debt (enterprise value): right of 1× the company is valued above its SOL. The line between them is net debt ÷ SOL value.
            {bandsNow.length > 0 && topBand && (
              <>
                {" "}
                At today&apos;s market-cap levels ({list(bandsNow.map(bandLabel))}) the median 20-session maximum drawdown that followed was{" "}
                {list(bandsNow.map((b) => pct(b.maxdd_20.p50)))}; at {bandLabel(topBand)} it was {pct(topBand.maxdd_20.p50)}.
              </>
            )}
          </p>
          <p>
            <strong className="font-medium text-foreground">Cover price.</strong>{" "}
            <svg width={10} height={10} className="mb-px inline" aria-hidden>
              <circle cx={5} cy={5} r={4} fill="var(--foreground)" />
            </svg>{" "}
            the SOL price at which the SOL held equals net debt (debt + preferred − cash); the violet line is SOL. Green is the room left, red
            the shortfall; an open circle counts unlocked SOL only. No company in the sample has defaulted, so this is a structural measure, not
            a tested signal.
          </p>
          <p className="md:col-span-2">
            <strong className="font-medium text-foreground">Reached within 12 weeks.</strong> How often SOL has moved as far as the distance to
            the cover price within 84 days, at today&apos;s 30-day volatility, over every such window since 2020 (down to it, or back above it for
            a company already below). A historical frequency, checked out of sample on the{" "}
            <Link href="/methodology#cover-risk" className="underline">
              Methodology
            </Link>{" "}
            page; not a forecast of SOL. ✓ = anticipated drawdowns in the validation. Faded cells use an input more than {STALE_DAYS} days old (hover for the date). SOL vs
            cost is n/a when fewer than half of the SOL bought has a disclosed price and no filing reports the cost.
          </p>
        </div>
      </Card>

      {stress && stress.cells.length > 0 && (
        <Card
          title="If SOL moves over the next 20 sessions"
          subtitle={
            <>
              Median share-price change for each SOL path from the {dateText(stress.origin)} close, with the mNAV it implies.{" "}
              {stress.model_ver.includes("+beta") ? "Chronos-2 averaged with a β line." : "Chronos-2."} ▲ marks paths that end below the
              company&apos;s cover price. These are conditional on the SOL path, not a forecast of SOL.
            </>
          }
          action={
            <Link href="/stress" className="underline">
              Full stress test →
            </Link>
          }
        >
          <StressMatrix data={stress} compact />
        </Card>
      )}

      <Card
        title="All public SOL holders"
        subtitle={`${holding.length} companies hold ${sol(totalHeld)} (${usdCompact(totalValue)}). CoinGecko public treasury list${holdersFetchedAt ? `, fetched ${holdersFetchedAt.slice(0, 16)} UTC` : ""}. Linked companies are modeled above.`}
      >
        <ol className="space-y-1.5 text-sm">
          {holding.slice(0, HOLDERS_SHOWN).map((h) => {
            const ticker = modeled.get(h.cg_symbol);
            const share = h.total_holdings / totalHeld;
            return (
              <li key={h.cg_symbol} className="grid grid-cols-[minmax(0,13rem)_1fr_5.5rem_4.5rem_3rem] items-center gap-x-3">
                <span className="truncate">
                  {ticker ? (
                    <Link href={`/company/${ticker}`} className="font-medium hover:underline">
                      {h.name}
                    </Link>
                  ) : (
                    <span className="text-muted">{h.name}</span>
                  )}
                </span>
                <span className="h-2 rounded-full bg-surface-2">
                  <span className={`block h-2 rounded-full ${ticker ? "bg-accent" : "bg-mark-muted"}`} style={{ width: `${Math.max(0.5, (share / (holding[0].total_holdings / totalHeld)) * 100)}%` }} />
                </span>
                <span className="text-right tabular-nums">{num(h.total_holdings)}</span>
                <span className="text-right tabular-nums text-muted">{usdCompact(h.total_current_value_usd)}</span>
                <span className="text-right tabular-nums text-muted">{pct(share, 1, false)}</span>
              </li>
            );
          })}
        </ol>
        {holding.length > HOLDERS_SHOWN && (
          <p className="mt-3 text-xs text-muted">
            {holding.length - HOLDERS_SHOWN} smaller holders together hold{" "}
            {sol(holding.slice(HOLDERS_SHOWN).reduce((s, h) => s + h.total_holdings, 0))} (
            {pct(holding.slice(HOLDERS_SHOWN).reduce((s, h) => s + h.total_holdings, 0) / totalHeld, 1, false)}).
          </p>
        )}
      </Card>
    </div>
  );
}
