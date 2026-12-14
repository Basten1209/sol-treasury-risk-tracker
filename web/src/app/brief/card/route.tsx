import { ImageResponse } from "next/og";
import type { NextRequest } from "next/server";
import { getBrief } from "@/lib/brief-data";
import { readMove } from "@/lib/brief";
import { dateText, pct, usd } from "@/lib/format";
import { scenario } from "../scenario";

// The preview is requested separately by social crawlers. It must resolve
// exactly the close linked by the page, including after a later nightly run.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const date = params.get("date");
  const move = readMove(params.get("move"));
  const exclude = params.get("exclude") === "1";
  const data = date && (await getBrief(date));
  if (!data) return new Response("No stress brief for this close", { status: 404 });
  const { headline, price, rows } = scenario(data, move, exclude);
  const violet = "#bba5ff";
  const gray = "#b5bdc9";
  const row = { display: "flex", width: "100%", alignItems: "center", justifyContent: "space-between" } as const;
  const end = (width: number) => ({ display: "flex", width, justifyContent: "flex-end" }) as const;
  return new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: "100%",
          height: "100%",
          padding: "32px 56px",
          background: "#12151c",
          color: "#f4f5f7",
          borderTop: "9px solid " + violet,
        }}
      >
        <div style={{ ...row, fontSize: 26, color: gray }}>
          <div style={{ letterSpacing: 4, color: violet, fontWeight: 700 }}>NAVRIFT</div>
          <div>{`US close · ${dateText(data.date)} · 20 trading sessions`}</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", fontSize: 54, marginTop: 28, fontWeight: 700 }}>
          <div style={{ color: violet, width: 295 }}>{`SOL ${pct(move / 100)}`}</div>
          <div style={{ fontSize: headline.length > 28 ? 43 : 51 }}>{headline}</div>
        </div>
        <div style={{ display: "flex", fontSize: 28, marginTop: 10, color: gray }}>
          <div style={{ width: 295 }}>{`${usd(data.sol)} → ${usd(price)}`}</div>
          <div>{exclude ? "Excluding disclosed locks" : "Including all reported SOL"}</div>
        </div>
        <div style={{ ...row, marginTop: 36, color: gray, fontSize: 22 }}>
          <div style={{ width: 145 }}>Company</div>
          <div style={end(230)}>Gap to net debt</div>
          <div style={end(195)}>Stock price</div>
          <div style={end(195)}>Stock return</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", marginTop: 12, flexGrow: 1 }}>
          {rows.slice(0, 4).map((r) => (
            <div key={r.ticker} style={{ ...row, height: 65, fontSize: 35, borderTop: "1px solid #414652" }}>
              <div style={{ width: 145 }}>{r.ticker}</div>
              <div style={{ ...end(230), color: r.gap == null ? gray : r.gap < 0 ? "#ff929b" : "#50dfc1" }}>{r.balance}</div>
              <div style={end(195)}>{r.share}</div>
              <div style={end(195)}>{r.change}</div>
            </div>
          ))}
        </div>
        <div style={{ ...row, borderTop: "1px solid #737c8c", paddingTop: 15, color: gray, fontSize: 21 }}>
          <div>Powered by CoinGecko API · SEC EDGAR · Yahoo Finance</div>
          <div>Conditional scenario · navrift.vercel.app</div>
        </div>
      </div>
    ),
    { width: 1200, height: 630, headers: { "Cache-Control": "public, max-age=300, s-maxage=3600" } },
  );
}
