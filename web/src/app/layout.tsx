import type { Metadata } from "next";
import ArrowUpRight from "@carbon/icons-react/es/ArrowUpRight";
import Link from "next/link";
import { Suspense } from "react";
import { LivePrice } from "@/components/live-price";
import { Wordmark } from "@/components/brand";
import { Nav, NavLinks, ThemeSwitch } from "@/components/nav";
import "@fontsource-variable/ibm-plex-sans";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "./globals.css";
import "./carbon.scss";

const DESCRIPTION =
  "How exposed are public SOL treasury companies to SOL? mNAV, the SOL cover price of each company's net debt, sensitivity to SOL, dilution, and share-price scenarios, with the tests behind each number.";

export const metadata: Metadata = {
  title: { default: "SOL Treasury Risk Tracker", template: "%s · SOL Treasury Risk Tracker" },
  description: DESCRIPTION,
  openGraph: { title: "SOL Treasury Risk Tracker", description: DESCRIPTION, type: "website" },
};

const SOURCES = [
  { href: "https://www.coingecko.com/", label: "CoinGecko" },
  { href: "https://www.sec.gov/edgar", label: "SEC EDGAR" },
  { href: "https://defillama.com/chain/solana", label: "DefiLlama" },
];

const DESIGN_CREDITS = [
  { label: "IBM Carbon Design System", href: "https://carbondesignsystem.com/" },
  { label: "IBM Plex", href: "https://www.ibm.com/plex/" },
  { label: "D3", href: "https://d3js.org/" },
  { label: "Base UI", href: "https://base-ui.com/" },
  { label: "shadcn/ui", href: "https://ui.shadcn.com/" },
  { label: "Tailwind CSS", href: "https://tailwindcss.com/" },
];

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning className="h-full antialiased">
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `try { if (localStorage.getItem("navrift-theme") === "light") document.documentElement.classList.add("light") } catch {}`,
          }}
        />
      </head>
      <body className="flex min-h-full flex-col">
        <header className="sticky top-0 z-30 border-b bg-background">
          <div className="shell flex h-14 items-center gap-4 lg:gap-8 xl:gap-12">
            <Link href="/" className="flex shrink-0" aria-label="Navrift · SOL Treasury Risk Tracker">
              <Wordmark />
            </Link>
            <Suspense fallback={<NavLinks pathname={null} />}>
              <Nav />
            </Suspense>
            <div className="ml-auto flex items-center gap-2 sm:gap-4">
              <LivePrice />
              <span className="hidden h-5 w-px bg-border sm:block" aria-hidden />
              <ThemeSwitch />
            </div>
          </div>
        </header>
        <main className="shell flex-1 py-6">{children}</main>
        <footer className="border-t">
          <div className="shell py-5 text-xs leading-relaxed text-muted-foreground">
            <nav aria-label="Open-source design" className="mb-4 flex flex-wrap items-baseline gap-x-5 gap-y-2 border-b pb-4 text-sm">
              <span className="font-medium text-foreground max-sm:w-full">Open-source design</span>
              {DESIGN_CREDITS.map(({ label, href }) => (
                <a key={href} href={href} target="_blank" rel="noreferrer" className="hover:text-foreground hover:underline">
                  {label}
                </a>
              ))}
              <a href="/design-licenses.txt" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sol hover:underline lg:ml-auto">
                Licenses and notices <ArrowUpRight aria-hidden />
              </a>
            </nav>
            <p>
              Market, treasury and onchain data by{" "}
              {SOURCES.map((s, i) => (
                <span key={s.href}>
                  {i > 0 && (i === SOURCES.length - 1 ? " and " : ", ")}
                  <a className="underline" href={s.href} target="_blank" rel="noreferrer">
                    {s.label}
                  </a>
                  {i === 0 && " (prices, treasuries, DEX pools)"}
                  {i === 1 && " (filings)"}
                  {i === 2 && " (Solana network activity)"}
                </span>
              ))}
              . Equity prices come from Yahoo Finance and LST rates from Solana stake pools.
            </p>
            <p className="mt-1">
              Closing figures use information available at the US market close. Scenarios show how stocks could respond to a given SOL price path.
              Not financial advice.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
