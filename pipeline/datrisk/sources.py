"""Source clients. Every call is recorded in the current Run: the payload goes to
raw.responses and the request (status, timing, error) to ops.requests.

Endpoints are stored without credentials: the CoinGecko key and the SEC
User-Agent travel only in headers.
"""

from __future__ import annotations

import datetime as dt
import math
from typing import Any

from datrisk.http import HttpClient
from datrisk.runs import Run, utcnow

COINGECKO_PLANS = {
    "pro": ("https://pro-api.coingecko.com/api/v3", "x-cg-pro-api-key"),
    "demo": ("https://api.coingecko.com/api/v3", "x-cg-demo-api-key"),
}


class CoinGecko:
    """CoinGecko REST and onchain (GeckoTerminal) endpoints. 500 RPM on Analyst; we stay near 360."""

    def __init__(self, run: Run, api_key: str, plan: str = "pro", per_second: float = 6.0):
        self.run = run
        self.base, header = COINGECKO_PLANS[plan]
        self.http = HttpClient(
            per_second, headers={header: api_key, "accept": "application/json"}, redact=(api_key,)
        )
        self.last_raw_id: str | None = None

    def get(self, endpoint: str, params: dict[str, Any] | None = None) -> Any | None:
        params = params or {}
        fetched_at = utcnow()
        r = self.http.request("GET", self.base + endpoint, params)
        payload = r.json() if r.status == 200 else None
        self.last_raw_id = self.run.record(
            "coingecko", endpoint, params, r.status, payload, fetched_at, r.elapsed_ms, r.error
        )
        return payload


class Sec:
    """SEC EDGAR JSON APIs. SEC allows 10 requests/second and requires a contact User-Agent."""

    def __init__(self, run: Run, user_agent: str, per_second: float = 6.0):
        self.run = run
        self.http = HttpClient(per_second, headers={"User-Agent": user_agent, "Accept-Encoding": "identity"})

    def get(self, path: str) -> Any | None:
        """`path` is host + path, e.g. data.sec.gov/submissions/CIK0000038264.json."""
        fetched_at = utcnow()
        r = self.http.request("GET", f"https://{path}")
        payload = r.json() if r.status == 200 else None
        self.run.record("sec", path, {}, r.status, payload, fetched_at, r.elapsed_ms, r.error)
        return payload


class DefiLlama:
    """DefiLlama public API (no key): chain-level daily series for Solana network activity."""

    def __init__(self, run: Run, per_second: float = 1.0):
        self.run = run
        self.http = HttpClient(per_second, headers={"Accept": "application/json"})

    def get(self, path: str, params: dict[str, Any] | None = None) -> Any | None:
        """`path` is host + path, e.g. api.llama.fi/v2/historicalChainTvl/Solana."""
        fetched_at = utcnow()
        r = self.http.request("GET", f"https://{path}", params)
        payload = r.json() if r.status == 200 else None
        self.run.record("defillama", path, params or {}, r.status, payload, fetched_at, r.elapsed_ms, r.error)
        return payload


class SolanaRpc:
    """Solana JSON-RPC. The public endpoint allows about 10 requests/second per IP."""

    def __init__(self, run: Run, url: str, per_second: float = 4.0):
        self.run = run
        self.url = url
        self.http = HttpClient(per_second)

    def call(self, method: str, params: list[Any]) -> Any | None:
        fetched_at = utcnow()
        r = self.http.request(
            "POST", self.url, json_body={"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
        )
        result, error, status = None, r.error, r.status
        if r.status == 200:
            body = r.json()
            if "error" in body:
                error, status = f"rpc error: {body['error']}", None
            else:
                result = body["result"]
        self.run.record(
            "solana_rpc", method, {"params": params}, status, result, fetched_at, r.elapsed_ms, error
        )
        return result


def _clean(value: Any) -> Any:
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    return value


class Yahoo:
    """Daily equity prices and share/balance snapshots from yfinance (no API key)."""

    INFO_FIELDS = (
        "shortName", "exchange", "quoteType", "currency", "financialCurrency", "sharesOutstanding",
        "impliedSharesOutstanding", "marketCap", "enterpriseValue", "totalDebt", "totalCash",
        "mostRecentQuarter",
    )  # fmt: skip

    def __init__(self, run: Run):
        import yfinance  # imported lazily: pulls in pandas

        self.yf = yfinance
        self.run = run

    def history(self, ticker: str, start: dt.date, end: dt.date | None = None) -> list[dict] | None:
        params = {"ticker": ticker, "start": start.isoformat(), "end": end.isoformat() if end else None}
        fetched_at = utcnow()
        try:
            df = self.yf.Ticker(ticker).history(
                start=start, end=end, interval="1d", auto_adjust=False, actions=True
            )
            rows = [
                {
                    "date": idx.date().isoformat(),
                    "open": _clean(r["Open"]),
                    "high": _clean(r["High"]),
                    "low": _clean(r["Low"]),
                    "close": _clean(r["Close"]),
                    "adj_close": _clean(r.get("Adj Close")),
                    "volume": _clean(r["Volume"]),
                    "dividends": _clean(r.get("Dividends")),
                    "stock_splits": _clean(r.get("Stock Splits")),
                }
                for idx, r in df.iterrows()
            ]
            status, error = (200, None) if rows else (None, "empty history")
        except Exception as e:  # noqa: BLE001 - yfinance raises many unrelated error types
            rows, status, error = None, None, f"{type(e).__name__}: {e}"
        self.run.record(
            "yfinance", "history", params, status, rows if status == 200 else None, fetched_at, None, error
        )
        return rows if status == 200 else None

    def info(self, ticker: str) -> dict | None:
        fetched_at = utcnow()
        try:
            info = self.yf.Ticker(ticker).info or {}
            payload = {k: _clean(info.get(k)) for k in self.INFO_FIELDS}
            status, error = (
                (200, None) if payload.get("sharesOutstanding") else (None, "no sharesOutstanding")
            )
        except Exception as e:  # noqa: BLE001 - same as history()
            payload, status, error = None, None, f"{type(e).__name__}: {e}"
        self.run.record(
            "yfinance",
            "info",
            {"ticker": ticker},
            status,
            payload if status == 200 else None,
            fetched_at,
            None,
            error,
        )
        return payload if status == 200 else None

    def shares_history(self, ticker: str, start: dt.date, allow_empty: bool = False) -> list[dict] | None:
        """Share counts by date (Yahoo). Fills the gaps between quarterly SEC cover-page counts.

        allow_empty: a short incremental window can have no new counts (STKE often reports none for
        months); that is a normal response, not a failure. A full backfill that comes back empty is.
        """
        params = {"ticker": ticker, "start": start.isoformat()}
        fetched_at = utcnow()
        try:
            s = self.yf.Ticker(ticker).get_shares_full(start=start.isoformat())
            rows: list[dict] = []
            if s is not None and len(s):
                s = s[~s.index.duplicated(keep="last")]
                rows = [
                    {"date": idx.date().isoformat(), "shares": int(v)} for idx, v in s.items() if v and v > 0
                ]
            status, error = (200, None) if rows or allow_empty else (None, "empty share history")
        except Exception as e:  # noqa: BLE001 - same as history()
            rows, status, error = None, None, f"{type(e).__name__}: {e}"
        self.run.record(
            "yfinance",
            "shares_history",
            params,
            status,
            rows if status == 200 else None,
            fetched_at,
            None,
            error,
        )
        return rows if status == 200 else None
