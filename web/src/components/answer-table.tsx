import Link from "next/link";
import { Status, Sparkline, type Tone } from "@/components/kit";
import { money, pct, ratio } from "@/lib/format";

export type AnswerRow = {
  ticker: string;
  name: string;
  close: number | null;
  beta: number | null;
  implied: number | null;
  mnav: number | null;
  mnavThen: number | null;
  spark: [string, number | null][];
  status: { tone: Tone; label: string; detail: string };
  bench: { px: number; move: number; belowCover: boolean } | null;
  dn20: number | null;
  up20: number | null;
};

function Move({ value }: { value: number | null }) {
  return <span className={value == null || value === 0 ? "" : value > 0 ? "text-low" : "text-high"}>{pct(value)}</span>;
}

export function AnswerTable({ rows, horizonDate }: { rows: AnswerRow[]; horizonDate: string }) {
  const hasBench = rows.some((r) => r.bench);
  return (
    <table className="exposure w-full text-left text-sm">
      <caption className="sr-only">Company exposure at the US close, ordered by distance to the cover price</caption>
      <thead className="bg-muted max-lg:sr-only">
        <tr>
          <th>Company</th>
          <th>Share price</th>
          <th>
            SOL β <span>60D</span>
          </th>
          <th>
            mNAV <span>3M trend</span>
          </th>
          <th>Debt coverage</th>
          {hasBench && (
            <th>
              Benchmark <span>{horizonDate}</span>
            </th>
          )}
          <th className="text-right">SOL −20% / +20%</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          return (
            <tr key={r.ticker} className="group border-t transition-colors hover:bg-muted/50">
              <th scope="row" className="font-normal">
                <Link href={`/company/${r.ticker}`} className="block hover:text-sol focus-visible:text-sol">
                  <span className="font-mono font-medium group-hover:underline">{r.ticker}</span>
                  <span className="detail block max-w-56 truncate lg:max-w-36 xl:max-w-56" title={r.name}>
                    {r.name}
                  </span>
                </Link>
              </th>
              <td className="max-lg:text-right">{money(r.close)}</td>
              <td>
                <div className="mobile-label">SOL β · 60D</div>
                {ratio(r.beta)}
                <div className="detail whitespace-nowrap">Implied {ratio(r.implied, 1)}</div>
              </td>
              <td>
                <div className="mobile-label">mNAV · 3M</div>
                <div className="flex items-center gap-2 xl:gap-3">
                  <div>
                    {ratio(r.mnav)}
                    {r.mnav != null && r.mnavThen != null && (
                      <div className="detail flex items-center gap-0.5 whitespace-nowrap">From {ratio(r.mnavThen)}</div>
                    )}
                  </div>
                  <Sparkline points={r.spark} width={78} height={28} label={`${r.ticker} mNAV over three months`} />
                </div>
              </td>
              <td className="max-lg:col-span-2">
                <Status tone={r.status.tone}>{r.status.label}</Status>
                <div className="detail max-w-72">{r.status.detail}</div>
              </td>
              {hasBench && (
                <td>
                  <div className="mobile-label">Benchmark · {horizonDate}</div>
                  {money(r.bench?.px)}
                  {r.bench && (
                    <div className="detail">
                      {pct(r.bench.move)}
                      {r.bench.belowCover && <span className="text-high"> · Below cover</span>}
                    </div>
                  )}
                </td>
              )}
              <td className="lg:text-right">
                <div className="mobile-label">SOL −20% / +20%</div>
                <div className="whitespace-nowrap">
                  <Move value={r.dn20} /> <span className="font-normal text-axis">/</span> <Move value={r.up20} />
                </div>
                <div className="detail whitespace-nowrap">{r.dn20 != null && r.up20 != null && `${((r.up20 - r.dn20) / 0.4).toFixed(2)}× SOL`}</div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
