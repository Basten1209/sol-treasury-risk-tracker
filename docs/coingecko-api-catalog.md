# CoinGecko API 데이터 카탈로그 (실측)

**측정일: 2026-12-07 (KST), Analyst 키.** `scripts/probe_coingecko.py`로 68회 호출했고 모두 200을 받았다. 이후 수동 확인에 7회를 더 썼다. 원본 응답은 `data/local/probe/raw/`, 필드별 통계는 `data/local/probe/summary.md`에 있다(둘 다 gitignore). 다시 측정하려면 `python3 scripts/probe_coingecko.py`를 실행한다.

이 문서는 실제 응답에서 확인한 형식만 적는다. 구현 계획(`implementation-plan.md`)에서 이 문서와 다른 내용은 이 문서를 따른다.

---

## 1. 키, 한도, 캐시

| 항목 | 값 |
|---|---|
| Base URL · 헤더 | `https://pro-api.coingecko.com/api/v3`, `x-cg-pro-api-key` |
| `/key` 응답 | `plan: "Other"`, 500 RPM, 월 500,000 호출. probe 1회에 약 75 호출 사용 |
| 응답 시간 | 대부분 0.3–0.7초. `holding_chart?days=max`는 0.6–2.6초 |

서버 캐시(`cache-control`의 `s-maxage`)는 다음과 같다. 캐시보다 자주 호출해도 새 값이 나오지 않는다.

| 캐시 | 엔드포인트 |
|---|---|
| 10초 | 온체인 토큰, 온체인 OHLCV |
| 30초 | `/coins/{id}`, `/coins/markets`, 온체인 풀 목록·검색 |
| 60초 | 온체인 token info, holders_chart |
| 300초 | **트레저리 전부**(목록, 엔티티, holding_chart, 거래내역), `/entities/list`, `/coins/{id}/market_chart/range`, 카테고리·코인 목록 |
| 900초 | `/coins/{id}/ohlc/range` |
| 없음 | `/global`, `/key`, 온체인 simple token price |

---

## 2. 계획에 영향을 주는 발견

