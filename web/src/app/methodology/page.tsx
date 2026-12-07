import Link from "next/link";
import { ExperimentTables } from "@/components/experiments";
import { NoData } from "@/components/no-data";
import { Card } from "@/components/ui";
import { getMethodology, type ValidationRow } from "@/lib/data";
import { rhoText, usd } from "@/lib/format";

type BetaStats = { horizon: number; mae: Record<string, number>; per_company: Record<string, Record<string, number>> };
type CostCheck = { ticker: string; period_end: string; filing_cost_per_sol: number; usable: boolean; source: string; tx_cost_per_sol: number | null; tx_coverage: number | null; diff: number | null };
type Adoption = { adopted: string | null; rule: string };

const KIND_LABEL = { score: "Composite scores", baseline: "Single measures", component: "Components" } as const;

const VARIANT_LABEL: Record<string, string> = {
  random_walk: "1. Random walk (last price, historical volatility)",
  univariate: "2. Chronos-2, price only",
  past_cov: "3. + past covariates (mNAV, β, volume)",
  sol_forecast: "4. + SOL along the model's median path (flat)",
  oracle: "5. Oracle: + the SOL path that actually happened",
  past_cov_onchain: "6. 3 + Solana network activity",
  oracle_onchain: "7. 5 + Solana network activity",
  oracle_onchain_known: "8. 5 + the activity that actually happened (upper bound)",
  beta_line: "9. β line: last price + β × the SOL path that happened",
  blend: "10. Average of 5 and 9 (published forecasts)",
};

const METRICS: [string, string, string][] = [
  ["mNAV (EV)", "(market cap + debt + preferred − cash) ÷ (SOL held × SOL)", "Below 1 the company is valued under its SOL. Cash already spent on SOL after the balance-sheet date is not subtracted twice."],
  ["mNAV (market cap)", "market cap ÷ (SOL held × SOL)", "Shown next to the EV version; the gap is net debt as a share of the SOL held."],
  ["SOL vs cost", "SOL ÷ average cost − 1", "Average cost is the weighted price of purchases with a disclosed price; below 50% coverage it is not estimated."],
  ["β60 / downside β", "slope of daily stock returns on SOL returns, 60 sessions", "SOL is taken at each US close, so returns cover the same hours. Downside β uses only days SOL fell."],
  ["SOL per share 3m", "change in holdings ÷ shares over 63 sessions", "Negative when issuance outpaces SOL purchases (dilution)."],
  ["Cover price", "(debt + preferred − cash) ÷ SOL held", "The SOL price at which the SOL held equals net debt. With locked SOL excluded it is higher (UPXI)."],
  ["Net debt / SOL", "(debt + preferred − cash) ÷ (SOL held × SOL)", "Above 1, selling all the SOL would not repay net debt."],
  ["EV ÷ market cap", "EV ÷ market cap", "The β the balance sheet implies if mNAV (EV) stayed constant. Far above the measured β means the market is not pricing the full leverage."],
  ["β interval, shrunk β", "β ± 1.96 × OLS s.e.; (0.25 β + s.e.²) ÷ (0.25 + s.e.²)", "The shrunk β pulls a noisy estimate toward 1 (normal prior, sd 0.5)."],
  ["Holdings, cost from filings", "SEC XBRL CryptoAsset* facts, 10-Q text", "Used when the filing is newer than CoinGecko's balance (UPXI, HSDT) or reports the cost of a counted number of SOL."],
];

