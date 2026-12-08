const DASH = "–";
const MINUS = "−";

export function usd(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  return v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: digits, minimumFractionDigits: digits }).replace("-", MINUS);
}

export function usdCompact(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  const sign = v < 0 ? MINUS : "";
  const a = Math.abs(v);
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(0)}K`;
  return `${sign}$${a.toFixed(0)}`;
}

export function num(v: number | null | undefined, digits = 0): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  return v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits }).replace("-", MINUS);
}

export function sol(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(2)}M SOL`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(1)}K SOL`;
  return `${v.toFixed(0)} SOL`;
}

export function pct(v: number | null | undefined, digits = 0, signed = true): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  const s = (v * 100).toFixed(digits);
  return `${signed && v > 0 ? "+" : ""}${s.replace("-", MINUS)}%`;
}

/** A probability or frequency as a whole percent, with "<1%" and ">99%" at the ends. */
export function chance(p: number | null | undefined): string {
  if (p == null || !Number.isFinite(p)) return DASH;
  if (p > 0 && p < 0.005) return "<1%";
  if (p < 1 && p > 0.995) return ">99%";
  return `${Math.round(p * 100)}%`;
}

export function ratio(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  return `${v.toFixed(digits)}×`;
}

/** Share prices: cents below $100, whole dollars above. */
export function money(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  return Math.abs(v) >= 100 ? usd(v, 0) : usd(v, 2);
}

export type ValueFormat = "usd" | "ratio" | "sol" | "count" | "pct" | "plain";

/** Axis ticks, end labels and hover readouts of a chart, one style per chart. */
export function formatValue(format: ValueFormat, v: number): string {
  const a = Math.abs(v);
  const sign = v < 0 ? MINUS : "";
  switch (format) {
    case "usd":
      if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
      if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
      if (a >= 1e4) return `${sign}$${(a / 1e3).toFixed(0)}K`;
      if (a >= 100) return `${sign}$${a.toFixed(0)}`;
      return `${sign}$${a.toFixed(2)}`;
    case "sol":
    case "count":
      if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(2)}M`;
      if (a >= 1e3) return `${sign}${(a / 1e3).toFixed(0)}K`;
      return `${sign}${a.toFixed(0)}`;
    case "ratio":
      return `${sign}${a.toFixed(2)}×`;
    case "pct":
      return `${sign}${(a * 100).toFixed(0)}%`;
    default:
      return `${sign}${a.toFixed(2)}`;
  }
}

export function riskLevel(score: number | null | undefined): "low" | "medium" | "high" | "none" {
  if (score == null) return "none";
  if (score < 35) return "low";
  if (score < 60) return "medium";
  return "high";
}

/** Cost position in words: cushion above cost, or how far under water the holdings are. */
export function costPosition(cushion: number | null | undefined, unrealized: number | null | undefined): { text: string; tone: "good" | "bad" | "none"; hint?: string } {
  if (cushion == null || unrealized == null) return { text: "n/a", tone: "none" };
  if (cushion >= 0) return { text: `${(cushion * 100).toFixed(0)}% cushion`, tone: "good", hint: `SOL can fall ${(cushion * 100).toFixed(0)}% before holdings are below cost` };
  return {
    text: `${(unrealized * 100).toFixed(0).replace("-", MINUS)}% vs cost`,
    tone: "bad",
    hint: `SOL must rise ${((1 / (1 + unrealized) - 1) * 100).toFixed(0)}% to reach the average cost`,
  };
}

/** How far SOL is under the cover price, as a share of the cover price: 1 − SOL ÷ cover. Equal to the
 *  share of net debt the SOL held does not cover. `margin` is 1 − cover ÷ SOL (negative when below). */
export function shortfall(margin: number): number {
  return -margin / (1 - margin);
}

/** Days between an as-of date and the session (both YYYY-MM-DD). */
export function ageDays(asOf: string | null | undefined, session: string | null | undefined): number | null {
  if (!asOf || !session) return null;
  return Math.round((Date.parse(session) - Date.parse(asOf)) / 86_400_000);
}

/** "3 days", "1 day", "5 months": how old an input is, in words. */
export function ageText(days: number | null | undefined): string {
  if (days == null || !Number.isFinite(days)) return DASH;
  if (days < 1) return "today";
  if (days < 60) return `${Math.round(days)} day${Math.round(days) === 1 ? "" : "s"}`;
  return `${Math.round(days / 30.44)} months`;
}

/** Correlation with its 95% interval, e.g. "−0.39 [−0.54, −0.22]". */
export function rhoText(rho: number | null | undefined, lo?: number | null, hi?: number | null): string {
  if (rho == null || !Number.isFinite(rho)) return DASH;
  const f = (v: number) => v.toFixed(2).replace("-", MINUS);
  return lo != null && hi != null ? `${f(rho)} [${f(lo)}, ${f(hi)}]` : f(rho);
}

/** "Dec 4, 2026" from YYYY-MM-DD (UTC, no locale drift between server and browser). */
export function dateText(iso: string | null | undefined, withYear = true): string {
  if (!iso) return DASH;
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1];
  return withYear ? `${mon} ${d}, ${y}` : `${mon} ${d}`;
}

export const COST_SOURCE: Record<string, string> = {
  manual: "entered from a filing",
  sec_filing: "cost basis in the latest filing",
  coingecko_entity: "CoinGecko entity figure",
  transactions: "weighted average of disclosed purchases",
};
