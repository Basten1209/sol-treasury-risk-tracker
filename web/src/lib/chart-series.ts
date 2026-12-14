export type Pt = [string, number | null];

export const ms = (t: string) => Date.parse(t.length === 10 ? `${t}T00:00:00Z` : t);
const finite = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

export type P = { t: number; v: number };

export function prepare(points: Pt[], since: number | null, step: boolean | undefined, maxGapMs?: number): P[][] {
  // contiguous runs of finite values; a step series keeps the value it had when the window opens
  const runs: P[][] = [];
  let run: P[] = [];
  let carry: P | null = null;
  for (const [ts, v] of points) {
    const t = ms(ts);
    if (!Number.isFinite(t) || !finite(v)) {
      if (run.length) runs.push(run);
      run = [];
      carry = null;
      continue;
    }
    if (since != null && t < since) {
      carry = { t: since, v };
      continue;
    }
    if (maxGapMs && run.length && t - run[run.length - 1].t > maxGapMs) {
      runs.push(run);
      run = [];
    }
    if (carry && step && !run.length && t > carry.t) run.push(carry);
    carry = null;
    run.push({ t, v });
  }
  if (run.length) runs.push(run);
  return runs;
}

/** Value of a run-split series at time t: an exact point, or for a step series the last point before t. */
export function valueAt(runs: P[][], t: number, step: boolean | undefined): number | null {
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (t < run[0].t || (t > run[run.length - 1].t && (!step || i + 1 < runs.length))) continue;
    let lo = 0;
    let hi = run.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (run[mid].t <= t) lo = mid;
      else hi = mid - 1;
    }
    if (run[lo].t === t || step) return run[lo].v;
  }
  return null;
}
