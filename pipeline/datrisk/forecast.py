"""`datrisk forecast`: SOL quantile paths (LightGBM) and DAT price scenarios (Chronos-2), plan 8.

Stage A trains LightGBM quantile models of the SOL log return k calendar days
ahead (k = 1..32) on SOL and BTC daily data since 2020, once with market
features only and once adding Solana network activity (DefiLlama: DEX volume
momentum, 30-day changes of stablecoin supply and of TVL in SOL), and checks each
quantile against a random walk (zero drift, 30-day realized volatility) with
expanding-window cross-validation. Each of q10, q50 and q90 comes from
whichever of the three had the lowest pinball loss, so a model is used only
where it measurably helps.

Stage B feeds each core company's split-adjusted log price to Chronos-2 with
past-only covariates (market-cap mNAV, beta, volume, and Solana network
activity when the latest backtest shows it helps) and known-future ones
(log SOL, log cost/SOL), once per SOL scenario: the three model paths and
seven fixed stress paths. Each Chronos-2 quantile is then averaged with the
same quantile of a beta line (last price + shrunk beta x the SOL path, with a
normal band from the 60-session residual volatility). In `datrisk experiment`
the line alone beat Chronos-2 for DFDV and UPXI and Chronos-2 beat it for FWDI
and HSDT; the average was close to the best for all four and beat Chronos-2
alone at 5, 10 and 20 sessions. Within a scenario the SOL path is fixed, so
mNAV is monotonic in the share price and price quantiles map to mNAV quantiles.

Variables derived from the share price are never given as future covariates
(plan 8.1): that would make the forecast an identity of the mNAV forecast.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import math
import uuid
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import psycopg
from psycopg.types.json import Jsonb

from datrisk.settings import alive

HORIZON = 20
QUANTILES = [0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95]
SOL_ALPHAS = (0.1, 0.5, 0.9)
MAX_DAYS = 32
STRESS = (-0.40, -0.20, -0.10, 0.0, 0.10, 0.20, 0.40)
LGBM_VER = "lgbm-v3"  # v2: Solana network activity features; v3: without fee momentum (datrisk experiment)
CHRONOS_MODEL = "amazon/chronos-2"
Z = {0.1: -1.2815515655446004, 0.5: 0.0, 0.9: 1.2815515655446004}
FEATURES = [
    "r1", "r3", "r7", "r14", "r30", "rv7", "rv30", "pk7", "pk30", "dd90",
    "btc_r1", "btc_r7", "btc_r30", "solbtc30", "volz30", "k",
]  # fmt: skip
# Solana network activity, from the previous complete UTC day (core.chain_metrics_daily). Chosen
# with `datrisk experiment --kind sol` (2026-12-07): dropping fee momentum lowered the CV loss in
# all six folds; year-over-year forms and volatility-scaled targets made it worse.
ONCHAIN_FEATURES = ["dex_mom", "stable_g30", "tvl_sol_g30"]
ONCHAIN_COVARIATES = ["dex_lvl", "fees_lvl", "stable_lvl"]
Z7 = np.array([-1.6449, -1.2816, -0.6745, 0.0, 0.6745, 1.2816, 1.6449])  # normal scores of QUANTILES
CHRONOS_WEIGHT = 0.5  # in the quantile average with the beta line
LGBM_PARAMS = {
    "objective": "quantile", "n_estimators": 400, "learning_rate": 0.03, "num_leaves": 15, "min_child_samples": 200,
    "subsample": 0.8, "subsample_freq": 1, "colsample_bytree": 0.8, "random_state": 7, "verbose": -1,
}  # fmt: skip


# ------------------------------------------------------------------ Stage A: SOL


def load_daily(conn: psycopg.Connection) -> pd.DataFrame:
    """SOL and BTC at 00:00 UTC, SOL volume, and the previous day's SOL high/low."""
    rows = conn.execute(
        """SELECT coin_id, (source_ts AT TIME ZONE 'UTC')::date, price_usd::float8, volume_24h_usd::float8
           FROM core.coin_prices
           WHERE series = 'daily' AND coin_id IN ('solana', 'bitcoin')
             AND source_ts = date_trunc('day', source_ts AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'"""
    ).fetchall()
    df = pd.DataFrame(rows, columns=["coin", "d", "price", "volume"])
    df["d"] = pd.to_datetime(df["d"])
    price = df.pivot_table(index="d", columns="coin", values="price")
    volume = df.pivot_table(index="d", columns="coin", values="volume")
    out = pd.DataFrame({"sol": price["solana"], "btc": price["bitcoin"], "sol_vol": volume["solana"]})
    ohlc = conn.execute(
        "SELECT day, high::float8, low::float8 FROM core.coin_ohlc_daily WHERE coin_id = 'solana'"
    ).fetchall()
    o = pd.DataFrame(ohlc, columns=["day", "high", "low"])
    o.index = pd.to_datetime(o["day"]) + pd.Timedelta(days=1)  # candle `day` is complete at 00:00 of day+1
    out = out.join(o[["high", "low"]], how="left").sort_index()
    out = out.asfreq("D").ffill(limit=3)
    return out.dropna(subset=["sol"])


