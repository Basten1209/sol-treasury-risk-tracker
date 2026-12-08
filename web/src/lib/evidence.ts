import type { CoverRisk, DrawdownBand, MnavDrawdowns, ValidationRow } from "./data";

// Which valuation measure the drawdown test supports is read from the validation table, not written
// into the pages: the answer changed once when a year of missing UPXI debt was restored.

export type MeasureEvidence = {
  measure: string;
  /** short name for labels */
  short: string;
  r20: ValidationRow | undefined;
  r60: ValidationRow | undefined;
  passes20: boolean;
  passes60: boolean;
  /** core companies with a negative correlation at 20 sessions, out of those tested */
  agree20: [number, number];
  agree60: [number, number];
};

const VALUATION = [
  { measure: "mNAV (market cap)", short: "market cap" },
  { measure: "mNAV (EV)", short: "EV" },
] as const;

function agree(r: ValidationRow | undefined): [number, number] {
  const signs = Object.values(r?.per_company ?? {}).filter((v): v is number => v != null);
  return [signs.filter((v) => v < 0).length, signs.length];
}

export function valuationEvidence(validation: ValidationRow[]): MeasureEvidence[] {
  const row = (m: string, t: string) => validation.find((r) => r.measure === m && r.target === t);
  return VALUATION.map(({ measure, short }) => {
    const r20 = row(measure, "maxdd_20");
    const r60 = row(measure, "maxdd_60");
    return { measure, short, r20, r60, passes20: Boolean(r20?.passes), passes60: Boolean(r60?.passes), agree20: agree(r20), agree60: agree(r60) };
  });
}

/** The measure with the strongest support: passes at both horizons, then at 20 sessions, then the lower ρ. */
export function leadValuation(validation: ValidationRow[]): MeasureEvidence | null {
  const ranked = valuationEvidence(validation)
    .filter((e) => e.passes20)
    .sort((a, b) => Number(b.passes60) - Number(a.passes60) || (a.r20?.rho ?? 0) - (b.r20?.rho ?? 0));
  return ranked[0] ?? null;
}

/** The band of the drawdown table that a level of mNAV falls in. */
export function drawdownBand(stats: MnavDrawdowns | undefined, measure: string, level: number | null | undefined): DrawdownBand | null {
  if (level == null || !Number.isFinite(level)) return null;
  return stats?.measures?.[measure]?.find((b) => level >= b.lo && (b.hi == null || level < b.hi)) ?? null;
}

export const bandLabel = (b: DrawdownBand) => (b.hi == null ? `${b.lo}× or more` : b.lo === 0 ? `under ${b.hi}×` : `${b.lo}–${b.hi}×`);

/** A company's cover-price level from the cover-risk analysis. */
export function coverRisk(stats: CoverRisk | undefined, ticker: string) {
  return stats?.companies?.find((c) => c.ticker === ticker) ?? null;
}
