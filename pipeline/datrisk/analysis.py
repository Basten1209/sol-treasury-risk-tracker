"""Analyses that run inside `datrisk build` after the SQL metrics (docs/analysis-plan.md).

- validate: does each risk score, component and baseline anticipate drawdowns? Spearman
  correlation with the next 20/60-session maximum drawdown (and the 20-session return in
  excess of beta x SOL), moving-block bootstrap intervals, per-company signs and
  leave-one-company-out. Decides which composite score, if any, the dashboard shows.
- beta_estimators: which beta best predicts the beta realized over the next 60 sessions.
- weekend_signal: does the DFDVx price on Solana during a market closure anticipate DFDV's
  next open, beyond what SOL's move implies? Predictions are out of sample (expanding window).
- cost_check: filing cost basis vs the transaction-based average at each quarter end.
- lst_yield: staking yield implied by the treasury LST exchange rates observed so far.

Pure functions take numpy arrays; the `run` driver reads mart/core tables and writes
mart.score_validation, mart.analysis_stats and mart.weekend_signal.
"""

from __future__ import annotations

import datetime as dt
import itertools
import math
from decimal import Decimal
from typing import Any

import numpy as np
import psycopg
from psycopg.types.json import Jsonb

HORIZONS = (20, 60)
BLOCK = 20
BOOT = 500
SEED = 20261207
SCORES = ("v1", "v2a", "v2b")
MIN_TRAIN_CLOSURES = 10
DFDVX_POOL = "BtTEuKWDnujPVUmYe9uhcp7sH9fq1H4enYnDbWdompX6"

# measure -> (kind, column or (version, column) in mart.risk_daily)
MEASURES: dict[str, tuple[str, Any]] = {
    "v1": ("score", ("v1", "risk_score")),
    "v2a": ("score", ("v2a", "risk_score")),
    "v2b": ("score", ("v2b", "risk_score")),
    "v1 cost cushion": ("component", ("v1", "score_cushion")),
    "v1 leverage (beta)": ("component", ("v1", "score_leverage")),
    "v1 mNAV gap": ("component", ("v1", "score_mnav")),
    "dilution": ("component", ("v1", "score_dilution")),
    "solvency": ("component", ("v2a", "score_solvency")),
    "premium": ("component", ("v2a", "score_premium")),
    "market sensitivity": ("component", ("v2a", "score_sensitivity")),
    "mNAV (market cap)": ("baseline", "mnav_mcap"),
    "mNAV (EV)": ("baseline", "mnav"),
}


# ----------------------------------------------------------------- statistics


def rankdata(x: np.ndarray) -> np.ndarray:
    """Average ranks (ties share the mean rank), like scipy.stats.rankdata."""
    order = np.argsort(x, kind="mergesort")
    xs = x[order]
    ranks = np.empty(len(x), dtype=float)
    i = 0
    while i < len(x):
        j = i
        while j + 1 < len(x) and xs[j + 1] == xs[i]:
            j += 1
        ranks[order[i : j + 1]] = (i + j) / 2 + 1
        i = j + 1
    return ranks


def weighted_corr(a: np.ndarray, b: np.ndarray, w: np.ndarray) -> float:
    sw = w.sum()
    if sw <= 0:
        return math.nan
    ma, mb = (w * a).sum() / sw, (w * b).sum() / sw
    va, vb = (w * (a - ma) ** 2).sum(), (w * (b - mb) ** 2).sum()
    if va <= 0 or vb <= 0:
        return math.nan
    return float((w * (a - ma) * (b - mb)).sum() / math.sqrt(va * vb))


def spearman(x: np.ndarray, y: np.ndarray) -> float:
    if len(x) < 3:
        return math.nan
    return weighted_corr(rankdata(x), rankdata(y), np.ones(len(x)))


def block_bootstrap_ci(
    x: np.ndarray, y: np.ndarray, t: np.ndarray, block: int = BLOCK, reps: int = BOOT, seed: int = SEED
) -> tuple[float, float]:
    """95% interval for the pooled Spearman correlation, resampling blocks of consecutive
    sessions so that rows of all companies on the same dates move together (moving-block
    bootstrap on the time index). Ranks are taken once on the full sample."""
    if len(x) < 3 * block:
        return math.nan, math.nan
    rx, ry = rankdata(x), rankdata(y)
    days = np.unique(t)
    pos = np.searchsorted(days, t)
    n_days = len(days)
    rng = np.random.default_rng(seed)
    n_blocks = math.ceil(n_days / block)
    out = []
    for _ in range(reps):
        starts = rng.integers(0, max(n_days - block, 1), size=n_blocks)
        idx = (starts[:, None] + np.arange(block)[None, :]).ravel()[:n_days]
        counts = np.bincount(idx, minlength=n_days)
        r = weighted_corr(rx, ry, counts[pos].astype(float))
        if not math.isnan(r):
            out.append(r)
    if len(out) < reps // 2:
        return math.nan, math.nan
    lo, hi = np.percentile(out, [2.5, 97.5])
    return float(lo), float(hi)


