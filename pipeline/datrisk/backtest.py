"""`datrisk backtest`: rolling-origin evaluation of the DAT price forecasts (plan 8.5).

Variants, all on the split-adjusted log share price:
  1 random_walk   last price, quantiles from 60-session realized volatility
  2 univariate    Chronos-2, price only
  3 past_cov      + past-only covariates (market-cap mNAV, beta, volume)
  4 sol_forecast  + known-future SOL along a flat path (the random walk's median; the
                  LightGBM SOL model is evaluated on SOL itself, in its cross-validation)
  5 oracle        + the SOL path that actually happened (an upper bound)
  6 past_cov_onchain  3 + Solana network activity (DEX volume, chain fees, stablecoin
                  supply) as past-only covariates
  7 oracle_onchain    5 + the same activity covariates. Production forecasts use them only
                  when 7 beats 5 at 20 sessions (forecast.onchain_decision)
  8 oracle_onchain_known  5 + the activity that actually happened over the forecast window,
                  as known-future covariates. A diagnostic upper bound: if even the realized
                  activity does not help, a model forecasting activity cannot either.
  9 beta_line     last price + shrunk beta x the SOL path that happened, normal residual band
 10 blend         the quantile average of 5 and 9: what production publishes
                  (forecast.combine), with the SOL path known
 11 grid          what the dashboard actually shows: the published model run on the seven
                  straight stress paths, read at the SOL move that happened (forecast.read_grid).
                  The gap to 10 is the cost of drawing SOL's path as a straight line and of
                  reading between scenarios; live forecasts are scored the same way
                  (forecast.score_conditional)

Besides the loss and the 80% coverage, each variant's probability-integral-transform counts
are stored (ml.model_runs.metrics): how often the outcome fell in each of the eight intervals
the seven quantiles cut. Calibrated quantiles put 5, 5, 15, 25, 25, 15, 5 and 5% there.

The gap between 4 and 5 is the cost of not knowing SOL, which is why the
dashboard shows forecasts per SOL scenario rather than one number.
Each origin only sees data available at that origin's close.
"""

from __future__ import annotations

import math
import uuid
from typing import Any

import numpy as np
import pandas as pd
import psycopg
from psycopg.types.json import Jsonb

from datrisk.forecast import (
    CHRONOS_WEIGHT,
    HORIZON,
    ONCHAIN_COVARIATES,
    QUANTILES,
    STRESS,
    _is_level,
    beta_line,
    build_context,
    chain_covariates,
    combine,
    future_frame,
    load_chain,
    load_chronos,
    load_dat,
    onchain_decision,
    predict_prices,
    read_grid,
    stress_path,
)
from datrisk.settings import alive

VARIANTS = (
    "random_walk",
    "univariate",
    "past_cov",
    "sol_forecast",
    "oracle",
    "past_cov_onchain",
    "oracle_onchain",
    "oracle_onchain_known",
    "beta_line",
    "blend",
    "grid",
)
PIT_EXPECTED = (0.05, 0.05, 0.15, 0.25, 0.25, 0.15, 0.05, 0.05)  # shares between the 7 quantiles
EVAL_HORIZONS = (5, 10, 20)
Z = {0.05: -1.6449, 0.1: -1.2816, 0.25: -0.6745, 0.5: 0.0, 0.75: 0.6745, 0.9: 1.2816, 0.95: 1.6449}


def _pinball_mean(y: float, qs: np.ndarray) -> float:
    d = y - qs
    a = np.array(QUANTILES)
    return float(np.mean(np.maximum(a * d, (a - 1) * d)))


def _actuals(dat: pd.DataFrame, origin: pd.Timestamp) -> tuple[dict[str, pd.Series], dict[str, pd.Series]]:
    """Per ticker: log price on the origin's share basis, and SOL at the US close, after the origin."""
    px, sol = {}, {}
    for ticker, g in dat.groupby("ticker"):
        g = g.set_index("date").sort_index()
        split_index = g["split_ratio"].fillna(1.0).cumprod()
        if origin not in split_index.index:
            continue
        px[ticker] = np.log(g["close"] * split_index / split_index.loc[origin])
        sol[ticker] = g["sol"]
    return px, sol


