# NAVRIFT · SOL Treasury Risk Tracker

The Next.js dashboard reads published metrics and forecasts from PostgreSQL. See [the implementation plan](../docs/implementation-plan.md) for the data pipeline.

```bash
npm ci
npm run dev     # http://localhost:3000
npm run build
npm run lint
npm test
```

## Run a stress brief without credentials

Use Node.js 22.18 or later in the 22.x series. With no root `.env` or `DATABASE_URL_READONLY`, start the web app and open [the brief](http://localhost:3000/brief?date=2026-12-11&move=-20). The page labels the [recorded close](src/app/brief/2026-12-11.json). Other dates need a database. The header shows offline when the server has no quote key.

On a connected instance, select **Share brief** on Overview or **Create a stress brief** on Stress test. The slider adjusts SOL in 1% steps between −40% and +40%. **Exclude disclosed locks** changes coverage using the most recent reported locked share. It leaves the published stock scenarios intact. A missing lock disclosure leaves the full balance in the calculation.

**Copy scenario link** carries `date`, `move` and optionally `exclude=1`. The page and its Open Graph image read the same close. A saved PNG freezes the displayed chart even if filings are corrected later. A screen reader or a narrow viewport gets the same numbers in a table.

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
- The slider, popovers and tabs use Base UI. The overview and presentation keep their settings locally. The stress brief writes its settings to the URL.

The footer links to the creator and the [Disclaimer page](src/app/disclaimer/page.tsx). That page explains the limits of the analysis, lists the data sources and design projects, and links to their [design licenses and notices](public/design-licenses.txt). After updating UI dependencies, run `node scripts/design-licenses.mjs` from `web/` to refresh the file from the installed packages. Include any new design packages in the script.

## Components

Server components query the read-only `dashboard_ro` role using `DATABASE_URL_READONLY`. The live price route holds `COINGECKO_API_KEY`. Both values stay on the server.

| File | Role |
|---|---|
| `src/app/brief/` | Shareable analysis, SVG and PNG export, social preview and one example close |
| `src/lib/brief-data.ts` | Validate the session and fetch the matching published grid |
| `src/lib/brief.ts` | URL format, grid checks and coverage math |
| `src/lib/chart-series.ts` | Split sparse candles and resolve hover values |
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
