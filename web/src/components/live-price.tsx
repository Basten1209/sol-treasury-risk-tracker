"use client";

import { Popover } from "@base-ui/react/popover";
import ChevronDown from "@carbon/icons-react/es/ChevronDown";
import Image from "next/image";
import { useEffect, useState } from "react";
import type { Live } from "@/app/api/live/route";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { pct, usd } from "@/lib/format";

const SOURCE_URL = "https://www.coingecko.com/en/api";
const CREDIT = "Powered by CoinGecko API";

export function LivePrice() {
  return (
    <div className="flex items-center gap-1.5">
      <Tooltip>
        <TooltipTrigger
          render={<a href={SOURCE_URL} target="_blank" rel="noreferrer" />}
          delay={200}
          className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 px-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <Image src="/coingecko.svg" alt="" width={20} height={20} className="h-auto" unoptimized />
          <span className="whitespace-nowrap max-md:sr-only">{CREDIT}</span>
        </TooltipTrigger>
        <TooltipContent role="tooltip" side="bottom" sideOffset={8}>
          {CREDIT}
        </TooltipContent>
      </Tooltip>
      <QuoteDetails />
    </div>
  );
}

function Change({ v }: { v: number | null }) {
  if (v == null) return null;
  return <span className={v >= 0 ? "text-low" : "text-high"}>{pct(v / 100, 2)}</span>;
}

/** Keep intraday trades separate from the US close used for the board. */
function QuoteDetails() {
  const [live, setLive] = useState<Live | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const data = await fetch("/api/live")
        .then((r) => r.json() as Promise<Live>)
        .catch(() => ({ sol: null, dfdvx: null, fetched_at: "", error: "Quote unavailable" }));
      if (alive) setLive(data);
    };
    load();
    const id = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const updated = live?.sol?.last_updated_at ? new Date(live.sol.last_updated_at * 1000) : null;
  return (
    <Popover.Root>
      <Popover.Trigger className="flex h-8 items-center gap-2 text-sm whitespace-nowrap tabular-nums" aria-label="Live quotes and 24-hour changes">
        {live?.sol ? (
          <>
            <span className="hidden text-muted-foreground xl:inline">Live</span>
            <span>
              <span className="font-medium">SOL</span> <span className="font-mono">{usd(live.sol.usd)}</span>
            </span>
            <span className="hidden sm:inline">
              <Change v={live.sol.change_24h} />
              <span className="ml-1 text-xs text-muted-foreground max-xl:hidden">24h</span>
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">{live ? "Offline" : "Live quotes"}</span>
        )}
        <ChevronDown className="hidden size-3.5 text-muted-foreground sm:block" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={14} className="z-50">
          <Popover.Popup className="w-64 border bg-popover p-4 text-sm shadow-md">
            <Popover.Title className="mb-3 flex justify-between font-medium">
              Live prices <span className="text-muted-foreground">24h</span>
            </Popover.Title>
            {live?.sol ? (
              <div className="grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-1.5 text-right tabular-nums">
                <span className="text-left">SOL</span>
                <span>{usd(live.sol.usd)}</span>
                <Change v={live.sol.change_24h} />
                {live.dfdvx && (
                  <>
                    <span className="text-left">DFDVx</span>
                    <span>{usd(live.dfdvx.usd)}</span>
                    <Change v={live.dfdvx.change_24h} />
                  </>
                )}
              </div>
            ) : (
              <span className="text-muted-foreground">{live ? "Live prices unavailable" : "Loading…"}</span>
            )}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
              <a href={SOURCE_URL} target="_blank" rel="noreferrer" className="hover:text-foreground hover:underline">
                {CREDIT}
              </a>
              {updated && (
                <time dateTime={updated.toISOString()}>{updated.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}</time>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
