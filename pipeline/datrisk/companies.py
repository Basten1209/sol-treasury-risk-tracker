"""Load config/companies.yaml into core.companies, core.manual_balance_sheet and the manual
rows of core.crypto_asset_facts."""

from __future__ import annotations

import datetime as dt
from pathlib import Path
from typing import Any

import psycopg
import yaml
from psycopg.types.json import Jsonb

COHORTS = {"core", "case", "display", "optional"}
REQUIRED = ("ticker", "entity_id", "cg_symbol", "name", "cohort", "balance_sheet", "manual_balance_sheet")
BALANCE_SHEET_KEYS = ("taxonomy", "currency", "debt_tags", "preferred_tags", "cash_tags")
MANUAL_ITEMS = {"debt", "preferred", "cash"}
MANUAL_KEYS = ("item", "label", "value", "currency", "as_of", "filed", "source_url")
MANUAL_CRYPTO_KEYS = ("tag", "unit", "as_of", "value", "filed", "source_url", "note")
ENTERED_BY = "config/companies.yaml"


def load_config(path: Path) -> list[dict[str, Any]]:
    """Parse and validate the company config. Raises ValueError listing every problem found."""
    cfg = yaml.safe_load(path.read_text())
    companies = cfg.get("companies") or []
    errors: list[str] = []
    for key in ("ticker", "entity_id", "cg_symbol"):
        values = [c.get(key) for c in companies]
        dupes = sorted({v for v in values if values.count(v) > 1})
        if dupes:
            errors.append(f"duplicate {key}: {dupes}")
    for c in companies:
        who = c.get("ticker", "?")
        errors += [f"{who}: missing {k}" for k in REQUIRED if k not in c]
        if c.get("cohort") not in COHORTS:
            errors.append(f"{who}: cohort must be one of {sorted(COHORTS)}")
        bs = c.get("balance_sheet") or {}
        errors += [f"{who}: balance_sheet missing {k}" for k in BALANCE_SHEET_KEYS if k not in bs]
        for key in ("debt_tags", "preferred_tags", "cash_tags"):
            for entry in bs.get(key) or []:
                alts = entry if isinstance(entry, list) else [entry]
                if not alts or not all(isinstance(t, str) and t for t in alts):
                    errors.append(
                        f"{who}: balance_sheet.{key} entries must be a tag or a list of alternative tags"
                    )
        if not isinstance(bs.get("ignore_tags", []), list):
            errors.append(f"{who}: balance_sheet.ignore_tags must be a list")
        for m in c.get("manual_balance_sheet") or []:
            errors += [f"{who}: manual_balance_sheet entry missing {k}" for k in MANUAL_KEYS if k not in m]
            if m.get("item") not in MANUAL_ITEMS:
                errors.append(f"{who}: manual item must be one of {sorted(MANUAL_ITEMS)}")
            if not str(m.get("source_url", "")).startswith("https://"):
                errors.append(f"{who}: manual_balance_sheet source_url must be an https URL")
        for m in c.get("manual_crypto") or []:
            errors += [f"{who}: manual_crypto entry missing {k}" for k in MANUAL_CRYPTO_KEYS if k not in m]
            if not str(m.get("tag", "")).startswith("CryptoAsset"):
                errors.append(f"{who}: manual_crypto tag must be a us-gaap CryptoAsset* tag")
            if not str(m.get("source_url", "")).startswith("https://"):
                errors.append(f"{who}: manual_crypto source_url must be an https URL")
        xb = c.get("crypto_xbrl")
        if xb is not None and not isinstance(xb.get("locked_tags", []), list):
            errors.append(f"{who}: crypto_xbrl.locked_tags must be a list")
        lst = c.get("lst") or {}
        if lst.get("stake_pool") and not lst.get("stake_pool_program"):
            errors.append(f"{who}: lst.stake_pool needs stake_pool_program")
    if errors:
        raise ValueError("invalid companies.yaml:\n  " + "\n  ".join(errors))
    return companies


