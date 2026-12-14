import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { getBrief } from "@/lib/brief-data";
import { briefUrl, readMove } from "@/lib/brief";
import { hasDatabase } from "@/lib/db";
import { dateText, pct, usd } from "@/lib/format";
import { BriefView } from "./view";
import { scenario } from "./scenario";

type Props = Pick<PageProps<"/brief">, "searchParams">;

async function readBrief(searchParams: Props["searchParams"]) {
  const { date, move, exclude } = await searchParams;
  const data = Array.isArray(date) ? null : await getBrief(date ?? null);
  return { data, move: readMove(typeof move === "string" ? move : null), exclude: exclude === "1", dated: date !== undefined };
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { data, move, exclude } = await readBrief(searchParams);
  if (!data) return { title: "Stress brief unavailable", robots: { index: false } };
  const { headline, price } = scenario(data, move, exclude);
  const url = briefUrl(data.date, move, exclude);
  const title = `SOL ${pct(move / 100)} · ${headline}`;
  const description = `US close on ${dateText(data.date)}. SOL moves from ${usd(data.sol)} to ${usd(price)} over 20 sessions. ${exclude ? "Excludes disclosed locks." : "Includes all reported SOL."}`;
  const images = [{ url: url.replace("/brief?", "/brief/card?"), width: 1200, height: 630, alt: `${title}. ${description}` }];
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { title, description, type: "website", siteName: "NAVRIFT", url, images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

export default function BriefPage({ searchParams }: Props) {
  return (
    <Suspense fallback={<p role="status">Loading the stress brief…</p>}>
      <Report searchParams={searchParams} />
    </Suspense>
  );
}

async function Report({ searchParams }: Props) {
  const { data, move, exclude, dated } = await readBrief(searchParams);
  if (!data) {
    return (
      <section className="space-y-4">
        <h1>Stress brief unavailable</h1>
        <p>There is no complete 20-session scenario grid for this close.</p>
        <Link href={dated ? "/brief" : "/"} className="text-sol hover:underline">
          {dated ? "Open the latest available brief" : "Back to overview"}
        </Link>
      </section>
    );
  }
  return (
    <BriefView key={briefUrl(data.date, move, exclude)} data={data} offline={!hasDatabase()} initialMove={move} initialExclude={exclude} />
  );
}
