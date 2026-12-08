import type { Metadata } from "next";
import Link from "next/link";
import { NoData } from "@/components/no-data";
import { StressMatrix } from "@/components/stress-matrix";
import { Card } from "@/components/ui";
import { getStress } from "@/lib/data";
import { dateText, usd } from "@/lib/format";

export const metadata: Metadata = { title: "Stress test" };

export default async function StressPage() {
  const data = await getStress();
  if (!data || data.cells.length === 0) return <NoData />;
  const solOrigin = data.cells[0].sol_origin;
  const blended = data.model_ver.includes("+beta");

  return (
    <div className="space-y-6">
      <section className="max-w-3xl space-y-2">
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight">Stress test: what if SOL moves?</h1>
        <p className="text-sm leading-relaxed text-muted">
          SOL closed at {usd(solOrigin)} on {dateText(data.origin)}. Each column takes SOL to a new level over 20 sessions along a straight path
          (in log terms); each cell is what the share-price model returns for that path.{" "}
          {blended
            ? "The model averages Chronos-2, a pretrained time-series model given the SOL path as a known future input, with a β line (last price + β × the SOL move)."
            : "The model is Chronos-2, a pretrained time-series model given the SOL path as a known future input."}
        </p>
      </section>

      <Card
        title="Share price after 20 sessions, by SOL path"
        subtitle="Large figure: median change in the share price. Below it: the 80% range, then the mNAV (EV) at the median. Debt does not fall with SOL, so mNAV usually rises when SOL falls."
        action={<span className="font-mono text-muted">{data.model_ver}</span>}
      >
        <StressMatrix data={data} />
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3 w-10 rounded-sm" style={{ background: "linear-gradient(90deg, color-mix(in srgb, var(--high) 34%, transparent), transparent 50%, color-mix(in srgb, var(--accent-2) 34%, transparent))" }} />
            −50% … 0 … +50% share price
          </span>
          <span>
            <span className="text-high">▲</span> SOL ends below the company&apos;s cover price
          </span>
          <span>Hover a cell for prices.</span>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="How to read it">
          <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed">
            <li>
              <strong className="font-medium">Across a row</strong> is the company&apos;s sensitivity to SOL. The elasticity column is that slope: the
              % change in the share price per 1% change in SOL between the outer columns. Above 1, the stock amplifies SOL.
            </li>
            <li>
              <strong className="font-medium">Three views of the same sensitivity.</strong> The model&apos;s row slope, the β measured over the last
              60 sessions, and EV ÷ market cap, the β the balance sheet would imply if the market kept valuing the SOL at the same multiple. Where
              the last is far above the others (heavily indebted companies), the market is not pricing the debt as fixed.
            </li>
            <li>
              <strong className="font-medium">▲ marks</strong> paths that end with SOL below the company&apos;s cover price, where the SOL held would
              be worth less than debt and preferred stock net of cash. The share-price model does not know about this threshold.
            </li>
          </ul>
        </Card>
        <Card title="What this is not">
          <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed">
            {data.frequency && (
              <li>
                <strong className="font-medium">Not equally likely columns.</strong> The line under each SOL level is the share of all{" "}
                {data.frequency.horizon_days}-day windows since 2020 in which SOL ended at least that far from where it started, at
                today&apos;s 30-day volatility: a sense of proportion, not a probability forecast.
              </li>
            )}
            <li>
              <strong className="font-medium">Not a forecast of SOL.</strong> The SOL model (
              {data.solMethod === "random_walk" ? "a random walk, because LightGBM did not beat it in cross-validation" : data.solMethod}) does not
              predict SOL&apos;s direction, so the page shows a grid of SOL paths instead of one number.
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
