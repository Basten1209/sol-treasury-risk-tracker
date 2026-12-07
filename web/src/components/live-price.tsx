"use client";

import { useEffect, useState } from "react";
import type { Live } from "@/app/api/live/route";

function change(v: number | null | undefined) {
  if (v == null) return null;
  const up = v >= 0;
  return (
    <span className={up ? "text-low" : "text-high"}>
      {up ? "▲" : "▼"} {Math.abs(v).toFixed(2)}%
    </span>
  );
}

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

  if (!live) return <div className="text-sm text-muted">Loading live prices…</div>;
  if (!live.sol) return <div className="text-sm text-muted">Live price unavailable{live.error ? ` (${live.error})` : ""}</div>;
  const updated = live.sol.last_updated_at ? new Date(live.sol.last_updated_at * 1000) : null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
      <div>
        <span className="text-xs uppercase tracking-wide text-muted">SOL live</span>{" "}
        <span className="text-2xl font-semibold">${live.sol.usd.toFixed(2)}</span>{" "}
        <span className="text-sm">{change(live.sol.change_24h)}</span>
      </div>
      {live.dfdvx && (
        <div className="text-sm">
          <span className="text-xs uppercase tracking-wide text-muted">DFDVx (24/7)</span>{" "}
          <span className="font-medium">${live.dfdvx.usd.toFixed(2)}</span> {change(live.dfdvx.change_24h)}
        </div>
      )}
      {updated && (
        <div className="text-xs text-muted">
          CoinGecko · updated {updated.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}
        </div>
      )}
    </div>
  );
}