def forward_targets(lp: np.ndarray, ls: np.ndarray, beta: np.ndarray, h: int) -> dict[str, np.ndarray]:
    """From cumulative log prices of the stock (lp) and SOL (ls): the next-h-session maximum
    drawdown, return, and return in excess of beta x SOL. NaN where the window is incomplete."""
    n = len(lp)
    dd, ret, exc = (np.full(n, np.nan) for _ in range(3))
    for i in range(n - h):
        w = lp[i : i + h + 1]
        dd[i] = math.exp((w - np.maximum.accumulate(w)).min()) - 1
        ret[i] = math.exp(w[-1] - w[0]) - 1
        sret = math.exp(ls[i + h] - ls[i]) - 1
        exc[i] = ret[i] - beta[i] * sret if not math.isnan(beta[i]) else math.nan
    return {"maxdd": dd, "ret": ret, "excess": exc}


def passes_rule(rho: float, ci_hi: float, per_company: dict[str, float]) -> bool:
    """Adoption rule (docs/analysis-plan.md C): pooled correlation with the drawdown below 0,
    its 95% interval below 0, and the same sign in at least three of the four core companies."""
    signs = [v for v in per_company.values() if v is not None and not math.isnan(v)]
    return (
        not math.isnan(rho)
        and rho < 0
        and not math.isnan(ci_hi)
        and ci_hi < 0
        and sum(v < 0 for v in signs) >= min(3, len(signs))
        and len(signs) >= 3
    )


def ols(X: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, float]:
    """Coefficients and residual standard deviation."""
    coef, *_ = np.linalg.lstsq(X, y, rcond=None)
    resid = y - X @ coef
    dof = max(len(y) - X.shape[1], 1)
    return coef, float(math.sqrt((resid @ resid) / dof))


# --------------------------------------------------------------- data access


def _f(v: Any) -> float:
    if v is None:
        return math.nan
    return float(v) if isinstance(v, (Decimal, int, float)) else math.nan


def _panel(conn: psycopg.Connection) -> dict[str, dict[str, np.ndarray]]:
    """Core companies with SOL held: session-ordered arrays per ticker."""
    versions = sorted({m[1][0] for m in MEASURES.values() if isinstance(m[1], tuple)})
    risk_cols = sorted({m[1][1] for m in MEASURES.values() if isinstance(m[1], tuple)})
    pivots = ", ".join(
        f"max(r.{col}) FILTER (WHERE r.weights_version = '{v}') AS \"{v}:{col}\""
        for v in versions
        for col in risk_cols
    )
    rows = conn.execute(
        f"""SELECT f.ticker, f.session_date, f.r_px, f.r_sol, f.beta_60, f.beta_60_shrunk,
                   f.mnav, f.mnav_mcap, {pivots}
            FROM mart.features_daily f
            JOIN core.companies c USING (entity_id)
            LEFT JOIN mart.risk_daily r USING (entity_id, session_date)
            WHERE c.cohort = 'core' AND f.holdings > 0
            GROUP BY f.ticker, f.session_date, f.r_px, f.r_sol, f.beta_60, f.beta_60_shrunk, f.mnav, f.mnav_mcap
            ORDER BY f.ticker, f.session_date"""
    ).fetchall()
    cols = ["ticker", "session_date", "r_px", "r_sol", "beta_60", "beta_60_shrunk", "mnav", "mnav_mcap"]
    cols += [f"{v}:{col}" for v in versions for col in risk_cols]
    out: dict[str, dict[str, list]] = {}
    for r in rows:
        d = out.setdefault(r[0], {c: [] for c in cols[1:]})
        for c, v in zip(cols[1:], r[1:], strict=True):
            d[c].append(v if c == "session_date" else _f(v))
    panel = {}
    for t, d in out.items():
        a = {c: (np.array(v) if c == "session_date" else np.array(v, dtype=float)) for c, v in d.items()}
        a["lp"] = np.cumsum(np.nan_to_num(a["r_px"]))
        a["ls"] = np.cumsum(np.nan_to_num(a["r_sol"]))
        a["day"] = np.array([s.toordinal() for s in a["session_date"]])
        panel[t] = a
    return panel


