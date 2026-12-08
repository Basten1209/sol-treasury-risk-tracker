import Link from "next/link";
import type { CompanyRow, CoverLevel, CoverRisk, MnavDrawdowns } from "@/lib/data";
import { bandLabel, coverRisk, drawdownBand, type MeasureEvidence } from "@/lib/evidence";
import { COST_SOURCE, ageDays, chance, costPosition, num, pct, ratio, shortfall, sol, usd } from "@/lib/format";
import { Chip, CohortTag, RiskBadge, Sparkline } from "./ui";

// The overview's main table. Two columns are small charts on an axis shared by every row, so a
// company's valuation (mNAV) and solvency (SOL against its cover price) can be compared by eye.

const MNAV_W = 140;
const COVER_W = 176;
const ROW_H = 50;
const PAD = 9;

function mnavScale(rows: CompanyRow[]) {
  const vals = rows.flatMap((c) => [c.mnav, c.mnav_mcap]).filter((v): v is number => v != null && v > 0);
  const lo = Math.log(Math.min(0.2, ...vals.map((v) => v * 0.85)));
  const hi = Math.log(Math.max(2.4, ...vals.map((v) => v * 1.2)));
  const x = (v: number) => PAD + ((Math.log(v) - lo) / (hi - lo)) * (MNAV_W - 2 * PAD);
  const ticks = [0.25, 0.5, 1, 2, 4].filter((t) => Math.log(t) > lo && Math.log(t) < hi);
  return { x, ticks };
}

function coverScale(rows: CompanyRow[], solPrice: number) {
  const vals = rows.flatMap((c) => (c.net_claims != null && c.net_claims > 0 ? [c.cover_px, c.cover_px_liquid] : [])).filter((v): v is number => v != null && v > 0);
  const max = Math.max(solPrice, ...vals) * 1.12;
  const step = [10, 20, 25, 50, 100, 200, 250, 500].find((s) => max / s <= 4) ?? 500;
  const ticks: number[] = [];
  for (let v = 0; v <= max; v += step) ticks.push(v);
  const x = (v: number) => PAD + (Math.min(v, max) / max) * (COVER_W - 2 * PAD);
  return { x, ticks };
}

function MnavCell({ c, s }: { c: CompanyRow; s: ReturnType<typeof mnavScale> }) {
  const mid = ROW_H / 2;
  const ev = c.mnav;
  const mc = c.mnav_mcap != null && c.mnav_mcap > 0 ? c.mnav_mcap : null;
  return (
    <svg width={MNAV_W} height={ROW_H} className="block" role="img" aria-label={`mNAV on market cap ${ratio(mc)}, on enterprise value ${ratio(ev)}`}>
      <rect x={s.x(1)} y={0} width={MNAV_W - s.x(1)} height={ROW_H} fill="var(--high)" opacity={0.05} />
      <line x1={s.x(1)} x2={s.x(1)} y1={0} y2={ROW_H} stroke="var(--axis)" strokeWidth={1} />
      {ev != null && mc != null && <line x1={s.x(mc)} x2={s.x(ev)} y1={mid} y2={mid} stroke="var(--axis)" strokeWidth={2} />}
      {ev != null && <rect x={s.x(ev) - 4.5} y={mid - 4.5} width={9} height={9} transform={`rotate(45 ${s.x(ev)} ${mid})`} fill="var(--foreground)" stroke="var(--surface)" strokeWidth={1.5} />}
      {mc != null && <circle cx={s.x(mc)} cy={mid} r={5} fill="var(--accent)" stroke="var(--surface)" strokeWidth={1.5} />}
    </svg>
  );
}

function CoverCell({ c, s, solPrice }: { c: CompanyRow; s: ReturnType<typeof coverScale>; solPrice: number }) {
  const mid = ROW_H / 2;
  const has = c.net_claims != null && c.net_claims > 0 && c.cover_px != null;
  const below = has && solPrice < (c.cover_px as number);
  const liquid = has && c.cover_px_liquid != null && c.locked_share != null && c.locked_share > 0 ? c.cover_px_liquid : null;
  const label = !has
    ? c.net_claims != null
      ? "net cash, no cover price"
      : "no usable balance sheet"
    : `cover price ${usd(c.cover_px, 0)}, SOL ${usd(solPrice, 0)}`;
  return (
    <svg width={COVER_W} height={ROW_H} className="block" role="img" aria-label={label}>
      {has && (
        <>
          <rect
            x={Math.min(s.x(c.cover_px as number), s.x(solPrice))}
            y={mid - 4}
            width={Math.abs(s.x(solPrice) - s.x(c.cover_px as number))}
            height={8}
            rx={2}
            fill={below ? "var(--high)" : "var(--low)"}
            opacity={0.28}
          />
          {liquid != null && (
            <>
              <line x1={s.x(c.cover_px as number)} x2={s.x(liquid)} y1={mid} y2={mid} stroke={below ? "var(--high)" : "var(--foreground)"} strokeWidth={1} strokeDasharray="2 2" />
              <circle cx={s.x(liquid)} cy={mid} r={4} fill="var(--surface)" stroke={solPrice < liquid ? "var(--high)" : "var(--foreground)"} strokeWidth={1.5} />
            </>
          )}
        </>
      )}
      <line x1={s.x(solPrice)} x2={s.x(solPrice)} y1={0} y2={ROW_H} stroke="var(--accent)" strokeWidth={1.5} />
      {has && <circle cx={s.x(c.cover_px as number)} cy={mid} r={5} fill={below ? "var(--high)" : "var(--foreground)"} stroke="var(--surface)" strokeWidth={1.5} />}
    </svg>
  );
}

