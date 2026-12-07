"""Forecast helpers without torch or a database (LightGBM tests skip when the ml extra is absent)."""

import datetime as dt
import math

import numpy as np
import pandas as pd
import pytest

from datrisk import forecast


def _daily(n=400, seed=0):
    rng = np.random.default_rng(seed)
    idx = pd.date_range("2024-01-01", periods=n, freq="D")
    sol = 100 * np.exp(np.cumsum(rng.normal(0, 0.04, n)))
    btc = 40000 * np.exp(np.cumsum(rng.normal(0, 0.02, n)))
    return pd.DataFrame(
        {"sol": sol, "btc": btc, "sol_vol": rng.uniform(1e9, 2e9, n), "high": sol * 1.03, "low": sol * 0.97},
        index=idx,
    )


def test_training_rows_never_use_targets_after_the_cutoff():
    df = _daily()
    feats = forecast.sol_features(df)
    cutoff = pd.Timestamp("2024-10-01")
    x = forecast.training_rows(feats, df["sol"], cutoff)
    assert (x["d"] + pd.to_timedelta(x["k"], unit="D") <= cutoff).all()
    row = x[(x["d"] == pd.Timestamp("2024-08-01")) & (x["k"] == 5)].iloc[0]
    assert math.isclose(row["y"], math.log(df.loc["2024-08-06", "sol"] / df.loc["2024-08-01", "sol"]))


def test_scenarios_end_at_the_stress_levels():
    paths = pd.DataFrame({"q10": np.full(20, -0.1), "q50": np.zeros(20), "q90": np.full(20, 0.1)})
    s = forecast.scenarios(paths)
    assert set(s) >= {"lgbm_q10", "lgbm_q50", "lgbm_q90", "stress_-40", "stress_+0", "stress_+40"}
    assert math.isclose(math.exp(s["stress_-40"][-1]), 0.6) and math.isclose(
        math.exp(s["stress_+40"][-1]), 1.4
    )
    assert math.isclose(s["stress_-20"][9], 0.5 * math.log(0.8))  # linear in log


def test_sol_paths_fall_back_to_the_random_walk_per_quantile():
    lgb = pytest.importorskip("lightgbm")
    assert lgb
    df = _daily(600)
    feats = forecast.sol_features(df)
    x = forecast.training_rows(feats, df["sol"], pd.Timestamp("2025-08-01"))
    models = forecast.fit_quantiles(x)
    row = feats.loc[: pd.Timestamp("2025-08-01")].iloc[-1]
    origin = dt.date(2025, 8, 1)
    rw = forecast.sol_paths(models, row, origin, {"0.1": False, "0.5": False, "0.9": False})
    k = np.array([(d - origin).days for d in rw["target_date"]])
    expected_q90 = forecast.Z[0.9] * row["rv30"] * np.sqrt(k)
    assert np.allclose(rw["q90"], expected_q90) and np.allclose(rw["q50"], 0)
    mixed = forecast.sol_paths(models, row, origin, {"0.1": True, "0.5": False, "0.9": True})
    assert (mixed["q10"] <= mixed["q50"]).all() and (mixed["q50"] <= mixed["q90"]).all()
    assert len(rw) == forecast.HORIZON


def test_build_context_uses_split_adjusted_prices_and_origin_state():
    dates = pd.bdate_range("2025-06-02", periods=80)
    close = np.full(80, 1.0)
    close[50:] = 50.0  # 1-for-50 reverse split on day 50, no real price change
    split = np.ones(80)
    split[50] = 0.02
    dat = pd.DataFrame({
        "ticker": "AAA", "date": dates, "close": close, "split_ratio": split, "mnav_mcap": 0.8, "beta_60": 1.2,
        "holdings": 1e6, "market_cap": 50.0 * 2e6, "ev": 50.0 * 2e6 + 5e6, "sol": 100.0, "avg_cost": 150.0,
        "volume": 1e5,
    })  # fmt: skip
    ctx, state = forecast.build_context(dat, dates[-1].date(), min_obs=60)
    assert np.allclose(ctx["log_px"], math.log(50.0))  # continuous across the split
    s = state["AAA"]
    assert s["shares"] == 2e6 and s["net_debt"] == 5e6 and s["mnav_basis"] == "ev"
    assert np.allclose(ctx["log_cost_ratio"], math.log(1.5))