function ValidationTable({ rows }: { rows: ValidationRow[] }) {
  const measures = [...new Set(rows.map((r) => r.measure))];
  const get = (m: string, t: string) => rows.find((r) => r.measure === m && r.target === t);
  return (
    <table className="w-full min-w-[46rem] text-sm">
      <thead>
        <tr className="border-b border-border text-xs text-muted">
          <th className="py-2 pl-4 pr-2 text-left font-medium sm:pl-0">Measure</th>
          <th className="px-2 text-right font-medium">vs max drawdown, 20 sessions</th>
          <th className="px-2 text-right font-medium">companies with ρ &lt; 0</th>
          <th className="px-2 text-right font-medium">vs max drawdown, 60 sessions</th>
          <th className="px-2 pr-4 text-right font-medium sm:pr-0">Passes</th>
        </tr>
      </thead>
      <tbody>
        {measures.map((m) => {
          const a = get(m, "maxdd_20");
          const b = get(m, "maxdd_60");
          const signs = Object.values(a?.per_company ?? {}).filter((v): v is number => v != null);
          return (
            <tr key={m} className={`border-b border-border/60 last:border-0 ${a?.passes ? "font-medium" : ""}`}>
              <td className="py-1.5 pl-4 pr-2 sm:pl-0">{m}</td>
              <td className="px-2 text-right">{rhoText(a?.rho, a?.ci_lo, a?.ci_hi)}</td>
              <td className="px-2 text-right text-muted" title={JSON.stringify(a?.per_company ?? {})}>
                {signs.length ? `${signs.filter((v) => v < 0).length} / ${signs.length}` : "–"}
              </td>
              <td className="px-2 text-right text-muted">{rhoText(b?.rho, b?.ci_lo, b?.ci_hi)}</td>
              <td className={`px-2 pr-4 text-right sm:pr-0 ${a?.passes ? "text-low" : "text-muted"}`}>{a?.passes ? "yes" : "no"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function pct(v: unknown) {
  return typeof v === "number" ? `${(v * 100).toFixed(0)}%` : "–";
}

export default async function MethodologyPage() {
  const data = await getMethodology();
  if (!data) return <NoData />;
  const { build, solModel, backtest, live, validation, stats, experiments } = data;
  const adoption = stats.risk_adoption as Adoption | undefined;
  const betas = stats.beta_estimators as BetaStats | undefined;
  const costs = ((stats.cost_check as CostCheck[] | undefined) ?? []).filter((c) => c.usable);
  const nEff = validation.find((r) => r.measure === "mNAV (EV)" && r.target === "maxdd_20")?.n_eff;
  const m = (solModel?.metrics ?? {}) as Record<string, number | Record<string, string | boolean>>;
  const choice = (m.choice ?? {}) as Record<string, string>;
  const MODEL_LABEL: Record<string, string> = { rw: "random walk", lgbm: "LightGBM", lgbm_onchain: "LightGBM + activity" };
  const horizons = [...new Set(backtest?.rows.map((r) => r.horizon) ?? [])];
  const row = (v: string, h: number) => backtest?.rows.find((r) => r.variant === v && r.horizon === h);
  const h20 = (v: string) => row(v, 20)?.wql;
  const best = h20("blend") != null ? "blend" : "oracle";
  const gap = h20("random_walk") && h20(best) ? 1 - (h20(best) as number) / (h20("random_walk") as number) : null;
  const blendGain = h20("blend") && h20("oracle") ? 1 - (h20("blend") as number) / (h20("oracle") as number) : null;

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

      <section id="validation" className="scroll-mt-6">
        <Card
          title="Do the risk scores work?"
          subtitle={`Spearman correlation of each measure with the stock's maximum drawdown over the next 20 and 60 sessions, pooled over the core companies, with a moving-block bootstrap 95% interval (blocks of 20 sessions). A useful risk measure correlates negatively. Windows overlap and the four companies share one SOL cycle, so the effective sample is about ${nEff ? Math.round(nEff) : "?"} independent windows, not the row count.`}
        >
          <p className="mb-3 text-sm">
            Rule, fixed before testing: {adoption?.rule ?? "–"}.{" "}
            {adoption?.adopted ? (
              <strong>Adopted: {adoption.adopted}.</strong>
            ) : (
              <strong>
                No composite score passed, so the dashboard shows no composite. mNAV alone passed: a high premium preceded larger
                drawdowns at every core company.
              </strong>
            )}{" "}
            Being under water on cost and having debt (solvency) moved the other way in this sample: drawdowns were smaller after SOL
            had already fallen. Neither is evidence that debt is safe; the sample contains no default, so the cover price is shown as a
            structural measure, not a validated signal.
          </p>
          {(["score", "baseline", "component"] as const).map((k) => (
            <div key={k} className="mt-4">
              <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">{KIND_LABEL[k]}</h3>
              <div className="-mx-4 overflow-x-auto sm:mx-0">
                <ValidationTable rows={validation.filter((r) => r.kind === k)} />
              </div>
            </div>
          ))}
          <ul className="mt-4 grid gap-1 text-xs text-muted sm:grid-cols-2">
            <li>v1: SOL vs cost 30, β 25, |ln mNAV| 15, SOL per share 15, forecast downside 15</li>
            <li>v2a: solvency 35 (cover price distance), premium 30 (ln mNAV above 1), SOL per share 20, shrunk β 15</li>
            <li>v2b: v2a plus SOL vs cost 20, counted only when the company has net debt</li>
            <li>Solvency band: net cash 0; SOL 50% above the cover price 0; at it 70; 50% below it 100</li>
          </ul>
        </Card>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        {betas && (
          <Card
            title="Which β to trust"
            subtitle={`Mean absolute error against the β realized over the next ${betas.horizon} sessions (overlapping windows).`}
          >
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted">
                  <th className="py-2 text-left font-medium">Estimator</th>
                  <th className="text-right font-medium">All</th>
                  {Object.keys(betas.per_company).map((t) => (
                    <th key={t} className="text-right font-medium">
                      {t}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ["beta_60", "β60 as measured"],
                    ["beta_60_shrunk", "β60 shrunk toward 1"],
                    ["one", "β = 1"],
                  ] as const
                ).map(([k, label]) => (
                  <tr key={k} className="border-b border-border/60 last:border-0">
                    <td className="py-1.5">{label}</td>
                    <td className="text-right font-medium">{betas.mae[k]?.toFixed(3) ?? "–"}</td>
                    {Object.values(betas.per_company).map((pc, i) => (
                      <td key={i} className="text-right text-muted">
                        {pc[k]?.toFixed(3) ?? "–"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-muted">
              A constant β of 1 predicts next quarter&apos;s β better than the measured one: day-to-day β is mostly noise. The company
              pages show β with its interval for that reason, and the shrunk β is what the score uses.
            </p>
          </Card>
        )}
        {costs.length > 0 && (
          <Card title="Cost basis from filings" subtitle="Quarter ends where a filing reports the cost of a counted number of SOL, against the weighted average of priced purchases up to that date.">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted">
                  <th className="py-2 text-left font-medium">Company</th>
                  <th className="text-left font-medium">Quarter end</th>
                  <th className="text-right font-medium">Filing</th>
                  <th className="text-right font-medium">Purchases</th>
                  <th className="text-right font-medium">Priced share</th>
                </tr>
              </thead>
              <tbody>
                {costs.map((c) => (
                  <tr key={`${c.ticker}-${c.period_end}`} className="border-b border-border/60 last:border-0">
                    <td className="py-1.5">{c.ticker}</td>
                    <td>{c.period_end}</td>
                    <td className="text-right">
                      {usd(c.filing_cost_per_sol, 2)}
                      {c.source === "manual" && <span className="ml-1 text-xs text-muted">text</span>}
                    </td>
                    <td className="text-right text-muted">{c.tx_cost_per_sol == null ? "–" : usd(c.tx_cost_per_sol, 2)}</td>
                    <td className="text-right text-muted">{c.tx_coverage == null ? "–" : `${Math.round(c.tx_coverage * 100)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-muted">
              FWDI and DFDV do not count their SOL in every filing, and their reported fair value has covered as little as 40–60% of
              the SOL CoinGecko counts (the rest is likely held as LSTs), so their cost stays transaction-based. The weekend DFDVx test
              is on the{" "}
              <Link href="/onchain" className="underline">
                Onchain
              </Link>{" "}
              page.
            </p>
          </Card>
        )}
      </div>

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
              {blendGain != null && (
                <>
                  {" "}
                  Averaging Chronos-2 with the β line lowers the 20-session error by a further {(blendGain * 100).toFixed(0)}%; the
                  published forecasts use that average (see the experiments below).
                </>
              )}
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
                  <tr key={v} className={`border-b border-border/60 last:border-0 ${v === best ? "font-medium" : ""}`}>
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
                <th className="text-right font-medium">+ network activity</th>
                <th className="text-right font-medium">Random walk</th>
                <th className="text-right font-medium">Used</th>
              </tr>
            </thead>
            <tbody>
              {["0.1", "0.5", "0.9"].map((a) => (
                <tr key={a} className="border-b border-border/60 last:border-0">
                  <td className="py-1.5">q{Number(a) * 100}</td>
                  <td className="text-right">{Number(m[`lgbm_${a}`]).toFixed(4)}</td>
                  <td className="text-right">{m[`lgbm_onchain_${a}`] == null ? "–" : Number(m[`lgbm_onchain_${a}`]).toFixed(4)}</td>
                  <td className="text-right">{Number(m[`rw_${a}`]).toFixed(4)}</td>
                  <td className="text-right">
                    {choice[a] ? MODEL_LABEL[choice[a]] ?? choice[a] : (m.use_lgbm as Record<string, boolean> | undefined)?.[a] ? "LightGBM" : "random walk"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted">
            Pinball loss of the SOL log return, lower is better. Each quantile uses whichever model won. Network activity (DefiLlama: DEX
            volume momentum, 30-day changes of stablecoin supply and TVL in SOL) is from the previous complete UTC day; fee momentum was
            dropped after the experiments below.
          </p>
        </Card>
      )}

      {(experiments.sol || experiments.dat) && (
        <Card
          title="Experiments: which covariates, in which form, which target"
          subtitle="Each variant is scored the same way as production. Nothing changes in production unless a variant wins by more than the noise."
        >
          <div id="experiments" className="scroll-mt-20" />
          <ExperimentTables experiments={experiments} />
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
