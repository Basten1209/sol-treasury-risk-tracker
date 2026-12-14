import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// Local development reads DATABASE_URL_READONLY and COINGECKO_API_KEY from the
// repository's root .env (gitignored). On Vercel they come from project settings.
// Neither is NEXT_PUBLIC_, so they never reach the browser bundle.
// @next/env caches the web/ directory's env on first load, so the root file is
// read here directly. Variables already set (for example by Vercel) win.
function loadRootEnv(file = path.resolve(process.cwd(), "..", ".env")) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trimStart().startsWith("#")) continue;
    const [, key, raw] = m;
    if (process.env[key] === undefined || process.env[key] === "") {
      process.env[key] = raw.replace(/^(['"])(.*)\1$/, "$2");
    }
  }
}
loadRootEnv();

const nextConfig: NextConfig = {
  devIndicators: false, // Keep the Next.js badge off the charts in local demos.
  cacheComponents: true,
  partialPrefetching: true,
  cacheLife: {
    // mart tables change only when a pipeline build is published
    dashboard: { stale: 60, revalidate: 300, expire: 86400 },
    // live prices proxied from CoinGecko (plan 11: 60-second cache)
    live: { stale: 30, revalidate: 60, expire: 600 },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
