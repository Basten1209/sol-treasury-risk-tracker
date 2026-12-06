#!/usr/bin/env python3
"""Probe the CoinGecko API endpoints this project plans to use.

Calls every endpoint listed in docs/implementation-plan.md (sections 5.1, 5.4),
saves each raw response, and writes a field-level schema summary so the plan
can be based on real response formats rather than on the docs alone.

    python3 scripts/probe_coingecko.py
    python3 scripts/probe_coingecko.py --only treasury,market

Reads COINGECKO_API_KEY and COINGECKO_PLAN (pro|demo) from the environment or
from .env at the repo root. The key is sent only in a request header. It is
never printed or written to disk.

Output (gitignored under /data/local/):
    data/local/probe/raw/<call>.json   raw response body
    data/local/probe/calls.json        status, latency, size, headers per call
    data/local/probe/summary.md        discovery results + field tables
"""
from __future__ import annotations

import argparse
import itertools
import json
import os
import re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

PLANS = {
    "pro": ("https://pro-api.coingecko.com/api/v3", "x-cg-pro-api-key"),
    "demo": ("https://api.coingecko.com/api/v3", "x-cg-demo-api-key"),
}

# CoinGecko entity_id -> ticker (docs/implementation-plan.md section 4)
ENTITIES = {
    "forward-industries": "FWDI",
    "defi-dev": "DFDV",
    "upexi": "UPXI",
    "solana-company": "HSDT",
    "sharps-technology": "STSS",
    "sol-strategies": "STKE",
    "classover-holdings": "KIDZ",
}
# Liquid staking tokens issued by treasury companies (dfdvSOL, fwdSOL, ...)
LST_SYMBOL_RE = re.compile(r"^(dfdv|fwd|upxi|hsdt|stke|sts|sharps)[a-z]*sol$", re.IGNORECASE)
LST_SEARCH_TERMS = ["dfdvSOL", "fwdSOL"]
SOL_EPOCH_2020 = 1577836800  # 2020-01-01T00:00:00Z


# --------------------------------------------------------------------------- env


