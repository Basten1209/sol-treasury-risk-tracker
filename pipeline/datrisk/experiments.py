"""`datrisk experiment`: which covariates, in which form, and which target (docs/analysis-plan.md, I).

Each kind runs in its own process (LightGBM and torch ship clashing OpenMP runtimes on macOS)
and appends one row to ml.experiments. Nothing here changes the production forecasts.

sol  The LightGBM SOL model under production's expanding-window CV (6 folds of 180 days, a
     32-day gap, as forecast.cross_validate). Arms: market features only; production (market +
     four activity features); production minus each; market plus each activity transform
     alone; whole families (30-day changes, year-over-year changes); and the target in units
     of 30-day volatility, y / (rv30 * sqrt(k)), instead of the raw k-day log return. The
     "selected" set keeps the single transforms that beat market-only on the four older folds
     and is judged on the two newest, so it is not scored only on the data that picked it.
dat  The Chronos-2 DAT backtest with the realized SOL path as the known future (the scenario
     setting the dashboard uses), 26 origins five sessions apart. Arms drop one covariate at a
     time, add network activity as levels, 30-day changes or year-over-year changes, and swap
     the target from the log price to the daily log return, with the daily SOL return as the
     known covariate. Return quantiles are cumulated by simulation, treating daily returns
     given the SOL path as independent. The beta line (forecast.beta_line) and its quantile
     average with Chronos-2 (forecast.combine, production since 2026-12-07) are scored too;
     every arm is compared with production and with Chronos-2 alone.
"""

from __future__ import annotations

import math
import uuid
from typing import Any

import numpy as np
import pandas as pd
import psycopg
from psycopg.types.json import Jsonb

from datrisk import forecast as fc
from datrisk.settings import alive

SEED = 20261207
SELECTION_FOLDS = 4
FAMILIES = {
    "30-day change": ["dex_g30", "fees_g30", "stable_g30", "tvl_sol_g30"],
    "year-over-year": ["dex_yoy", "fees_yoy", "stable_yoy", "tvl_sol_yoy"],
}
SOL_CANDIDATES = [
    "dex_mom", "dex_g30", "dex_yoy", "fees_mom", "fees_g30", "fees_yoy", "stable_g30", "stable_g90",
    "stable_yoy", "tvl_sol_g30", "tvl_sol_g90", "tvl_sol_yoy", "tvl_g30", "tvl_yoy",
]  # fmt: skip
EVAL_HORIZONS = (5, 10, 20)
ZL = np.array([-1.6449, -1.2816, -0.6745, 0.0, 0.6745, 1.2816, 1.6449])  # normal scores of fc.QUANTILES
PAST = ["mnav_mcap", "beta_60", "log_volume"]
KNOWN_PX = ["log_sol", "log_cost_ratio"]
KNOWN_RET = ["r_sol", "log_cost_ratio"]
CHRONOS_PRICE = "price"  # Chronos-2 alone, production until 2026-12-07
PRODUCTION_DAT = "price + β line (production)"


def _clean(obj: Any) -> Any:
    """JSON for jsonb: NaN and infinities become null."""
    if isinstance(obj, dict):
        return {str(k): _clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_clean(v) for v in obj]
    if isinstance(obj, (float, np.floating)):
        return float(obj) if math.isfinite(obj) else None
    if isinstance(obj, np.integer):
        return int(obj)
    if isinstance(obj, np.bool_):
        return bool(obj)
    return obj


def _store(conn: psycopg.Connection, kind: str, origin, model_ver: str, config: dict, results: dict) -> str:
    eid = uuid.uuid4()
    with alive(conn) as db:
        db.execute(
            """INSERT INTO ml.experiments (experiment_id, kind, origin, model_ver, config, results)
               VALUES (%s, %s, %s, %s, %s, %s)""",
            (eid, kind, origin, model_ver, Jsonb(_clean(config)), Jsonb(_clean(results))),
        )
    return str(eid)


# ------------------------------------------------------------------ sol: LightGBM


def _folds(x: pd.DataFrame, folds: int = 6, block_days: int = 180) -> list[tuple[pd.Timestamp, Any, Any]]:
    """The test blocks of forecast.cross_validate, oldest first."""
    end = x["d"].max()
    out = []
    for i in range(folds, 0, -1):
        start = end - pd.Timedelta(days=block_days * i)
        test = x[(x["d"] > start) & (x["d"] <= start + pd.Timedelta(days=block_days))]
        train = x[x["d"] + pd.Timedelta(days=fc.MAX_DAYS) <= start]
        if len(test) and len(train) >= 5000:
            out.append((start, train, test))
    return out


