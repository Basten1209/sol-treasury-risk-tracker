# NAVRIFT · What if SOL falls 20%?

This walkthrough follows the 11 December 2026 US close. The dashboard updates over time. The stock prices assume a chosen SOL move and the debt comparison holds the balance sheet fixed.

The recording runs 2 minutes and 49 seconds. It uses a real browser session, an original animated presenter and synthesized English narration. The text below follows the spoken words.

## 00:00 · Debt coverage

| Time | On screen | Narration |
|---|---|---|
| 00:00 | Start on Overview with a 20% drop selected. | If SOL falls 20%, which public companies still have enough to cover their debt? |
| 00:05 | Select Present and focus on the SOL chart. | NAVRIFT helps analysts answer that question before the next US market open. |
| 00:10 | Select the one-month range and hover over the last close. | Start with the December 11 close. SOL was worth $56.03. |
| 00:16 | Return to the three-month view and follow the dotted lines. | Each dotted line marks the price where one company's SOL equals its net debt. |
| 00:21 | Advance to the company table and compare UPXI with DFDV. | Upexi was already below that line. DeFi Development had a 12% buffer. |
| 00:27 | Close the presentation and scroll to Company exposure. | That's a balance sheet comparison. Other assets and repayment dates still matter. |

## 00:32 · Following the data

| Time | On screen | Narration |
|---|---|---|
| 00:32 | Follow the UPXI link. | So where do those lines come from? Let's open Upexi. |
| 00:35 | Read the holding and cost basis. Scroll to Purchases and sales. | The CoinGecko API supplies SOL prices, public treasury balances and transaction histories. |
| 00:42 | Compare the December balance date with its filing date. | Watch the dates. A December balance only became public in February. |
| 00:47 | Follow the first available date, then scroll to the filings. | NAVRIFT waits for disclosure before using that balance. |
| 00:50 | Compare 2,173,204 with 2,348,519 SOL on the September row. | Here, CoinGecko shows 2.17 million SOL. The September filing reports 2.35 million. |
| 00:58 | Point to the discrepancy marker, then the locked share. | We flag the difference and use the filing. About 30% was locked. |

## 01:03 · Stress test

| Time | On screen | Narration |
|---|---|---|
| 01:03 | Return to Overview. Set the move to zero and drag to −20%. | Back on the dashboard, I'll move SOL from flat to minus 20%. |
| 01:07 | Show the stressed SOL price and the two companies below cover. | At $44.83, DeFi Development also drops below cover. |
| 01:13 | Read the DFDV result in the return column. | The model puts its stock down 26% over 20 trading sessions. |
| 01:18 | Keep the shock and company results in view. | That estimate depends on the SOL move I chose. |
| 01:20 | Select Share brief and highlight DFDV’s dollar shortfall. | Open the brief. The shortfall is about $12 million for DeFi Development. |
| 01:26 | Highlight the UPXI row. Check Exclude disclosed locks. | For Upexi, it's $109 million. Now exclude the locked tokens. |
| 01:31 | Compare the new shortfall with the unchanged scenario price. | The gap widens to $141 million. The stock scenario stays the same. |
| 01:37 | Click Save PNG and Copy scenario link. | Save the chart, or send a link that keeps the date and both assumptions. |

## 01:42 · Solana after hours

| Time | On screen | Narration |
|---|---|---|
| 01:42 | Open Onchain and show the two closing prices. | What happens when Nasdaq closes? The tokenized stock keeps trading on Solana. |
| 01:47 | Compare the daily chart and the hourly DFDVx observations. | Here we compare CoinGecko's onchain candles for DFDVx with the Nasdaq close. |
| 01:53 | Hover over an observed candle near a gap. | Trades are sparse, so we show the gaps. |
| 01:55 | Scroll to the treasury liquid staking token table. | For staking tokens, we read Solana stake pool accounts directly through RPC. |
| 02:01 | Read SOL per token for fwdSOL and dfdvSOL. | That gives us SOL per token even without a recent trade. |
| 02:04 | Scroll to the weekend test. | Did the tokenized stock help predict Monday's open? |
| 02:08 | Highlight the 32 closures and the interval around the residual signal. | Across 32 market closures, we found no clear extra signal after accounting for SOL. |

## 02:14 · Testing the evidence

| Time | On screen | Narration |
|---|---|---|
| 02:14 | Open Methodology and jump to the validation section. | We also tested which measures came before deeper stock drawdowns. |
| 02:18 | Point to the results for the composite scores. | None of our composite scores passed, so we left them off the dashboard. |
| 02:22 | Highlight market-cap mNAV, then scroll to drawdown bands. | One simple ratio did. Divide market cap by the value of SOL held. |
| 02:27 | Follow the first row to the median drawdown. | Below half a dollar per dollar of SOL, the median maximum drawdown over the next 20 sessions was 22%. |
| 02:34 | Compare the 3× or higher band. | At three dollars or more, it was 54%. |
| 02:37 | Zoom out to show the sample sizes and coverage. | That's four companies in one market cycle. The sample matters. |

## 02:42 · NAVRIFT

| Time | On screen | Narration |
|---|---|---|
| 02:42 | Return to the dashboard. Hold the QR code and URL through the ending. | Try a price move, check the filings, and share your own stress test at NAVRIFT. |

## Check the numbers

- [Open the dashboard](https://navrift.vercel.app/). The [recorded close](../../web/src/app/brief/2026-12-11.json) also works with the [keyless setup](../../README.md#try-the-demo-locally).
- [Upexi’s September 2026 Form 10-Q](https://www.sec.gov/Archives/edgar/data/1775194/000147793226006820/upxi_10q.htm) reports 2,348,519 SOL, including 714,833 locked. The filing is dated November 10, 2026.
- [Onchain](https://navrift.vercel.app/onchain) shows the DFDVx comparison and Solana stake pool data. [Methodology](https://navrift.vercel.app/methodology) shows the drawdown bands, failed scores and sample sizes.
- [Powered by CoinGecko API](https://www.coingecko.com/en/api). Equity data comes from Yahoo Finance. These conditional results are for research only.
