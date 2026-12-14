import { cacheLife } from "next/cache";

// Server-side CoinGecko proxy (plan 11). The API key stays on the server; the
// response is cached for 60 seconds so page views do not spend API credits.

export type Live = {
  sol: { usd: number; change_24h: number | null; last_updated_at: number | null } | null;
  dfdvx: { usd: number; change_24h: number | null } | null;
  fetched_at: string;
  error?: string;
};

const PLANS = {
  pro: { base: "https://pro-api.coingecko.com/api/v3", header: "x-cg-pro-api-key" },
  demo: { base: "https://api.coingecko.com/api/v3", header: "x-cg-demo-api-key" },
} as const;

async function getLive(): Promise<Live> {
  "use cache";
  cacheLife("live");
  const fetched_at = new Date().toISOString();
  const key = process.env.COINGECKO_API_KEY;
  if (!key) return { sol: null, dfdvx: null, fetched_at, error: "Live quotes are not configured" };
  const plan = PLANS[(process.env.COINGECKO_PLAN ?? "pro").toLowerCase() === "demo" ? "demo" : "pro"];
  try {
    const res = await fetch(
      `${plan.base}/simple/price?ids=solana,dfdv-xstock&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true`,
      { headers: { [plan.header]: key, accept: "application/json" }, signal: AbortSignal.timeout(8_000) },
    );
    if (!res.ok) return { sol: null, dfdvx: null, fetched_at, error: `CoinGecko HTTP ${res.status}` };
    const body = (await res.json()) as Record<string, { usd?: number; usd_24h_change?: number; last_updated_at?: number }>;
    const s = body.solana;
    const x = body["dfdv-xstock"];
    return {
      sol: s?.usd != null ? { usd: s.usd, change_24h: s.usd_24h_change ?? null, last_updated_at: s.last_updated_at ?? null } : null,
      dfdvx: x?.usd != null ? { usd: x.usd, change_24h: x.usd_24h_change ?? null } : null,
      fetched_at,
    };
  } catch {
    return { sol: null, dfdvx: null, fetched_at, error: "Live quotes unavailable" };
  }
}

export async function GET() {
  return Response.json(await getLive());
}
