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


def test_unsummed_claims_flags_only_unexplained_material_tags():
    from datrisk.build import unsummed_claims

    # the same amount under a broader tag, and a small item, are fine
    tags = {"ConvertibleDebtNoncurrent": 121e6, "Pref": 11.3e6,
            "_other": {"LongTermDebtNoncurrent": 121e6, "TemporaryEquityCarryingAmountAttributableToParent": 11.3e6,
                       "NotesPayableCurrent": 0.6e6}}  # fmt: skip
    assert unsummed_claims(tags, 121e6, 11.3e6) == {}
    # a convertible note the config does not sum
    tags = {"ShortTermBorrowings": 57.3e6, "_other": {"ConvertibleLongTermNotesPayable": 181e6}}
    assert unsummed_claims(tags, 57.3e6, 0.0) == {"ConvertibleLongTermNotesPayable": 181e6}
    # no configured claims at all: anything over $1M is reported
    assert unsummed_claims({"_other": {"TemporaryEquityCarryingAmountAttributableToParent": 7.3e6}}, 0.0, 0.0)
    assert unsummed_claims({}, 0.0, 0.0) == {}
    # a loan that happens to equal the cash balance is not explained by the cash line
    tags = {"Cash": 10e6, "ShortTermBorrowings": 5e6, "_other": {"LongTermDebt": 10.1e6}}
    assert unsummed_claims(tags, 5e6, 0.0, cash=10e6) == {"LongTermDebt": 10.1e6}
    # two unexplained lines that are each small but material together
    tags = {"Debt": 200e6, "_other": {"NotesPayable": 9e6, "LoansPayable": 9e6}}
    assert unsummed_claims(tags, 200e6, 0.0) == {"NotesPayable": 9e6, "LoansPayable": 9e6}


def test_standardized_extremes_and_touch_frequency():
    import numpy as np

    from datrisk import analysis

    rng = np.random.default_rng(3)
    lp = np.cumsum(rng.normal(0, 0.04, 3000))  # a driftless Gaussian walk
    ext = analysis.standardized_extremes(lp, h=28)
    assert len(ext["min"]) == len(ext["max"]) == len(ext["t"]) > 2900
    assert (ext["min"] <= ext["max"]).all()
    # a window's standardized minimum uses only its own future and the volatility up to its start
    t = int(ext["t"][100])
    sigma = np.diff(lp)[t - 30 : t].std(ddof=1)
    assert abs(ext["min"][100] - (lp[t + 1 : t + 29].min() - lp[t]) / (sigma * 28**0.5)) < 1e-12
    # on a Gaussian walk the frequency follows the reflection formula, a little below it because
    # the walk is watched once a day, not continuously; it falls as the barrier moves away
    for d in (0.25, 0.5, 1.0):
        freq = analysis.touch_frequency(d, ext["min"])
        assert 0.7 * analysis.reflection_probability(d) < freq <= analysis.reflection_probability(d) + 0.03
    assert analysis.touch_frequency(0.5, ext["min"]) > analysis.touch_frequency(1.5, ext["min"])
    assert (
        abs(
            analysis.touch_frequency(1.0, ext["max"], below=False) - analysis.touch_frequency(1.0, ext["min"])
        )
        < 0.08
    )
    assert analysis.reflection_probability(0.0) == 1.0
    # the window's own end lies between its extremes, and ends beyond 1 unit about 16% of the time each way
    assert ((ext["min"] <= ext["end"]) & (ext["end"] <= ext["max"])).all()
    assert abs(np.mean(ext["end"] <= -1.0) - 0.16) < 0.06 and abs(np.mean(ext["end"] >= 1.0) - 0.16) < 0.06


def test_first_passage_calibration_is_out_of_sample_and_calibrated_on_a_random_walk():
    import numpy as np

    from datrisk import analysis

    rng = np.random.default_rng(11)
    lp = np.cumsum(rng.normal(0, 0.04, 2600))
    cal = analysis.first_passage_calibration(lp, h=28)
    assert cal["n"] > 500 and cal["n_eff"] > 30
    # predicted and realized frequencies agree bin by bin, and the forecast beats the base rate
    for b in cal["bins"]:
        if b["n"] >= 80:
            assert abs(b["predicted"] - b["realized"]) < 0.12
    assert cal["brier_empirical"] < cal["brier_base_rate"]
    # too little history: nothing to score
    assert analysis.first_passage_calibration(lp[:500], h=28) == {"n": 0}


def test_mnav_drawdowns_bands_by_level():
    import numpy as np

    from datrisk import analysis

    n = 400
    # a stock that falls 1% a session while its mNAV is above 1 and is flat below it
    mnav = np.where(np.arange(n) < 200, 2.0, 0.6)
    r = np.where(np.arange(n) < 200, -0.01, 0.0)
    a = {"mnav_mcap": mnav, "mnav": mnav, "lp": np.cumsum(r), "ls": np.zeros(n), "beta_60": np.ones(n)}
    out = analysis.mnav_drawdowns({"AAA": a})
    bands = {(b["lo"], b["hi"]): b for b in out["measures"]["mNAV (market cap)"]}
    high, low = bands[(1.5, 3.0)], bands[(0.5, 0.75)]
    assert high["maxdd_20"]["n"] == 200 and high["maxdd_20"]["by_company"] == {"AAA": 200}
    assert abs(high["maxdd_20"]["p50"] - (np.exp(-0.2) - 1)) < 1e-9  # twenty sessions at -1%
    assert low["maxdd_20"]["p50"] == 0.0 and low["maxdd_20"]["n"] == 180  # the last 20 have no full window
    assert bands[(3.0, None)]["maxdd_20"]["n"] == 0
