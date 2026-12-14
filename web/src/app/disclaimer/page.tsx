import ArrowRight from "@carbon/icons-react/es/ArrowRight";
import ArrowUpRight from "@carbon/icons-react/es/ArrowUpRight";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Disclaimer",
  description: "How to interpret NAVRIFT’s market data and scenarios, with data sources, design credits and open-source licenses.",
};

type Credit = { name: string; href: string; use: string };

const sources: Credit[] = [
  {
    name: "CoinGecko",
    href: "https://www.coingecko.com/en/api",
    use: "SOL and BTC prices, live quotes, corporate SOL holdings and treasury transactions.",
  },
  {
    name: "GeckoTerminal",
    href: "https://www.geckoterminal.com/",
    use: "SOL/USDC and DFDVx/SOL pool data via the CoinGecko onchain API.",
  },
  {
    name: "SEC EDGAR",
    href: "https://www.sec.gov/edgar",
    use: "Company filings, balance sheets, share counts and disclosed SOL purchases.",
  },
  {
    name: "Yahoo Finance",
    href: "https://finance.yahoo.com/",
    use: "Historical stock prices, stock splits and shares outstanding.",
  },
  {
    name: "Solana RPC",
    href: "https://solana.com/docs/rpc",
    use: "Stake pool data for the dfdvSOL and fwdSOL exchange rates.",
  },
  {
    name: "DefiLlama",
    href: "https://defillama.com/chain/solana",
    use: "Solana trading volume, fees, stablecoin supply and total value locked for backtests.",
  },
];

const design: Credit[] = [
  { name: "IBM Carbon Design System", href: "https://carbondesignsystem.com/", use: "Type scales, spacing and interface icons." },
  { name: "IBM Plex", href: "https://www.ibm.com/plex/", use: "IBM Plex Sans and IBM Plex Mono, served locally via Fontsource." },
  { name: "D3", href: "https://d3js.org/", use: "SOL price charts, date labels and stock return scales." },
  { name: "Base UI", href: "https://base-ui.com/", use: "Slider, tabs and popovers with keyboard controls." },
  { name: "shadcn/ui", href: "https://ui.shadcn.com/", use: "Company tabs and shared interface styles." },
  { name: "Tailwind CSS", href: "https://tailwindcss.com/", use: "Responsive layouts and light and dark themes." },
];

function CreditList({ entries }: { entries: Credit[] }) {
  return (
    <dl className="divide-y text-sm lg:grid lg:flex-1 lg:auto-rows-fr">
      {entries.map(({ name, href, use }) => (
        <div key={href} className="grid gap-x-4 gap-y-1 py-3.5 sm:grid-cols-[minmax(9rem,1fr)_2fr]">
          <dt>
            <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-baseline gap-1 font-medium hover:text-sol hover:underline">
              {name}
              <ArrowUpRight size={14} className="mt-0.5 shrink-0 self-start text-muted-foreground" aria-hidden />
            </a>
          </dt>
          <dd className="text-muted-foreground">{use}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function DisclaimerPage() {
  return (
    <article className="space-y-8">
      <header className="max-w-3xl space-y-3">
        <h1>Disclaimer</h1>
        <p className="leading-relaxed">
          NAVRIFT is a research tool. Nothing on this site constitutes financial advice or a recommendation to buy, sell or hold any security or digital
          asset.
        </p>
        <p className="leading-relaxed text-muted-foreground">
          Risk metrics use information available at the stated US market close. Live quotes can differ, and providers may revise earlier figures. The
          stress test shows how stocks might respond to hypothetical changes in the SOL price. Actual returns may differ.
        </p>
      </header>
      <div className="grid gap-x-12 gap-y-6 lg:grid-cols-2">
        <section className="flex flex-col" aria-labelledby="source-heading">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <h2 className="section-heading" id="source-heading">
              Data sources
            </h2>
            <Link href="/methodology" className="inline-flex items-center gap-1 text-sm text-sol hover:underline">
              Methodology <ArrowRight aria-hidden />
            </Link>
          </div>
          <CreditList entries={sources} />
        </section>
        <section className="flex flex-col" aria-labelledby="design-heading">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <h2 className="section-heading" id="design-heading">
              Open-source design
            </h2>
            <a href="/design-licenses.txt" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-sol hover:underline">
              Licenses and notices <ArrowUpRight aria-hidden />
            </a>
          </div>
          <CreditList entries={design} />
        </section>
      </div>
    </article>
  );
}