| # | 발견 | 근거 | 대응 |
|---|---|---|---|
| F1 | **CoinGecko `m_nav`는 `시가총액 / 보유 SOL 가치`가 아니다** | 12/4 종가 × 주식수 / 보유 가치로 다시 계산하면 DFDV 0.44(CG 0.86), UPXI 0.28(CG 1.77), FWDI 0.47(CG 0.47). 주식수는 CG 역산값이며, yfinance 주식수로 계산해도 DFDV 0.54, UPXI 0.28이다. HSDT·KIDZ·SKYA는 `null` | mNAV는 EV 기준으로 자체 계산한다(계획 §7). CG 값은 `cg_m_nav`로만 저장한다. EV 가설은 일부만 맞는다. SEC 10-Q 부채·현금으로 계산한 EV 기준 mNAV는 UPXI 1.90(CG 1.77)으로 가깝지만, FWDI 0.71(CG 0.47. 시가총액 기준 0.51에 가까움)과 DFDV 1.30(CG 0.86)은 다르다 |
| F2 | **`holding_chart.holding_value_in_usd`는 2026-09-05부터 전부 0** | 7개 기업 모두 마지막 0이 아닌 값이 2026-09-04이고, 이후 93일이 0 | 사용하지 않는다. NAV는 `보유량 × SOL 가격`으로 직접 계산한다 |
| F3 | 누락값 표기가 엔드포인트마다 다르다 | 기업 목록·거래내역은 `0.0`, 엔티티는 `null` | ETL에서 금액·원가·`m_nav`의 0과 null을 모두 NULL로 바꾼다 |
| F4 | `amount_per_share`로 역산한 주식수는 오래된 값이다 | DFDV 32.6M주(CG) vs 40.05M주(yfinance) | 주식수 소스 순위에서 3순위로 내린다 |
| F5 | `holding_chart`는 거래내역 `holding_balance`의 계단 함수다 | 4개 기업 거래일 84건 모두에서 차트 값과 `holding_balance`가 같다 | 보유량 이력의 원천은 거래내역으로 한다. 차트는 검증용으로만 쓴다 |
| F6 | `holding_balance` 증가가 `holding_net_change`보다 큰 경우가 있다 | DFDV 3건. 예: 2025-09-04 직전 1,792,029 + 196,141 → 잔고 2,027,817(+39,647) | 잔고를 기준으로 삼고, 차이를 `unattributed_change`로 저장한다(스테이킹 보상일 가능성이 있다) |
| F7 | **`source_url`에서 공시일을 파싱할 수 있는 경우는 25/96건뿐이다** | GlobeNewswire 25건만 URL에 `/YYYY/MM/DD/`가 있다. 나머지는 회사 사이트(solstrategies.io 25, defidevcorp.com 18, ir.upexi.com 11 등), sec.gov 5, 빈 값 1 | as-of 규칙에 다른 공시일 소스가 필요하다 → SEC 8-K 제출일 매칭(계획 §5.6). 96건 중 65건이 매칭된다. URL 날짜가 있는 25건 중 22건은 거래일과 같은 날이므로, CoinGecko 거래일은 대부분 공시일이다 |
| F8 | 거래 시각은 날짜 단위다 | `date`가 모두 00:00 UTC(ms). `type`은 `buy`/`sell`이고 sell은 `holding_net_change`가 음수 | `tx_date DATE`로 저장한다 |
| F9 | 페이지네이션 메타데이터가 없다 | 응답 최상위는 `transactions`뿐이다. `per_page=10&page=2`가 전체 목록의 [10:20]과 일치한다 | 받은 건수가 `per_page`보다 적을 때까지 다음 페이지를 요청한다 |
| F10 | **코어 기업 중 xStock 가격을 쓸 수 있는 곳은 DFDV뿐이다** | DFDVx $2.11–2.16, DFDV 종가 $2.13. HSDTx는 존재하지만 풀과 가격이 없다. FWDI·UPXI는 xStock이 없다. 표시 전용 기업 중에는 GLXYx·BTGOx가 있다 | 온체인 패널은 DFDVx 하나로 시작한다. 유동성이 작으므로(풀 reserve 합계 $47k, DEX 24시간 거래량 $4.5k) 화면에 유동성을 함께 표시한다 |
| F11 | **LST 가격으로는 LST/SOL 환율을 구할 수 없다** | dfdvSOL의 CG 집계 가격은 2026-10-19 이후 $116.55에 멈춰 있다. DEX 거래량은 24시간 $1.7이고, 7일 시간봉은 9개뿐이며 이상치($138)가 있다. fwdSOL은 CG에 없고 온체인 풀 reserve도 null이다 | LST 환율은 Solana RPC의 stake pool 계정으로 읽는다. 기존 P2를 P1로 올린다 |
| F12 | 온체인 OHLCV는 1회 최대 약 183일이고 내림차순이다 | `limit=1000`이어도 183행이 온다. `before_timestamp`로 이전 구간을 받을 수 있다(2025-12-05까지 확인). 시간봉은 거래가 있었던 시간만 온다 | 백필 시 `before_timestamp`로 페이지를 넘긴다. 비어 있는 시간봉은 채우지 않고 결측으로 둔다 |
| F13 | 온체인 숫자는 문자열이다 | `price_usd: "2.1556627585"`, `total_reserve_in_usd`는 100자리가 넘는 문자열 | `Decimal`로 파싱해 `numeric`에 저장한다 |
| F14 | 시장 데이터는 계획보다 한 번에 많이 받을 수 있다 | `market_chart/range` 일봉 2020-04-10부터 2,432행을 1회에, 시간봉 100일 2,400행을 1회에 받는다. 시간봉은 모두 정각이다 | 계획 §5.1의 요청 단위(시간봉 100일, OHLC 일봉 180일)를 그대로 쓴다 |
| F15 | OHLC의 timestamp는 봉의 마감 시각이다 | 12-06 00:00 일봉의 close 56.57이 `market_chart` 12-06 00:00 가격과 같다 | `day = ts − 1일`로 저장하거나 컬럼 이름을 `close_ts`로 한다 |
| F16 | `/global`에 `fear_and_greed_index`가 있다 | `{"value": 15, "sentiment": "extreme_fear"}` | LightGBM 시장 체제 피처 후보. 현재값만 주므로 스냅샷으로 이력을 만든다 |
| F17 | 대규모 확장 후보 | 회사 엔티티 234개. BTC 보유 기업 181, ETH 35, SOL 24 | P1 "전체 트레저리 엔티티" 범위의 근거 |
| F18 | 온체인 토큰의 `normalized_total_supply`가 실제 mint 공급량과 다를 수 있다 | fwdSOL은 CG 3,819,167, Solana RPC mint 공급량 922,616 | LST 공급량과 환율은 RPC 값을 쓴다 |

