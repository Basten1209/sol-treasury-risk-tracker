"""Parsers on synthetic payloads shaped like the measured responses (docs/coingecko-api-catalog.md)."""

import base64
import datetime as dt
import struct
from typing import ClassVar

from datrisk import etl
from datrisk.raw import raw_id

UTC = dt.UTC
FETCHED = dt.datetime(2026, 12, 7, 1, 0, tzinfo=UTC)


class Ctx:
    entities: ClassVar = {"defi-dev"}
    by_cik: ClassVar = {
        "0001805526": {
            "ticker": "DFDV",
            "balance_sheet": {
                "taxonomy": "us-gaap",
                "currency": "USD",
                "debt_tags": ["ConvertibleDebtNoncurrent"],
                "preferred_tags": ["Pref"],
                "cash_tags": ["Cash"],
            },
        }
    }


def req(source, endpoint, payload, params=None):
    return etl.Request(source, endpoint, params or {}, payload, FETCHED, "rid")


def test_helpers():
    assert etl.nz(0) is None and etl.nz(0.0) is None and etl.nz("") is None and etl.nz(5) == 5
    assert etl.url_date(
        "https://www.globenewswire.com/news-release/2026/11/02/3393117/0/en/x.html"
    ) == dt.date(2026, 11, 2)
    assert etl.url_date("https://defidevcorp.com/?tab=Purchases") is None
    assert etl.add_weekdays(dt.date(2026, 12, 4), 1) == dt.date(2026, 12, 7)  # Friday -> Monday
    assert etl.add_weekdays(dt.date(2026, 12, 7), 10) == dt.date(2026, 12, 21)


def test_raw_id_ignores_key_order():
    assert raw_id("s", "/e", {"a": 1, "b": 2}, {"x": 1}) == raw_id("s", "/e", {"b": 2, "a": 1}, {"x": 1})
    assert raw_id("s", "/e", {}, {"x": 1}) != raw_id("s", "/e", {}, {"x": 2})


def test_transactions_zero_values_become_null_and_url_dates_parse():
    payload = {
        "transactions": [
            {
                "date": 1793577600000,
                "source_url": "https://www.globenewswire.com/news-release/2026/11/02/1/0/en/a.html",
                "coin_id": "solana",
                "type": "buy",
                "holding_net_change": 5336.0,
                "transaction_value_usd": 0.0,
                "holding_balance": 2600948.0,
                "average_entry_value_usd": 0.0,
            },
            {
                "date": 1744070400000,
                "source_url": "",
                "coin_id": "solana",
                "type": "buy",
                "holding_net_change": 2858.0,
                "transaction_value_usd": 300775.92,
                "holding_balance": 2858.0,
                "average_entry_value_usd": 105.24,
            },
        ]
    }
    r = req("coingecko", "/public_treasury/defi-dev/transaction_history", payload)
    rows = etl.parse(r, Ctx)["core.treasury_transactions"]
    assert rows[0]["tx_date"] == dt.date(2026, 11, 2)
    assert rows[0]["value_usd"] is None and rows[0]["avg_entry_usd"] is None
    assert (
        rows[0]["announced_date"] == dt.date(2026, 11, 2) and rows[0]["announced_date_source"] == "source_url"
    )
    assert rows[1]["source_url"] is None and rows[1]["announced_date"] is None
    assert rows[1]["avg_entry_usd"] == 105.24


def test_unknown_entity_is_skipped():
    r = req("coingecko", "/public_treasury/someone-else/transaction_history", {"transactions": []})
    assert etl.parse(r, Ctx) == {}


def test_entity_snapshot_keeps_zero_amount_but_nulls_missing_m_nav():
    payload = {
        "m_nav": None,
        "total_asset_value_per_share_usd": 4.86,
        "holdings": [
            {"coin_id": "solana", "amount": 0.0, "amount_per_share": 0.0, "average_entry_value_usd": None,
             "current_value_usd": 0.0, "unrealized_pnl": -1.0}
        ],
    }  # fmt: skip
    row = etl.parse(req("coingecko", "/public_treasury/defi-dev", payload), Ctx)["core.treasury_snapshots"][0]
    assert row["amount"] == 0 and row["amount_per_share"] is None and row["cg_m_nav"] is None
    assert row["fetched_at"] == FETCHED


