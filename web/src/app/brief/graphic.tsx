import type { Ref } from "react";
import { dateText, pct, usd } from "@/lib/format";
import type { scenario } from "./scenario";

const violet = "#bba5ff";
const green = "#46d9bc";
const red = "#ff8b94";
const white = "#f4f5f7";
const gray = "#b1b7c2";
const mono = '"IBM Plex Mono", monospace';

// The downloadable chart and its preview are the same SVG. Use built-in
// fonts for the export so a saved PNG never relies on network access.
export function Graphic({ report, ref }: { report: ReturnType<typeof scenario>; ref: Ref<SVGSVGElement> }) {
  const { data, price, move, exclude, rows, headline } = report;
  const bottom = 224 + rows.length * 68;
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.gap ?? 0)));
  return (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 1000 ${bottom + 100}`}
      className="w-full"
      fontFamily='"IBM Plex Sans Variable", sans-serif'
      fill={white}
      role="img"
      aria-label={`SOL ${pct(move / 100)}. ${headline}. Company data follows in a table.`}
    >
      <rect width="100%" height="100%" fill="#15181e" />
      <path d="M0 0 H1000" stroke={violet} strokeWidth="8" />
      <g transform="translate(36 27) scale(.73)">
        <path fill={violet} d="M0 33V1h6.5L35 33H23.1L10 18.2V33zm25-32h10v29L25 18.7z" />
        <path fill={green} d="M10 1h5l10 11.25v5.65z" />
      </g>
      <text x="74" y="47" fontSize="22" fontWeight="700" letterSpacing="2">
        NAVRIFT
      </text>
      <text x="964" y="47" fontSize="19" textAnchor="end" fill={gray}>
        US close · {dateText(data.date)} / 20-session scenario
      </text>
      <text x="36" y="115" fontSize="46" fontWeight="600" fill={violet}>
        SOL {pct(move / 100)}
      </text>
      <text x="302" y="115" fontSize={headline.length > 29 ? 32 : 40} fontWeight="500">
        {headline}
      </text>
      <text x="36" y="156" fontSize="21" fill={gray}>
        {usd(data.sol)} → {usd(price)}
      </text>
      <text x="302" y="156" fontSize="21" fill={gray}>
        {exclude ? "Excluding disclosed locks" : "Including all reported SOL"} · Holdings and net debt held fixed
      </text>
      <g fill={gray} fontSize="18">
        <text x="36" y="207">
          Ticker
        </text>
        <text x="216" y="207" textAnchor="end">
          Cover price
        </text>
        <text x="378" y="207" textAnchor="middle">
          Shortfall / surplus
        </text>
        <text x="675" y="207" textAnchor="end">
          USD gap
        </text>
        <text x="822" y="207" textAnchor="end">
          Stock price
        </text>
        <text x="964" y="207" textAnchor="end">
          Return
        </text>
      </g>
      <path d={`M378 224V${bottom}`} stroke="#707785" />
      {rows.map((r, i) => {
        const width = ((r.gap ?? 0) * 124) / max;
        const color = r.gap == null || r.gap === 0 ? gray : r.gap < 0 ? red : green;
        return (
          <g key={r.ticker} transform={`translate(0 ${224 + i * 68})`} fontFamily={mono} fontSize="23">
            <path d="M36 0H964" stroke="#383e48" />
            <text x="36" y="43" fontWeight="500">
              {r.ticker}
            </text>
            <text x="216" y="42" textAnchor="end" fontSize="19">
              {r.cover}
            </text>
            <rect x={378 + Math.min(0, width)} y="24" height="20" width={Math.abs(width)} fill={color} />
            <text x="675" y="43" textAnchor="end" fill={color}>
              {r.balance}
            </text>
            <text x="822" y="43" textAnchor="end">
              {r.share}
            </text>
            <text x="964" y="43" textAnchor="end">
              {r.change}
            </text>
          </g>
        );
      })}
      <g transform={`translate(0 ${bottom})`} fontSize="17" fill={gray}>
        <path d="M36 0H964" stroke="#606774" />
        <text x="36" y="35">
          Gap = SOL value less net debt, including preferred stock. Stock prices are conditional medians.
        </text>
        <text x="36" y="73">
          Powered by CoinGecko API · SEC EDGAR · Yahoo Finance
        </text>
        <text x="964" y="73" fill={violet} textAnchor="end">
          navrift.vercel.app/brief
        </text>
      </g>
    </svg>
  );
}

export async function saveChart(svg: SVGSVGElement, name: string) {
  const { width, height } = svg.viewBox.baseVal;
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute("width", String(width * 2));
  copy.setAttribute("height", String(height * 2));
  copy.setAttribute("font-family", "Arial, sans-serif");
  copy.querySelectorAll("[font-family]").forEach((node) => node.setAttribute("font-family", "monospace"));
  const file = new Blob([new XMLSerializer().serializeToString(copy)], { type: "image/svg+xml" });
  const src = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width * 2;
    canvas.height = height * 2;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(image, 0, 0);
    const anchor = document.createElement("a");
    anchor.href = canvas.toDataURL("image/png");
    anchor.download = name;
    anchor.click();
  } finally {
    URL.revokeObjectURL(src);
  }
}