def _vol_unit(df: pd.DataFrame) -> np.ndarray:
    return df["rv30"].to_numpy() * np.sqrt(df["k"].to_numpy())


def _fold_losses(train: pd.DataFrame, test: pd.DataFrame, features: list[str], target: str) -> list[float]:
    """Pinball loss (q10, q50, q90) on the raw log return, whatever the training target."""
    scaled = target == "vol-scaled return"
    tr = train.assign(y=train["y"] / _vol_unit(train)) if scaled else train
    q = fc.predict_quantiles(fc.fit_quantiles(tr, features), test, features)
    if scaled:
        q = q * _vol_unit(test)[:, None]
    y = test["y"].to_numpy()
    return [fc.pinball(y, q[:, j], a) for j, a in enumerate(fc.SOL_ALPHAS)]


def sol_experiment(conn: psycopg.Connection, origin=None) -> dict[str, Any]:
    origin = origin or fc._latest_origin(conn)
    daily = fc.load_daily(conn)
    act = fc.chain_transforms(fc.load_chain(conn), daily["sol"])
    feats = fc.sol_features(daily).join(act, how="left")
    x = fc.training_rows(feats, daily["sol"], pd.Timestamp(origin))
    folds = _folds(x)
    arms: dict[str, dict[str, Any]] = {}
    losses: dict[str, np.ndarray] = {}

    def run(name: str, features: list[str], target: str = "return") -> None:
        arms[name] = {"features": features, "target": target}
        losses[name] = np.array([_fold_losses(tr, te, features, target) for _, tr, te in folds])
        print(f"  {name}: {losses[name].mean():.5f}", flush=True)

    arms["random walk"] = {"features": [], "target": "return"}
    losses["random walk"] = np.array(
        [
            [fc.pinball(te["y"].to_numpy(), fc.Z[a] * _vol_unit(te), a) for a in fc.SOL_ALPHAS]
            for *_, te in folds
        ]
    )
    market, prod = list(fc.FEATURES), fc.FEATURES + fc.ONCHAIN_FEATURES
    run("market", market)
    run("production", prod)
    for c in fc.ONCHAIN_FEATURES:
        run(f"production − {c}", [f for f in prod if f != c])
    for c in SOL_CANDIDATES:
        run(f"market + {c}", market + [c])
    for fam, cols in FAMILIES.items():
        run(f"market + {fam}", market + cols)
    k = SELECTION_FOLDS
    selected = [c for c in SOL_CANDIDATES if losses[f"market + {c}"][:k].mean() < losses["market"][:k].mean()]
    if len(selected) > 1:
        run("market + selected", market + selected)
    for name in ["market", "production", *(f"market + {f}" for f in FAMILIES)] + (
        ["market + selected"] if len(selected) > 1 else []
    ):
        run(f"{name}, vol-scaled target", arms[name]["features"], "vol-scaled return")

    base, rw = losses["market"], losses["random walk"]
    summary = []
    for name, L in losses.items():
        summary.append({
            "arm": name,
            "target": arms[name]["target"],
            "added": [f for f in arms[name]["features"] if f not in fc.FEATURES],
            "loss": {str(a): L[:, j].mean() for j, a in enumerate(fc.SOL_ALPHAS)},
            "mean_loss": L.mean(),
            "vs_market_pct": L.mean() / base.mean() - 1,
            "folds_better_than_market": int((L.mean(axis=1) < base.mean(axis=1)).sum()),
            "holdout_vs_market_pct": L[k:].mean() / base[k:].mean() - 1,
            "vs_rw_pct": {str(a): L[:, j].mean() / rw[:, j].mean() - 1 for j, a in enumerate(fc.SOL_ALPHAS)},
            "fold_losses": L.tolist(),
        })  # fmt: skip
    results = {
        "folds": [{"start": str(s.date()), "test_rows": len(te)} for s, _, te in folds],
        "selection_folds": k,
        "selected": selected,
        "summary": summary,
    }
    config = {
        "params": fc.LGBM_PARAMS,
        "max_days": fc.MAX_DAYS,
        "train_rows": len(x),
        "candidates": SOL_CANDIDATES,
    }
    eid = _store(conn, "sol", origin, fc.LGBM_VER, config, results)
    table = sorted(summary, key=lambda r: r["mean_loss"])
    return {
        "experiment_id": eid,
        "origin": str(origin),
        "selected": selected,
        "ranking": [
            f"{r['arm']}: {r['mean_loss']:.5f} ({r['vs_market_pct']:+.1%} vs market, "
            f"{r['folds_better_than_market']}/{len(folds)} folds, holdout {r['holdout_vs_market_pct']:+.1%}, "
            f"q50 vs rw {r['vs_rw_pct']['0.5']:+.1%})"
            for r in table
        ],
    }