def test_market_chart_series_and_zero_market_cap():
    payload = {
        "prices": [[1796515200000, 56.57], [1796601600000, 60.0]],
        "market_caps": [[1796515200000, 0], [1796601600000, 3.6e10]],
        "total_volumes": [[1796515200000, 1.0e9], [1796601600000, 2.0e9]],
    }
    rows = etl.parse(
        req("coingecko", "/coins/solana/market_chart/range", payload, {"interval": "daily"}), Ctx
    )["core.coin_prices"]
    assert [r["series"] for r in rows] == ["daily", "daily"]
    assert rows[0]["market_cap_usd"] is None and rows[1]["market_cap_usd"] == 3.6e10
    recent = etl.parse(req("coingecko", "/coins/solana/market_chart", payload, {"days": 1}), Ctx)
    assert recent["core.coin_prices"][0]["series"] == "5m"


def test_simple_price_uses_provider_timestamp():
    payload = {
        "solana": {
            "usd": 61.25,
            "usd_market_cap": 3.6e10,
            "usd_24h_vol": 4.4e9,
            "last_updated_at": 1796604235,
        }
    }
    row = etl.parse(req("coingecko", "/simple/price", payload), Ctx)["core.coin_prices"][0]
    assert row["series"] == "spot" and row["source_ts"] == dt.datetime.fromtimestamp(1796604235, UTC)


def test_ohlc_day_is_one_day_before_the_close_timestamp():
    payload = [[1796515200000, 57.54, 58.03, 53.21, 56.57]]  # 2026-12-06 00:00 UTC close
    row = etl.parse(req("coingecko", "/coins/solana/ohlc/range", payload, {"interval": "daily"}), Ctx)[
        "core.coin_ohlc_daily"
    ][0]
    assert row["day"] == dt.date(2026, 12, 5) and row["close"] == 56.57


def test_onchain_ohlcv_uses_token_param():
    payload = {"data": {"attributes": {"ohlcv_list": [[1796594400, 2.1, 2.2, 2.0, 2.15, 16.2]]}}}
    rows = etl.parse(
        req("coingecko", "/onchain/networks/solana/pools/POOL1/ohlcv/minute", payload, {"token": "MINT1"}),
        Ctx,
    )["core.onchain_ohlcv"]
    assert rows[0]["pool_address"] == "POOL1" and rows[0]["token_mint"] == "MINT1"
    assert rows[0]["timeframe"] == "minute" and rows[0]["ts"] == dt.datetime.fromtimestamp(1796594400, UTC)


def test_global_snapshot():
    payload = {"data": {"total_market_cap": {"usd": 1.7e12}, "market_cap_percentage": {"btc": 53.6, "sol": 2.1},
                        "fear_and_greed_index": {"value": 15, "sentiment": "extreme_fear"}}}  # fmt: skip
    row = etl.parse(req("coingecko", "/global", payload), Ctx)["core.market_snapshots"][0]
    assert row["fear_greed_value"] == 15 and row["sol_dominance"] == 2.1


def test_companyfacts_sums_tags_and_uses_first_filing():
    fact = lambda end, val, filed, form="10-Q": {
        "end": end,
        "val": val,
        "filed": filed,
        "form": form,
        "accn": "0001-26-1",
    }
    payload = {
        "facts": {
            "us-gaap": {
                "ConvertibleDebtNoncurrent": {"units": {"USD": [fact("2026-09-30", 121e6, "2026-11-12"),
                                                                fact("2026-09-30", 120e6, "2027-03-01", "10-K")]}},
                "Pref": {"units": {"USD": [fact("2026-09-30", 11.32e6, "2026-11-12")]}},
                "Cash": {"units": {"USD": [fact("2026-09-30", 11.24e6, "2026-11-12"),
                                           {"start": "2026-01-01", **fact("2026-09-30", 9, "2026-11-12")}]}},
            },
            "dei": {"EntityCommonStockSharesOutstanding": {"units": {"shares": [fact("2026-11-12", 40.05e6, "2026-11-12")]}}},
        }
    }  # fmt: skip
    rows = etl.parse(req("sec", "data.sec.gov/api/xbrl/companyfacts/CIK0001805526.json", payload), Ctx)
    bs = rows["core.balance_sheet"][0]
    assert bs["ticker"] == "DFDV" and bs["as_of"] == dt.date(2026, 9, 30)
    assert bs["debt_total"] == 121e6 and bs["debt_convertible"] == 121e6  # first filing wins
    assert bs["preferred"] == 11.32e6 and bs["cash"] == 11.24e6  # duration fact ignored
    assert bs["filed_at"] == dt.date(2026, 11, 12)
    assert rows["core.shares_outstanding"][0]["shares"] == 40.05e6


