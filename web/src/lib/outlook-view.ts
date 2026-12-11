import type { OutlookCompany, OutlookFit } from "@/components/outlook-chart";
import type { RiskMapCompany } from "@/components/risk-map";
import type { CoverRisk, MnavDrawdowns } from "./data";
import { coverRisk } from "./evidence";
import { decompose, type Outlook, type Scenario } from "./outlook";

// Shapes the cached outlook into the props of the overview's and company page's figures, so the
// client components receive only what they draw.

const HISTORY_SESSIONS = 66; // about three months before the origin, on the outlook chart
const TRAIL_STEP = 5; // the risk map's tails: one point a week
const TRAIL_POINTS = 14; // ... over the last three months

export function outlookCompanies(o: Outlook, tickers: string[]): OutlookCompany[] {
  return tickers
    .filter((t) => o.companies[t])
    .map((t) => {
      const c = o.companies[t];
      const pts = (o.history[t] ?? []).filter((p) => p.t <= o.origin);
      const paths: OutlookCompany["paths"] = {};
      for (const [k, v] of Object.entries(c.paths) as [Scenario, NonNullable<(typeof c.paths)[Scenario]>][])
        paths[k] = v.map((p) => ({ t: p.t, sol: p.sol, px: p.px }));
      return {
        ticker: t,
        close: c.close,
        sol: c.sol,
        beta: c.beta,
        coverPx: c.coverPx,
        netCash: c.netCash,
        history: pts.slice(-HISTORY_SESSIONS).filter((p) => p.close != null).map((p) => [p.t, p.close as number] as [string, number]),
        paths,
        decomposition: decompose(pts, 63),
      };
    });
}

export function solHistory(o: Outlook): [string, number][] {
  const any = Object.values(o.history)[0] ?? [];
  return any
    .filter((p) => p.t <= o.origin && p.sol != null)
    .slice(-HISTORY_SESSIONS)
    .map((p) => [p.t, p.sol as number]);
}

export function outlookFit(o: Outlook): OutlookFit | null {
  const f = o.fit;
  if (!f) return null;
  return { move: f.move, phi: f.phi, phi_se: f.phi_se, from: f.from, to: f.to, window: f.window, windows: f.windows };
}

export function riskMapCompanies(o: Outlook, tickers: string[], cover: CoverRisk | undefined): RiskMapCompany[] {
  return tickers.map((t) => {
    const pts = o.history[t] ?? [];
    const trail: RiskMapCompany["trail"] = [];
    for (let i = pts.length - 1, k = 0; i >= 0 && k < TRAIL_POINTS; i -= TRAIL_STEP, k++) {
      const p = pts[i];
      trail.unshift({ t: p.t, cm: p.cover_margin, mnav: p.mnav_mcap, netCash: p.net_claims != null && p.net_claims <= 0 });
    }
    const last = pts.at(-1);
    const hasDebt = last?.net_claims != null && last.net_claims > 0 && last.cover_margin != null && last.sol != null;
    return {
      ticker: t,
      trail,
      coverPx: hasDebt ? (last!.sol as number) * (1 - (last!.cover_margin as number)) : null,
      reach: coverRisk(cover, t)?.cover["84"].p ?? null,
    };
  });
}

export function drawdownBands(stats: MnavDrawdowns | undefined) {
  return (stats?.measures?.["mNAV (market cap)"] ?? []).map((b) => ({ lo: b.lo, hi: b.hi, p50: b.maxdd_20.p50 }));
}

/** The value `sessions` sessions before the last one, for "3 months ago" comparisons. */
export function ago<T>(arr: T[], sessions: number): T | undefined {
  return arr.length > sessions ? arr[arr.length - 1 - sessions] : undefined;
}
