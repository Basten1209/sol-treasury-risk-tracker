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
    assert "benchmark" not in s
    bench = paths.assign(q50=np.linspace(-0.01, -0.05, 20))
    assert np.allclose(forecast.scenarios(paths, bench)["benchmark"], bench["q50"])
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
    models = {"lgbm": forecast.fit_quantiles(x)}
    row = feats.loc[: pd.Timestamp("2025-08-01")].iloc[-1]
    origin = dt.date(2025, 8, 1)
    rw = forecast.sol_paths({}, row, origin, {"0.1": "rw", "0.5": "rw", "0.9": "rw"})
    k = np.array([(d - origin).days for d in rw["target_date"]])
    expected_q90 = forecast.Z[0.9] * row["rv30"] * np.sqrt(k)
    assert np.allclose(rw["q90"], expected_q90) and np.allclose(rw["q50"], 0)
    mixed = forecast.sol_paths(models, row, origin, {"0.1": "lgbm", "0.5": "rw", "0.9": "lgbm"})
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


def _chain(n=400):
    idx = pd.date_range("2024-01-01", periods=n, freq="D")
    i = np.arange(n, dtype=float)
    return pd.DataFrame(
        {
            "dex_volume_usd": 1e9 * (1 + i / n),
            "chain_fees_usd": np.where(i < 200, 1e5, 2e5),
            "stablecoins_usd": 1e10 * np.exp(i / 1000),
            "tvl_usd": 5e9,
        },
        index=idx,
    )


def test_chain_features_use_only_the_previous_complete_day():
    chain = _chain()
    sol = pd.Series(100.0, index=chain.index)
    f = forecast.chain_transforms(chain, sol)
    assert list(forecast.chain_features(chain, sol).columns) == forecast.ONCHAIN_FEATURES
    # fees double on day 200 (2024-07-19): the feature dated that day must not see it yet
    jump = chain.index[200]
    assert f.loc[jump, "fees_mom"] == 0.0
    assert f.loc[jump + pd.Timedelta(days=1), "fees_mom"] > 0
    assert math.isclose(f.loc[chain.index[100], "stable_g30"], 30 / 1000)
    assert math.isclose(f.loc[chain.index[100], "tvl_sol_g30"], 0.0, abs_tol=1e-12)
    merged = forecast.with_chain(forecast.sol_features(_daily()), chain, _daily()["sol"])
    assert set(forecast.ONCHAIN_FEATURES) <= set(merged.columns)
    empty = forecast.with_chain(forecast.sol_features(_daily()), pd.DataFrame(), _daily()["sol"])
    assert empty[forecast.ONCHAIN_FEATURES].isna().all().all()


def test_chain_covariates_join_the_context_without_future_days():
    chain = _chain(500)
    dates = pd.bdate_range("2025-01-06", periods=80)
    dat = pd.DataFrame({
        "ticker": "AAA", "date": dates, "close": 2.0, "split_ratio": 1.0, "mnav_mcap": 0.8, "beta_60": 1.2,
        "holdings": 1e6, "market_cap": 2e6, "ev": 2e6, "sol": 100.0, "avg_cost": 150.0, "volume": 1e5,
    })  # fmt: skip
    ctx, _ = forecast.build_context(dat, dates[-1].date(), min_obs=60, chain=chain)
    assert set(forecast.ONCHAIN_COVARIATES) <= set(ctx.columns)
    last = ctx.iloc[-1]
    prev_day = dates[-1] - pd.Timedelta(days=1)
    expected = np.log(chain["dex_volume_usd"].loc[prev_day - pd.Timedelta(days=6) : prev_day].mean())
    assert math.isclose(last["dex_lvl"], expected)
    plain, _ = forecast.build_context(dat, dates[-1].date(), min_obs=60)
    assert not set(forecast.ONCHAIN_COVARIATES) & set(plain.columns)


def test_beta_line_and_combine():
    s = {"close": 10.0, "beta": 2.0, "resid_sd": 0.01}
    path = np.array([0.1, 0.2])
    line = forecast.beta_line(s, path)
    assert line.shape == (2, 7)
    assert np.allclose(line[:, 3], math.log(10) + 2 * path)  # median: beta x the SOL path
    assert math.isclose(line[1, 5] - line[1, 3], 1.2816 * 0.01 * math.sqrt(2))
    chronos = np.tile(np.linspace(2.0, 2.6, 7), (2, 1))[:, ::-1]  # crossed on purpose
    both = forecast.combine(chronos, s, path)
    assert np.allclose(both, 0.5 * np.sort(chronos, axis=1) + 0.5 * line)
    alone = forecast.combine(chronos, {**s, "resid_sd": math.nan}, path)
    assert np.allclose(alone, np.sort(chronos, axis=1))