# ------------------------------------------------------------------ dat: Chronos-2


def dat_arms() -> dict[str, tuple[str, list[str], list[str]]]:
    """name -> (target, past-only covariates, known-future covariates)."""
    a = {
        CHRONOS_PRICE: ("log_px", PAST, KNOWN_PX),
        "price − mNAV": ("log_px", ["beta_60", "log_volume"], KNOWN_PX),
        "price − beta": ("log_px", ["mnav_mcap", "log_volume"], KNOWN_PX),
        "price − volume": ("log_px", ["mnav_mcap", "beta_60"], KNOWN_PX),
        "price − cost ratio": ("log_px", PAST, ["log_sol"]),
        "price, SOL only": ("log_px", [], ["log_sol"]),
        "price + activity levels": ("log_px", PAST + ["dex_lvl", "fees_lvl", "stable_lvl"], KNOWN_PX),
    }
    for fam, cols in FAMILIES.items():
        a[f"price + activity {fam}"] = ("log_px", PAST + cols, KNOWN_PX)
    for c in FAMILIES["year-over-year"]:
        a[f"price + {c}"] = ("log_px", PAST + [c], KNOWN_PX)
    a |= {
        "return, no covariates": ("r_px", [], []),
        "return, SOL only": ("r_px", [], ["r_sol"]),
        "return": ("r_px", PAST, KNOWN_RET),
        "return − past": ("r_px", [], KNOWN_RET),
    }
    for fam, cols in FAMILIES.items():
        a[f"return + activity {fam}"] = ("r_px", PAST + cols, KNOWN_RET)
    a |= {  # Chronos forecasts only what β × SOL leaves over; β × the SOL path is added back
        "excess return, no covariates": ("e_px", [], []),
        "excess return, SOL return known": ("e_px", [], ["r_sol"]),
        "excess return + past": ("e_px", PAST, []),
        "excess return + activity year-over-year": ("e_px", PAST + FAMILIES["year-over-year"], []),
    }
    return a


BETA_LINE = "β line"  # forecast.beta_line: shrunk β, as in production
BLENDS = {  # forecast.combine: CHRONOS_WEIGHT x the Chronos-2 arm + the rest x the β line
    PRODUCTION_DAT: CHRONOS_PRICE,
    "return, SOL only + β line": "return, SOL only",
    "price + activity year-over-year + β line": "price + activity year-over-year",
}


def add_return_columns(ctx: pd.DataFrame) -> pd.DataFrame:
    """r_px: log return between consecutive closes (NaN on holidays, two-day return after one);
    r_sol: change of the SOL log price at the US close, which lines up the same way;
    e_px: r_px - beta * r_sol with each company's 60-session beta at the origin (the excess return)."""
    parts = []
    for _, g in ctx.groupby("item_id", sort=False):
        v = g["log_px"].dropna()
        parts.append(v.diff().reindex(g.index))
    ctx = ctx.copy()
    ctx["r_px"] = pd.concat(parts)
    ctx["r_sol"] = ctx.groupby("item_id", sort=False)["log_sol"].diff().fillna(0.0)
    beta0 = ctx.groupby("item_id", sort=False)["beta_60"].transform("last")
    ctx["e_px"] = ctx["r_px"] - beta0 * ctx["r_sol"]
    return ctx


def add_activity(ctx: pd.DataFrame, act: pd.DataFrame) -> pd.DataFrame:
    ts = pd.DatetimeIndex(sorted(ctx["timestamp"].unique()))
    a = act.reindex(ts, method="ffill").ffill().bfill()
    return ctx.join(a, on="timestamp")


def future_known(ctx: pd.DataFrame, state: dict, origin, paths: dict[str, np.ndarray]) -> pd.DataFrame:
    dates = fc.future_business_days(origin)
    frames = []
    for t in ctx["item_id"].unique():
        s, path = state[t], paths[t]
        log_sol = math.log(s["sol"]) + path
        cost = s["avg_cost"] or s["sol"]
        frames.append(
            pd.DataFrame({
                "item_id": t, "timestamp": dates, "log_sol": log_sol,
                "log_cost_ratio": math.log(cost) - log_sol, "r_sol": np.diff(path, prepend=0.0),
            })
        )  # fmt: skip
    return pd.concat(frames, ignore_index=True)


