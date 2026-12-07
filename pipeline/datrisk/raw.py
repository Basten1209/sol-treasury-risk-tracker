"""raw.responses: every successful API payload, stored once per distinct content."""

from __future__ import annotations

import datetime as dt
import hashlib
import json
from typing import Any

import psycopg
from psycopg.types.json import Jsonb


def canonical(obj: Any) -> str:
    """Stable JSON text: sorted keys, no whitespace. NaN is rejected (PostgreSQL JSON has none)."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def raw_id(source: str, endpoint: str, params: dict[str, Any], payload: Any) -> str:
    return hashlib.sha256(canonical([source, endpoint, params, payload]).encode()).hexdigest()


def store(
    conn: psycopg.Connection,
    source: str,
    endpoint: str,
    params: dict[str, Any],
    http_status: int,
    payload: Any,
    fetched_at: dt.datetime,
) -> str:
    """Insert the payload, or extend last_fetched_at when identical content is already stored."""
    rid = raw_id(source, endpoint, params, payload)
    conn.execute(
        """
        INSERT INTO raw.responses (raw_id, source, endpoint, params, http_status, payload,
                                   first_fetched_at, last_fetched_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (raw_id) DO UPDATE
        SET last_fetched_at = GREATEST(raw.responses.last_fetched_at, EXCLUDED.last_fetched_at)
        """,
        (rid, source, endpoint, Jsonb(params), http_status, Jsonb(payload), fetched_at, fetched_at),
    )
    return rid
