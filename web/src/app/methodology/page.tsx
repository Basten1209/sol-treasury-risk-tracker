import { NoData } from "@/components/no-data";
import { Card } from "@/components/ui";
import { getMethodology } from "@/lib/data";

const VARIANT_LABEL: Record<string, string> = {
  random_walk: "1. Random walk (last price, historical volatility)",
  univariate: "2. Chronos-2, price only",
  past_cov: "3. + past covariates (mNAV, β, volume)",
  sol_forecast: "4. + SOL along the model's median path (flat)",
  oracle: "5. Oracle: + the SOL path that actually happened",
};

const METRICS: [string, string, string][] = [
  ["mNAV (EV)", "(market cap + debt + preferred − cash) ÷ (SOL held × SOL)", "Below 1 the company is valued under its SOL. Cash already spent on SOL after the balance-sheet date is not subtracted twice."],
  ["mNAV (market cap)", "market cap ÷ (SOL held × SOL)", "Shown next to the EV version; the gap is net debt as a share of the SOL held."],
  ["SOL vs cost", "SOL ÷ average cost − 1", "Average cost is the weighted price of purchases with a disclosed price; below 50% coverage it is not estimated."],
  ["β60 / downside β", "slope of daily stock returns on SOL returns, 60 sessions", "SOL is taken at each US close, so returns cover the same hours. Downside β uses only days SOL fell."],
  ["SOL per share 3m", "change in holdings ÷ shares over 63 sessions", "Negative when issuance outpaces SOL purchases (dilution)."],
];

function pct(v: unknown) {
  return typeof v === "number" ? `${(v * 100).toFixed(0)}%` : "–";
}