function CoverText({ c }: { c: CompanyRow }) {
  if (c.net_claims == null || c.cover_px == null) return <span className="text-muted">–</span>;
  if (c.net_claims <= 0) return <Chip tone="good">net cash</Chip>;
  const below = c.sol != null && c.sol < c.cover_px;
  return (
    <div>
      <div className="text-base font-semibold">{usd(c.cover_px, 0)}</div>
      <div className={`text-xs ${below ? "font-medium text-high" : "text-muted"}`}>
        {c.cover_margin == null ? "" : below ? `SOL ${pct(shortfall(c.cover_margin), 0, false)} under` : `SOL ${pct(-c.cover_margin)} away`}
      </div>
    </div>
  );
}

/** How often SOL has covered the distance to a level within 12 weeks, as a figure and a small meter. */
function Reach({ level }: { level: CoverLevel | undefined }) {
  const p = level?.["84"].p;
  if (level == null || p == null) return <span className="text-muted">–</span>;
  const recover = level.direction === "recover";
  return (
    <div>
      <div className="font-medium">{chance(p)}</div>
      <div className="ml-auto mt-0.5 h-1 w-12 rounded-full bg-surface-2">
        <div className={`h-1 rounded-full ${recover ? "bg-low" : "bg-high"}`} style={{ width: `${Math.max(p * 100, p > 0 ? 4 : 0)}%`, opacity: 0.75 }} />
      </div>
      <div className="mt-0.5 text-[10px] text-muted">{recover ? "back above" : "down to it"}</div>
    </div>
  );
}

const th = "px-2 py-2 text-left align-bottom font-medium";

