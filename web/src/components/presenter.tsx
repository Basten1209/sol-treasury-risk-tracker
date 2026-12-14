"use client";

import ArrowLeft from "@carbon/icons-react/es/ArrowLeft";
import ArrowRight from "@carbon/icons-react/es/ArrowRight";
import Maximize from "@carbon/icons-react/es/Maximize";
import Minimize from "@carbon/icons-react/es/Minimize";
import PlayOutline from "@carbon/icons-react/es/PlayOutline";
import Close from "@carbon/icons-react/es/Close";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { dateText, pct, ratio, usd } from "@/lib/format";
import { Wordmark } from "./brand";
import { Status } from "./kit";
import type { AnswerRow } from "./answer-table";
import { SolCoverage, type CoverLine, type PricePoint } from "./sol-coverage";
import { StressPreview, type StressPreviewData } from "./stress-preview";

type Props = {
  session: string;
  rows: Pick<AnswerRow, "ticker" | "beta" | "mnav" | "status">[];
  history: PricePoint[];
  covers: CoverLine[];
  stress: StressPreviewData | null;
  sensitivity: string | null;
};

function onFullscreenChange(update: () => void) {
  document.addEventListener("fullscreenchange", update);
  return () => document.removeEventListener("fullscreenchange", update);
}