def test_build_context_beta_prefers_the_shrunk_estimate():
    dates = pd.bdate_range("2025-01-06", periods=80)
    sol = 100 * np.exp(np.linspace(0, 0.3, 80) + 0.02 * np.sin(np.arange(80)))
    close = 2.0 * (sol / sol[0]) ** 1.5
    dat = pd.DataFrame({
        "ticker": "AAA", "date": dates, "close": close, "split_ratio": 1.0, "mnav_mcap": 0.8, "beta_60": 1.5,
        "beta_shrunk": 1.3, "holdings": 1e6, "market_cap": 2e6, "ev": 2e6, "sol": sol, "avg_cost": 150.0,
        "volume": 1e5,
    })  # fmt: skip
    _, state = forecast.build_context(dat, dates[-1].date(), min_obs=60)
    assert state["AAA"]["beta"] == 1.3
    # the price is exactly SOL^1.5, so the residual after beta 1.3 is 0.2 x the SOL return
    r_sol = np.diff(np.log(sol))[-60:]
    assert math.isclose(state["AAA"]["resid_sd"], float(pd.Series(0.2 * r_sol).std()), rel_tol=1e-9)
    _, plain = forecast.build_context(dat.drop(columns="beta_shrunk"), dates[-1].date(), min_obs=60)
    assert plain["AAA"]["beta"] == 1.5


def test_read_grid_interpolates_and_flags_moves_outside_the_scenarios():
    import math

    import numpy as np

    from datrisk import forecast

    moves = np.array([math.log(0.6), math.log(0.8), 0.0, math.log(1.2), math.log(1.4)])
    # a stock that moves 1.5x SOL in logs, with a band of +-0.1 around the median
    q = np.column_stack([1.5 * moves + z for z in (-0.3, -0.2, -0.1, 0.0, 0.1, 0.2, 0.3)])
    got, outside = forecast.read_grid(math.log(0.9), moves, q)
    assert not outside and np.allclose(
        got, 1.5 * math.log(0.9) + np.array([-0.3, -0.2, -0.1, 0.0, 0.1, 0.2, 0.3])
    )
    # exactly on a scenario: that scenario; order of the scenarios does not matter
    got, outside = forecast.read_grid(0.0, moves[::-1], q[::-1])
    assert not outside and np.allclose(got, q[2])
    # beyond the grid: the outer pair's line carries on, and the reading is flagged
    got, outside = forecast.read_grid(math.log(0.5), moves, q)
    assert outside and np.allclose(got[3], 1.5 * math.log(0.5))
    assert (
        np.allclose(forecast.stress_path(-0.2)[-1], math.log(0.8))
        and len(forecast.stress_path(0.1)) == forecast.HORIZON
    )


def test_scenario_frequencies_cover_the_published_stress_moves():
    from datrisk import analysis, forecast

    assert set(analysis.SCENARIO_MOVES) == set(forecast.STRESS) - {0.0}


def _ar1_series(phi, c=0.001, sigma=0.03, n=3000, seed=1):
    rng = np.random.default_rng(seed)
    r = np.zeros(n)
    for t in range(1, n):
        r[t] = c + phi * r[t - 1] + rng.normal(0, sigma)
    return pd.Series(100 * np.exp(np.cumsum(r)), index=pd.date_range("2018-01-01", periods=n, freq="D"))


def test_ar1_fit_recovers_the_lag_coefficient_and_uses_only_the_window():
    sol = _ar1_series(0.3)
    fit = forecast.ar1_fit(sol, window=None)
    assert abs(fit["phi"] - 0.3) < 3 * fit["phi_se"] and fit["n"] == len(sol) - 2
    year = forecast.ar1_fit(sol, window=365)
    assert year["n"] == 365 and year["to"] == str(sol.index[-1].date())
    assert year["from"] == str(sol.index[-365].date())


def test_ar1_path_is_the_drift_when_phi_is_zero():
    fit = {"c": 0.002, "phi": 0.0, "sigma": 0.04, "last_r": 0.5}
    mean, sd = forecast.ar1_path(fit, np.array([1, 7, 30]))
    assert np.allclose(mean, [0.002, 0.014, 0.06]) and np.allclose(sd, 0.04 * np.sqrt([1, 7, 30]))
    # a positive lag carries the last return forward, decaying geometrically
    m1, _ = forecast.ar1_path({**fit, "c": 0.0, "phi": 0.5, "last_r": 0.1}, np.array([1, 2, 3]))
    assert np.allclose(m1, [0.05, 0.075, 0.0875])


def test_benchmark_paths_are_point_in_time():
    sol = _ar1_series(0.0, n=900)
    origin = dt.date(2019, 12, 2)  # a Monday
    paths, meta = forecast.benchmark_paths(sol, origin)
    later = sol.copy()
    later.loc[pd.Timestamp(origin) + pd.Timedelta(days=1) :] *= 3  # what happens after the origin
    again, _ = forecast.benchmark_paths(later, origin)
    assert np.allclose(paths["q50"], again["q50"]) and len(paths) == forecast.HORIZON
    assert meta["to"] == str(origin) and meta["horizon_days"] == (paths["target_date"].iloc[-1] - origin).days
    assert set(meta["windows"]) == {"365", "730", "all"}
    assert (paths["q10"] < paths["q50"]).all() and (paths["q50"] < paths["q90"]).all()