def _measure(a: dict[str, np.ndarray], spec: Any) -> np.ndarray:
    return a[f"{spec[0]}:{spec[1]}"] if isinstance(spec, tuple) else a[spec]


# ------------------------------------------------------------------- analyses


def validate(conn: psycopg.Connection, panel: dict[str, dict[str, np.ndarray]]) -> dict[str, Any]:
    targets = {}
    for t, a in panel.items():
        for h in HORIZONS:
            ft = forward_targets(a["lp"], a["ls"], a["beta_60"], h)
            targets[(t, f"maxdd_{h}")] = ft["maxdd"]
            if h == 20:
                targets[(t, "excess_20")] = ft["excess"]
    rows = []
    for name, (kind, spec) in MEASURES.items():
        for target in ("maxdd_20", "maxdd_60", "excess_20"):
            h = int(target.split("_")[1])
            xs, ys, ts, tick = [], [], [], []
            for t, a in panel.items():
                x, y = _measure(a, spec), targets[(t, target)]
                ok = ~np.isnan(x) & ~np.isnan(y)
                xs.append(x[ok])
                ys.append(y[ok])
                ts.append(a["day"][ok])
                tick += [t] * int(ok.sum())
            x, y, tt, tick_a = np.concatenate(xs), np.concatenate(ys), np.concatenate(ts), np.array(tick)
            if len(x) < 30:
                rows.append((name, kind, target, len(x), None, None, None, None, {}, {}, False))
                continue
            rho = spearman(x, y)
            lo, hi = block_bootstrap_ci(x, y, tt)
            per = {}
            for t in panel:
                m = tick_a == t
                per[t] = spearman(x[m], y[m]) if m.sum() >= 30 and np.ptp(x[m]) > 0 else None
            loco = {t: spearman(x[tick_a != t], y[tick_a != t]) for t in panel}
            n_eff = sum(int((tick_a == t).sum()) / h for t in panel)
            per_clean = {k: (None if v is None or math.isnan(v) else round(v, 4)) for k, v in per.items()}
            rows.append(
                (
                    name,
                    kind,
                    target,
                    len(x),
                    round(n_eff, 1),
                    rho,
                    lo,
                    hi,
                    per_clean,
                    {k: round(v, 4) for k, v in loco.items() if not math.isnan(v)},
                    passes_rule(rho, hi, {k: v for k, v in per_clean.items() if v is not None}),
                )
            )
    with conn.cursor() as cur:
        cur.executemany(
            """INSERT INTO mart.score_validation
               (measure, kind, target, n, n_eff, rho, ci_lo, ci_hi, per_company, loco, passes)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            [(*r[:8], Jsonb(r[8]), Jsonb(r[9]), r[10]) for r in rows],
        )
    primary = {r[0]: r for r in rows if r[2] == "maxdd_20"}
    passing = [s for s in SCORES if primary.get(s) and primary[s][10]]
    adopted = min(passing, key=lambda s: primary[s][5]) if passing else None
    return {
        "adopted": adopted,
        "rule": "pooled Spearman with the next 20-session max drawdown < 0, 95% block-bootstrap "
        "interval below 0, same sign in at least 3 of 4 core companies",
        "candidates": {
            s: {"rho": primary[s][5], "ci": [primary[s][6], primary[s][7]], "passes": primary[s][10]}
            for s in SCORES
            if s in primary
        },
    }


def beta_estimators(panel: dict[str, dict[str, np.ndarray]], h: int = 60) -> dict[str, Any]:
    """Mean absolute error of each estimator against the beta realized over the next h sessions."""
    errs: dict[str, list[float]] = {"beta_60": [], "beta_60_shrunk": [], "one": []}
    per: dict[str, dict[str, float]] = {}
    for t, a in panel.items():
        rp, rs = a["r_px"], a["r_sol"]
        e_t: dict[str, list[float]] = {k: [] for k in errs}
        for i in range(len(rp) - h):
            x, y = rs[i + 1 : i + h + 1], rp[i + 1 : i + h + 1]
            ok = ~np.isnan(x) & ~np.isnan(y)
            if ok.sum() < h // 2 or np.var(x[ok]) == 0:
                continue
            realized = float(np.cov(y[ok], x[ok])[0, 1] / np.var(x[ok], ddof=1))
            for k, est in (
                ("beta_60", a["beta_60"][i]),
                ("beta_60_shrunk", a["beta_60_shrunk"][i]),
                ("one", 1.0),
            ):
                if not math.isnan(est):
                    e_t[k].append(abs(est - realized))
        per[t] = {k: round(float(np.mean(v)), 4) for k, v in e_t.items() if v}
        for k in errs:
            errs[k] += e_t[k]
    return {
        "horizon": h,
        "mae": {k: round(float(np.mean(v)), 4) for k, v in errs.items() if v},
        "n": {k: len(v) for k, v in errs.items()},
        "per_company": per,
        "note": "windows overlap; n counts sessions, not independent windows",
    }


def _price_before(
    series: list[tuple[dt.datetime, float]], t: dt.datetime, max_age: dt.timedelta
) -> float | None:
    best = None
    for ts, p in series:
        if ts <= t:
            best = (ts, p)
        else:
            break
    if best and t - best[0] <= max_age:
        return best[1]
    return None


def weekend_signal(conn: psycopg.Connection, now: dt.datetime | None = None) -> dict[str, Any]:
    """One row per DFDV market closure of 3+ calendar days with DFDVx hourly candles."""
    now = now or dt.datetime.now(dt.UTC)
    eq = conn.execute(
        """SELECT e.session_date, e.open, e.close, e.split_ratio, s.open_utc, s.close_utc, f.beta_60
           FROM core.equity_prices_daily e
           JOIN mart.sessions s USING (session_date)
           LEFT JOIN mart.features_daily f ON f.ticker = e.ticker AND f.session_date = e.session_date
           WHERE e.ticker = 'DFDV' AND e.close IS NOT NULL ORDER BY e.session_date"""
    ).fetchall()
    candles = [
        (ts, float(c), float(v or 0))
        for ts, c, v in conn.execute(
            """SELECT ts, c, volume_usd FROM core.onchain_ohlcv
               WHERE pool_address = %s AND timeframe = 'hour' ORDER BY ts""",
            (DFDVX_POOL,),
        ).fetchall()
    ]
    if not candles or not eq:
        return {"closures": 0}
    sol = [
        (ts, float(p))
        for ts, p in conn.execute(
            """SELECT source_ts, price_usd FROM core.coin_prices
               WHERE coin_id = 'solana' AND series IN ('hourly', '5m', 'spot') AND source_ts >= %s
               ORDER BY source_ts""",
            (candles[0][0] - dt.timedelta(days=3),),
        ).fetchall()
    ]
    px = [(ts, c) for ts, c, _ in candles]
    nxt = conn.execute(
        "SELECT session_date, open_utc FROM mart.sessions WHERE session_date > %s ORDER BY session_date LIMIT 1",
        (eq[-1][0],),
    ).fetchone()
    pairs = list(itertools.pairwise(eq))
    if nxt:
        pairs.append((eq[-1], (nxt[0], None, None, None, nxt[1], None, None)))
    rows = []
    for prev, cur in pairs:
        if (cur[0] - prev[0]).days < 3 or prev[5] < candles[0][0]:
            continue
        close_t, open_t = prev[5], cur[4]
        live = cur[1] is None
        cutoff = min(open_t, now) if live else open_t
        if live and (now <= close_t or now >= open_t):
            continue
        x0 = _price_before(px, close_t, dt.timedelta(hours=6))
        x1 = _price_before(px, cutoff - dt.timedelta(seconds=1), dt.timedelta(hours=12))
        s0 = _price_before(sol, close_t, dt.timedelta(hours=2))
        s1 = _price_before(sol, cutoff - dt.timedelta(seconds=1), dt.timedelta(hours=3))
        if None in (x0, x1, s0, s1):
            continue
        split_ok = live or float(cur[3] or 1) == 1
        if not split_ok:
            continue
        vol = sum(v for ts, _, v in candles if close_t < ts < cutoff)
        last_ts = max((ts for ts, _ in px if ts < cutoff), default=None)
        rows.append(
            {
                "last_session": prev[0],
                "next_session": cur[0],
                "beta": float(prev[6]) if prev[6] is not None else 1.0,
                "sol_move": math.log(s1 / s0),
                "dfdvx_move": math.log(x1 / x0),
                "dfdvx_ts": last_ts,
                "dfdvx_volume": vol,
                "last_close": float(prev[2]),
                "actual_gap": None if live else math.log(float(cur[1]) / float(prev[2])),
                "open_to_close": None if live else math.log(float(cur[2]) / float(cur[1])),
            }
        )
    # expanding-window fit: gap = a + b1 * beta * SOL move + b2 * (DFDVx move - beta * SOL move)
    preds_oos = []
    for i, r in enumerate(rows):
        train = [q for q in rows[:i] if q["actual_gap"] is not None]
        r.update(pred_gap=None, pred_lo=None, pred_hi=None, implied_open=None, n_train=len(train))
        if len(train) < MIN_TRAIN_CLOSURES:
            continue
        X = np.array(
            [[1, q["beta"] * q["sol_move"], q["dfdvx_move"] - q["beta"] * q["sol_move"]] for q in train]
        )
        y = np.array([q["actual_gap"] for q in train])
        coef, s = ols(X, y)
        xr = np.array([1, r["beta"] * r["sol_move"], r["dfdvx_move"] - r["beta"] * r["sol_move"]])
        pred = float(xr @ coef)
        r.update(pred_gap=pred, pred_lo=pred - 1.645 * s, pred_hi=pred + 1.645 * s)
        r["implied_open"] = r["last_close"] * math.exp(pred)
        if r["actual_gap"] is not None:
            beta_only = r["beta"] * r["sol_move"]
            preds_oos.append((pred, r["actual_gap"], beta_only, r["pred_lo"], r["pred_hi"]))
    with conn.cursor() as cur:
        cur.executemany(
            """INSERT INTO mart.weekend_signal (last_session, next_session, beta, sol_move, dfdvx_move,
                   dfdvx_ts, dfdvx_volume, last_close, pred_gap, pred_lo, pred_hi, implied_open,
                   actual_gap, open_to_close, n_train)
               VALUES (%(last_session)s, %(next_session)s, %(beta)s, %(sol_move)s, %(dfdvx_move)s,
                   %(dfdvx_ts)s, %(dfdvx_volume)s, %(last_close)s, %(pred_gap)s, %(pred_lo)s, %(pred_hi)s,
                   %(implied_open)s, %(actual_gap)s, %(open_to_close)s, %(n_train)s)""",
            rows,
        )
    done = [r for r in rows if r["actual_gap"] is not None]
    out: dict[str, Any] = {"closures": len(done)}
    if len(done) >= 8:
        X = np.array(
            [[1, r["beta"] * r["sol_move"], r["dfdvx_move"] - r["beta"] * r["sol_move"]] for r in done]
        )
        y = np.array([r["actual_gap"] for r in done])
        coef, s = ols(X, y)
        rng = np.random.default_rng(SEED)
        boots = []
        for _ in range(BOOT):
            idx = rng.integers(0, len(done), size=len(done))
            c, _ = ols(X[idx], y[idx])
            boots.append(c)
        lo, hi = np.percentile(np.array(boots), [2.5, 97.5], axis=0)
        gap = np.array([r["actual_gap"] for r in done])
        dmove = np.array([r["dfdvx_move"] for r in done])
        oc = np.array([r["open_to_close"] for r in done])
        out.update(
            full_sample={
                "coef": {"intercept": coef[0], "beta_x_sol": coef[1], "dfdvx_beyond_sol": coef[2]},
                "ci95": {"beta_x_sol": [lo[1], hi[1]], "dfdvx_beyond_sol": [lo[2], hi[2]]},
                "resid_sd": s,
            },
            corr_dfdvx_gap=float(np.corrcoef(dmove, gap)[0, 1]),
            corr_dfdvx_open_to_close=float(np.corrcoef(dmove, oc)[0, 1]),
            sign_hit=float(np.mean(np.sign(dmove) == np.sign(gap))),
            median_volume_usd=float(np.median([r["dfdvx_volume"] for r in done])),
        )
    if preds_oos:
        p = np.array(preds_oos)
        out["out_of_sample"] = {
            "n": len(p),
            "mae_model": float(np.mean(np.abs(p[:, 0] - p[:, 1]))),
            "mae_beta_x_sol": float(np.mean(np.abs(p[:, 2] - p[:, 1]))),
            "mae_zero": float(np.mean(np.abs(p[:, 1]))),
            "sign_hit": float(np.mean(np.sign(p[:, 0]) == np.sign(p[:, 1]))),
            "coverage_90": float(np.mean((p[:, 1] >= p[:, 3]) & (p[:, 1] <= p[:, 4]))),
        }
    return out


def cost_check(conn: psycopg.Connection) -> list[dict[str, Any]]:
    """Filing cost per SOL vs the weighted average of priced purchases up to the same date."""
    rows = conn.execute(
        """SELECT q.ticker, q.period_end, q.cost_per_sol, q.cost_usable, q.fv_ratio, q.cost_source,
                  tx.avg_cost, tx.coverage
           FROM mart.crypto_quarters q
           JOIN core.companies c USING (ticker)
           LEFT JOIN LATERAL (
               SELECT sum(t.value_usd) / NULLIF(sum(t.holding_net_change) FILTER (WHERE t.value_usd IS NOT NULL), 0)
                          AS avg_cost,
                      sum(t.holding_net_change) FILTER (WHERE t.value_usd IS NOT NULL)
                          / NULLIF(sum(t.holding_net_change), 0) AS coverage
               FROM core.treasury_transactions t
               WHERE t.entity_id = c.entity_id AND t.coin_id = 'solana' AND t.type = 'buy'
                 AND t.tx_date <= q.period_end
           ) tx ON true
           WHERE q.cost_per_sol IS NOT NULL
           ORDER BY q.ticker, q.period_end"""
    ).fetchall()
    return [
        {
            "ticker": t,
            "period_end": pe.isoformat(),
            "filing_cost_per_sol": _r(cps),
            "usable": usable,
            "fv_ratio": _r(fv, 3),
            "source": src,
            "tx_cost_per_sol": _r(txc),
            "tx_coverage": _r(cov, 3),
            "diff": _r(float(txc) / float(cps) - 1, 4) if txc and cps else None,
        }
        for t, pe, cps, usable, fv, src, txc, cov in rows
    ]


def lst_yield(conn: psycopg.Connection) -> list[dict[str, Any]]:
    rows = conn.execute(
        """SELECT c.ticker, r.lst_mint, min(r.epoch), max(r.epoch),
                  (array_agg(r.rate ORDER BY r.observed_at))[1], (array_agg(r.rate ORDER BY r.observed_at DESC))[1],
                  min(r.observed_at), max(r.observed_at), count(DISTINCT r.epoch)
           FROM core.lst_exchange_rates r JOIN core.companies c ON c.lst_mint = r.lst_mint
           GROUP BY c.ticker, r.lst_mint ORDER BY c.ticker"""
    ).fetchall()
    out = []
    for ticker, mint, e0, e1, r0, r1, t0, t1, n_epochs in rows:
        days = (t1 - t0).total_seconds() / 86400
        apy = (float(r1) / float(r0)) ** (365.25 / days) - 1 if n_epochs >= 2 and days > 0 and r0 else None
        out.append(
            {
                "ticker": ticker,
                "lst_mint": mint,
                "first_epoch": e0,
                "last_epoch": e1,
                "epochs": n_epochs,
                "days": round(days, 2),
                "rate_first": float(r0),
                "rate_last": float(r1),
                "apy": apy,
            }
        )
    return out


def _r(v: Any, nd: int = 2) -> float | None:
    return None if v is None else round(float(v), nd)


def run(conn: psycopg.Connection) -> dict[str, Any]:
    """All analyses; returns the adopted risk score version and a summary for the build log."""
    panel = _panel(conn)
    adoption = validate(conn, panel)
    stats = {
        "risk_adoption": adoption,
        "beta_estimators": beta_estimators(panel),
        "weekend_signal": weekend_signal(conn),
        "cost_check": cost_check(conn),
        "lst_yield": lst_yield(conn),
    }
    with conn.cursor() as cur:
        cur.executemany(
            "INSERT INTO mart.analysis_stats (name, stats) VALUES (%s, %s)",
            [(k, Jsonb(_jsonable(v))) for k, v in stats.items()],
        )
    return {"risk_version": adoption["adopted"], "weekend_closures": stats["weekend_signal"].get("closures")}


def _jsonable(v: Any) -> Any:
    if isinstance(v, dict):
        return {k: _jsonable(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_jsonable(x) for x in v]
    if isinstance(v, (np.floating, float)):
        return None if math.isnan(float(v)) or math.isinf(float(v)) else float(v)
    if isinstance(v, np.integer):
        return int(v)
    if isinstance(v, (dt.date, dt.datetime)):
        return v.isoformat()
    if isinstance(v, Decimal):
        return float(v)
    return v
