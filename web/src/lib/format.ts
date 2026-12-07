const DASH = "–";

export function usd(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  return v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: digits, minimumFractionDigits: digits });
}

export function usdCompact(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  const sign = v < 0 ? "−" : "";
  const a = Math.abs(v);
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(0)}K`;
  return `${sign}$${a.toFixed(0)}`;
}

export function num(v: number | null | undefined, digits = 0): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  return v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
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
  return `${signed && v > 0 ? "+" : ""}${s.replace("-", "−")}%`;
}

export function ratio(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  return `${v.toFixed(digits)}×`;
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
    text: `${(unrealized * 100).toFixed(0).replace("-", "−")}% vs cost`,
    tone: "bad",
    hint: `SOL must rise ${((1 / (1 + unrealized) - 1) * 100).toFixed(0)}% to reach the average cost`,
  };
}

/** Days between an as-of date and the session (both YYYY-MM-DD). */
export function ageDays(asOf: string | null | undefined, session: string | null | undefined): number | null {
  if (!asOf || !session) return null;
  return Math.round((Date.parse(session) - Date.parse(asOf)) / 86_400_000);
}

/** Correlation with its 95% interval, e.g. "−0.39 [−0.54, −0.22]". */
export function rhoText(rho: number | null | undefined, lo?: number | null, hi?: number | null): string {
  if (rho == null || !Number.isFinite(rho)) return DASH;
  const f = (v: number) => v.toFixed(2).replace("-", "−");
  return lo != null && hi != null ? `${f(rho)} [${f(lo)}, ${f(hi)}]` : f(rho);
}

export const COST_SOURCE: Record<string, string> = {
  manual: "entered from a filing",
  sec_filing: "10-Q/10-K cost basis",
  coingecko_entity: "CoinGecko entity figure",
  transactions: "weighted average of disclosed purchases",
};
