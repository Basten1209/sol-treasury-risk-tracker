import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { Suspense } from "react";
import { Nav, NavLinks } from "@/components/nav";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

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

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <header className="sticky top-0 z-30 border-b border-border bg-background/80 backdrop-blur">
          <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
              <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm bg-sol" />
              SOL Treasury Risk Tracker
            </Link>
            {/* usePathname reads the URL: the fallback is the same nav without an active item */}
            <Suspense fallback={<NavLinks pathname={null} />}>
              <Nav />
            </Suspense>
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6">{children}</main>
        <footer className="border-t border-border">
          <div className="mx-auto w-full max-w-7xl space-y-1 px-4 py-4 text-xs text-muted-foreground">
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
              ; equity prices from Yahoo Finance; LST rates read from Solana stake pools.
            </p>
            <p>
              Every figure is as of a US market close and uses only what was public by then. Scenario forecasts are conditional on a SOL path,
              not predictions of SOL. Not financial advice.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
