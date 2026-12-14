import type { CompanyOutlook } from "./outlook";

export type BriefCompany = Pick<CompanyOutlook, "ticker" | "close" | "grid"> & {
  holdings: number | null;
  netClaims: number | null;
  lockedShare: number | null;
};

export type Brief = {
  date: string;
  sol: number;
  companies: BriefCompany[];
};

export function readMove(value: string | null) {
  if (!value || !/^-?([0-9]|[1-3][0-9]|40)$/.test(value)) return -20;
  return Number(value) || 0;
}

export function isSessionDate(value: string): boolean {
  return /^20\d\d-\d\d-\d\d$/.test(value) && !isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
}

export function briefUrl(date: string, move: number, excludeLocked = false) {
  return `/brief?date=${date}&move=${move}${excludeLocked ? "&exclude=1" : ""}`;
}

// These are the seven straight scenarios published by pipeline/datrisk/forecast.py.
const stressMoves = [-0.4, -0.2, -0.1, 0, 0.1, 0.2, 0.4];

export function completeGrid(grid: BriefCompany["grid"] | null) {
  return grid?.length === stressMoves.length && grid.every(({ move, px }, i) => move === stressMoves[i] && Number.isFinite(px) && px > 0);
}

/** Stress only the SOL balance. A missing disclosure means no *known* lock to
 * remove. The stock-price model is independent of this liquidity assumption. */
export function coverageAt(c: BriefCompany, price: number, excludeLocked: boolean) {
  const locked = excludeLocked ? (c.lockedShare ?? 0) : 0;
  if (
    !Number.isFinite(price) ||
    price <= 0 ||
    c.holdings == null ||
    !Number.isFinite(c.holdings) ||
    c.holdings < 0 ||
    c.netClaims == null ||
    !Number.isFinite(c.netClaims) ||
    !Number.isFinite(locked) ||
    locked < 0 ||
    locked > 1
  )
    return null;
  const units = c.holdings * (1 - locked);
  const gap = units * price - c.netClaims;
  return {
    units,
    gap: Math.abs(gap) < 0.005 ? 0 : gap,
    cover: c.netClaims > 0 && units > 0 ? c.netClaims / units : null,
    netCash: c.netClaims <= 0,
  };
}