---

## 3. 엔드포인트별 응답 형식

표기: `ts_ms`는 Unix 밀리초, `ts_s`는 Unix 초. "0 → NULL"은 ETL에서 0을 누락으로 바꾸는 필드다.

### 3.1 트레저리

**`GET /companies/public_treasury/solana`**: 기업 24개, 4.8 KB

| 필드 | 형식 | 비고 |
|---|---|---|
| `total_holdings`, `total_value_usd`, `market_cap_dominance` | float | 상장사 전체 합계 |
| `companies[].name`, `symbol`, `country` | str | `symbol`은 `FWDI.US`, `HODL.CN`, `3664.T`처럼 `티커.거래소` 형식. **`entity_id`는 없다** |
| `companies[].total_holdings`, `total_current_value_usd`, `percentage_of_total_supply` | float | 보유량 0인 기업도 남는다(SKYA, 3825.T) |
| `companies[].total_entry_value_usd` | float | **0 → NULL**(24개 중 14개가 0) |

**`GET /entities/list?entity_type=company&per_page=250`**: 234행. 필드 `id`, `symbol`, `name`, `country`, `figi`. SOL 보유 기업 24개 모두 `symbol`로 `id`와 1:1 매핑되고, 중복 `symbol`은 없다.

**`GET /public_treasury/{entity_id}?holding_amount_change=7d,30d,90d`**: 0.7 KB

| 필드 | 형식 | 비고 |
|---|---|---|
| `id`, `name`, `type`, `symbol`, `country`, `figi`, `website_url`, `twitter_screen_name` | str | `figi`는 주가 소스와 매핑하는 키로 쓸 수 있다 |
| `m_nav` | float \| null | **F1: 자체 mNAV와 정의가 다르다.** HSDT·KIDZ·SKYA는 null |
| `total_treasury_value_usd`, `total_asset_value_per_share_usd` | float \| null | 보유 가치, 주당 보유 가치 |
| `unrealized_pnl` | float \| null | |
| `holdings[].coin_id`, `amount`, `amount_per_share`, `current_value_usd`, `percentage_of_total_supply`, `entity_value_usd_percentage` | float | `amount_per_share`는 F4 참고 |
| `holdings[].total_entry_value_usd`, `average_entry_value_usd`, `unrealized_pnl` | float \| null | 누락이면 null(F3). 값이 있는 곳: UPXI $149.71, HSDT $220.44, KIDZ $147.94 |
| `holdings[].holding_amount_change.{7d,30d,90d}` | float | 요청한 기간만 온다 |

**`GET /public_treasury/{entity_id}/solana/holding_chart?days=max&include_empty_intervals=true`**: 25–51 KB

| 필드 | 형식 | 비고 |
|---|---|---|
| `holdings` | `[[ts_ms, float]]` | 일별 00:00 UTC, 오름차순, 첫 거래일부터 오늘까지 빈 날 없음. 예: DFDV 608행(2025-04-08~), STKE 908행(2024-06-12~) |
| `holding_value_in_usd` | `[[ts_ms, float]]` | **F2: 2026-09-05부터 0.** 사용하지 않는다 |

`include_empty_intervals=false`이면 거래일만 온다(DFDV 37행 = 거래 37건).

**`GET /public_treasury/{entity_id}/transaction_history?coin_ids=solana&per_page=250&page=N&order=date_asc`**