def test_stake_pool_decode_and_rows():
    data = bytearray(611)
    data[0] = 1
    data[162:194] = bytes(range(1, 33))
    struct.pack_into("<QQQ", data, 258, 2_178_933_791_200_000, 1_961_215_147_000_000, 1107)
    b64 = base64.b64encode(bytes(data)).decode()
    pool = etl.decode_stake_pool(b64)
    assert pool["pool_mint"] == etl.b58encode(bytes(range(1, 33)))
    assert pool["last_update_epoch"] == 1107
    payload = {
        "context": {"slot": 478370096},
        "value": [{"owner": "SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY", "data": [b64, "base64"]},
                  {"owner": "SomeOtherProgram1111111111111111111111111111", "data": [b64, "base64"]}],
    }  # fmt: skip
    params = {"params": [["POOL_A", "POOL_B"], {"encoding": "base64"}]}
    rows = etl.parse(req("solana_rpc", "getMultipleAccounts", payload, params), Ctx)[
        "core.lst_exchange_rates"
    ]
    assert len(rows) == 1 and rows[0]["stake_pool"] == "POOL_A" and rows[0]["slot"] == 478370096
    parsed = etl.parse(
        req("solana_rpc", "getMultipleAccounts", payload, {"params": [["X"], {"encoding": "jsonParsed"}]}),
        Ctx,
    )
    assert parsed == {}


def test_unhandled_endpoints_are_raw_only():
    assert etl.parse(req("coingecko", "/entities/list", []), Ctx) is None
    assert etl.parse(req("sec", "data.sec.gov/submissions/CIK0001805526.json", {}), Ctx) is None


def test_yf_history_undoes_later_splits():
    payload = [  # provider rows, already adjusted for both later reverse splits
        {"date": "2025-04-07", "open": 29000.0, "high": 30000.0, "low": 28000.0, "close": 29400.0,
         "adj_close": 29400.0, "volume": 10.0, "stock_splits": 0.0},
        {"date": "2026-03-10", "open": 420.0, "high": 430.0, "low": 410.0, "close": 421.35,
         "adj_close": 421.35, "volume": 100.0, "stock_splits": 0.02},
        {"date": "2026-06-08", "open": 36.0, "high": 37.0, "low": 35.0, "close": 36.45,
         "adj_close": 36.45, "volume": 1000.0, "stock_splits": 0.1},
        {"date": "2026-12-04", "open": 0.6, "high": 0.6, "low": 0.58, "close": 0.59,
         "adj_close": 0.59, "volume": 5000.0, "stock_splits": 0.0},
    ]  # fmt: skip
    rows = etl.parse(req("yfinance", "history", payload, {"ticker": "KIDZ"}), Ctx)["core.equity_prices_daily"]
    by_date = {str(r["session_date"]): r for r in rows}
    assert by_date["2026-12-04"]["close"] == 0.59 and by_date["2026-12-04"]["split_ratio"] == 1.0
    assert abs(by_date["2026-06-08"]["close"] - 36.45) < 1e-9  # split day is already post-split
    assert abs(by_date["2026-03-10"]["close"] - 42.135) < 1e-9  # one later split (x0.1)
    assert abs(by_date["2025-04-07"]["close"] - 29400 * 0.02 * 0.1) < 1e-9  # as traded: $58.80
    assert abs(by_date["2025-04-07"]["volume"] - 10 / (0.02 * 0.1)) < 1e-6
    assert by_date["2026-03-10"]["split_ratio"] == 0.02
    # split-safe return across the 2026-06-08 split day equals the provider-adjusted return
    import math

    adj = math.log(36.45 / 421.35)
    traded = math.log(by_date["2026-06-08"]["close"] * 0.1 / by_date["2026-03-10"]["close"])
    assert abs(adj - traded) < 1e-12