def load_dotenv(path: Path) -> None:
    """Minimal .env reader: KEY=VALUE lines, no override of existing env."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        v = v.strip().strip('"').strip("'")
        os.environ.setdefault(k.strip(), v)


# ------------------------------------------------------------------------ client


class Client:
    KEEP_HEADERS = ("cache-control", "age", "date", "last-modified", "content-type")

    def __init__(self, key: str, plan: str, out: Path, delay: float = 0.15):
        self.base, self.header = PLANS[plan]
        self.key = key
        self.plan = plan
        self.out = out
        self.delay = delay
        self.calls: list[dict] = []
        (out / "raw").mkdir(parents=True, exist_ok=True)

    def _redact(self, s: str) -> str:
        return s.replace(self.key, "***") if self.key else s

    def get(self, name: str, path: str, params: dict | None = None, group: str = ""):
        qs = urllib.parse.urlencode(params or {})
        url = f"{self.base}{path}" + (f"?{qs}" if qs else "")
        req = urllib.request.Request(
            url,
            headers={
                self.header: self.key,
                "accept": "application/json",
                "user-agent": "sol-treasury-risk-tracker-probe/0.1",
            },
        )
        status, body, headers, elapsed = None, b"", {}, 0.0
        for attempt in range(4):
            t0 = time.monotonic()
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    status, body, headers = r.status, r.read(), dict(r.headers)
            except urllib.error.HTTPError as e:
                status, body, headers = e.code, e.read(), dict(e.headers or {})
            except urllib.error.URLError as e:
                status, body, headers = None, str(e.reason).encode(), {}
            elapsed = time.monotonic() - t0
            if status == 429 and attempt < 3:
                time.sleep(5 * 2**attempt)
                continue
            break
        time.sleep(self.delay)

        try:
            payload = json.loads(body)
        except ValueError:
            payload = None

        raw_path = self.out / "raw" / f"{name}.json"
        if payload is not None:
            indent = 2 if len(body) < 300_000 else None
            raw_path.write_text(json.dumps(payload, indent=indent, ensure_ascii=False))
        else:
            raw_path.with_suffix(".txt").write_text(self._redact(body.decode("utf-8", "replace")))

        kept = {
            k.lower(): self._redact(v)
            for k, v in headers.items()
            if k.lower() in self.KEEP_HEADERS or "ratelimit" in k.lower() or k.lower().startswith("x-cg")
        }
        rec = {
            "name": name,
            "group": group,
            "path": path,
            "params": params or {},
            "status": status,
            "elapsed_s": round(elapsed, 3),
            "bytes": len(body),
            "headers": kept,
            "error": None if status == 200 else self._redact(body.decode("utf-8", "replace"))[:400],
        }
        self.calls.append(rec)
        mark = "ok " if status == 200 else "ERR"
        print(f"  {mark} {status} {elapsed:5.2f}s {len(body)/1024:8.1f}KB  {name}", flush=True)
        return payload if status == 200 else None


# ------------------------------------------------------------------- schema walk


def is_num(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def ts_iso(x) -> str:
    if not is_num(x):
        return str(x)
    s = x / 1000 if x > 1e11 else x
    return datetime.fromtimestamp(s, UTC).strftime("%Y-%m-%d %H:%M")


def numeric_rows(lst) -> int:
    """Width if lst is a non-empty list of equal-length numeric lists, else 0."""
    if not lst or not all(isinstance(r, list) for r in lst):
        return 0
    w = len(lst[0])
    if w < 2 or any(len(r) != w for r in lst):
        return 0
    if not all(is_num(x) or x is None for r in lst for x in r):
        return 0
    return w


def summarize_rows(rows: list, w: int) -> str:
    ts = [r[0] for r in rows if is_num(r[0])]
    parts = [f"{len(rows)} rows"]
    if ts and min(ts) > 1e9:  # first column looks like a unix timestamp
        lo, hi = min(ts), max(ts)
        parts.append(f"{ts_iso(lo)} → {ts_iso(hi)}")
        order = "asc" if ts == sorted(ts) else ("desc" if ts == sorted(ts, reverse=True) else "unsorted")
        parts.append(order)
        st = sorted(ts)
        if len(st) > 1:
            step = statistics.median(b - a for a, b in itertools.pairwise(st))
            step_s = step / 1000 if lo > 1e11 else step
            parts.append(f"step≈{step_s/3600:.2f}h")
        parts.append("ts=ms" if lo > 1e11 else "ts=s")
    for c in range(1, w):
        col = [r[c] for r in rows]
        nums = [v for v in col if is_num(v)]
        nulls = sum(v is None for v in col)
        zeros = sum(v == 0 for v in nums)
        if nums:
            parts.append(f"c{c}[{min(nums):.6g}..{max(nums):.6g}" + (f" zero={zeros}" if zeros else "") + (f" null={nulls}" if nulls else "") + "]")
    return ", ".join(parts)


def new_field() -> dict:
    return {"n": 0, "types": Counter(), "null": 0, "zero": 0, "empty": 0, "ex": None, "min": None, "max": None, "vals": [], "note": None, "lens": []}


def walk(obj, path: str, out: dict) -> None:
    key = path or "(root)"
    if isinstance(obj, dict):
        if len(obj) > 30 and all(not isinstance(v, (dict, list)) for v in obj.values()):
            f = out.setdefault(key, new_field())
            f["n"] += 1
            f["types"]["map"] += 1
            f["note"] = f"map of {len(obj)} keys, e.g. {', '.join(list(obj)[:5])}"
            return
        for k, v in obj.items():
            walk(v, f"{path}.{k}" if path else k, out)
        return
    if isinstance(obj, list):
        f = out.setdefault(key, new_field())
        f["n"] += 1
        f["lens"].append(len(obj))
        w = numeric_rows(obj)
        if w:
            f["types"][f"rows×{w}"] += 1
            f["note"] = summarize_rows(obj, w)
            return
        f["types"]["list"] += 1
        for el in obj:
            walk(el, f"{path}[]", out)
        return
    f = out.setdefault(key, new_field())
    f["n"] += 1
    f["types"][type(obj).__name__] += 1
    if obj is None:
        f["null"] += 1
        return
    if is_num(obj):
        if obj == 0:
            f["zero"] += 1
        f["min"] = obj if f["min"] is None else min(f["min"], obj)
        f["max"] = obj if f["max"] is None else max(f["max"], obj)
    if isinstance(obj, str):
        if obj == "":
            f["empty"] += 1
        elif len(obj) <= 40 and obj not in f["vals"] and len(f["vals"]) < 6:
            f["vals"].append(obj)
    if f["ex"] is None and obj not in (0, "", False):
        f["ex"] = obj


def render_fields(fields: dict) -> list[str]:
    lines = ["| path | type | n | null | zero/empty | example · range · notes |", "|---|---|---:|---:|---:|---|"]
    for path, f in fields.items():
        types = "/".join(f"{t}" for t in f["types"])
        z = f["zero"] + f["empty"]
        notes = []
        if f["note"]:
            notes.append(f["note"])
        if f["lens"] and not f["note"]:
            notes.append(f"len {min(f['lens'])}..{max(f['lens'])}")
        if f["min"] is not None and f["min"] != f["max"]:
            notes.append(f"{f['min']:.6g}..{f['max']:.6g}")
        if f["vals"] and len(f["vals"]) > 1:
            notes.append("values: " + ", ".join(f"`{v}`" for v in f["vals"]))
        elif f["ex"] is not None:
            ex = json.dumps(f["ex"], ensure_ascii=False)
            notes.append(f"ex `{ex[:70]}`")
        lines.append(f"| `{path}` | {types} | {f['n']} | {f['null'] or ''} | {z or ''} | {'; '.join(notes).replace('|', '/')} |")
    return lines


# ------------------------------------------------------------------------ groups


def g_meta(c: Client, ctx: dict) -> None:
    if c.plan == "pro":
        ctx["key_before"] = c.get("key_usage_before", "/key", group="meta")
    else:
        c.get("ping", "/ping", group="meta")


def g_treasury(c: Client, ctx: dict) -> None:
    for coin in ("solana", "bitcoin", "ethereum"):
        c.get(f"companies_public_treasury__{coin}", f"/companies/public_treasury/{coin}", group="treasury")
    c.get("entities_list__company", "/entities/list", {"entity_type": "company", "per_page": 250, "page": 1}, group="treasury")
    for eid in ENTITIES:
        c.get(f"entity__{eid}", f"/public_treasury/{eid}", {"holding_amount_change": "7d,30d,90d"}, group="treasury")
        c.get(
            f"holding_chart__{eid}",
            f"/public_treasury/{eid}/solana/holding_chart",
            {"days": "max", "include_empty_intervals": "true"},
            group="treasury",
        )
        c.get(
            f"tx_history__{eid}",
            f"/public_treasury/{eid}/transaction_history",
            {"coin_ids": "solana", "per_page": 250, "page": 1, "order": "date_asc"},
            group="treasury",
        )
    # pagination check (page > 1 is Analyst+ per docs)
    c.get(
        "tx_history__defi-dev__p2_of_10",
        "/public_treasury/defi-dev/transaction_history",
        {"coin_ids": "solana", "per_page": 10, "page": 2, "order": "date_asc"},
        group="treasury",
    )
    # holding chart without empty intervals, to compare density
    c.get(
        "holding_chart__defi-dev__no_empty",
        "/public_treasury/defi-dev/solana/holding_chart",
        {"days": "max", "include_empty_intervals": "false"},
        group="treasury",
    )


def g_market(c: Client, ctx: dict) -> None:
    now = int(time.time())
    detail = {"localization": "false", "tickers": "false", "community_data": "false", "developer_data": "false"}
    c.get("coin__solana", "/coins/solana", detail, group="market")
    c.get(
        "market_chart_range__solana__hourly_7d",
        "/coins/solana/market_chart/range",
        {"vs_currency": "usd", "from": now - 7 * 86400, "to": now, "interval": "hourly"},
        group="market",
    )
    c.get(
        "market_chart_range__solana__hourly_100d",
        "/coins/solana/market_chart/range",
        {"vs_currency": "usd", "from": now - 100 * 86400, "to": now, "interval": "hourly"},
        group="market",
    )
    for coin in ("solana", "bitcoin"):
        c.get(
            f"market_chart_range__{coin}__daily_since2020",
            f"/coins/{coin}/market_chart/range",
            {"vs_currency": "usd", "from": SOL_EPOCH_2020, "to": now, "interval": "daily"},
            group="market",
        )
    c.get(
        "ohlc_range__solana__daily_180d",
        "/coins/solana/ohlc/range",
        {"vs_currency": "usd", "from": now - 180 * 86400, "to": now, "interval": "daily"},
        group="market",
    )
    c.get(
        "ohlc_range__solana__hourly_7d",
        "/coins/solana/ohlc/range",
        {"vs_currency": "usd", "from": now - 7 * 86400, "to": now, "interval": "hourly"},
        group="market",
    )
    c.get("global", "/global", group="market")
    cats = c.get("categories_list", "/coins/categories/list", group="market") or []
    wanted = [x["category_id"] for x in cats if re.search(r"solana-ecosystem|xstock|tokenized-stock", x.get("category_id", ""))]
    ctx["categories_matched"] = wanted
    for cat in wanted:
        c.get(
            f"markets__{cat}",
            "/coins/markets",
            {"vs_currency": "usd", "category": cat, "per_page": 250, "page": 1, "price_change_percentage": "24h,7d,30d"},
            group="market",
        )


def g_onchain(c: Client, ctx: dict) -> None:
    coins = c.get("coins_list__platforms", "/coins/list", {"include_platform": "true"}, group="onchain") or []
    tickers = {t.lower() for t in ENTITIES.values()} | {"skya"}
    xstocks = [x for x in coins if "xstock" in (x.get("name") or "").lower() or "xstock" in x.get("id", "")]
    core_x = [x for x in xstocks if x["symbol"].lower().rstrip("x") in tickers or x["symbol"].lower()[:-1] in tickers]
    ctx["xstocks_total"] = len(xstocks)
    ctx["xstocks_core"] = [{"id": x["id"], "symbol": x["symbol"], "solana_mint": (x.get("platforms") or {}).get("solana")} for x in core_x]
    lst = [x for x in coins if LST_SYMBOL_RE.match(x.get("symbol", ""))]
    ctx["lst_from_list"] = [{"id": x["id"], "symbol": x["symbol"], "solana_mint": (x.get("platforms") or {}).get("solana")} for x in lst]

    for term in LST_SEARCH_TERMS:
        c.get(f"search__{term}", "/search", {"query": term}, group="onchain")
        c.get(f"onchain_search_pools__{term}", "/onchain/search/pools", {"query": term, "network": "solana"}, group="onchain")

    targets = [(x["symbol"].lower(), x["id"], x["solana_mint"]) for x in ctx["xstocks_core"] if x["solana_mint"]]
    targets += [(x["symbol"].lower(), x["id"], x["solana_mint"]) for x in ctx["lst_from_list"] if x["solana_mint"]]
    mints = []
    for sym, cid, mint in targets:
        mints.append(mint)
        c.get(f"coin__{cid}", f"/coins/{cid}", {"localization": "false", "tickers": "false", "community_data": "false", "developer_data": "false"}, group="onchain")
        c.get(f"onchain_token__{sym}", f"/onchain/networks/solana/tokens/{mint}", group="onchain")
        c.get(f"onchain_token_info__{sym}", f"/onchain/networks/solana/tokens/{mint}/info", group="onchain")
        pools = c.get(f"onchain_token_pools__{sym}", f"/onchain/networks/solana/tokens/{mint}/pools", group="onchain")
        c.get(f"onchain_holders_chart__{sym}", f"/onchain/networks/solana/tokens/{mint}/holders_chart", group="onchain")
        top = ((pools or {}).get("data") or [{}])[0].get("attributes", {}).get("address")
        if top:
            for tf, limit in (("hour", 168), ("day", 365)):
                c.get(
                    f"onchain_ohlcv_{tf}__{sym}",
                    f"/onchain/networks/solana/pools/{top}/ohlcv/{tf}",
                    {"aggregate": 1, "limit": limit, "currency": "usd", "token": mint},
                    group="onchain",
                )
    if mints:
        c.get("onchain_simple_token_price", f"/onchain/simple/networks/solana/token_price/{','.join(mints[:30])}", group="onchain")
    # wrapped SOL, as the denominator for LST/SOL ratios
    c.get("onchain_token__wsol", "/onchain/networks/solana/tokens/So11111111111111111111111111111111111111112", group="onchain")


GROUPS = {"meta": g_meta, "treasury": g_treasury, "market": g_market, "onchain": g_onchain}


# ------------------------------------------------------------------------ report


def write_report(c: Client, ctx: dict, out: Path) -> None:
    (out / "calls.json").write_text(json.dumps(c.calls, indent=2, ensure_ascii=False))
    ok = [r for r in c.calls if r["status"] == 200]
    bad = [r for r in c.calls if r["status"] != 200]
    L = [
        "# CoinGecko API probe",
        "",
        f"- Run at: {datetime.now(UTC).strftime('%Y-%m-%d %H:%M UTC')}",
        f"- Plan: `{c.plan}` · base `{c.base}`",
        f"- Calls: {len(c.calls)} (ok {len(ok)}, failed {len(bad)})",
        "",
    ]
    if ctx.get("key_before") or ctx.get("key_after"):
        L += ["## Key usage", "", "```json", json.dumps({"before": ctx.get("key_before"), "after": ctx.get("key_after")}, indent=2), "```", ""]
    L += ["## Discovery", ""]
    for k in ("categories_matched", "xstocks_total", "xstocks_core", "lst_from_list"):
        if k in ctx:
            L.append(f"- **{k}**: `{json.dumps(ctx[k], ensure_ascii=False)}`")
    L.append("")
    if bad:
        L += ["## Failed calls", "", "| call | status | error |", "|---|---|---|"]
        for r in bad:
            L.append(f"| `{r['name']}` | {r['status']} | {(r['error'] or '').replace('|', '/')[:200]} |")
        L.append("")
    L += ["## Calls", "", "| call | status | s | KB | cache-control |", "|---|---:|---:|---:|---|"]
    for r in c.calls:
        L.append(f"| `{r['name']}` | {r['status']} | {r['elapsed_s']} | {r['bytes']/1024:.1f} | {r['headers'].get('cache-control', '')} |")
    L.append("")
    for r in ok:
        p = out / "raw" / f"{r['name']}.json"
        payload = json.loads(p.read_text())
        fields: dict = {}
        walk(payload, "", fields)
        L += [f"### {r['name']}", "", f"`GET {r['path']}` params `{json.dumps(r['params'])}`", ""]
        L += render_fields(fields)
        L.append("")
    (out / "summary.md").write_text("\n".join(L))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", default="", help=f"comma list of groups: {','.join(GROUPS)}")
    ap.add_argument("--out", default=str(ROOT / "data/local/probe"))
    args = ap.parse_args()

    load_dotenv(ROOT / ".env")
    key = os.environ.get("COINGECKO_API_KEY", "").strip()
    plan = os.environ.get("COINGECKO_PLAN", "pro").strip().lower()
    if not key:
        print("COINGECKO_API_KEY is not set (env or .env).", file=sys.stderr)
        return 2
    if plan not in PLANS:
        print(f"COINGECKO_PLAN must be one of {list(PLANS)}", file=sys.stderr)
        return 2

    out = Path(args.out)
    c = Client(key, plan, out)
    ctx: dict = {}
    groups = [g for g in (args.only.split(",") if args.only else GROUPS) if g]
    if "meta" not in groups:
        groups.insert(0, "meta")
    for g in groups:
        print(f"[{g}]", flush=True)
        GROUPS[g](c, ctx)
    if plan == "pro":
        ctx["key_after"] = c.get("key_usage_after", "/key", group="meta")
    write_report(c, ctx, out)
    print(f"\nsummary: {out / 'summary.md'}")
    return 0 if all(r["status"] == 200 for r in c.calls) else 1


if __name__ == "__main__":
    sys.exit(main())