export function RiskBoard({
  companies,
  sparklines,
  session,
  adopted,
  staleDays,
  evidence,
  cover,
  drawdowns,
}: {
  companies: CompanyRow[];
  sparklines: Record<string, [string, number | null][]>;
  session: string;
  adopted: string | null;
  staleDays: number;
  evidence: MeasureEvidence[];
  cover?: CoverRisk;
  drawdowns?: MnavDrawdowns;
}) {
  const solPrice = companies[0]?.sol ?? 0;
  const ms = mnavScale(companies);
  const cs = coverScale(companies, solPrice);
  const stale = (asOf: string | null) => {
    const a = ageDays(asOf, session);
    return a != null && a > staleDays;
  };
  const tick = (m: string) => (evidence.find((e) => e.measure === m)?.passes20 ? <span className="text-accent">✓</span> : null);
  return (
    <>
    <ul className="divide-y divide-border/70 xl:hidden">
      {companies.map((c) => {
        const level = coverRisk(cover, c.ticker)?.cover;
        const p = level?.["84"].p;
        const cp = c.holdings === 0 ? { text: "sold all", tone: "none" as const } : costPosition(c.cost_cushion, c.unrealized_pct);
        return (
          <li key={c.ticker} className="py-3 first:pt-0 last:pb-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Link href={`/company/${c.ticker}`} className="font-semibold hover:underline">
                  {c.ticker}
                </Link>{" "}
                <CohortTag cohort={c.cohort} />
                <div className="truncate text-xs text-muted">{c.name}</div>
              </div>
              <div className={`text-right ${stale(c.bs_as_of) ? "opacity-50" : ""}`}>
                <CoverText c={c} />
              </div>
            </div>
            <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5 text-xs sm:grid-cols-6">
              <div>
                <dt className="text-muted">mNAV cap · EV</dt>
                <dd className="font-medium">
                  {ratio(c.mnav_mcap)} · {ratio(c.mnav)}
                </dd>
              </div>
              <div>
                <dt className="text-muted">{level?.direction === "recover" ? "Back above, 12 wk" : "Reached, 12 wk"}</dt>
                <dd className="font-medium">{chance(p)}</dd>
              </div>
              <div>
                <dt className="text-muted">SOL held</dt>
                <dd className="font-medium">{sol(c.holdings).replace(" SOL", "")}</dd>
              </div>
              <div>
                <dt className="text-muted">SOL vs cost</dt>
                <dd className="font-medium">{cp.tone === "bad" ? pct(c.unrealized_pct) : cp.text}</dd>
              </div>
              <div>
                <dt className="text-muted">β to SOL · R²</dt>
                <dd className="font-medium">
                  {num(c.beta_60, 2)}
                  {c.corr_60 != null && <span className="font-normal text-muted"> · {Math.round(c.corr_60 ** 2 * 100)}%</span>}
                </dd>
              </div>
              <div>
                <dt className="text-muted">SOL/share 3m</dt>
                <dd className="font-medium">{c.sps_change_63 == null ? "–" : pct(Math.exp(c.sps_change_63) - 1)}</dd>
              </div>
            </dl>
          </li>
        );
      })}
    </ul>
    <div className="hidden overflow-x-auto xl:block">
      <table className="w-full min-w-[73rem] border-collapse text-sm">
        <thead>
          <tr className="border-b border-border text-xs text-muted">
            <th className={`${th} pl-4 sm:pl-0`}>Company</th>
            {adopted && <th className={`${th} text-right`}>Risk</th>}
            <th className={`${th} text-right`} title="Value of the company relative to the SOL it holds. ✓ = anticipated drawdowns in the validation.">
              <span className="text-foreground">mNAV</span>
              <div className="font-normal whitespace-nowrap">
                cap {tick("mNAV (market cap)")} · EV {tick("mNAV (EV)")}
              </div>
            </th>
            <th className="px-0 pb-0 align-bottom font-normal">
              <svg width={MNAV_W} height={34} className="block" aria-hidden>
                <text x={ms.x(1) - 5} y={10} textAnchor="end" fontSize={10} fill="var(--muted)">
                  below SOL
                </text>
                <text x={ms.x(1) + 5} y={10} fontSize={10} fill="var(--muted)">
                  above
                </text>
                {ms.ticks.map((t) => (
                  <g key={t}>
                    <line x1={ms.x(t)} x2={ms.x(t)} y1={29} y2={34} stroke="var(--axis)" />
                    <text x={ms.x(t)} y={25} textAnchor="middle" fontSize={10} fill="var(--muted)">
                      {t}×
                    </text>
                  </g>
                ))}
              </svg>
            </th>
            <th className={`${th} text-right`} title="SOL price at which the SOL held equals debt + preferred − cash">
              <span className="text-foreground">Cover price</span>
            </th>
            <th className="px-0 pb-0 align-bottom font-normal">
              <svg width={COVER_W} height={34} className="block" aria-hidden>
                <text x={cs.x(solPrice)} y={10} textAnchor="middle" fontSize={10} fontWeight={600} fill="var(--accent)">
                  SOL {usd(solPrice, 0)}
                </text>
                {cs.ticks.map((t) => (
                  <g key={t}>
                    <line x1={cs.x(t)} x2={cs.x(t)} y1={29} y2={34} stroke="var(--axis)" />
                    <text x={cs.x(t)} y={25} textAnchor="middle" fontSize={10} fill="var(--muted)">
                      ${t}
                    </text>
                  </g>
                ))}
              </svg>
            </th>
            <th
              className={`${th} text-right`}
              title="How often, since 2020, SOL has moved as far as the distance to the cover price within 12 weeks, at today's 30-day volatility. For a company already below its cover price: how often SOL has risen that far."
            >
              <span className="text-foreground">Reached</span>
              <div className="font-normal whitespace-nowrap">in 12 weeks</div>
            </th>
            <th className={`${th} text-right`}>SOL held</th>
            <th className={`${th} text-right`} title="SOL against the average purchase price">
              SOL vs cost
            </th>
            <th className={`${th} text-right`} title="60-session beta to SOL with its 95% interval, and the share of the stock's daily variance that SOL explains (R²)">
              β to SOL
              <div className="font-normal whitespace-nowrap">and its R²</div>
            </th>
            <th className={`${th} text-right`} title="Change in SOL per share over 63 sessions: negative when issuance outpaced SOL purchases">
              SOL/share
              <br />3 months
            </th>
            <th className={`${th} pr-4 sm:pr-0`} title="mNAV on market cap over six months, and where today's value ranks in the company's own history">
              mNAV (cap), 6 months
              <div className="font-normal">drawdown after this level</div>
            </th>
          </tr>
        </thead>
        <tbody>
          {companies.map((c) => {
            const cp = c.holdings === 0 ? { text: "sold all", tone: "none" as const, hint: "no SOL left" } : costPosition(c.cost_cushion, c.unrealized_pct);
            const band = c.holdings ? drawdownBand(drawdowns, "mNAV (market cap)", c.mnav_mcap) : null;
            return (
              <tr key={c.ticker} className="border-b border-border/70 whitespace-nowrap last:border-0 hover:bg-surface-2/60">
                <td className="py-2 pl-4 pr-2 sm:pl-0">
                  <Link href={`/company/${c.ticker}`} className="font-semibold hover:underline">
                    {c.ticker}
                  </Link>{" "}
                  <CohortTag cohort={c.cohort} />
                  <div className="max-w-[9rem] truncate text-xs text-muted">{c.name}</div>
                </td>
                {adopted && (
                  <td className="px-2 text-right">
                    <RiskBadge score={c.risk_score} />
                  </td>
                )}
                <td className="px-2 text-right text-xs">
                  <div>
                    <span className="text-muted">cap</span> <span className="text-sm font-semibold">{ratio(c.mnav_mcap)}</span>
                  </div>
                  <div>
                    <span className="text-muted">EV</span> <span className="text-sm font-semibold">{ratio(c.mnav)}</span>
                  </div>
                </td>
                <td className="p-0" title={`Market cap ${ratio(c.mnav_mcap)} of the SOL held (dot); with net debt, enterprise value ${ratio(c.mnav)} (diamond).`}>
                  <MnavCell c={c} s={ms} />
                </td>
                <td className={`px-2 text-right ${stale(c.bs_as_of) ? "opacity-50" : ""}`} title={c.bs_as_of ? `balance sheet as of ${c.bs_as_of}` : "no usable balance sheet"}>
                  <CoverText c={c} />
                </td>
                <td
                  className="p-0"
                  title={
                    c.net_claims != null && c.net_claims > 0
                      ? `Cover price ${usd(c.cover_px, 2)}${c.locked_share ? `; ${usd(c.cover_px_liquid, 2)} counting unlocked SOL only (open circle)` : ""}. SOL closed at ${usd(solPrice, 2)}.`
                      : undefined
                  }
                >
                  <CoverCell c={c} s={cs} solPrice={solPrice} />
                </td>
                <td className="px-2 text-right">
                  <Reach level={coverRisk(cover, c.ticker)?.cover} />
                </td>
                <td
                  className={`px-2 text-right ${stale(c.holdings_as_of) ? "opacity-50" : ""}`}
                  title={`as of ${c.holdings_as_of} (${c.holdings_source === "xbrl" ? "SEC filing" : "CoinGecko"})`}
                >
                  {sol(c.holdings).replace(" SOL", "")}
                  {c.holdings_source === "xbrl" && <div className="text-[10px] text-muted">from 10-Q</div>}
                </td>
                <td
                  className={`px-2 text-right ${stale(c.cost_as_of) ? "opacity-50" : ""}`}
                  title={`${cp.hint ?? "cost basis not reliable"}. ${COST_SOURCE[c.cost_source ?? ""] ?? "no cost basis"}${c.cost_as_of ? `, as of ${c.cost_as_of}` : ""}`}
                >
                  <div className={cp.tone === "none" ? "text-muted" : ""}>{cp.tone === "bad" ? pct(c.unrealized_pct) : cp.text}</div>
                  <div className="text-xs text-muted">{c.avg_cost == null ? "" : `paid ${usd(c.avg_cost, 0)}`}</div>
                </td>
                <td className="px-2 text-right">
                  {num(c.beta_60, 2)}
                  {c.beta_60_se != null && <span className="text-xs text-muted"> ±{num(1.96 * c.beta_60_se, 2)}</span>}
                  <div className="text-xs text-muted">{c.corr_60 == null ? "" : `R² ${Math.round(c.corr_60 ** 2 * 100)}%`}</div>
                </td>
                <td className="px-2 text-right">{c.sps_change_63 == null ? <span className="text-muted">–</span> : pct(Math.exp(c.sps_change_63) - 1)}</td>
                <td className="px-2 pr-4 sm:pr-0">
                  <div className="flex items-center gap-2">
                    <Sparkline points={sparklines[c.ticker] ?? []} width={80} label="mNAV on market cap over six months" />
                    {band?.maxdd_20.p50 != null && (
                      <span
                        className="text-xs text-muted"
                        title={`When market-cap mNAV was ${bandLabel(band)}, the maximum drawdown over the next 20 sessions had a median of ${pct(band.maxdd_20.p50)} (middle half ${pct(band.maxdd_20.p25)} to ${pct(band.maxdd_20.p75)}; ${band.maxdd_20.n} sessions of the core companies, about ${Math.round(band.maxdd_20.n_eff)} separate windows).`}
                      >
                        <span className="font-medium text-foreground">{pct(band.maxdd_20.p50)}</span> after
                      </span>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}
