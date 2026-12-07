import datetime as dt

import pandas as pd
import pytest

from datrisk.sources import Yahoo


class _Run:
    def __init__(self):
        self.calls = []

    def record(self, source, endpoint, params, status, payload, fetched_at, elapsed_ms=None, error=None):
        self.calls.append((endpoint, status, payload, error))


class _Ticker:
    def __init__(self, series):
        self.series = series

    def get_shares_full(self, start):
        return self.series


class _Yf:
    def __init__(self, series):
        self.series = series

    def Ticker(self, ticker):  # mirrors yfinance
        return _Ticker(self.series)


def _yahoo(series) -> tuple[Yahoo, _Run]:
    run = _Run()
    y = Yahoo(run)
    y.yf = _Yf(series)
    return y, run


@pytest.mark.parametrize(
    ("allow_empty", "status", "error"), [(False, None, "empty share history"), (True, 200, None)]
)
def test_empty_share_history(allow_empty, status, error):
    y, run = _yahoo(pd.Series(dtype=float))
    out = y.shares_history("STKE", dt.date(2026, 10, 8), allow_empty=allow_empty)
    assert run.calls == [("shares_history", status, [] if status == 200 else None, error)]
    assert out == ([] if allow_empty else None)


def test_share_history_drops_duplicates_and_zeros():
    idx = pd.to_datetime(["2026-11-01", "2026-11-01", "2026-11-02", "2026-11-03"], utc=True)
    y, run = _yahoo(pd.Series([100.0, 110.0, 0.0, 120.0], index=idx))
    out = y.shares_history("DFDV", dt.date(2026, 10, 1))
    assert out == [{"date": "2026-11-01", "shares": 110}, {"date": "2026-11-03", "shares": 120}]
    assert run.calls[0][1] == 200