def predict_arm(pipe, ctx: pd.DataFrame, fut: pd.DataFrame, target: str, past: list[str], known: list[str]):
    """Per ticker, HORIZON x 7 sorted quantiles of the target."""
    cols = ["item_id", "timestamp", target, *past, *known]
    pred = pipe.predict_df(
        ctx[cols], future_df=fut[["item_id", "timestamp", *known]] if known else None,
        id_column="item_id", timestamp_column="timestamp", target=target,
        prediction_length=fc.HORIZON, quantile_levels=fc.QUANTILES,
    )  # fmt: skip
    out = {}
    for t, g in pred.groupby("item_id"):
        g = g.sort_values("timestamp")
        qcols = sorted((c for c in g.columns if fc._is_level(c)), key=float)
        out[t] = np.sort(g[qcols].to_numpy(), axis=1)
    return out


def cumulate(qs: np.ndarray, z: np.ndarray) -> np.ndarray:
    """Quantiles of the cumulative sum of independent daily draws, each from the piecewise-linear
    quantile function through the 7 predicted quantiles (linear in normal scores beyond 5%/95%).
    qs: HORIZON x 7 daily quantiles; z: n x HORIZON standard normal draws. Returns HORIZON x 7."""
    lo = (qs[:, 1] - qs[:, 0]) / (ZL[1] - ZL[0])
    hi = (qs[:, -1] - qs[:, -2]) / (ZL[-1] - ZL[-2])
    draws = np.empty_like(z)
    for j in range(qs.shape[0]):
        v = np.interp(z[:, j], ZL, qs[j])
        v = np.where(z[:, j] < ZL[0], qs[j, 0] + (z[:, j] - ZL[0]) * lo[j], v)
        draws[:, j] = np.where(z[:, j] > ZL[-1], qs[j, -1] + (z[:, j] - ZL[-1]) * hi[j], v)
    return np.quantile(draws.cumsum(axis=1), fc.QUANTILES, axis=0).T


def _pinball_mean(y: float, qs: np.ndarray) -> float:
    d = y - qs
    a = np.array(fc.QUANTILES)
    return float(np.mean(np.maximum(a * d, (a - 1) * d)))


def paired_ci(
    df: pd.DataFrame, arm: str, ref: str, h: int, block: int = 4, reps: int = 1000
) -> tuple[float, float, float]:
    """Mean wql difference arm - ref over (origin, ticker) at horizon h, with a 95% moving-block
    bootstrap interval over origins (4 origins = 20 sessions, the overlap of 20-day windows)."""
    sel = df[df["horizon"] == h].set_index(["origin", "ticker"])
    d = (sel.loc[sel["arm"] == arm, "wql"] - sel.loc[sel["arm"] == ref, "wql"]).dropna()
    if d.empty:
        return math.nan, math.nan, math.nan
    by = d.groupby(level="origin").agg(["sum", "count"])
    s, n = by["sum"].to_numpy(), by["count"].to_numpy()
    m = len(s)
    rng = np.random.default_rng(SEED)
    stats = []
    for _ in range(reps):
        starts = rng.integers(0, max(m - block, 0) + 1, size=math.ceil(m / block))
        idx = (starts[:, None] + np.arange(block)[None, :]).ravel()
        idx = idx[idx < m][:m]
        stats.append(s[idx].sum() / n[idx].sum())
    lo, hi = np.percentile(stats, [2.5, 97.5])
    return float(s.sum() / n.sum()), float(lo), float(hi)