def test_yf_shares_history_rows():
    payload = [{"date": "2026-11-18", "shares": 81439393}, {"date": "2026-12-04", "shares": 81439393}]
    rows = etl.parse(req("yfinance", "shares_history", payload, {"ticker": "FWDI"}), Ctx)[
        "core.shares_outstanding"
    ]
    assert [str(r["as_of"]) for r in rows] == ["2026-11-18", "2026-12-04"]
    assert all(r["source"] == "yfinance" and r["shares"] == 81439393 for r in rows)


def test_companyfacts_missing_tag_counts_as_zero():
    fact = {"end": "2025-03-31", "val": 5e6, "filed": "2025-05-01", "form": "10-Q", "accn": "0001-25-1"}
    payload = {"facts": {"us-gaap": {"Cash": {"units": {"USD": [fact]}}}}}  # no debt or preferred facts yet
    bs = etl.parse(req("sec", "data.sec.gov/api/xbrl/companyfacts/CIK0001805526.json", payload), Ctx)[
        "core.balance_sheet"
    ][0]
    assert bs["debt_total"] == 0 and bs["preferred"] == 0 and bs["cash"] == 5e6
    assert bs["xbrl_tags"].obj["ConvertibleDebtNoncurrent"] is None


def _fact(end, val, filed, form="10-Q", accn="0001-26-1"):
    return {"end": end, "val": val, "filed": filed, "form": form, "accn": accn}


class RenamedTagCtx:
    """UPXI: noncurrent convertible notes under one tag in the 10-K, another in the next 10-Q."""

    entities: ClassVar = set()
    by_cik: ClassVar = {
        "0001775194": {
            "ticker": "UPXI",
            "balance_sheet": {
                "taxonomy": "us-gaap",
                "currency": "USD",
                "debt_tags": [
                    "ConvertibleNotesPayableCurrent",
                    ["ConvertibleNotesPayable", "ConvertibleLongTermNotesPayable"],
                    "ShortTermBorrowings",
                ],
                "preferred_tags": [],
                "cash_tags": ["Cash"],
                "ignore_tags": ["NotesPayableCurrent"],
            },
        }
    }


def test_companyfacts_reads_each_balance_sheet_from_its_first_filing():
    k, q = ("2026-09-17", "10-K", "0001-26-10"), ("2026-11-10", "10-Q", "0001-26-11")
    payload = {
        "facts": {
            "us-gaap": {
                # June 30: the 10-K files the notes as ConvertibleLongTermNotesPayable; the 10-Q restates them under the other name
                "ConvertibleLongTermNotesPayable": {"units": {"USD": [_fact("2026-06-30", 162.4e6, *k)]}},
                "ConvertibleNotesPayable": {"units": {"USD": [_fact("2026-06-30", 162.4e6, *q), _fact("2026-09-30", 16.4e6, *q)]}},
                "ConvertibleNotesPayableCurrent": {"units": {"USD": [_fact("2026-06-30", 0, *q), _fact("2026-09-30", 147.0e6, *q)]}},
                "ShortTermBorrowings": {"units": {"USD": [_fact("2026-06-30", 57.3e6, *k), _fact("2026-06-30", 57.3e6, *q),
                                                          _fact("2026-09-30", 57.3e6, *q)]}},
                "Cash": {"units": {"USD": [_fact("2026-06-30", 5.8e6, *k), _fact("2026-09-30", 6.4e6, *q)]}},
                # debt-like tags outside the config: one ignored on purpose, one not
                "NotesPayableCurrent": {"units": {"USD": [_fact("2026-06-30", 3.7e6, *k)]}},
                "LongTermDebtCurrent": {"units": {"USD": [_fact("2026-06-30", 19.5e6, *k)]}},
            }
        }
    }  # fmt: skip
    rows = etl.parse(
        req("sec", "data.sec.gov/api/xbrl/companyfacts/CIK0001775194.json", payload), RenamedTagCtx
    )
    june, sept = rows["core.balance_sheet"]
    # the 10-K is the row: not delayed to the 10-Q that first used the other tag for this date,
    # and the two names of the same notes are not added together
    assert june["filed_at"] == dt.date(2026, 9, 17) and june["source_url"].endswith("/000126" + "10/")
    assert june["debt_total"] == 162.4e6 + 57.3e6 and june["debt_convertible"] == 162.4e6
    assert june["xbrl_tags"].obj == {
        "ConvertibleNotesPayableCurrent": None,
        "ConvertibleLongTermNotesPayable": 162.4e6,
        "ShortTermBorrowings": 57.3e6,
        "Cash": 5.8e6,
        "_other": {"LongTermDebtCurrent": 19.5e6},
    }
    assert sept["filed_at"] == dt.date(2026, 11, 10)
    assert sept["debt_total"] == 147.0e6 + 16.4e6 + 57.3e6 and sept["debt_convertible"] == 147.0e6 + 16.4e6
    assert "_other" not in sept["xbrl_tags"].obj


