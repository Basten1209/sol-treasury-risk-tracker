import math

import numpy as np

from datrisk import analysis


def test_rankdata_averages_ties():
    assert analysis.rankdata(np.array([10.0, 20.0, 10.0, 30.0])).tolist() == [1.5, 3.0, 1.5, 4.0]


def test_spearman_is_rank_correlation():
    x = np.array([1.0, 2.0, 3.0, 4.0, 5.0])
    assert math.isclose(analysis.spearman(x, x**3), 1.0)
    assert math.isclose(analysis.spearman(x, -np.exp(x)), -1.0)
    assert math.isnan(analysis.spearman(x[:2], x[:2]))


def test_block_bootstrap_interval_brackets_the_estimate_and_is_reproducible():
    rng = np.random.default_rng(1)
    days = np.repeat(np.arange(200), 2)  # two companies per day
    x = rng.normal(size=400)
    y = -0.6 * x + rng.normal(size=400)
    lo, hi = analysis.block_bootstrap_ci(x, y, days, reps=200)
    rho = analysis.spearman(x, y)
    assert lo < rho < hi < 0
    assert (lo, hi) == analysis.block_bootstrap_ci(x, y, days, reps=200)


def test_forward_targets_drawdown_return_and_excess():
    lp = np.log(np.array([100, 110, 99, 121, 120], dtype=float))
    ls = np.log(np.array([10, 10, 10, 10, 11], dtype=float))
    beta = np.full(5, 2.0)
    t = analysis.forward_targets(lp, ls, beta, 2)
    assert math.isclose(t["maxdd"][0], 99 / 110 - 1)  # peak 110, trough 99
    assert math.isclose(t["ret"][1], 121 / 110 - 1)
    assert math.isclose(t["excess"][2], 120 / 99 - 1 - 2 * (11 / 10 - 1))
    assert np.isnan(t["maxdd"][3]) and np.isnan(t["maxdd"][4])  # incomplete windows


def test_passes_rule_needs_sign_interval_and_three_companies():
    agree = {"A": -0.3, "B": -0.2, "C": -0.1, "D": 0.1}
    assert analysis.passes_rule(-0.3, -0.1, agree)
    assert not analysis.passes_rule(-0.3, 0.05, agree)  # interval crosses 0
    assert not analysis.passes_rule(-0.3, -0.1, {"A": -0.3, "B": 0.2, "C": 0.1, "D": -0.1})
    assert not analysis.passes_rule(0.2, 0.3, agree)


def test_ols_recovers_coefficients():
    rng = np.random.default_rng(2)
    X = np.column_stack([np.ones(300), rng.normal(size=300), rng.normal(size=300)])
    y = X @ np.array([0.01, 0.65, 0.1]) + rng.normal(scale=0.001, size=300)
    coef, s = analysis.ols(X, y)
    assert np.allclose(coef, [0.01, 0.65, 0.1], atol=1e-3) and s < 0.002
