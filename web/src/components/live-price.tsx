"use client";

import { useEffect, useState } from "react";
import type { Live } from "@/app/api/live/route";

function Change({ v }: { v: number | null | undefined }) {
  if (v == null) return null;
  const up = v >= 0;
  return (
    <span className={`text-xs font-medium ${up ? "text-low" : "text-high"}`}>
      {up ? "▲" : "▼"} {Math.abs(v).toFixed(2)}%<span className="font-normal text-muted-foreground"> 24h</span>
    </span>
  );
}

/** Live SOL and DFDVx from the server-side CoinGecko proxy, refreshed every minute. */
export function LivePrice() {
  const [live, setLive] = useState<Live | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("/api/live")
        .then((r) => r.json())
        .then((d: Live) => alive && setLive(d))
        .catch(() => undefined);
    load();
    const id = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const updated = live?.sol?.last_updated_at ? new Date(live.sol.last_updated_at * 1000) : null;
  return (
    <div className="min-w-56 rounded-xl border border-border bg-card px-4 py-2.5">
      <div className="flex items-center justify-between gap-3 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 font-medium uppercase tracking-wide">
          <span aria-hidden className={`inline-block h-1.5 w-1.5 rounded-full ${live?.sol ? "bg-low" : "bg-axis"}`} />
          Live
        </span>
        <span>{updated ? `CoinGecko · ${updated.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}` : "CoinGecko"}</span>
      </div>
      {!live ? (
        <div className="mt-1 text-sm text-muted-foreground">Loading…</div>
      ) : !live.sol ? (
        <div className="mt-1 text-sm text-muted-foreground">Unavailable{live.error ? ` (${live.error})` : ""}</div>
      ) : (
        <div className="mt-1 space-y-0.5">
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-xs text-muted-foreground">SOL</span>
            <span>
              <span className="text-lg font-semibold">${live.sol.usd.toFixed(2)}</span> <Change v={live.sol.change_24h} />
            </span>
          </div>
          {live.dfdvx && (
            <div className="flex items-baseline justify-between gap-4">
              <span className="text-xs text-muted-foreground" title="Tokenized DFDV share, trading around the clock on Solana">
                DFDVx
              </span>
              <span>
                <span className="text-sm font-semibold">${live.dfdvx.usd.toFixed(2)}</span> <Change v={live.dfdvx.change_24h} />
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