def test_companyfacts_crypto_asset_facts_per_unit_and_first_filing():
    fact = lambda end, val, filed: {
        "end": end,
        "val": val,
        "filed": filed,
        "form": "10-Q",
        "accn": "0001-26-2",
    }
    payload = {
        "facts": {
            "us-gaap": {
                "CryptoAssetCost": {"units": {"USD": [fact("2026-03-31", 449.8e6, "2026-05-15"),
                                                      fact("2026-03-31", 450e6, "2026-08-14")]}},
                "CryptoAssetNumberOfUnits": {"units": {"item": [fact("2026-03-31", 2071127, "2026-05-15")],
                                                       "USDC/USDT": [fact("2026-03-31", 5, "2026-05-15")]}},
                "CryptoAssetPurchase": {"units": {"USD": [{"start": "2026-01-01", **fact("2026-03-31", 1, "2026-05-15")}]}},
            }
        }
    }  # fmt: skip
    rows = etl.parse(req("sec", "data.sec.gov/api/xbrl/companyfacts/CIK0001805526.json", payload), Ctx)
    crypto = {(r["tag"], r["unit"]): r for r in rows["core.crypto_asset_facts"]}
    assert set(crypto) == {
        ("CryptoAssetCost", "USD"),
        ("CryptoAssetNumberOfUnits", "item"),
        ("CryptoAssetNumberOfUnits", "USDC/USDT"),
    }  # duration facts and untracked tags are skipped
    cost = crypto[("CryptoAssetCost", "USD")]
    assert cost["value"] == 449.8e6 and cost["filed_at"] == dt.date(2026, 5, 15)  # first filing wins
    assert cost["source"] == "sec" and cost["period_end"] == dt.date(2026, 3, 31)
    assert cost["source_url"].startswith("https://www.sec.gov/Archives/edgar/data/1805526/")


def test_defillama_series_drop_the_day_in_progress():
    day = lambda d: int(dt.datetime(2026, 12, d, tzinfo=UTC).timestamp())
    chart = {"totalDataChart": [[day(5), 2.2e9], [day(6), 1.9e9], [day(7), 0.5e9]]}  # Dec 7 is today
    rows = etl.parse(req("defillama", "api.llama.fi/overview/dexs/solana", chart), Ctx)[
        "core.chain_metrics_daily"
    ]
    assert [(r["day"], r["metric"], r["value"]) for r in rows] == [
        (dt.date(2026, 12, 5), "dex_volume_usd", 2.2e9),
        (dt.date(2026, 12, 6), "dex_volume_usd", 1.9e9),
    ]
    assert rows[0]["chain"] == "solana" and rows[0]["available_at"] == dt.datetime(2026, 12, 6, tzinfo=UTC)
    stables = [{"date": str(day(6)), "totalCirculatingUSD": {"peggedUSD": 12e9, "peggedEUR": 0.1e9}}]
    rows = etl.parse(req("defillama", "stablecoins.llama.fi/stablecoincharts/Solana", stables), Ctx)
    assert rows["core.chain_metrics_daily"][0]["value"] == 12.1e9
    tvl = [{"date": day(6), "tvl": 4.1e9}]
    rows = etl.parse(req("defillama", "api.llama.fi/v2/historicalChainTvl/Solana", tvl), Ctx)
    assert rows["core.chain_metrics_daily"][0]["metric"] == "tvl_usd"