def dat_experiment(conn: psycopg.Connection, n_origins: int = 26, step: int = 5) -> dict[str, Any]:
    from datrisk.backtest import _actuals

    sessions = [
        r[0]
        for r in conn.execute("SELECT DISTINCT session_date FROM mart.features_daily ORDER BY 1").fetchall()
    ]
    origins = sessions[: len(sessions) - fc.HORIZON][::-1][::step][:n_origins][::-1]
    dat_all = fc.load_dat(conn, sessions[-1])
    daily = fc.load_daily(conn)
    act = fc.chain_transforms(fc.load_chain(conn), daily["sol"])
    pipe, model_ver = fc.load_chronos()
    arms = dat_arms()
    records: list[dict[str, Any]] = []
    for i, origin in enumerate(origins):
        o = pd.Timestamp(origin)
        ctx, state = fc.build_context(dat_all[dat_all["date"] <= o], origin)
        if ctx.empty:
            continue
        ctx = add_return_columns(add_activity(ctx, act))
        px_actual, sol_actual = _actuals(dat_all, o)
        dates = pd.bdate_range(o + pd.offsets.BDay(1), periods=fc.HORIZON)
        tickers = list(ctx["item_id"].unique())
        paths = {
            t: np.nan_to_num(
                np.log(sol_actual[t].reindex(dates).ffill().to_numpy() / state[t]["sol"]), nan=0.0
            )
            for t in tickers
        }
        fut = future_known(ctx, state, origin, paths)
        z = np.random.default_rng(SEED + i).standard_normal((4000, fc.HORIZON))
        qsets: dict[str, dict[str, np.ndarray]] = {}
        for name, (target, past, known) in arms.items():
            pred = predict_arm(pipe, ctx, fut, target, past, known)
            if target in ("r_px", "e_px"):
                pred = {t: cumulate(q, z) for t, q in pred.items()}  # cumulative (excess) log return
            qsets[name] = pred
        for t in tickers:
            g = ctx[ctx["item_id"] == t]
            last = g["log_px"].dropna().iloc[-1]
            beta = float(g["beta_60"].iloc[-1])
            r = g[["r_px", "r_sol"]].dropna().tail(60)
            rw_sd = float(r["r_px"].std())
            betas = {"β60 line": beta, "1 × SOL line": 1.0}
            resid_sd = {k: float((r["r_px"] - b * r["r_sol"]).std()) for k, b in betas.items()}
            for h in EVAL_HORIZONS:
                y = px_actual[t].get(dates[h - 1])
                if y is None or not np.isfinite(y):
                    continue
                cand = {
                    k: last + b * paths[t][h - 1] + ZL * resid_sd[k] * math.sqrt(h) for k, b in betas.items()
                }
                cand[BETA_LINE] = fc.beta_line(state[t], paths[t])[h - 1]
                cand["random walk (SOL unknown)"] = last + ZL * rw_sd * math.sqrt(h)
                for name, (target, _, _) in arms.items():
                    q = qsets[name][t][h - 1]
                    if target == "r_px":
                        q = last + q
                    elif target == "e_px":
                        q = last + beta * paths[t][h - 1] + q
                    cand[name] = q
                for name, arm in BLENDS.items():
                    cand[name] = fc.CHRONOS_WEIGHT * cand[arm] + (1 - fc.CHRONOS_WEIGHT) * cand[BETA_LINE]
                for name, qs in cand.items():
                    records.append({
                        "arm": name, "ticker": t, "horizon": h, "origin": str(origin),
                        "wql": _pinball_mean(y, qs), "ae": abs(y - qs[3]), "covered_80": bool(qs[1] <= y <= qs[5]),
                    })  # fmt: skip
        print(f"  origin {origin} done ({i + 1}/{len(origins)})", flush=True)
    df = pd.DataFrame(records)
    summary = []
    for (arm, h), g in df.groupby(["arm", "horizon"]):
        diff, lo, hi = paired_ci(df, arm, PRODUCTION_DAT, h) if arm != PRODUCTION_DAT else (0.0, 0.0, 0.0)
        d2, lo2, hi2 = paired_ci(df, arm, CHRONOS_PRICE, h) if arm != CHRONOS_PRICE else (0.0, 0.0, 0.0)
        target, past, known = arms.get(arm, ("blend" if arm in BLENDS else "baseline", [], []))
        summary.append({
            "arm": arm, "target": target, "past": past, "known": known, "horizon": int(h),
            "wql": g["wql"].mean(), "mae": g["ae"].mean(), "coverage_80": g["covered_80"].mean(), "n": len(g),
            "vs_production": diff, "ci_lo": lo, "ci_hi": hi, "vs_chronos": d2, "ci2_lo": lo2, "ci2_hi": hi2,
        })  # fmt: skip
    by_ticker = (
        df[df["horizon"] == 20].groupby(["arm", "ticker"])["wql"].mean().unstack().round(5).to_dict("index")
    )
    results = {"summary": summary, "by_ticker_h20": by_ticker}
    config = {"origins": [str(o) for o in origins], "step_sessions": step, "horizons": list(EVAL_HORIZONS),
              "arms": {k: {"target": v[0], "past": v[1], "known": v[2]} for k, v in arms.items()},
              "blends": BLENDS, "chronos_weight": fc.CHRONOS_WEIGHT, "simulation_draws": 4000,
              "seed": SEED}  # fmt: skip
    eid = _store(conn, "dat", origins[-1], model_ver, config, results)
    h20 = sorted((r for r in summary if r["horizon"] == 20), key=lambda r: r["wql"])
    return {
        "experiment_id": eid,
        "origins": len(origins),
        "h20": [
            f"{r['arm']}: wql {r['wql']:.4f}, vs production {r['vs_production']:+.4f} "
            f"[{r['ci_lo']:+.4f}, {r['ci_hi']:+.4f}], 80% coverage {r['coverage_80']:.0%}"
            for r in h20
        ],
    }
