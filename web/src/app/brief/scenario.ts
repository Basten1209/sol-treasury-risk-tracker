import { type Brief, coverageAt } from "@/lib/brief";
import { money, pct, usd, usdCompact } from "@/lib/format";
import { readGrid } from "@/lib/outlook";

export function scenario(data: Brief, move: number, exclude: boolean) {
  const price = data.sol * (1 + move / 100);
  const rows = data.companies.map((c) => {
    const coverage = coverageAt(c, price, exclude);
    const px = readGrid(c.grid, move / 100);
    const change = px == null ? null : px / c.close - 1;
    const gap = coverage?.gap ?? null;
    return {
      ticker: c.ticker,
      units: coverage?.units ?? null,
      cover: !coverage ? "Unknown" : coverage.netCash ? "Net cash" : coverage.cover == null ? "No free SOL" : usd(coverage.cover),
      gap,
      balance: (gap != null && gap > 0 ? "+" : "") + usdCompact(gap),
      share: money(px),
      change: change != null && Math.abs(change) < 0.0005 ? "0.0%" : pct(change, 1),
    };
  });
  const below = rows.filter((r) => r.gap != null && r.gap < 0).map((r) => r.ticker);
  let headline = "All treasuries cover net debt";
  if (below.length > 2) headline = `${below.length} treasuries fall short`;
  else if (below.length === 2) headline = `${below.join(" and ")} fall short`;
  else if (below.length === 1) headline = `${below[0]} falls short`;
  else if (rows.some((r) => r.gap == null)) headline = "Some coverage data is missing";
  return { rows, price, headline, move, exclude, data };
}