def test_announcement_dates_period_end_balances_at_the_report_that_gives_them():
    d = dt.date
    filings = {
        "000149315226014261": ("10-K", d(2026, 3, 31)),
        "000168316826001997": ("8-K", d(2026, 3, 19)),
        "000149315225023381": ("10-Q", d(2025, 11, 14)),
    }
    events = [d(2025, 9, 2), d(2025, 12, 31), d(2026, 3, 19)]  # 8-K filing dates
    units = [(d(2025, 12, 31), 2_173_204.0, d(2026, 2, 10))]  # 10-Q SOL count for the quarter end

    # balance equals the 10-Q's count for that date: known at the filing, not at the unrelated 8-K
    # that happened to be filed on the period end
    assert etl.announcement(
        d(2025, 12, 31), 2_173_204.0, "https://ir.example/q2-results", {}, events, units
    ) == (
        d(2026, 2, 10),
        "periodic_report",
    )
    # quarter-end balance whose URL is a 10-K: the 10-K's filing date, not the fixed lag
    url = "https://www.sec.gov/ix?doc=/Archives/edgar/data/0001737995/000149315226014261/form10-k.htm"
    assert etl.announcement(d(2025, 12, 31), 2_077_799.0, url, filings, [], []) == (
        d(2026, 3, 31),
        "periodic_report",
    )
    # quarter-end balance citing an 8-K exhibit filed months later
    url = "https://www.sec.gov/Archives/edgar/data/38264/000168316826001997/forward_ex9901.htm"
    assert etl.announcement(d(2025, 12, 31), 6_962_501.0, url, filings, [], []) == (
        d(2026, 3, 19),
        "periodic_report",
    )
    # a real purchase announced by 8-K the same day keeps that date even if the URL cites a later 10-Q
    url = "https://www.sec.gov/Archives/edgar/data/1737995/000149315225023381/form10-q.htm"
    assert etl.announcement(d(2025, 9, 2), 1_997_796.0, url, filings, events, []) == (
        d(2025, 9, 2),
        "sec_filing",
    )
    assert etl.announcement(d(2025, 9, 2), 1_997_796.0, url, filings, [], []) == (
        d(2025, 11, 14),
        "sec_filing",
    )
    # mid-quarter purchase: first 8-K within 14 days, then the cited filing, then the fixed lag
    assert etl.announcement(d(2026, 3, 17), 7_013_536.0, None, {}, events, []) == (
        d(2026, 3, 19),
        "sec_filing",
    )
    assert etl.announcement(d(2026, 5, 5), 1.0, None, {}, events, []) == (d(2026, 5, 19), "fixed_lag")
    assert etl.is_quarter_end(d(2026, 6, 30)) and not etl.is_quarter_end(d(2026, 6, 29))
    # a count first tagged a year later (a comparative in a later 10-Q) is not the report for that period
    late = [(d(2025, 9, 30), 2_066_827.0, d(2026, 11, 10))]
    assert etl.announcement(d(2025, 9, 30), 2_066_827.0, None, {}, [d(2025, 10, 2)], late) == (
        d(2025, 10, 2),
        "sec_filing",
    )


def test_companyfacts_skips_dates_that_are_not_balance_sheets():
    # a note dated after the quarter end tags only a loan: no cash fact, so no balance-sheet row
    payload = {
        "facts": {
            "us-gaap": {
                "ConvertibleDebtNoncurrent": {"units": {"USD": [_fact("2026-09-30", 150e6, "2026-11-12"),
                                                                _fact("2026-10-15", 30e6, "2026-11-12")]}},
                "Cash": {"units": {"USD": [_fact("2026-09-30", 40e6, "2026-11-12")]}},
            }
        }
    }  # fmt: skip
    rows = etl.parse(req("sec", "data.sec.gov/api/xbrl/companyfacts/CIK0001805526.json", payload), Ctx)
    assert [(str(r["as_of"]), r["debt_total"], r["cash"]) for r in rows["core.balance_sheet"]] == [
        ("2026-09-30", 150e6, 40e6)
    ]