export function Presenter({ session, rows, history, covers, stress, sensitivity }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [slide, setSlide] = useState(-1);
  const open = slide >= 0;
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  const fullscreen = useSyncExternalStore(
    onFullscreenChange,
    () => Boolean(document.fullscreenElement),
    () => false,
  );
  const enteredHere = useRef(false);
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
        enteredHere.current = true;
      }
    } catch {
      // A browser or embedded preview can block fullscreen. The dialog still fills the tab.
    }
  };
  const count = stress ? 3 : 2;
  const previous = () => setSlide((s) => Math.max(0, s - 1));
  const next = () => setSlide((s) => Math.min(count - 1, s + 1));
  const below = rows.filter((r) => r.status.tone === "critical");
  const highest = rows.filter((r) => r.beta != null).sort((a, b) => b.beta! - a.beta!)[0];
  const title = [
    below.length === 1 ? (
      <>
        SOL is below <span className="text-high">{below[0].ticker}’s</span> cover price
      </>
    ) : below.length > 1 ? (
      <>
        <span className="text-high">{below.length} companies</span> are below cover
      </>
    ) : (
      "How much debt does each SOL treasury cover?"
    ),
    highest ? (
      <>
        {highest.ticker} has the highest SOL beta at <span className="text-sol">{ratio(highest.beta)}</span>
      </>
    ) : (
      "How closely do the stocks track SOL?"
    ),
    <>How do share prices respond to SOL?</>,
  ][slide];

  return (
    <>
      <button className="action-button" onClick={() => setSlide(0)}>
        Present <PlayOutline className="max-[360px]:hidden" size={20} aria-hidden />
      </button>
      <dialog
        ref={dialog}
        onClose={() => {
          setSlide(-1);
          if (enteredHere.current && document.fullscreenElement) void document.exitFullscreen();
          enteredHere.current = false;
        }}
        aria-labelledby="slide-title"
        className="presentation bg-background text-foreground"
        onKeyDown={(e) => {
          if ((e.target as HTMLElement).tagName === "INPUT" && e.key.startsWith("Arrow")) return;
          if (e.key === "ArrowRight" || e.key === "PageDown") next();
          else if (e.key === "ArrowLeft" || e.key === "PageUp") previous();
          else return;
          e.preventDefault();
        }}
      >
        {open && (
          <div className="mx-auto flex h-full max-w-[1560px] flex-col px-4 sm:px-[4vw]">
            <header className="flex items-center justify-between gap-3 border-b py-3">
              <Wordmark />
              <span className="ml-auto text-xs text-muted-foreground sm:text-sm">US close · {dateText(session)}</span>
              <button
                type="button"
                onClick={toggleFullscreen}
                className="icon-button max-md:hidden"
                title={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
                aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              >
                {fullscreen ? <Minimize className="size-[18px]" /> : <Maximize className="size-[18px]" />}
              </button>
              <button aria-label="End presentation" className="icon-button" title="End presentation (Esc)" onClick={() => dialog.current?.close()}>
                <Close size={20} />
              </button>
            </header>
            <div key={slide} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              <section className={`my-auto flex flex-col gap-3 py-3 lg:gap-[2.25vh] ${slide === 0 ? "flex-1" : ""}`}>
                <div aria-live="polite" className="space-y-2">
                  <h2 id="slide-title" className="slide-heading">
                    {title}
                  </h2>
                  <p className="text-sm text-pretty text-muted-foreground md:text-[clamp(1rem,1.4vw,1.4rem)]">
                    {slide === 0 && "The cover price is the SOL price at which a company’s holdings equal its net debt."}
                    {slide === 1 && (sensitivity ?? "Beta measures a stock’s sensitivity to SOL over the last 60 sessions.")}
                    {slide === 2 && "Each row shows the median share price after 20 trading sessions for the selected move in SOL."}
                  </p>
                </div>
                <div className={`border-t pt-[min(2.5vh,2vw)] ${slide === 0 ? "flex flex-1 flex-col" : ""}`}>
                  {slide === 0 && <SolCoverage history={history} covers={covers} large />}
                  {slide === 1 && (
                    <div className="space-y-2 text-sm tabular-nums md:space-y-3 md:text-[clamp(1.05rem,min(1.7vw,3vh),1.65rem)]">
                      <div className="grid grid-cols-[1fr_1fr_1fr] items-center gap-3 text-[.82em] text-muted-foreground sm:grid-cols-[1fr_2fr_1fr_1fr]">
                        <span>Company</span>
                        <span>SOL β · 60D</span>
                        <span>mNAV</span>
                        <span className="max-sm:hidden">Debt coverage</span>
                      </div>
                      {rows.map((r) => (
                        <div
                          key={r.ticker}
                          className="grid grid-cols-[1fr_1fr_1fr] items-center gap-3 border-t pt-3 font-normal sm:grid-cols-[1fr_2fr_1fr_1fr] sm:py-[1vh]"
                        >
                          <div className="font-mono">{r.ticker}</div>
                          <div className="flex items-center gap-3">
                            <span className="w-[3.6em]">{ratio(r.beta)}</span>
                            {r.beta != null && highest?.beta != null && r.beta > 0 && (
                              <span className="mr-[10%] hidden h-[.72em] flex-1 sm:block">
                                <span
                                  className={r.ticker === highest.ticker ? "block h-full bg-sol" : "block h-full bg-sol/50"}
                                  style={{ width: pct(r.beta / highest.beta, 1, false) }}
                                />
                              </span>
                            )}
                          </div>
                          <div>{ratio(r.mnav)}</div>
                          <div className="max-sm:col-span-3 [&>span]:text-[.8em]">
                            <Status tone={r.status.tone}>{r.status.label}</Status>
                          </div>
                        </div>
                      ))}
                      <p className="border-t pt-3 text-[.8em] font-normal text-muted-foreground">
                        A beta above 1 means the stock amplified SOL moves. An mNAV below 1 means its market cap was less than the value of its SOL.
                      </p>
                    </div>
                  )}
                  {slide === 2 && stress && <StressPreview data={stress} large />}
                </div>
              </section>
            </div>
            <footer className="flex items-center justify-between gap-2 border-t py-3 text-sm text-muted-foreground">
              <div className="text-xs sm:text-sm">
                <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="hover:underline">
                  Powered by CoinGecko API
                </a>{" "}
                <span className="hidden sm:inline">· SEC EDGAR · Yahoo Finance · SOL close {usd(history.at(-1)?.[1])}</span>
              </div>
              <div className="flex items-center gap-3">
                <button className="icon-button disabled:opacity-30" aria-label="Previous slide" disabled={slide === 0} onClick={previous}>
                  <ArrowLeft className="size-5" />
                </button>
                <span className="whitespace-nowrap font-mono">
                  {slide + 1} / {count}
                </span>
                <button
                  className="action-button"
                  aria-label={slide + 1 === count ? "Finish presentation" : "Next slide"}
                  onClick={() => (slide + 1 === count ? dialog.current?.close() : next())}
                >
                  {slide + 1 === count ? "Finish" : "Next"} <ArrowRight className="size-4" />
                </button>
              </div>
            </footer>
          </div>
        )}
      </dialog>
    </>
  );
}
