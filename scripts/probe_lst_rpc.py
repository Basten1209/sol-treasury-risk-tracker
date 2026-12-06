#!/usr/bin/env python3
"""Read LST/SOL exchange rates directly from Solana stake pool accounts.

    python3 scripts/probe_lst_rpc.py

Reads each pool listed under `lst.stake_pool` in config/companies.yaml (falls
back to the built-in list when PyYAML is not installed) with getMultipleAccounts
and decodes the SPL Stake Pool layout, which Sanctum's SanctumSpl program
(SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY) shares:

    offset 162  pool_mint           Pubkey
    offset 258  total_lamports      u64 LE
    offset 266  pool_token_supply   u64 LE
    offset 274  last_update_epoch   u64 LE

rate = total_lamports / pool_token_supply (SOL per LST). The pool's mint and
supply are cross-checked against the mint account. Uses the public RPC unless
SOLANA_RPC_URL is set. No API key needed.
"""
from __future__ import annotations

import base64
import json
import os
import struct
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_POOLS = {
    "dfdvSOL": ("pyZMBjpWsVjKANAYK5mpNbKiws2krjRPZ2N2UYCSnbP", "sctmB7GPi5L2Q5G9tUSzXvhZ4YiDMEGcRov9KfArQpx"),
    "fwdSOL": ("2iZHumJq19hyCYkD3xFoZ6dbiFbJ5nqbwALMdJBYQsJa", "cPQPBN7WubB3zyQDpzTK2ormx1BMdAym9xkrYUJsctm"),
}
B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def b58encode(b: bytes) -> str:
    n = int.from_bytes(b, "big")
    s = ""
    while n:
        n, r = divmod(n, 58)
        s = B58[r] + s
    return "1" * (len(b) - len(b.lstrip(b"\0"))) + s


def rpc(url: str, method: str, params: list):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"})
    out = json.loads(urllib.request.urlopen(req, timeout=30).read())
    if "error" in out:
        raise RuntimeError(out["error"])
    return out["result"]


def pools_from_config() -> dict[str, tuple[str, str]]:
    try:
        import yaml  # type: ignore
    except ImportError:
        return DEFAULT_POOLS
    cfg = yaml.safe_load((ROOT / "config/companies.yaml").read_text())
    return {
        c["lst"]["symbol"]: (c["lst"]["stake_pool"], c["lst"]["mint"])
        for c in cfg["companies"]
        if c.get("lst") and c["lst"].get("stake_pool")
    }


def main() -> int:
    url = os.environ.get("SOLANA_RPC_URL", "https://api.mainnet-beta.solana.com")
    pools = pools_from_config()
    res = rpc(url, "getMultipleAccounts", [[p for p, _ in pools.values()], {"encoding": "base64"}])
    mints = rpc(url, "getMultipleAccounts", [[m for _, m in pools.values()], {"encoding": "jsonParsed"}])
    epoch = rpc(url, "getEpochInfo", [])["epoch"]
    print(f"slot {res['context']['slot']}  epoch {epoch}")
    ok = True
    for (sym, (pool, mint)), acc, macc in zip(pools.items(), res["value"], mints["value"]):
        d = base64.b64decode(acc["data"][0])
        pool_mint = b58encode(d[162:194])
        total, supply, last_epoch = struct.unpack_from("<QQQ", d, 258)
        mint_supply = int(macc["data"]["parsed"]["info"]["supply"])
        checks = pool_mint == mint and supply == mint_supply
        ok &= checks
        print(
            f"{sym:8} pool {pool}  owner {acc['owner']}\n"
            f"         rate {total / supply:.6f} SOL/LST  total {total / 1e9:,.4f} SOL  supply {supply / 1e9:,.4f}"
            f"  last_update_epoch {last_epoch}  mint/supply match: {checks}"
        )
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
