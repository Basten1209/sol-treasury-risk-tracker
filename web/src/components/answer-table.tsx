import Link from "next/link";
import { Chip, Sparkline, type Tone } from "@/components/kit";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { money, pct, ratio } from "@/lib/format";

// The five-second layer: one row per company, one column per question a reader brings
// (how levered, what mNAV is doing, how close to trouble, where the price goes). Every figure
// below the table explains one of its cells.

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

export function AnswerTable({ rows, horizonDate }: { rows: AnswerRow[]; horizonDate: string }) {
  return (
    <Table className="min-w-[760px]">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="w-40 align-bottom">Company</TableHead>
          <TableHead className="align-bottom whitespace-normal">
            Moves with SOL
            <div className="text-[11px] font-normal text-muted-foreground">β, 60 sessions</div>
          </TableHead>
          <TableHead className="align-bottom whitespace-normal">
            mNAV on market cap
            <div className="text-[11px] font-normal text-muted-foreground">now · last 3 months</div>
          </TableHead>
          <TableHead className="align-bottom whitespace-normal">
            Debt against its SOL
            <div className="text-[11px] font-normal text-muted-foreground">cover price: SOL held = net debt</div>
          </TableHead>
          <TableHead className="align-bottom text-right whitespace-normal">
            If SOL keeps its drift
            <div className="text-[11px] font-normal text-muted-foreground">share price, {horizonDate}</div>
          </TableHead>
          <TableHead className="align-bottom text-right whitespace-normal">
            SOL −20% · +20%
            <div className="text-[11px] font-normal text-muted-foreground">share price, 20 sessions</div>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.ticker}>
            <TableCell className="py-3">
              <Link href={`/company/${r.ticker}`} className="group block">
                <span className="font-mono text-[13px] font-semibold group-hover:underline">{r.ticker}</span>
                <span className="ml-2 text-xs text-muted-foreground tabular-nums">{money(r.close)}</span>
                <div className="max-w-36 truncate text-xs text-muted-foreground">{r.name}</div>
              </Link>
            </TableCell>
            <TableCell>
              <div className="text-lg font-semibold tabular-nums">{ratio(r.beta)}</div>
              <div className="text-xs text-muted-foreground">balance sheet implies {ratio(r.implied, 1)}</div>
            </TableCell>
            <TableCell>
              <div className="flex items-center gap-2">
                <span className="text-lg font-semibold tabular-nums">{ratio(r.mnav)}</span>
                <Sparkline points={r.spark} width={72} height={24} reference={1} label="mNAV, last 3 months" />
              </div>
              <div className="text-xs text-muted-foreground tabular-nums">
                {r.mnav != null && r.mnavThen != null ? `${r.mnav < r.mnavThen ? "↓" : "↑"} from ${ratio(r.mnavThen)}` : "–"}
              </div>
            </TableCell>
            <TableCell className="whitespace-normal">
              <Chip tone={r.status.tone}>{r.status.label}</Chip>
              <div className="mt-1 max-w-64 text-xs leading-snug text-muted-foreground">{r.status.detail}</div>
            </TableCell>
            <TableCell className="text-right">
              {r.bench ? (
                <>
                  <div className="text-lg font-semibold tabular-nums">{money(r.bench.px)}</div>
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {pct(r.bench.move)}
                    {r.bench.belowCover && <span className="text-high"> · ▲ SOL below cover</span>}
                  </div>
                </>
              ) : (
                <span className="text-muted-foreground">–</span>
              )}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              <div className="text-sm font-medium">
                {pct(r.dn20)} <span className="text-muted-foreground">·</span> {pct(r.up20)}
              </div>
              <div className="text-xs text-muted-foreground">{r.dn20 != null && r.up20 != null ? `${((r.up20 - r.dn20) / 0.4).toFixed(2)}× the SOL move` : ""}</div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