def _json_safe(value: Any) -> Any:
    """YAML dates become date objects; store them as ISO strings in JSONB."""
    if isinstance(value, dict):
        return {k: _json_safe(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_json_safe(v) for v in value]
    if isinstance(value, dt.date):
        return value.isoformat()
    return value


def upsert(conn: psycopg.Connection, companies: list[dict[str, Any]]) -> dict[str, int]:
    """Insert or update companies and their manual balance-sheet items in one transaction."""
    manual_rows = crypto_rows = 0
    with conn.transaction():
        # The config is the full list of manual entries: one that was removed or relabeled must not
        # stay behind and be added on top of its replacement. The next build restores available_at.
        conn.execute("DELETE FROM core.manual_balance_sheet WHERE entered_by = %s", (ENTERED_BY,))
        conn.execute("DELETE FROM core.crypto_asset_facts WHERE source = 'manual'")
        for c in companies:
            xstock = c.get("xstock") or {}
            lst = c.get("lst") or {}
            conn.execute(
                """
                INSERT INTO core.companies (
                    entity_id, ticker, cg_symbol, name, cohort, cik, exchange, country, figi,
                    fiscal_year_end, pivot_date, xstock_mint, xstock_pool, lst_mint, lst_stake_pool,
                    config, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                ON CONFLICT (entity_id) DO UPDATE SET
                    ticker = EXCLUDED.ticker, cg_symbol = EXCLUDED.cg_symbol, name = EXCLUDED.name,
                    cohort = EXCLUDED.cohort, cik = EXCLUDED.cik, exchange = EXCLUDED.exchange,
                    country = EXCLUDED.country, figi = EXCLUDED.figi,
                    fiscal_year_end = EXCLUDED.fiscal_year_end, pivot_date = EXCLUDED.pivot_date,
                    xstock_mint = EXCLUDED.xstock_mint, xstock_pool = EXCLUDED.xstock_pool,
                    lst_mint = EXCLUDED.lst_mint, lst_stake_pool = EXCLUDED.lst_stake_pool,
                    config = EXCLUDED.config, updated_at = now()
                """,
                (
                    c["entity_id"],
                    c["ticker"],
                    c["cg_symbol"],
                    c["name"],
                    c["cohort"],
                    c.get("cik"),
                    c.get("exchange"),
                    c.get("country"),
                    c.get("figi"),
                    c.get("fiscal_year_end"),
                    c.get("pivot_date"),
                    xstock.get("mint"),
                    xstock.get("main_pool"),
                    lst.get("mint"),
                    lst.get("stake_pool"),
                    Jsonb(_json_safe(c)),
                ),
            )
            for m in c.get("manual_balance_sheet") or []:
                conn.execute(
                    """
                    INSERT INTO core.manual_balance_sheet (
                        ticker, as_of, item, label, value, currency, filed_at, source_url, entered_by)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (ticker, as_of, item, label) DO UPDATE SET
                        value = EXCLUDED.value, currency = EXCLUDED.currency,
                        filed_at = EXCLUDED.filed_at, source_url = EXCLUDED.source_url,
                        entered_by = EXCLUDED.entered_by
                    """,
                    (
                        c["ticker"],
                        m["as_of"],
                        m["item"],
                        m["label"],
                        m["value"],
                        m["currency"],
                        m["filed"],
                        m["source_url"],
                        ENTERED_BY,
                    ),
                )
                manual_rows += 1
            for m in c.get("manual_crypto") or []:
                conn.execute(
                    """
                    INSERT INTO core.crypto_asset_facts (
                        ticker, source, tag, unit, period_end, value, form, filed_at, source_url, note)
                    VALUES (%s, 'manual', %s, %s, %s, %s, NULL, %s, %s, %s)
                    ON CONFLICT (ticker, source, tag, unit, period_end) DO UPDATE SET
                        value = EXCLUDED.value, filed_at = EXCLUDED.filed_at,
                        source_url = EXCLUDED.source_url, note = EXCLUDED.note
                    """,
                    (
                        c["ticker"],
                        m["tag"],
                        m["unit"],
                        m["as_of"],
                        m["value"],
                        m["filed"],
                        m["source_url"],
                        m["note"],
                    ),
                )
                crypto_rows += 1
    return {"companies": len(companies), "manual_balance_sheet": manual_rows, "manual_crypto": crypto_rows}
