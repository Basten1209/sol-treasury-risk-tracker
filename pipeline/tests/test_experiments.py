"""Experiment helpers without torch, LightGBM or a database."""

import math

import numpy as np
import pandas as pd

from datrisk import experiments as ex
from datrisk import forecast


def test_chain_transforms_year_over_year_and_tvl_in_sol():
    idx = pd.date_range("2023-01-01", periods=800, freq="D")
    i = np.arange(800, dtype=float)
    chain = pd.DataFrame(
        {
            "dex_volume_usd": 1e9 * np.exp(i / 365),
            "chain_fees_usd": 1e5,
            "stablecoins_usd": 1e10,
            "tvl_usd": 5e9,
        },
        index=idx,
    )
    sol = pd.Series(np.where(i < 500, 100.0, 200.0), index=idx)
    f = forecast.chain_transforms(chain, sol)
    day = idx[700]
    # volume grows e-fold a year: the 30-day mean a year apart differs by exactly 1 in logs
    assert math.isclose(f.loc[day, "dex_yoy"], 1.0, rel_tol=1e-9)
    assert math.isclose(f.loc[day, "fees_yoy"], 0.0, abs_tol=1e-12)
    assert math.isnan(f.loc[idx[300], "dex_yoy"])  # not a full year of history yet
    # TVL flat in USD while SOL doubles on day 500: TVL in SOL halves from that day
    assert math.isclose(f.loc[idx[499], "tvl_sol_g30"], 0.0, abs_tol=1e-12)
    assert math.isclose(f.loc[idx[520], "tvl_sol_g30"], -math.log(2))
    assert math.isclose(f.loc[idx[520], "tvl_g30"], 0.0, abs_tol=1e-12)


def test_cumulate_matches_the_normal_sum_for_normal_daily_quantiles():
    h, sd = 20, 0.03
    qs = np.tile(ex.ZL * sd, (h, 1)) + 0.001  # N(0.001, 0.03^2) every day
    z = np.random.default_rng(1).standard_normal((40000, h))
    cum = ex.cumulate(qs, z)
    for step in (1, 5, 20):
        expected = 0.001 * step + ex.ZL * sd * math.sqrt(step)
        assert np.allclose(cum[step - 1], expected, atol=0.004)


def test_return_columns_line_up_across_holidays():
    dates = pd.bdate_range("2025-01-06", periods=5)
    ctx = pd.DataFrame({
        "item_id": "AAA", "timestamp": dates,
        "log_px": [0.0, 0.1, np.nan, 0.3, 0.2],  # holiday on day 3
        "log_sol": [5.0, 5.1, 5.1, 5.4, 5.4],    # SOL carried over the holiday
        "beta_60": [1.0, 1.0, 1.0, 1.0, 2.0],    # the excess return uses the beta at the origin
    })  # fmt: skip
    out = ex.add_return_columns(ctx)
    assert np.allclose(out["r_px"].to_numpy(), [np.nan, 0.1, np.nan, 0.2, -0.1], equal_nan=True)
    assert np.allclose(out["r_sol"].to_numpy(), [0.0, 0.1, 0.0, 0.3, 0.0])
    assert np.allclose(out["e_px"].to_numpy(), [np.nan, -0.1, np.nan, -0.4, -0.1], equal_nan=True)


def test_paired_ci_brackets_a_constant_difference():
    rows = []
    for o in range(12):
        for t in ("A", "B"):
            rows += [
                {"arm": "ref", "ticker": t, "horizon": 20, "origin": o, "wql": 0.05 + 0.01 * (o % 3)},
                {"arm": "new", "ticker": t, "horizon": 20, "origin": o, "wql": 0.04 + 0.01 * (o % 3)},
            ]
    diff, lo, hi = ex.paired_ci(pd.DataFrame(rows), "new", "ref", 20)
    assert math.isclose(diff, -0.01) and math.isclose(lo, -0.01) and math.isclose(hi, -0.01)


def test_clean_drops_nan_for_jsonb():
    assert ex._clean({"a": float("nan"), "b": [np.float64(1.5), np.int64(2)], "c": np.bool_(True)}) == {
        "a": None,
        "b": [1.5, 2],
        "c": True,
    }
