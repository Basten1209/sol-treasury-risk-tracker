# web

Next.js dashboard for the SOL treasury risk tracker (deployed on Vercel). Plan: [`../docs/implementation-plan.md`](../docs/implementation-plan.md) section 11.

```bash
npm install
npm run dev     # http://localhost:3000
npm run build
npm run lint
```

Server components read PostgreSQL with the read-only `dashboard_ro` role (`DATABASE_URL_READONLY`). Live prices go through a server route that holds `COINGECKO_API_KEY`; neither value reaches the browser.
