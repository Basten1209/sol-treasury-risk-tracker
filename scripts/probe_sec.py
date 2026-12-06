#!/usr/bin/env python3
"""Probe SEC EDGAR data needed for EV-based mNAV and as-of announcement dates.

    python3 scripts/probe_sec.py

1. Maps tickers to CIKs (www.sec.gov/files/company_tickers.json).
2. companyfacts: lists debt / cash / preferred / share-count XBRL tags with
   their latest 10-Q/10-K value, so per-company tags can be fixed in
   config/companies.yaml.
3. submissions: matches each CoinGecko treasury transaction date to the first
   8-K filed within 14 days after it, and compares that with the date parsed
   from the GlobeNewswire source_url where one exists.

Reads SEC_USER_AGENT from the environment or .env. SEC rejects requests whose
User-Agent has no contact address, so the value must be set by the user; this
script never contains or prints it. Requests stay under 10 per second.

Needs data/local/probe/raw/tx_history__*.json from scripts/probe_coingecko.py.
Output (gitignored): data/local/sec/raw/*.json, data/local/sec/summary.json
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data/local/sec"
PROBE_RAW = ROOT / "data/local/probe/raw"

# ticker -> CoinGecko entity_id (docs/implementation-plan.md section 4)
TICKERS = {
    "DFDV": "defi-dev",
    "FWDI": "forward-industries",
    "UPXI": "upexi",
    "HSDT": "solana-company",
    "KIDZ": "classover-holdings",
    "SKYA": "sharps-technology",
    "STKE": "sol-strategies",
}
TAG_RE = re.compile(r"(Debt|NotesPayable|Convertible|Borrowing|Loans?Payable|^Cash|Preferred|CryptoAsset|DigitalAsset)", re.I)
REPORT_FORMS = {"10-Q", "10-K", "10-Q/A", "10-K/A"}
PLACEHOLDER = "your-app-name your-contact@example.com"


def load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def fetch(url: str, ua: str, name: str):
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept-Encoding": "identity"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read()
            status = r.status
    except urllib.error.HTTPError as e:
        status, body = e.code, b""
    time.sleep(0.15)
    print(f"  {status} {len(body)/1024:8.1f}KB  {name}", flush=True)
    if status != 200:
        return None
    data = json.loads(body)
    (OUT / "raw" / f"{name}.json").write_text(json.dumps(data))
    return data


def latest_facts(facts: dict) -> list[dict]:
    """Latest 10-Q/10-K value per matching tag (us-gaap and dei)."""
    rows = []
    for ns in ("us-gaap", "dei"):
        for tag, body in (facts.get("facts", {}).get(ns) or {}).items():
            if ns == "us-gaap" and not TAG_RE.search(tag):
                continue
            if ns == "dei" and tag != "EntityCommonStockSharesOutstanding":
                continue
            for unit, pts in body.get("units", {}).items():
                pts = [p for p in pts if p.get("form") in REPORT_FORMS]
                if not pts:
                    continue
                p = max(pts, key=lambda x: (x["end"], x["filed"]))
                rows.append({"ns": ns, "tag": tag, "unit": unit, "val": p["val"], "end": p["end"], "filed": p["filed"], "form": p["form"]})
    rows.sort(key=lambda r: (r["end"], r["tag"]), reverse=True)
    return rows


def eight_ks(sub: dict) -> list[dict]:
    r = sub.get("filings", {}).get("recent", {})
    out = []
    for i, form in enumerate(r.get("form", [])):
        if form in ("8-K", "8-K/A"):
            out.append({"form": form, "filed": r["filingDate"][i], "items": r["items"][i], "accn": r["accessionNumber"][i], "doc": r["primaryDocument"][i]})
    return sorted(out, key=lambda x: x["filed"])


def match_transactions(entity: str, eks: list[dict]) -> list[dict]:
    p = PROBE_RAW / f"tx_history__{entity}.json"
    if not p.exists():
        return []
    rows = []
    for t in json.loads(p.read_text())["transactions"]:
        d = datetime.fromtimestamp(t["date"] / 1000, timezone.utc).date()
        m = re.search(r"/(20\d\d)/(\d\d)/(\d\d)/", t.get("source_url") or "")
        url_date = date(int(m[1]), int(m[2]), int(m[3])) if m else None
        hit = next((e for e in eks if d <= date.fromisoformat(e["filed"]) <= d + timedelta(days=14)), None)
        rows.append({
            "tx_date": d.isoformat(),
            "type": t["type"],
            "net_change": t["holding_net_change"],
            "url_date": url_date.isoformat() if url_date else None,
            "eightk_date": hit["filed"] if hit else None,
            "eightk_items": hit["items"] if hit else None,
            "lag_url": (url_date - d).days if url_date else None,
            "lag_8k": (date.fromisoformat(hit["filed"]) - d).days if hit else None,
        })
    return rows


def main() -> int:
    load_dotenv(ROOT / ".env")
    ua = os.environ.get("SEC_USER_AGENT", "").strip()
    if not ua or ua == PLACEHOLDER or "@" not in ua:
        print("SEC_USER_AGENT must be set in .env with a contact email (SEC policy).", file=sys.stderr)
        return 2
    (OUT / "raw").mkdir(parents=True, exist_ok=True)

    tick = fetch("https://www.sec.gov/files/company_tickers.json", ua, "company_tickers")
    if not tick:
        return 1
    cik = {r["ticker"]: str(r["cik_str"]).zfill(10) for r in tick.values() if r["ticker"] in TICKERS}
    summary = {"ciks": cik, "missing_cik": sorted(set(TICKERS) - set(cik)), "companies": {}}

    for t, entity in TICKERS.items():
        if t not in cik:
            continue
        c = cik[t]
        facts = fetch(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{c}.json", ua, f"companyfacts__{t}")
        sub = fetch(f"https://data.sec.gov/submissions/CIK{c}.json", ua, f"submissions__{t}")
        eks = eight_ks(sub) if sub else []
        summary["companies"][t] = {
            "cik": c,
            "entity_name": (facts or {}).get("entityName") or (sub or {}).get("name"),
            "sic": (sub or {}).get("sicDescription"),
            "latest_tags": latest_facts(facts) if facts else [],
            "eight_k_count": len(eks),
            "tx_matches": match_transactions(entity, eks),
        }
    (OUT / "summary.json").write_text(json.dumps(summary, indent=2))
    print(f"\nsummary: {OUT / 'summary.json'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
