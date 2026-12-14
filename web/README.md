# NAVRIFT · SOL Treasury Risk Tracker

The Next.js dashboard reads published metrics and forecasts from PostgreSQL. See [the implementation plan](../docs/implementation-plan.md) for the data pipeline.

```bash
npm install
npm run dev     # http://localhost:3000
npm run build
npm run lint
```

## Presenting the dashboard

Select **Present** on Overview to show the current US close, compare company exposure, and explore a SOL price shock. Use the arrow keys or the on-screen controls to move between views. The expand button enters fullscreen on supported browsers. Press Escape to exit fullscreen or dismiss the presentation.

- The chart compares historic US closes to the current debt cover prices. Toggle the companies below the plot to change the reference lines. One month represents 21 trading sessions.
- The simulator reads the published 20-session scenario grid, interpolating between endpoints in log space with `readGrid`. While the slider has focus, arrow keys change the SOL move. The simulator appears when the scenario date matches the close.
- Select the quote in the header to see intraday SOL and DFDVx prices. These quotes are separate from the closing prices used in the analysis. The adjacent symbol links to the data provider and comes from the [CoinGecko brand kit](https://brand.coingecko.com/resources/brand-kit).
- The dashboard opens in dark mode. Use the sun or moon control to save a theme in the browser.

## Design system

The page uses [Carbon typography](https://carbondesignsystem.com/guidelines/typography/overview/) and spacing. The Sass entry point imports only the type styles and layout tokens used here. Fontsource serves IBM Plex Sans and Mono locally. Carbon icons are imported individually.

- Use `.section-heading` for chart headings, `.quote` for the main figure, `.figure` for company statistics and `.annotation` for supporting text. Presentation titles use Carbon’s fluid heading scale.
- Use a shared baseline and column alignment for comparisons. The [D3 scales](https://d3js.org/d3-scale) map the SOL series to UTC dates and the stock returns to a fixed range centered on zero.
- The slider, popovers and tabs use Base UI. Changes to the selected period or the SOL shock stay local to the view.

The footer links to the creator and the [Disclaimer page](src/app/disclaimer/page.tsx). That page explains the limits of the analysis, lists the data sources and design projects, and links to their [design licenses and notices](public/design-licenses.txt). After updating UI dependencies, run `node scripts/design-licenses.mjs` from `web/` to refresh the file from the installed packages. Include any new design packages in the script.

## Components

Server components query the read-only `dashboard_ro` role using `DATABASE_URL_READONLY`. The live price route holds `COINGECKO_API_KEY`. Both values stay on the server.

| File | Role |
|---|---|
| `src/lib/data.ts` | Cached database queries for each page |
| `src/lib/evidence.ts` | Selects measures supported by the validation results |
| `src/components/sol-coverage.tsx` | SOL history with selectable cover prices |
| `src/components/answer-table.tsx` | Company comparison with mNAV trends and stress outcomes |
| `src/components/stress-preview.tsx` | Interactive price shock for the overview and presentation |
| `src/components/presenter.tsx` | Keyboard navigation, fullscreen mode and slide content |
| `src/components/outlook-chart.tsx` | Stock responses to benchmark and ±20% SOL paths |
| `src/components/chart.tsx` | Time series with ranges and hover readouts |
| `src/components/static-charts.tsx` | Server-rendered evidence and pipeline diagrams |
| `src/components/stress-matrix.tsx` | Seven SOL scenarios with returns and dollar prices |
| `src/app/globals.css` | Shared light and dark palettes, layout and responsive styles |
| `src/app/carbon.scss` | Carbon type and spacing for the dashboard and presentation |
