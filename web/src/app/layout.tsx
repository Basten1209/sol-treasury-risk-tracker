import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "SOL Treasury Risk Tracker",
  description: "mNAV on enterprise value, cost cushion, leverage to SOL and dilution for public companies holding SOL",
};

const NAV = [
  { href: "/", label: "Overview" },
  { href: "/stress", label: "Stress test" },
  { href: "/onchain", label: "Onchain" },
  { href: "/methodology", label: "Methodology" },
  { href: "/company/FWDI", label: "FWDI" },
  { href: "/company/DFDV", label: "DFDV" },
  { href: "/company/UPXI", label: "UPXI" },
  { href: "/company/HSDT", label: "HSDT" },
];

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <header className="border-b border-border bg-surface">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
            <Link href="/" className="font-semibold tracking-tight">
              SOL Treasury Risk Tracker
            </Link>
            <nav className="flex flex-wrap gap-1 text-sm">
              {NAV.map((n) => (
                <Link key={n.href} href={n.href} className="rounded-md px-2 py-1 text-muted hover:bg-border/50 hover:text-foreground">
                  {n.label}
                </Link>
              ))}
            </nav>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">{children}</main>
        <footer className="border-t border-border">
          <div className="mx-auto w-full max-w-6xl px-4 py-4 text-xs text-muted">
            Market, treasury and onchain data by{" "}
            <a className="underline" href="https://www.coingecko.com/" target="_blank" rel="noreferrer">
              CoinGecko
            </a>
            . Filings from SEC EDGAR; equity prices from Yahoo Finance; LST rates read from Solana stake pools. Not financial
            advice.
          </div>
        </footer>
      </body>
    </html>
  );
}