def sol_features(df: pd.DataFrame) -> pd.DataFrame:
    s, b = np.log(df["sol"]), np.log(df["btc"])
    r = s.diff()
    f = pd.DataFrame(index=df.index)
    for n in (1, 3, 7, 14, 30):
        f[f"r{n}"] = s - s.shift(n)
    for n in (7, 30):
        f[f"rv{n}"] = r.rolling(n).std()
    hl = np.log(df["high"] / df["low"]) ** 2
    for n in (7, 30):
        f[f"pk{n}"] = np.sqrt(hl.rolling(n, min_periods=max(3, n // 2)).mean() / (4 * math.log(2)))
    f["dd90"] = s - s.rolling(90, min_periods=30).max()
    for n in (1, 7, 30):
        f[f"btc_r{n}"] = b - b.shift(n)
    f["solbtc30"] = (s - b) - (s - b).shift(30)
    lv = np.log(df["sol_vol"].where(df["sol_vol"] > 0))
    f["volz30"] = (lv - lv.rolling(30).mean()) / lv.rolling(30).std()
    return f


def load_chain(conn: psycopg.Connection, chain: str = "solana") -> pd.DataFrame:
    """Daily network activity by UTC day (the day the value covers), one column per metric."""
    rows = conn.execute(
        "SELECT day, metric, value::float8 FROM core.chain_metrics_daily WHERE chain = %s", (chain,)
    ).fetchall()
    if not rows:
        return pd.DataFrame()
    df = pd.DataFrame(rows, columns=["day", "metric", "value"])
    df["day"] = pd.to_datetime(df["day"])
    return df.pivot_table(index="day", columns="metric", values="value").asfreq("D")


def chain_transforms(chain: pd.DataFrame, sol: pd.Series | None = None) -> pd.DataFrame:
    """Every tested form of Solana network activity. A row dated d uses activity up to day d-1, the
    last day complete at 00:00 UTC of d (and before a US close on d).

    Flows (DEX volume `dex`, chain fees `fees`): log of the 7-day mean (`_lvl`), 7-day vs 30-day
    mean (`_mom`), 30-day change of the 7-day mean (`_g30`), year-over-year change of the 30-day
    mean (`_yoy`). Stocks (stablecoin supply `stable`, TVL in USD `tvl`, TVL in SOL `tvl_sol`):
    log level and 30-, 90- and 365-day log changes. TVL in USD moves with the SOL price, so
    `tvl_sol` (TVL / SOL price) is the deposit flow without the price."""
    c = chain.shift(1)
    nan = pd.Series(np.nan, index=c.index)
    f = pd.DataFrame(index=c.index)
    for col, name in (("dex_volume_usd", "dex"), ("chain_fees_usd", "fees")):
        x = c[col].where(c[col] > 0) if col in c else nan
        a7, a30 = x.rolling(7, min_periods=5).mean(), x.rolling(30, min_periods=20).mean()
        f[f"{name}_lvl"] = np.log(a7)
        f[f"{name}_mom"] = np.log(a7 / a30)
        f[f"{name}_g30"] = f[f"{name}_lvl"] - f[f"{name}_lvl"].shift(30)
        f[f"{name}_yoy"] = np.log(a30) - np.log(a30.shift(365))
    tvl = c["tvl_usd"].where(c["tvl_usd"] > 0) if "tvl_usd" in c else nan
    stocks = {
        "stable": c["stablecoins_usd"].where(c["stablecoins_usd"] > 0) if "stablecoins_usd" in c else nan,
        "tvl": tvl,
        "tvl_sol": tvl / sol.reindex(c.index).ffill() if sol is not None else nan,
    }
    for name, x in stocks.items():
        lvl = np.log(x)
        f[f"{name}_lvl"] = lvl
        for n, tag in ((30, "g30"), (90, "g90"), (365, "yoy")):
            f[f"{name}_{tag}"] = lvl - lvl.shift(n)
    return f


def chain_features(chain: pd.DataFrame, sol: pd.Series) -> pd.DataFrame:
    """The SOL model's activity features (ONCHAIN_FEATURES), dated as in chain_transforms."""
    return chain_transforms(chain, sol)[ONCHAIN_FEATURES]


def with_chain(feats: pd.DataFrame, chain: pd.DataFrame, sol: pd.Series) -> pd.DataFrame:
    if chain.empty:
        return feats.assign(**{c: np.nan for c in ONCHAIN_FEATURES})
    return feats.join(chain_features(chain, sol)[ONCHAIN_FEATURES], how="left")


def training_rows(f: pd.DataFrame, sol: pd.Series, cutoff: pd.Timestamp) -> pd.DataFrame:
    """One row per (date, k): features at the date, target ln(S[d+k]/S[d]) realized by `cutoff`."""
    s = np.log(sol)
    parts = []
    for k in range(1, MAX_DAYS + 1):
        part = f.copy()
        part["k"] = k
        part["y"] = s.shift(-k) - s
        part["d"] = f.index
        parts.append(part[part["d"] + pd.Timedelta(days=k) <= cutoff])
    x = pd.concat(parts).dropna(subset=["y", "rv30"])
    return x[x["d"] >= pd.Timestamp("2020-07-15")]


def pinball(y: np.ndarray, q: np.ndarray, alpha: float) -> float:
    d = y - q
    return float(np.mean(np.maximum(alpha * d, (alpha - 1) * d)))


FEATURE_SETS = {"lgbm": FEATURES, "lgbm_onchain": FEATURES + ONCHAIN_FEATURES}


def fit_quantiles(x: pd.DataFrame, features: list[str] = FEATURES) -> dict[float, Any]:
    import lightgbm as lgb

    models = {}
    for alpha in SOL_ALPHAS:  # native API (no scikit-learn); the parameter names are LightGBM aliases
        data = lgb.Dataset(x[features], x["y"], free_raw_data=False)
        models[alpha] = lgb.train({**LGBM_PARAMS, "alpha": alpha}, data)
    return models


def predict_quantiles(
    models: dict[float, Any], x: pd.DataFrame, features: list[str] = FEATURES
) -> np.ndarray:
    """Rows x 3 array (q10, q50, q90), sorted so quantiles never cross."""
    return np.sort(np.column_stack([models[a].predict(x[features]) for a in SOL_ALPHAS]), axis=1)


def cross_validate(
    x: pd.DataFrame, folds: int = 6, block_days: int = 180, feature_sets: dict[str, list[str]] | None = None
) -> dict[str, Any]:
    """Expanding-window CV with a MAX_DAYS gap; pinball loss of each LightGBM feature set and of a
    random walk, per quantile. `choice` names the lowest-loss model per quantile."""
    sets = feature_sets or FEATURE_SETS
    end = x["d"].max()
    scores: dict[str, list[float]] = {f"{m}_{a}": [] for m in (*sets, "rw") for a in SOL_ALPHAS}
    for i in range(folds, 0, -1):
        start = end - pd.Timedelta(days=block_days * i)
        test = x[(x["d"] > start) & (x["d"] <= start + pd.Timedelta(days=block_days))]
        train = x[x["d"] + pd.Timedelta(days=MAX_DAYS) <= start]
        if len(test) == 0 or len(train) < 5000:
            continue
        y = test["y"].to_numpy()
        sigma = test["rv30"].to_numpy() * np.sqrt(test["k"].to_numpy())
        for name, feats in sets.items():
            q = predict_quantiles(fit_quantiles(train, feats), test, feats)
            for j, a in enumerate(SOL_ALPHAS):
                scores[f"{name}_{a}"].append(pinball(y, q[:, j], a))
        for a in SOL_ALPHAS:
            scores[f"rw_{a}"].append(pinball(y, Z[a] * sigma, a))
    mean: dict[str, Any] = {k: float(np.mean(v)) for k, v in scores.items() if v}
    mean["folds"] = len(scores["rw_0.5"])
    mean["choice"] = {
        str(a): min((*sets, "rw"), key=lambda m, a=a: mean.get(f"{m}_{a}", math.inf)) for a in SOL_ALPHAS
    }
    mean["use_lgbm"] = {k: v != "rw" for k, v in mean["choice"].items()}
    return mean


def future_business_days(origin: dt.date, n: int = HORIZON) -> list[pd.Timestamp]:
    return list(pd.bdate_range(pd.Timestamp(origin) + pd.offsets.BDay(1), periods=n))


def sol_paths(
    models: dict[str, dict[float, Any]], feat_row: pd.Series, origin: dt.date, choice: dict[str, str]
) -> pd.DataFrame:
    """q10/q50/q90 of ln(S_h / S_origin) for each of the next HORIZON business days, each quantile
    from the model that won cross-validation: a LightGBM feature set (FEATURE_SETS) or "rw"."""
    dates = future_business_days(origin)
    x = pd.DataFrame([feat_row] * len(dates))
    x["k"] = [(d.date() - origin).days for d in dates]
    preds = {name: predict_quantiles(m, x, FEATURE_SETS[name]) for name, m in models.items()}
    sigma = float(feat_row["rv30"]) * np.sqrt(x["k"].to_numpy())
    cols = [
        Z[a] * sigma if choice[str(a)] == "rw" else preds[choice[str(a)]][:, j]
        for j, a in enumerate(SOL_ALPHAS)
    ]
    q = np.sort(np.column_stack(cols), axis=1)
    return pd.DataFrame(
        {"target_date": [d.date() for d in dates], "q10": q[:, 0], "q50": q[:, 1], "q90": q[:, 2]}
    )


# -------------------------------------------------------- Stage B: DAT prices


def load_dat(conn: psycopg.Connection, origin: dt.date) -> pd.DataFrame:
    rows = conn.execute(
        """SELECT f.ticker, f.session_date, f.close::float8, f.split_ratio::float8, f.mnav_mcap::float8,
                  f.beta_60, f.holdings::float8, f.market_cap::float8, f.ev::float8, f.sol_usclose::float8,
                  f.avg_cost::float8, e.volume::float8, f.beta_60_shrunk
           FROM mart.features_daily f
           JOIN core.companies c USING (entity_id)
           LEFT JOIN core.equity_prices_daily e ON e.ticker = f.ticker AND e.session_date = f.session_date
           WHERE c.cohort = 'core' AND f.session_date <= %s
           ORDER BY f.ticker, f.session_date""",
        (origin,),
    ).fetchall()
    cols = ["ticker", "date", "close", "split_ratio", "mnav_mcap", "beta_60", "holdings", "market_cap", "ev",
            "sol", "avg_cost", "volume", "beta_shrunk"]  # fmt: skip
    df = pd.DataFrame(rows, columns=cols)
    df["date"] = pd.to_datetime(df["date"])
    return df


def chain_covariates(
    chain: pd.DataFrame, idx: pd.DatetimeIndex, cols: list[str] | None = None, sol: pd.Series | None = None
) -> pd.DataFrame:
    """Past-only covariates on business days: a session closes at 20:00-21:00 UTC, before the
    day's activity is complete, so session d sees activity up to day d-1 (chain_transforms)."""
    out = chain_transforms(chain, sol)[cols or ONCHAIN_COVARIATES]
    return out.reindex(idx, method="ffill")


def build_context(
    dat: pd.DataFrame, origin: dt.date, min_obs: int = 60, chain: pd.DataFrame | None = None
) -> tuple[pd.DataFrame, dict[str, dict]]:
    """Business-day context per ticker (holidays NaN) plus the state at the origin for mNAV conversion.
    With `chain`, adds Solana network activity as past-only covariates (ONCHAIN_COVARIATES)."""
    frames, state = [], {}
    for ticker, g in dat.groupby("ticker"):
        g = g.set_index("date").sort_index()
        split_index = g["split_ratio"].fillna(1.0).cumprod()
        adj = g["close"] * split_index / split_index.iloc[-1]  # continuous price on the origin's share basis
        idx = pd.bdate_range(g.index.min(), pd.Timestamp(origin))
        c = pd.DataFrame(index=idx)
        c["log_px"] = np.log(adj).reindex(idx)
        if c["log_px"].notna().sum() < min_obs:
            continue
        sol = g["sol"].reindex(idx).ffill()
        c["log_sol"] = np.log(sol)
        c["log_cost_ratio"] = np.log(g["avg_cost"].reindex(idx).ffill().bfill()) - c["log_sol"]
        c["mnav_mcap"] = g["mnav_mcap"].reindex(idx).ffill().bfill()
        c["beta_60"] = g["beta_60"].reindex(idx).ffill().bfill()
        c["log_volume"] = np.log1p(g["volume"].reindex(idx)).ffill().bfill()
        if chain is not None and not chain.empty:
            c = c.join(chain_covariates(chain, idx))
        c = c.ffill().bfill().assign(log_px=c["log_px"])  # covariates complete; target keeps its gaps
        c["item_id"], c["timestamp"] = ticker, idx
        frames.append(c.reset_index(drop=True))
        last = g.iloc[-1]
        if pd.notna(last["market_cap"]) and pd.notna(last["holdings"]) and last["holdings"] > 0:
            shares = last["market_cap"] / last["close"]
            net = (last["ev"] - last["market_cap"]) if pd.notna(last["ev"]) else 0.0
            basis = "ev" if pd.notna(last["ev"]) else "mcap"
        else:
            shares, net, basis = None, None, None
        beta, resid_sd = beta_fit(g, adj)
        state[ticker] = {
            "beta": beta,
            "resid_sd": resid_sd,
            "close": float(last["close"]),
            "sol": float(last["sol"]),
            "avg_cost": float(g["avg_cost"].ffill().iloc[-1]) if g["avg_cost"].notna().any() else None,
            "holdings": float(last["holdings"]) if pd.notna(last["holdings"]) else None,
            "shares": shares,
            "net_debt": net,
            "mnav_basis": basis,
        }
    ctx = pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()
    return ctx, state


def beta_fit(g: pd.DataFrame, adj: pd.Series, n: int = 60) -> tuple[float, float]:
    """Beta for the beta line (60-session beta shrunk toward 1, else the raw 60-session beta,
    else 1) and the sd of the daily return it leaves over the last `n` sessions."""
    beta = 1.0
    for col in ("beta_shrunk", "beta_60"):
        if col in g and g[col].notna().any():
            beta = float(g[col].ffill().iloc[-1])
            break
    r = np.log(adj).diff()
    r_sol = np.log(g["sol"]).diff()
    resid = (r - beta * r_sol).dropna().tail(n)
    return beta, float(resid.std()) if len(resid) >= 20 else math.nan


def beta_line(s: dict, path: np.ndarray) -> np.ndarray:
    """len(path) x 7 log price quantiles: log close + beta x the SOL path + a normal band that
    widens with the square root of the horizon."""
    h = np.sqrt(np.arange(1, len(path) + 1))[:, None]
    return math.log(s["close"]) + s["beta"] * np.asarray(path)[:, None] + h * s["resid_sd"] * Z7[None, :]


def combine(chronos: np.ndarray, s: dict, path: np.ndarray) -> np.ndarray:
    """Quantile average of Chronos-2 (log price, horizon x 7) and the beta line; Chronos-2 alone
    when the residual volatility is unknown (under 20 sessions of returns)."""
    chronos = np.sort(chronos, axis=1)
    if not math.isfinite(s.get("resid_sd", math.nan)):
        return chronos
    return CHRONOS_WEIGHT * chronos + (1 - CHRONOS_WEIGHT) * beta_line(s, path)


def stress_path(x: float, horizon: int = HORIZON) -> np.ndarray:
    """ln(S_h / S_origin) along a straight line (in logs) that ends x above the origin."""
    return np.arange(1, horizon + 1) / horizon * math.log(1 + x)


def read_grid(move: float, moves: np.ndarray, quantiles: np.ndarray) -> tuple[np.ndarray, bool]:
    """A scenario grid read at one SOL move: `quantiles` (scenarios x levels, log price) are given
    at the log moves `moves`; the reading at `move` is linear between the two nearest scenarios,
    and linear beyond the outermost pair when the move fell outside the grid (flagged True).
    The response to SOL is close to a beta line in logs, so a straight line between scenarios
    20 points apart loses little; the backtest's `grid` variant measures how much."""
    order = np.argsort(moves)
    m, q = np.asarray(moves, dtype=float)[order], np.asarray(quantiles, dtype=float)[order]
    i = int(np.clip(np.searchsorted(m, move), 1, len(m) - 1))
    w = (move - m[i - 1]) / (m[i] - m[i - 1])
    return np.sort(q[i - 1] + w * (q[i] - q[i - 1])), bool(move < m[0] or move > m[-1])


def scenarios(paths: pd.DataFrame) -> dict[str, np.ndarray]:
    """ln(S_h / S_origin) per scenario over the next HORIZON business days."""
    out = {f"lgbm_q{int(a * 100)}": paths[f"q{int(a * 100)}"].to_numpy() for a in SOL_ALPHAS}
    for x in STRESS:
        out[f"stress_{round(x * 100):+d}"] = stress_path(x)
    return out


def future_frame(
    ctx: pd.DataFrame, state: dict[str, dict], origin: dt.date, path: np.ndarray
) -> pd.DataFrame:
    dates = future_business_days(origin)
    frames = []
    for ticker in ctx["item_id"].unique():
        s = state[ticker]
        log_sol = math.log(s["sol"]) + path
        cost = s["avg_cost"] or s["sol"]
        frames.append(
            pd.DataFrame({
                "item_id": ticker,
                "timestamp": dates,
                "log_sol": log_sol,
                "log_cost_ratio": math.log(cost) - log_sol,
            })
        )  # fmt: skip
    return pd.concat(frames, ignore_index=True)


def load_chronos():
    from chronos import Chronos2Pipeline

    pipe = Chronos2Pipeline.from_pretrained(CHRONOS_MODEL, device_map="cpu")
    return pipe, f"chronos2-{_hf_revision(CHRONOS_MODEL)[:8]}"


def _hf_revision(repo: str) -> str:
    """Commit of the cached model snapshot, so a model update shows up as a new model_ver."""
    try:
        from huggingface_hub.constants import HF_HUB_CACHE

        ref = Path(HF_HUB_CACHE) / f"models--{repo.replace('/', '--')}" / "refs" / "main"
        return ref.read_text().strip() or "main"
    except (ImportError, OSError):
        return "main"


def _is_level(col: object) -> bool:
    try:
        return 0 < float(col) < 1
    except (TypeError, ValueError):
        return False


def predict_prices(pipe, ctx: pd.DataFrame, fut: pd.DataFrame | None) -> pd.DataFrame:
    cols = ["item_id", "timestamp", "log_px"] + [
        c for c in ctx.columns if c not in ("item_id", "timestamp", "log_px")
    ]
    return pipe.predict_df(
        ctx[cols], future_df=fut, id_column="item_id", timestamp_column="timestamp", target="log_px",
        prediction_length=HORIZON, quantile_levels=QUANTILES,
    )  # fmt: skip


# ------------------------------------------------------------------- driver


def _latest_origin(conn: psycopg.Connection) -> dt.date:
    return conn.execute("SELECT max(session_date) FROM mart.features_daily").fetchone()[0]


def _hash_frame(df: pd.DataFrame) -> str:
    return hashlib.sha256(pd.util.hash_pandas_object(df, index=False).values.tobytes()).hexdigest()


def run_sol_stage(
    conn: psycopg.Connection, origin: dt.date
) -> tuple[pd.DataFrame, dict[str, Any], uuid.UUID]:
    daily = load_daily(conn)
    feats = with_chain(sol_features(daily), load_chain(conn), daily["sol"])
    cutoff = pd.Timestamp(origin)
    x = training_rows(feats, daily["sol"], cutoff)
    cv = cross_validate(x)
    used = {c for c in cv["choice"].values() if c != "rw"}
    models = {name: fit_quantiles(x, FEATURE_SETS[name]) for name in used}
    row = feats.loc[:cutoff].iloc[-1]
    paths = sol_paths(models, row, origin, cv["choice"])
    run_id = uuid.uuid4()
    used = set(cv["use_lgbm"].values())
    rule = "mixed" if len(used) > 1 else ("lgbm" if used == {True} else "random_walk")
    with alive(conn) as db:
        db.execute(
            """INSERT INTO ml.model_runs (model_run_id, origin, stage, model_ver, config, metrics, input_hash)
               VALUES (%s, %s, 'sol_quantiles', %s, %s, %s, %s)""",
            (run_id, origin, LGBM_VER, Jsonb({"params": LGBM_PARAMS, "feature_sets": FEATURE_SETS, "max_days": MAX_DAYS,
                                               "train_rows": len(x), "feature_date": str(row.name.date())}),
             Jsonb(cv), _hash_frame(x[FEATURES + ONCHAIN_FEATURES + ["y"]])),
        )  # fmt: skip
        with db.cursor() as cur:
            cur.executemany(
                """INSERT INTO ml.cov_forecasts (origin, variable, horizon, model_ver, target_date, q10, q50, q90,
                                                 method, model_run_id)
                   VALUES (%s, 'sol_log_return', %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING""",
                [
                    (origin, h + 1, LGBM_VER, r.target_date, r.q10, r.q50, r.q90, rule, run_id)
                    for h, r in enumerate(paths.itertuples())
                ],
            )
    return paths, cv, run_id


def run_dat_stage(
    conn: psycopg.Connection, origin: dt.date, paths: pd.DataFrame, pipe=None, model_ver=None
) -> dict[str, Any]:
    dat = load_dat(conn, origin)
    use_onchain, evidence = onchain_decision(conn)
    ctx, state = build_context(dat, origin, chain=load_chain(conn) if use_onchain else None)
    if ctx.empty:
        return {"tickers": 0}
    if pipe is None:
        pipe, model_ver = load_chronos()
    if use_onchain:
        model_ver = f"{model_ver}+onchain"
    model_ver = f"{model_ver}+beta"  # averaged with the beta line
    run_id = uuid.uuid4()
    scen = scenarios(paths)
    conn.execute(
        """INSERT INTO ml.model_runs (model_run_id, origin, stage, model_ver, config, input_hash)
           VALUES (%s, %s, 'dat_scenarios', %s, %s, %s)""",
        (run_id, origin, model_ver, Jsonb({"model": CHRONOS_MODEL, "quantiles": QUANTILES, "horizon": HORIZON,
                                           "scenarios": list(scen), "tickers": sorted(state),
                                           "combination": {"chronos2": CHRONOS_WEIGHT, "beta_line": 1 - CHRONOS_WEIGHT,
                                                           "beta": {t: s["beta"] for t, s in state.items()},
                                                           "resid_sd": {t: s["resid_sd"] for t, s in state.items()}},
                                           "onchain_covariates": use_onchain, "onchain_evidence": evidence}),
         _hash_frame(ctx.drop(columns=["timestamp"]))),
    )  # fmt: skip
    rows = []
    for name, path in scen.items():
        pred = predict_prices(pipe, ctx, future_frame(ctx, state, origin, path))
        qcols = sorted((c for c in pred.columns if _is_level(c)), key=float)
        for ticker, g in pred.groupby("item_id"):
            s = state[ticker]
            g = g.sort_values("timestamp")
            logq = combine(g[qcols].to_numpy(), s, path)
            for h, (ts, logs) in enumerate(zip(g["timestamp"], logq, strict=True)):
                sol_h = s["sol"] * math.exp(path[h])
                px = [math.exp(v) for v in logs]
                if s["shares"] is not None:
                    mnav = [(p * s["shares"] + s["net_debt"]) / (s["holdings"] * sol_h) for p in px]
                else:
                    mnav = [None] * len(QUANTILES)
                rows.append((origin, ticker, h + 1, name, model_ver, ts.date(), sol_h, *px, *mnav,
                             s["mnav_basis"], run_id))  # fmt: skip
    with alive(conn) as db, db.cursor() as cur:
        cur.executemany(
            """INSERT INTO ml.dat_forecasts (origin, ticker, horizon, scenario, model_ver, target_date, sol_price,
                   px_q05, px_q10, px_q25, px_q50, px_q75, px_q90, px_q95,
                   mnav_q05, mnav_q10, mnav_q25, mnav_q50, mnav_q75, mnav_q90, mnav_q95, mnav_basis, model_run_id)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT DO NOTHING""",
            rows,
        )
    return {"tickers": len(state), "scenarios": len(scen), "rows": len(rows), "model_ver": model_ver}


def onchain_decision(conn: psycopg.Connection, horizon: int = 20) -> tuple[bool, dict[str, Any]]:
    """Use network-activity covariates in production only if the latest backtest says they lower the
    conditional forecast error: oracle_onchain (SOL path known, plus activity) vs oracle, all core
    companies, `horizon` sessions ahead."""
    rows = dict(
        conn.execute(
            """SELECT variant, wql FROM ml.backtest_metrics
               WHERE eval_id = (SELECT model_run_id FROM ml.model_runs WHERE stage = 'backtest'
                                ORDER BY created_at DESC LIMIT 1)
                 AND ticker = 'ALL' AND horizon = %s AND variant IN ('oracle', 'oracle_onchain')""",
            (horizon,),
        ).fetchall()
    )
    evidence = {"horizon": horizon, **{k: float(v) for k, v in rows.items()}}
    use = "oracle_onchain" in rows and "oracle" in rows and rows["oracle_onchain"] < rows["oracle"]
    return use, evidence


def score_forecasts(conn: psycopg.Connection) -> int:
    """Score the base scenario once its target session has a close (log-price pinball, 80% coverage)."""
    cur = conn.execute(
        """
        INSERT INTO ml.forecast_scores (origin, ticker, horizon, scenario, model_ver, actual_px, wql, covered_80)
        SELECT f.origin, f.ticker, f.horizon, f.scenario, f.model_ver, e.close,
               (SELECT avg(greatest(a * (ln(e.close) - ln(q)), (a - 1) * (ln(e.close) - ln(q))))
                FROM unnest(ARRAY[0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95],
                            ARRAY[f.px_q05, f.px_q10, f.px_q25, f.px_q50, f.px_q75, f.px_q90, f.px_q95]) AS u(a, q)),
               e.close BETWEEN f.px_q10 AND f.px_q90
        FROM ml.dat_forecasts f
        JOIN core.equity_prices_daily e ON e.ticker = f.ticker AND e.session_date = f.target_date
        WHERE f.scenario = 'lgbm_q50'
          AND NOT EXISTS (  -- a split between origin and target would need rescaling; skip those
              SELECT 1 FROM core.equity_prices_daily s
              WHERE s.ticker = f.ticker AND s.session_date > f.origin AND s.session_date <= f.target_date
                AND s.split_ratio <> 1)
        ON CONFLICT DO NOTHING
        """
    )
    return cur.rowcount


SCORE_HORIZONS = (5, 10, 20)
Z7_LIST = [float(z) for z in Z7]


def score_conditional(conn: psycopg.Connection) -> int:
    """Score every published stress grid whose target session has closed, read at the SOL move
    that happened (read_grid): pinball loss on the log price, whether the 80% range held, and the
    same loss for a random walk from the origin (last price, 60-session volatility).

    Only the forecast the dashboard showed is scored: the latest scenario run of each origin.
    Targets are business days, so one can fall on a market holiday (2027-01-01 for the 20th day
    after 2026-12-04); it is scored at the last close before it rather than never."""
    rows = conn.execute(
        """
        SELECT f.origin, f.ticker, f.horizon, f.model_ver, f.target_date, f.sol_price,
               f.px_q05, f.px_q10, f.px_q25, f.px_q50, f.px_q75, f.px_q90, f.px_q95,
               o.close::float8, o.sol_usclose::float8, t.close::float8, t.sol_usclose::float8,
               (SELECT stddev_samp(r_px) FROM (
                    SELECT h.r_px FROM mart.features_daily h
                    WHERE h.ticker = f.ticker AND h.session_date <= f.origin AND h.r_px IS NOT NULL
                    ORDER BY h.session_date DESC LIMIT 60) recent)
        FROM ml.dat_forecasts f
        JOIN mart.features_daily o ON o.ticker = f.ticker AND o.session_date = f.origin
        JOIN mart.features_daily t ON t.ticker = f.ticker AND t.session_date = (
            SELECT max(s.session_date) FROM mart.sessions s WHERE s.session_date <= f.target_date)
        WHERE f.scenario LIKE 'stress%%' AND f.horizon = ANY(%s)
          AND t.session_date > f.origin
          AND o.close > 0 AND o.sol_usclose > 0 AND t.close > 0 AND t.sol_usclose > 0
          AND f.model_run_id = (
              SELECT r.model_run_id FROM ml.model_runs r
              WHERE r.stage = 'dat_scenarios' AND r.origin = f.origin ORDER BY r.created_at DESC LIMIT 1)
          AND NOT EXISTS (
              SELECT 1 FROM ml.conditional_scores s
              WHERE (s.origin, s.ticker, s.horizon, s.model_ver) = (f.origin, f.ticker, f.horizon, f.model_ver))
          AND NOT EXISTS (  -- a split between origin and target would need rescaling; skip those
              SELECT 1 FROM core.equity_prices_daily e
              WHERE e.ticker = f.ticker AND e.session_date > f.origin AND e.session_date <= f.target_date
                AND e.split_ratio <> 1)
        ORDER BY f.origin, f.ticker, f.horizon, f.model_ver, f.sol_price
        """,
        (list(SCORE_HORIZONS),),
    ).fetchall()
    groups: dict[tuple, list[tuple]] = {}
    for r in rows:
        groups.setdefault(r[:5], []).append(r)
    alphas = np.array(QUANTILES)
    out = []
    for (origin, ticker, horizon, model_ver, target), g in groups.items():
        if len(g) < 2:
            continue
        close0, sol0, close1, sol1, sigma = g[0][13:18]
        moves = np.array([math.log(r[5] / sol0) for r in g])
        logq = np.log(np.array([r[6:13] for r in g], dtype=float))
        q, extrapolated = read_grid(math.log(sol1 / sol0), moves, logq)
        y = math.log(close1)

        def loss(qs: np.ndarray, y: float = y) -> float:
            d = y - qs
            return float(np.mean(np.maximum(alphas * d, (alphas - 1) * d)))

        rw = loss(math.log(close0) + np.array(Z7_LIST) * sigma * math.sqrt(horizon)) if sigma else None
        out.append((origin, ticker, horizon, model_ver, target, close1, math.log(sol1 / sol0), extrapolated,
                    math.exp(q[1]), math.exp(q[3]), math.exp(q[5]), loss(q), bool(q[1] <= y <= q[5]), rw))  # fmt: skip
    if out:
        with conn.cursor() as cur:
            cur.executemany(
                """INSERT INTO ml.conditional_scores (origin, ticker, horizon, model_ver, target_date, actual_px,
                       sol_move, extrapolated, px_q10, px_q50, px_q90, wql, covered_80, wql_random_walk)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING""",
                out,
            )
    return len(out)


def load_paths(conn: psycopg.Connection, origin: dt.date) -> pd.DataFrame | None:
    rows = conn.execute(
        """SELECT target_date, q10, q50, q90 FROM ml.cov_forecasts
           WHERE origin = %s AND variable = 'sol_log_return' AND model_ver = %s ORDER BY horizon""",
        (origin, LGBM_VER),
    ).fetchall()
    if len(rows) != HORIZON:
        return None
    return pd.DataFrame(rows, columns=["target_date", "q10", "q50", "q90"])


def forecast(conn: psycopg.Connection, origin: dt.date | None = None, stage: str = "sol") -> dict[str, Any]:
    """Run one stage. LightGBM and torch each ship an OpenMP runtime that clash on macOS, so
    `datrisk forecast` runs the `sol` and `dat` stages in separate processes; `dat` reads the
    SOL paths that `sol` stored in ml.cov_forecasts."""
    origin = origin or _latest_origin(conn)
    out: dict[str, Any] = {"origin": str(origin), "stage": stage}
    if stage == "sol":
        if load_paths(conn, origin) is not None:
            return {**out, "status": "exists (append-only)"}
        _, cv, _ = run_sol_stage(conn, origin)
        return {**out, "status": "published", "sol_cv": cv}
    paths = load_paths(conn, origin)
    if paths is None:
        return {**out, "status": "missing SOL paths; run the sol stage first"}
    scored = score_forecasts(conn) + score_conditional(conn)
    done = conn.execute(
        "SELECT count(*) FROM ml.dat_forecasts WHERE origin = %s AND scenario = 'lgbm_q50'", (origin,)
    ).fetchone()[0]
    if done:
        return {**out, "status": "exists (append-only)", "scored": scored}
    return {**out, "status": "published", "dat": run_dat_stage(conn, origin, paths), "scored": scored}