| 필드 | 형식 | 비고 |
|---|---|---|
| `transactions[].date` | ts_ms | 00:00 UTC, 매입일(공시일이 아님) |
| `type` | `buy` \| `sell` | sell: HSDT 1건, SKYA 1건(전량 2,077,799 SOL), STKE 3건 |
| `holding_net_change` | float | sell이면 음수 |
| `holding_balance` | float | 거래 후 잔고. F6 참고 |
| `transaction_value_usd`, `average_entry_value_usd` | float | **0 → NULL.** 96건 중 44건이 0 |
| `source_url` | str | F7 참고. 빈 문자열 1건 |
| `coin_id` | str | |

코어 기업 거래 건수(전체): DFDV 37, STKE 25, UPXI 12, FWDI 10, KIDZ 5, HSDT 4, SKYA 3.

### 3.2 SOL·시장

**`GET /coins/{id}/market_chart/range?vs_currency=usd&from&to&interval=hourly|daily`**

| 필드 | 형식 | 비고 |
|---|---|---|
| `prices`, `market_caps`, `total_volumes` | `[[ts_ms, float]]` | 오름차순. hourly는 정각 단위, daily는 00:00 UTC |

- SOL 일봉 2020-04-10~ 2,432행, BTC 일봉 2020-01-01~ 2,532행. SOL 첫날의 `market_caps`와 `total_volumes`는 0이다.
- SOL 시간봉 100일 = 2,400행. 마지막 행은 현재 시각까지의 값이며, 확정 전 값일 수 있다.

**`GET /coins/{id}/ohlc/range?vs_currency=usd&from&to&interval=daily|hourly`**: 최상위가 배열인 `[[ts_ms, open, high, low, close]]`. ts는 봉 마감 시각(F15). daily 180일 181행, hourly 7일 169행.

**`GET /coins/solana`**(localization·tickers·community·developer 제외): `market_data`는 47개 키이고 통화별 맵이다(`current_price.usd` 등). 사용 필드는 `current_price.usd`, `market_cap.usd`, `circulating_supply`, `total_supply`, `ath.usd`.

**`GET /global`**: `total_market_cap.usd`, `market_cap_percentage.{btc,sol,...}`, `market_cap_change_percentage_24h_usd`, `fear_and_greed_index.{value,sentiment}`, `updated_at`(ts_s). 현재값만 준다.

**`GET /coins/markets?vs_currency=usd&category=...&per_page=250`**: 행마다 29개 필드(`current_price`, `market_cap`, `total_volume`, `price_change_percentage_{24h,7d,30d}_in_currency`, `last_updated` 등).

| category_id | 행 수 | 용도 |
|---|---:|---|
| `solana-ecosystem` | 250 이상(1페이지) | 생태계 토큰 패널, 생태계 강도 공변량 |
| `xstocks-ecosystem` | 131 | xStock 목록(DFDVx, GLXYx, BTGOx 등) |
| `tokenized-stock` | 250 이상 | 여러 발행사의 토큰화 주식 전체 |

### 3.3 Solana 온체인 (GeckoTerminal 형식)

응답은 JSON:API 형식이다: `data.{id, type, attributes, relationships}`. `id`는 `solana_<address>`다. **숫자는 문자열이다(F13).**

| 엔드포인트 | 형식 | 비고 |
|---|---|---|
| `/onchain/networks/solana/tokens/{mint}` | `attributes.{address, symbol, decimals, price_usd, fdv_usd, market_cap_usd, total_reserve_in_usd, volume_usd.h24, coingecko_coin_id}` | 풀이 없으면 가격 관련 값이 null(HSDTx) |
| `.../tokens/{mint}/pools` | `data[]`(최대 20) `attributes.{address, name, base_token_price_usd, quote_token_price_usd, reserve_in_usd, volume_usd.{m5,h1,h6,h24}, pool_created_at}`, `relationships.dex.data.id` | DFDVx 풀 20개(orca, meteora, raydium). 최대 풀 reserve $17k |
| `.../pools/{pool}/ohlcv/{day\|hour}?currency=usd&token={mint}&limit&before_timestamp` | `data.attributes.ohlcv_list = [[ts_s, o, h, l, c, volume_usd]]` | **내림차순.** 1회 최대 약 183행. `token={mint}`로 가격 기준 토큰을 지정한다 |
| `.../tokens/{mint}/info` | `holders.{count, distribution_percentage, last_updated}`, `gt_score`, `categories`, `websites` | DFDVx 보유자 4,510명, 상위 10명이 98.6% |
| `.../tokens/{mint}/holders_chart` | `data.attributes.token_holders_list = [[ISO8601 str, int]]` | 기본 7일, 약 30분 간격. 다른 엔드포인트와 달리 시각이 ISO 문자열이다 |
| `/onchain/simple/networks/solana/token_price/{mint,...}` | `data.attributes.token_prices = {mint: str \| null}` | 여러 mint를 한 번에 조회. 캐시가 없어 라이브 프록시에 적합하다 |

