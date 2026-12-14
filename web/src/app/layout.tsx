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

const TITLE = "NAVRIFT · SOL Treasury Risk Tracker";

export const metadata: Metadata = {
  metadataBase: new URL("https://navrift.vercel.app"),
  applicationName: "NAVRIFT",
  title: { default: TITLE, template: "%s · NAVRIFT" },
  description: "Compare SOL holdings, mNAV and debt coverage across public companies. Test how a change in the price of SOL could affect each stock.",
  alternates: { canonical: "./" },
  openGraph: { siteName: "NAVRIFT", type: "website", url: "./" },
  twitter: { card: "summary_large_image" },
  appleWebApp: { title: "NAVRIFT" },
};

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
          <div className="shell flex h-14 items-center gap-1 sm:gap-4 lg:gap-8 xl:gap-12">
            <Link href="/" className="flex shrink-0" aria-label={TITLE}>
              <Wordmark />
            </Link>
            <Suspense fallback={<NavLinks pathname={null} />}>
              <Nav />
            </Suspense>
            <div className="ml-auto flex items-center gap-1 sm:gap-4">
              <div className="flex flex-col items-end xl:flex-row xl:items-center xl:gap-3">
                <LivePrice />
                <a
                  href="https://www.coingecko.com/en/api"
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs whitespace-nowrap text-muted-foreground hover:text-foreground hover:underline max-[360px]:text-[10px]"
                >
                  Powered by CoinGecko<span className="max-[390px]:hidden"> API</span>
                </a>
              </div>
              <span className="hidden h-5 w-px bg-border sm:block" aria-hidden />
              <ThemeSwitch />
            </div>
          </div>
        </header>
        <main className="shell flex-1 py-6">{children}</main>
        <footer className="border-t">
          <div className="shell flex items-center justify-between gap-4 py-2 text-xs text-muted-foreground">
            <p>
              Created by{" "}
              <a
                href="https://seungjun.site/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 py-3 text-foreground hover:underline"
              >
                Seungjun Oh <ArrowUpRight size={14} aria-hidden />
              </a>
            </p>
            <Link href="/disclaimer" className="py-3 hover:text-foreground hover:underline">
              Disclaimer
            </Link>
          </div>
        </footer>
      </body>
    </html>
  );
}