export default async function MethodologyPage() {
  const data = await getMethodology();
  if (!data) return <NoData />;
  const { build, solModel, backtest, live } = data;
  const m = (solModel?.metrics ?? {}) as Record<string, number | Record<string, boolean>>;
  const horizons = [...new Set(backtest?.rows.map((r) => r.horizon) ?? [])];
  const row = (v: string, h: number) => backtest?.rows.find((r) => r.variant === v && r.horizon === h);
  const h20 = (v: string) => row(v, 20)?.wql;
  const gap = h20("random_walk") && h20("oracle") ? 1 - (h20("oracle") as number) / (h20("random_walk") as number) : null;

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Methodology and track record</h1>
        <p className="max-w-3xl text-sm text-muted">
          Every number on this site comes from a scheduled pipeline: raw API responses are stored as JSON, normalized into
          tables, and turned into metrics with SQL. Each value is used only from the moment the market could know it (the
          session after an announcement or filing), so history is not rewritten with later information.
        </p>
      </section>

      <Card title="Metrics">
        <div className="-mx-4 overflow-x-auto sm:mx-0">
          <table className="w-full min-w-[40rem] text-sm">
            <tbody>
              {METRICS.map(([name, formula, note]) => (
                <tr key={name} className="border-b border-border/60 align-top last:border-0">
                  <td className="py-2 pl-4 pr-3 font-medium whitespace-nowrap sm:pl-0">{name}</td>
                  <td className="py-2 pr-3 font-mono text-xs">{formula}</td>
                  <td className="py-2 pr-4 text-muted sm:pr-0">{note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Risk score (weights v1)" subtitle="Fixed bands, not cross-sectional ranks; a heuristic, not a probability. Components that are unavailable drop out and the rest are reweighted.">
        <ul className="grid gap-1 text-sm sm:grid-cols-2">
          <li>SOL vs cost (30%): +50% cushion → 0, 75% under cost → 100</li>
          <li>Leverage (25%): max(β60, downside β) 1 → 0, 3 → 100</li>
          <li>mNAV gap (15%): |ln mNAV| 0 → 0, 3× premium or ⅓ discount → 100</li>
          <li>SOL per share 3m (15%): +10% → 0, −20% → 100</li>
          <li>Forecast downside (15%): median 20-session price if SOL follows its 10th-percentile path, −10% → 0, −40% → 100</li>
        </ul>
      </Card>

      {backtest && (
        <Card
          title="Backtest: share price forecasts"
          subtitle={`${(backtest.config.origins as string[] | undefined)?.length ?? "?"} weekly origins, mean pinball loss over 7 quantiles of the log price (lower is better), core companies.`}
        >
          {gap != null && (
            <p className="mb-3 text-sm">
              Knowing the SOL path cuts the 20-session error by <strong>{(gap * 100).toFixed(0)}%</strong> against a random walk.
              Forecasting the price without knowing SOL does not beat the random walk, and assuming SOL stays flat makes the
              80% band far too narrow. That is why the dashboard shows forecasts per SOL scenario.
            </p>
          )}
          <div className="-mx-4 overflow-x-auto sm:mx-0">
            <table className="w-full min-w-[40rem] text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted">
                  <th className="py-2 pl-4 pr-2 text-left font-medium sm:pl-0">Variant</th>
                  {horizons.map((h) => (
                    <th key={h} className="px-2 text-right font-medium">
                      {h} sessions
                      <div className="font-normal">loss · 80% coverage</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Object.keys(VARIANT_LABEL).map((v) => (
                  <tr key={v} className={`border-b border-border/60 last:border-0 ${v === "oracle" ? "font-medium" : ""}`}>
                    <td className="py-2 pl-4 pr-2 sm:pl-0">{VARIANT_LABEL[v]}</td>
                    {horizons.map((h) => {
                      const r = row(v, h);
                      return (
                        <td key={h} className="px-2 text-right">
                          {r ? (
                            <>
                              {r.wql.toFixed(4)} <span className="text-muted">· {pct(r.coverage_80)}</span>
                            </>
                          ) : (
                            "–"
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {solModel && (
        <Card title="SOL model" subtitle={`Trained on SOL and BTC daily data since 2020; cross-validated on ${String(m.folds ?? "?")} expanding windows (origin ${solModel.origin}).`}>
          <table className="w-full max-w-lg text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-muted">
                <th className="py-2 text-left font-medium">Quantile</th>
                <th className="text-right font-medium">LightGBM</th>
                <th className="text-right font-medium">Random walk</th>
                <th className="text-right font-medium">Used</th>
              </tr>
            </thead>
            <tbody>
              {["0.1", "0.5", "0.9"].map((a) => (
                <tr key={a} className="border-b border-border/60 last:border-0">
                  <td className="py-1.5">q{Number(a) * 100}</td>
                  <td className="text-right">{Number(m[`lgbm_${a}`]).toFixed(4)}</td>
                  <td className="text-right">{Number(m[`rw_${a}`]).toFixed(4)}</td>
                  <td className="text-right">{(m.use_lgbm as Record<string, boolean> | undefined)?.[a] ? "LightGBM" : "random walk"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted">Pinball loss of the SOL log return, lower is better. Each quantile uses whichever model won.</p>
        </Card>
      )}

      <Card title="Live track record" subtitle="Forecasts are stored before the outcome and never edited; each is scored once its target session closes.">
        <p className="text-sm">
          {data.forecastCount} forecast origin{data.forecastCount === 1 ? "" : "s"} published.{" "}
          {live.n > 0
            ? `${live.n} scored: mean loss ${live.wql?.toFixed(4)}, ${pct(live.coverage_80)} inside the 80% band.`
            : "None scored yet: the first targets are still in the future."}
        </p>
      </Card>

      {build && (
        <Card title="Data quality" subtitle={`Build for the ${build.as_of_session} session, published ${build.finished_at.slice(0, 16)} UTC.`}>
          <ul className="space-y-1 text-sm">
            {build.checks.map((c) => (
              <li key={c.name} className="flex gap-2">
                <span className={c.ok ? "text-low" : c.severity === "fatal" ? "text-high" : "text-medium"}>{c.ok ? "✓" : "!"}</span>
                <span>
                  {c.name.replaceAll("_", " ")}
                  {!c.ok && <span className="text-muted"> · {JSON.stringify(c.detail).slice(0, 160)}</span>}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-4 grid gap-x-6 gap-y-1 text-xs text-muted sm:grid-cols-2">
            {Object.entries(build.freshness).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-2 border-b border-border/40 py-1">
                <span>{k.replaceAll("_", " ")}</span>
                <span>{v ? v.slice(0, 16).replace("T", " ") : "–"}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
