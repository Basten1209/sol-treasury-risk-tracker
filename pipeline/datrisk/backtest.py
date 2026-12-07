"""`datrisk backtest`: rolling-origin evaluation of the DAT price forecasts (plan 8.5).

Variants, all on the split-adjusted log share price:
  1 random_walk   last price, quantiles from 60-session realized volatility
  2 univariate    Chronos-2, price only
  3 past_cov      + past-only covariates (market-cap mNAV, beta, volume)
  4 sol_forecast  + known-future SOL along the selected SOL model's median path
                  (the random walk when LightGBM did not beat it: flat SOL)
  5 oracle        + the SOL path that actually happened (an upper bound)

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
    HORIZON,
    QUANTILES,
    _is_level,
    build_context,
    future_frame,
    load_chronos,
    load_dat,
    predict_prices,
)

VARIANTS = ("random_walk", "univariate", "past_cov", "sol_forecast", "oracle")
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
    pipe, model_ver = load_chronos()
    records: list[dict[str, Any]] = []
    for origin in origins:
        o = pd.Timestamp(origin)
        dat = dat_all[dat_all["date"] <= o]
        ctx, state = build_context(dat, origin)
        if ctx.empty:
            continue
        px_actual, sol_actual = _actuals(dat_all, o)
        dates = pd.bdate_range(o + pd.offsets.BDay(1), periods=HORIZON)
        tickers = list(ctx["item_id"].unique())
        preds: dict[str, pd.DataFrame] = {}
        target_only = ctx[["item_id", "timestamp", "log_px"]]
        preds["univariate"] = predict_prices(pipe, target_only, None)
        preds["past_cov"] = predict_prices(pipe, ctx.drop(columns=["log_sol", "log_cost_ratio"]), None)
        preds["sol_forecast"] = predict_prices(pipe, ctx, future_frame(ctx, state, origin, np.zeros(HORIZON)))
        oracle_frames = []
        for t in tickers:
            realized = sol_actual[t].reindex(dates).ffill()
            path = np.log(realized.to_numpy() / state[t]["sol"])
            if np.isnan(path).any():
                path = np.nan_to_num(path, nan=0.0)
            oracle_frames.append(future_frame(ctx[ctx["item_id"] == t], state, origin, path))
        preds["oracle"] = predict_prices(pipe, ctx, pd.concat(oracle_frames, ignore_index=True))

        for t in tickers:
            hist = ctx.loc[ctx["item_id"] == t, "log_px"].dropna()
            last = hist.iloc[-1]
            r = hist.diff().dropna()
            sigma = r.tail(60).std()
            naive_mae = r.abs().mean()  # in-sample one-step naive error, for MASE
            for h in EVAL_HORIZONS:
                target_date = dates[h - 1]
                y = px_actual[t].get(target_date)
                if y is None or not np.isfinite(y):
                    continue
                rw = np.array([last + Z[a] * sigma * math.sqrt(h) for a in QUANTILES])
                qsets = {"random_walk": rw}
                for v in ("univariate", "past_cov", "sol_forecast", "oracle"):
                    g = preds[v][preds[v]["item_id"] == t].sort_values("timestamp")
                    qcols = sorted((c for c in g.columns if _is_level(c)), key=float)
                    qsets[v] = g[qcols].to_numpy()[h - 1]
                for v, qs in qsets.items():
                    records.append({
                        "variant": v, "ticker": t, "horizon": h, "origin": str(origin),
                        "wql": _pinball_mean(y, qs),
                        "ae_scaled": abs(y - qs[QUANTILES.index(0.5)]) / naive_mae if naive_mae > 0 else np.nan,
                        "covered_80": bool(qs[QUANTILES.index(0.1)] <= y <= qs[QUANTILES.index(0.9)]),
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
    conn.execute(
        """INSERT INTO ml.model_runs (model_run_id, origin, stage, model_ver, config)
           VALUES (%s, %s, 'backtest', %s, %s)""",
        (eval_id, origins[-1], model_ver,
         Jsonb({"origins": [str(o) for o in origins], "step_sessions": step,
                                   "horizons": list(EVAL_HORIZONS), "variants": list(VARIANTS)})),
    )  # fmt: skip
    with conn.cursor() as cur:
        cur.executemany(
            """INSERT INTO ml.backtest_metrics (eval_id, variant, ticker, horizon, wql, mase, coverage_80, n)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
            rows,
        )
    summary = df.groupby(["variant", "horizon"])["wql"].mean().unstack().round(4)
    return {"eval_id": str(eval_id), "origins": len(origins), "records": len(df), "wql": summary.to_dict()}
