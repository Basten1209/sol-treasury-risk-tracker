// Shared by server pages and client charts: the outlook's data shape and the exact
// decomposition of a share-price change. No database access here.

/** One session of a core company, as needed by the outlook, the decomposition and the risk map. */
export type OutlookPoint = {
  t: string;
  close: number | null;
  nav_ps: number | null;
  mnav_mcap: number | null;
  sol: number | null;
  /** new shares per old share on a split session, else 1 */
  split_ratio: number | null;
  cover_margin: number | null;
  net_claims: number | null;
};

/** The SOL benchmark's fit, as stored by `datrisk forecast` (ml.model_runs.metrics). */
export type BenchmarkFit = {
  c: number;
  phi: number;
  phi_se: number;
  sigma: number;
  n: number;
  from: string;
  to: string;
  window: number;
  horizon_days: number;
  move: number;
  windows: Record<string, { phi: number; phi_se: number; c: number; from: string; n: number; move: number }>;
};

/** A share-price path along one SOL path: the beta line's median and the SOL price it assumes. */
export type PathPoint = { h: number; t: string; sol: number; px: number; mnav: number | null };

export type Scenario = "benchmark" | "stress_-20" | "stress_+20";

export type CompanyOutlook = {
  ticker: string;
  beta: number;
  close: number;
  sol: number;
  coverPx: number | null;
  netCash: boolean;
  paths: Partial<Record<Scenario, PathPoint[]>>;
  /** median share price after 20 sessions at each straight SOL move (-0.4 ... +0.4) */
  grid: { move: number; px: number }[];
};

export type Outlook = {
  origin: string;
  benchmarkVer: string | null;
  modelVer: string | null;
  fit: BenchmarkFit | null;
  sol0: number;
  solPath: { h: number; t: string; sol: number }[];
  companies: Record<string, CompanyOutlook>;
  history: Record<string, OutlookPoint[]>;
  /** latest backtest, all core companies, 20 sessions */
  backtest: Record<string, { wql: number; coverage_80: number; n: number }>;
};

export type Decomposition = {
  from: string;
  to: string;
  sol: number;
  mnav: number;
  sps: number;
  total: number;
};

/**
 * close = mNAV (market cap) x SOL value per share, and SOL value per share = SOL price x SOL per
 * share, so the share price's change over a period is the product of three factors. Each
 * factor is returned as a ratio (end / start). Splits inside the period are undone on both
 * per-share values, so they cancel. Returns null when a factor is missing at either end.
 */
export function decompose(points: OutlookPoint[], sessions: number): Decomposition | null {
  if (points.length <= sessions) return null;
  const end = points[points.length - 1];
  const start = points[points.length - 1 - sessions];
  const ok = (p: OutlookPoint) => p.close && p.nav_ps && p.mnav_mcap && p.sol;
  if (!ok(start) || !ok(end)) return null;
  const split = points.slice(points.length - sessions).reduce((s, p) => s * (p.split_ratio || 1), 1);
  const sol = (end.sol as number) / (start.sol as number);
  const mnav = (end.mnav_mcap as number) / (start.mnav_mcap as number);
  const sps = ((end.nav_ps as number) / (end.sol as number)) / ((start.nav_ps as number) / split / (start.sol as number));
  const total = (end.close as number) / ((start.close as number) / split);
  return { from: start.t, to: end.t, sol, mnav, sps, total };
}

/** Linear in the log SOL move between the two nearest straight scenarios (as the backtest reads the grid). */
export function readGrid(grid: { move: number; px: number }[], move: number): number | null {
  if (grid.length < 2) return null;
  const g = [...grid].sort((a, b) => a.move - b.move);
  const x = Math.log(1 + move);
  let i = g.findIndex((p) => Math.log(1 + p.move) >= x);
  if (i <= 0) i = i === 0 ? 1 : g.length - 1;
  const a = g[i - 1];
  const b = g[i];
  const xa = Math.log(1 + a.move);
  const xb = Math.log(1 + b.move);
  return Math.exp(Math.log(a.px) + ((x - xa) / (xb - xa)) * (Math.log(b.px) - Math.log(a.px)));
}