확인한 주소:

| 토큰 | CoinGecko id | Solana mint | 상태 |
|---|---|---|---|
| DFDVx | `dfdv-xstock` | `Xs2yquAgsHByNzx68WJC55WHjHBvG9JsMB7CWjTLyPy` | 사용 가능. 주요 풀 `BtTEuKWDnujPVUmYe9uhcp7sH9fq1H4enYnDbWdompX6`(Orca DFDVx/SOL, 2025-07-07 생성) |
| HSDTx | `helius-medical-technologies-xstock` | `XsicTFC7G68d74FaYDctWggkKDgkMx8LpNoFNr81TrF` | 풀·가격 없음 |
| dfdvSOL | `dfdv-staked-sol` | `sctmB7GPi5L2Q5G9tUSzXvhZ4YiDMEGcRov9KfArQpx` | 가격 사용 불가(F11). 환율은 stake pool `pyZMBjpWsVjKANAYK5mpNbKiws2krjRPZ2N2UYCSnbP`을 RPC로 읽는다(1.111012). RPC 공급량 1,961,215, CG 집계 공급량 1,849,520 |
| fwdSOL | (CG 미등록) | `cPQPBN7WubB3zyQDpzTK2ormx1BMdAym9xkrYUJsctm` | 가격 사용 불가(F11). 환율은 stake pool `2iZHumJq19hyCYkD3xFoZ6dbiFbJ5nqbwALMdJBYQsJa`을 RPC로 읽는다(1.061580). 메타데이터 이름 "Forward Industries Staked SOL". Sanctum 공개 목록에는 dumSOL로 남아 있음 |
| wSOL | `wrapped-solana` | `So11111111111111111111111111111111111111112` | 기준 가격 |

---

## 4. CoinGecko 밖에서 확인한 것

| 항목 | 결과 |
|---|---|
| yfinance(로컬 macOS) | DFDV·FWDI·UPXI·HSDT·KIDZ의 12/4 종가와 `fast_info.shares`를 받음. GitHub Actions runner에서는 아직 확인하지 않았다 |
| yfinance `Close` | 이후 분할이 모두 반영된 값이다(`auto_adjust=False`여도 분할은 반영, 배당만 제외). 7개 기업 모두 2024년 이후 분할이 있어 ETL에서 실제 거래 가격으로 되돌린다(계획 §5.2) |
| 기업별 12/4 종가 | DFDV $2.13, FWDI $3.30, UPXI $0.421, HSDT $1.45, KIDZ $0.59 |
| SEC EDGAR(`scripts/probe_sec.py`) | 7개 기업 CIK, 부채·우선주·현금 XBRL 태그, 8-K·6-K 제출일. 결과는 `config/companies.yaml`과 계획 §4, §5.3, §5.6 |

---

## 5. 다시 확인할 것

- F1: CoinGecko `m_nav`의 정의. 시가총액 기준과도 EV 기준과도 일관되게 맞지 않는다. 화면에는 "CoinGecko 제공값, 정의 미확인"으로 표시한다.
- F2: `holding_value_in_usd`가 0인 현상이 고쳐지는지 매주 probe로 확인한다.
- `/entities/list`가 250행을 넘으면 페이지네이션이 필요하다(현재 234행).