def backtest(conn: psycopg.Connection, n_origins: int = 26, step: int = 5) -> dict[str, Any]:
    sessions = [
        r[0]
        for r in conn.execute("SELECT DISTINCT session_date FROM mart.features_daily ORDER BY 1").fetchall()
    ]
    usable = sessions[: len(sessions) - HORIZON]
    origins = usable[::-1][::step][:n_origins][::-1]
    dat_all = load_dat(conn, sessions[-1])
    chain = load_chain(conn)
    # what production would publish today: with network activity only if the last backtest favoured it
    with_activity, _ = onchain_decision(conn)
    pipe, model_ver = load_chronos()
    records: list[dict[str, Any]] = []
    for origin in origins:
        o = pd.Timestamp(origin)
        dat = dat_all[dat_all["date"] <= o]
        ctx, state = build_context(dat, origin, chain=chain)
        if ctx.empty:
            continue
        onchain = [c for c in ONCHAIN_COVARIATES if c in ctx.columns]
        full, ctx = ctx, ctx.drop(columns=onchain)  # ctx: without network activity, as before
        px_actual, sol_actual = _actuals(dat_all, o)
        dates = pd.bdate_range(o + pd.offsets.BDay(1), periods=HORIZON)
        tickers = list(ctx["item_id"].unique())
        preds: dict[str, pd.DataFrame] = {}
        target_only = ctx[["item_id", "timestamp", "log_px"]]
        preds["univariate"] = predict_prices(pipe, target_only, None)
        preds["past_cov"] = predict_prices(pipe, ctx.drop(columns=["log_sol", "log_cost_ratio"]), None)
        preds["sol_forecast"] = predict_prices(pipe, ctx, future_frame(ctx, state, origin, np.zeros(HORIZON)))
        oracle_frames, oracle_paths = [], {}
        for t in tickers:
            realized = sol_actual[t].reindex(dates).ffill()
            path = np.log(realized.to_numpy() / state[t]["sol"])
            if np.isnan(path).any():
                path = np.nan_to_num(path, nan=0.0)
            oracle_paths[t] = path
            oracle_frames.append(future_frame(ctx[ctx["item_id"] == t], state, origin, path))
        oracle_future = pd.concat(oracle_frames, ignore_index=True)
        preds["oracle"] = predict_prices(pipe, ctx, oracle_future)
        # the published scenarios at this origin: Chronos-2 on each straight stress path, with the
        # covariates production uses
        published = full if with_activity and onchain else ctx
        stress_preds = {
            x: predict_prices(pipe, published, future_frame(published, state, origin, stress_path(x)))
            for x in STRESS
        }
        if onchain:
            preds["past_cov_onchain"] = predict_prices(
                pipe, full.drop(columns=["log_sol", "log_cost_ratio"]), None
            )
            preds["oracle_onchain"] = predict_prices(pipe, full, oracle_future)
            realized = chain_covariates(chain, dates)[onchain].reset_index(drop=True)
            known = pd.concat(
                [
                    f.reset_index(drop=True).join(realized)
                    for _, f in oracle_future.groupby("item_id", sort=False)
                ],
                ignore_index=True,
            )
            preds["oracle_onchain_known"] = predict_prices(pipe, full, known)

        for t in tickers:
            hist = ctx.loc[ctx["item_id"] == t, "log_px"].dropna()
            last = hist.iloc[-1]
            r = hist.diff().dropna()
            sigma = r.tail(60).std()
            naive_mae = r.abs().mean()  # in-sample one-step naive error, for MASE
            stress_q = {}  # stress level -> horizon x 7 log-price quantiles, as published
            if np.isfinite(state[t]["resid_sd"]):
                for x, pred in stress_preds.items():
                    g = pred[pred["item_id"] == t].sort_values("timestamp")
                    qcols = sorted((c for c in g.columns if _is_level(c)), key=float)
                    stress_q[x] = combine(g[qcols].to_numpy(), state[t], stress_path(x))
            for h in EVAL_HORIZONS:
                target_date = dates[h - 1]
                y = px_actual[t].get(target_date)
                if y is None or not np.isfinite(y):
                    continue
                rw = np.array([last + Z[a] * sigma * math.sqrt(h) for a in QUANTILES])
                qsets = {"random_walk": rw}
                for v in (v for v in VARIANTS if v in preds):
                    g = preds[v][preds[v]["item_id"] == t].sort_values("timestamp")
                    qcols = sorted((c for c in g.columns if _is_level(c)), key=float)
                    qsets[v] = np.sort(g[qcols].to_numpy()[h - 1])
                if np.isfinite(state[t]["resid_sd"]):
                    qsets["beta_line"] = beta_line(state[t], oracle_paths[t])[h - 1]
                    chronos = (
                        qsets["oracle_onchain"]
                        if with_activity and "oracle_onchain" in qsets
                        else qsets["oracle"]
                    )
                    qsets["blend"] = CHRONOS_WEIGHT * chronos + (1 - CHRONOS_WEIGHT) * qsets["beta_line"]
                outside = None
                if stress_q:
                    moves = np.array([stress_path(x)[h - 1] for x in stress_q])
                    grid_q = np.array([q[h - 1] for q in stress_q.values()])
                    qsets["grid"], outside = read_grid(float(oracle_paths[t][h - 1]), moves, grid_q)
                for v, qs in qsets.items():
                    records.append({
                        "variant": v, "ticker": t, "horizon": h, "origin": str(origin),
                        "wql": _pinball_mean(y, qs),
                        "ae_scaled": abs(y - qs[QUANTILES.index(0.5)]) / naive_mae if naive_mae > 0 else np.nan,
                        "covered_80": bool(qs[QUANTILES.index(0.1)] <= y <= qs[QUANTILES.index(0.9)]),
                        "pit": int(np.searchsorted(np.sort(qs), y)),  # quantiles below the outcome, 0..7
                        "outside_grid": outside if v == "grid" else None,
                    })  # fmt: skip
    df = pd.DataFrame(records)
    eval_id = uuid.uuid4()
    if df.empty:
        return {"eval_id": str(eval_id), "origins": 0}
    groups = [("ticker", "horizon"), ("horizon",)]
    rows = []
    for keys in groups:
        agg = df.groupby(["variant", *keys]).agg(
            wql=("wql", "mean"),
            mase=("ae_scaled", "mean"),
            coverage_80=("covered_80", "mean"),
            n=("wql", "size"),
        )
        for idx, r in agg.iterrows():
            variant, *rest = idx if isinstance(idx, tuple) else (idx,)
            ticker = rest[0] if len(keys) == 2 else "ALL"
            horizon = rest[-1]
            rows.append(
                (
                    eval_id,
                    variant,
                    ticker,
                    int(horizon),
                    float(r.wql),
                    float(r.mase),
                    float(r.coverage_80),
                    int(r.n),
                )
            )
    metrics = {
        "pit_expected": list(PIT_EXPECTED),
        "pit": {
            v: {
                str(h): np.bincount(g["pit"], minlength=len(PIT_EXPECTED)).tolist()
                for h, g in gv.groupby("horizon")
            }
            for v, gv in df.groupby("variant")
        },
        "grid_outside": {
            str(h): float(g["outside_grid"].mean()) for h, g in df[df["variant"] == "grid"].groupby("horizon")
        },
    }
    with alive(conn) as db:
        db.execute(
            """INSERT INTO ml.model_runs (model_run_id, origin, stage, model_ver, config, metrics)
               VALUES (%s, %s, 'backtest', %s, %s, %s)""",
            (eval_id, origins[-1], model_ver,
             Jsonb({"origins": [str(o) for o in origins], "step_sessions": step,
                    "horizons": list(EVAL_HORIZONS), "variants": list(VARIANTS)}),
             Jsonb(metrics)),
        )  # fmt: skip
        with db.cursor() as cur:
            cur.executemany(
                """INSERT INTO ml.backtest_metrics (eval_id, variant, ticker, horizon, wql, mase, coverage_80, n)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
                rows,
            )
    summary = df.groupby(["variant", "horizon"])["wql"].mean().unstack().round(4)
    return {"eval_id": str(eval_id), "origins": len(origins), "records": len(df), "wql": summary.to_dict()}
