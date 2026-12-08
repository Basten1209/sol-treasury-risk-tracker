# web

Next.js dashboard for the SOL treasury risk tracker (deployed on Vercel). Plan: [`../docs/implementation-plan.md`](../docs/implementation-plan.md) section 11.

```bash
npm install
npm run dev     # http://localhost:3000
npm run build
npm run lint
```

Server components read PostgreSQL with the read-only `dashboard_ro` role (`DATABASE_URL_READONLY`). Live prices go through a server route that holds `COINGECKO_API_KEY`; neither value reaches the browser.

| Path | What it is |
|---|---|
| `src/lib/data.ts` | Every SQL query, cached for 5 minutes (`"use cache"`); numbers cast to float, dates to text |
| `src/lib/evidence.ts` | Which measure the validation supports, read from `mart.score_validation` rather than written into pages |
| `src/components/chart.tsx` | Time-series chart (SVG, client): end labels, shaded intervals, range tabs, hover readout of every series |
| `src/components/static-charts.tsx` | Server-rendered figures: forest plot, bar rows, x-y lines, scatter, calibration bars, pipeline flow |
| `src/components/risk-board.tsx` | The overview table with mNAV and cover price drawn on axes shared by all rows |
| `src/components/stress-matrix.tsx` | SOL scenario × company matrix, used on the overview (compact) and the stress page |

Colors are CSS variables in `src/app/globals.css` (light and dark). The three series colors were checked for
color-vision separation and 3:1 contrast on both surfaces; red, amber and green are kept for status.
