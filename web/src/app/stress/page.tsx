import type { Metadata } from "next";
import Link from "next/link";
import { briefUrl } from "@/lib/brief";
import { NoData } from "@/components/no-data";
import { StressMatrix } from "@/components/stress-matrix";
import { Card } from "@/components/kit";
import { getStress } from "@/lib/data";
import { dateText, usd } from "@/lib/format";

export const metadata: Metadata = {
  title: "SOL stress test",
  description: "Compare share prices, returns and debt coverage under seven SOL scenarios over the next 20 trading sessions.",
};

export default async function StressPage() {
  const data = await getStress();
  if (!data || data.cells.length === 0) return <NoData />;
  const solOrigin = data.cells[0].sol_origin;
  const line = data.model_ver.startsWith("beta-line");
  const blended = data.model_ver.includes("+beta");

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1>SOL stress test</h1>
          <Link href={briefUrl(data.origin, -20)} className="text-sm text-sol hover:underline">Create a stress brief ↗</Link>
        </div>
        <p className="text-base leading-relaxed text-muted-foreground">
          SOL closed at <strong className="font-medium text-foreground">{usd(solOrigin)}</strong> on {dateText(data.origin)}.
          Compare seven paths over the next 20 trading sessions.
        </p>
      </section>

      <Card
        title="Share prices by SOL scenario"
        subtitle="Switch between returns and prices. Each cell shows the median, the 80% range and enterprise-value mNAV."
        action={<span className="font-mono text-muted-foreground">{data.model_ver}</span>}
      >
        <StressMatrix data={data} />
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3 w-10" style={{ background: "linear-gradient(90deg, color-mix(in srgb, var(--high) 34%, transparent), transparent 50%, color-mix(in srgb, var(--chart-2) 34%, transparent))" }} />
            −50% … 0 … +50% share price
          </span>
          <span>
            <span className="text-high">▲</span> SOL ends below the company&apos;s cover price
          </span>
        </div>
      </Card>

      <div className="grid gap-8 lg:grid-cols-2">
        <Card title="Reading the scenarios">
          <p className="mb-3 text-sm leading-relaxed">
            Each path is straight in log prices. {line
              ? "The model multiplies the closing price by the SOL price ratio raised to β, with the 60-session β shrunk toward 1. The range reflects residual volatility."
              : blended
                ? "The model averages Chronos-2 with a β line using the same SOL path."
                : "Chronos-2 uses the specified SOL path as a known input."}
            {" "}Debt stays fixed, so enterprise-value mNAV can rise as SOL falls.
          </p>
          <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed">
            <li>
              <strong className="font-medium">Across a row</strong> is the company&apos;s sensitivity to SOL. The elasticity column is that slope: the
              % change in the share price per 1% change in SOL between the outer columns. Above 1, the stock amplifies SOL.
            </li>
            <li>
              <strong className="font-medium">Three views of the same sensitivity.</strong> The model&apos;s row slope{line ? " (the shrunk β itself, since the model is a β line)" : ""}, the β measured over the last
              60 sessions, and EV ÷ market cap, the β the balance sheet would imply if the market kept valuing the SOL at the same multiple. Where
              the last is far above the others (heavily indebted companies), the market is not pricing the debt as fixed.
            </li>
            <li>
              <strong className="font-medium">▲ marks</strong> paths that end with SOL below the company&apos;s cover price, where the SOL held would
              be worth less than debt and preferred stock net of cash. The share-price model does not know about this threshold.
            </li>
          </ul>
        </Card>
        <Card title="Assumptions and limits">
          <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed">
            {data.frequency && (
              <li>
                <strong className="font-medium">Not equally likely columns.</strong> The line under each SOL level is the share of all{" "}
                {data.frequency.horizon_days}-day windows since 2020 in which SOL ended at least that far from where it started, at
                today&apos;s 30-day volatility: a sense of proportion, not a probability forecast.
              </li>
            )}
            <li>
              <strong className="font-medium">Not a forecast of SOL.</strong> Nothing tested predicts SOL&apos;s direction (LightGBM did not beat a random
              walk in cross-validation), so the page shows a grid of SOL paths. The overview&apos;s benchmark path, the last year&apos;s drift, is one more
              stated path, not a forecast.
            </li>
            <li>
              <strong className="font-medium">Not a balance-sheet simulation.</strong> Holdings, shares and net debt stay as they are today; a
              company that issues shares or sells SOL along the way would end elsewhere.
            </li>
            <li>
              <strong className="font-medium">Accuracy is measured, not assumed.</strong> With the SOL path known, the 20-session error is about half
              a random walk&apos;s; without it, no better.{" "}
              <Link href="/methodology#backtest" className="underline">
                Backtest
              </Link>
            </li>
            <li>Not financial advice.</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
