# SOL Treasury Company Risk Tracker — 구현 계획

**작성 기준일: 2026-12-07 (월).** 이 문서는 구현 계획이다. 아직 수집기, DB, 대시보드, 모델은 없다. "확인함"은 2026-12-07에 공식 문서나 실제 API 응답으로 확인한 사실이고, "검증 필요"는 Day 1–4에 코드로 확인해야 하는 가정이다.

CoinGecko 응답 형식은 2026-12-07에 Analyst 키로 실측했다(`scripts/probe_coingecko.py`). 결과는 [`coingecko-api-catalog.md`](coingecko-api-catalog.md)에 있으며, 이 문서에서 "F1" 같은 번호는 그 문서의 발견 항목을 가리킨다.

## 0. 요약

| 항목 | 결정 |
|---|---|
| 제품 | SOL을 보유한 상장사(DAT)마다 **원가 대비 여유, mNAV(EV / 보유 SOL 가치), SOL 대비 레버리지(β)** 시계열을 만들고, 리스크 점수와 **SOL 경로 시나리오별 DAT 주가·mNAV 예측**을 보여주는 대시보드 |
| 용도 | Superteam Earn × CoinGecko "Long Tail: Analytics, Data & Media" 트랙 제출(리스팅 예시 주제 4번 "Treasury company risk tracker"와 일치) |
| 마감 | 해커톤은 2026-12-15 23:59 UTC 마감. CoinGecko Analyst 키는 2026-12-12 23:59 UTC까지 신청 |
| Repo | 새 public repo `Basten1209/sol-treasury-risk-tracker` |
| 저장 | **PostgreSQL 단일 DB**. 원본 JSON은 `raw`, 실행 이력은 `ops`, 정규화 데이터·지표·예측은 `core`·`mart`·`ml`에 저장 |
| 배치 에이전트 위치 | **GitHub Actions** cron(CPU runner). 수집 → ETL → SQL 지표 → LightGBM → Chronos-2 → 게시 |
| 서빙 | **Vercel(Next.js)**. 서버 컴포넌트가 PostgreSQL을 **읽기 전용 계정**으로 조회한다. 실시간 SOL·온체인 가격은 서버 라우트가 CoinGecko를 프록시하며, 키는 서버에만 둔다 |
| 운영 DB | Neon PostgreSQL. 로컬은 Docker Compose의 PostgreSQL |
| 모델 수정 1 | mNAV·β·주식 거래량처럼 **타깃(주가)에서 파생된 변수는 미래 공변량으로 넣지 않는다**(past-only). 넣으면 미래 주가가 항등식으로 결정되는 순환 누출이 생긴다 |
| 모델 수정 2 | LightGBM은 **SOL 시장 공변량만** 예측한다(분위 경로). 보유량·주식수는 마지막 값 유지 또는 시나리오로 둔다. 효과는 naive·oracle 비교 백테스트로 보고한다 |
| mNAV 정의 | **EV / 보유 SOL 가치.** EV = 시가총액 + 차입금(전환사채 포함) + 우선주 − 현금·현금성자산. 시가총액 기준 mNAV(`시가총액 / 보유 SOL 가치`)도 함께 저장해 비교한다 (§7) |
| 데이터 수정 | CoinGecko `m_nav`와 `holding_value_in_usd`는 지표 계산에 쓰지 않는다. `m_nav`는 정의를 특정할 수 없고(F1), `holding_value_in_usd`는 2026-09-05부터 0이다(F2). NAV·EV·mNAV는 보유량, SOL 가격, 주가, 주식수, 부채·현금으로 직접 계산한다 |
| 버전 고정 | Chronos-3가 2026-12-06에 공개되어 패키지 최신 버전이 3.x가 되었다 → **`chronos-forecasting>=2.2,<3`** |

---

## 1. 분석 범위

SOL 보유 상장사 4–6개를 중심으로 매입 공시, 장마감 주가, 보유 SOL 가치를 연결한다. 기업별로 mNAV와 원가 대비 여유의 변화를 추적하고, SOL 가격 시나리오에 따라 주가와 mNAV가 얼마나 달라지는지 추정한다.

---

## 2. 해커톤 요구사항 → 설계 대응

리스팅: https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data

| 요구사항 / 심사 기준 | 대응 |
|---|---|
| CoinGecko API가 제품의 핵심 | 트레저리 엔드포인트 5종, SOL 가격·OHLC, Solana 생태계 토큰, 온체인(GeckoTerminal) 풀·토큰 데이터 (§5.1) |
| Solana 사용 필수(온체인 데이터 / 지갑 / 프로그램 중 하나) | **온체인 Solana 데이터**: 토큰화 DAT 주식 DFDVx의 24/7 가격·유동성(P0). DAT 발행 LST(dfdvSOL)의 환율은 Solana RPC로 stake pool 계정을 직접 읽어 구한다(P1) (§5.4) |
| 예시 4번이 요구하는 내용 | 보유 기업 목록, 원가 대비 시가, **매입 내역 전체**, 리스크 점수(원가 아래로 내려가기까지의 하락 여유, 보유자산 대비 밸류에이션) (§7) |
| 기업 시가총액·EV는 "다른 소스" | 주가 EOD 소스 + 발행주식수(SEC EDGAR, yfinance. CoinGecko `amount_per_share` 역산은 비교용) + 부채·우선주·현금(SEC XBRL) (§5.2–5.3) |
| 제출물 | 라이브 앱 링크, public GitHub repo, 3분 이하 데모 영상. README에 설정 방법, `.env.example`, "How CoinGecko API is used", "How Solana is used", 스크린샷 2–4장 |
| 실격 사유 | API 키 커밋, 조작된 결과 → 키는 헤더로만 전송하고 manifest에서 제거. 백테스트·라이브 성능은 측정값만 표시 |
| CoinGecko 표기 | 데이터를 보여주는 모든 화면에 attribution 가이드를 따른 출처 표기 |
| 심사 순서 | Usefulness → CoinGecko data at work → Execution(README만으로 재현 가능) → Solana integration → Design & demo |

---

## 3. 데이터 처리 원칙

- 수집 시각(`fetched_at`)과 시장에서 해당 정보를 알 수 있었던 시각(`available_at`)을 구분한다. 과거 시점의 지표와 예측에는 그때까지 공개된 자료만 사용한다.
- 실행마다 `run_id`로 원본 응답과 처리 이력을 연결해 지표 계산을 재현할 수 있게 한다.
- 발행한 예측을 보존하고 실현값이 들어오면 채점한다. 대시보드에 성능을 표시할 때는 평가 기간과 표본 수도 함께 제시한다.

---

## 4. 대상 기업 (CoinGecko 실조회, 2026-12-07)

`GET /companies/public_treasury/solana` 응답(키 없이 호출해 확인함)에서 추린 상위 기업이다. 보유 SOL 가치를 보유량으로 나누면 SOL 가격은 약 **$61.4**다.

| Ticker | CoinGecko `entity_id` | 보유 SOL | `total_entry_value_usd` | 역할 |
|---|---|---:|---:|---|
| FWDI | `forward-industries` | 8,727,694 | **0 (누락)** | 코어 모델 대상 |
| DFDV | `defi-dev` | 2,600,948 | **0 (누락)** | 코어. xStock(DFDVx)·LST(dfdvSOL) 보유 |
| UPXI | `upexi` | 2,173,204 | 325.3M (현재 133.5M, 원가 대비 −59%) | 코어 |
| HSDT | `solana-company` | 2,064,717 | 455.1M (현재 126.8M, −72%) | 코어 |
| SKYA (구 STSS) | `sharps-technology` | **0** | 403.1M | **사례 연구**: SOL 전량 처분 추정. 생존 편향 방지를 위해 백테스트에 포함 |
| HODL.CN / STKE | `sol-strategies` | 533,040 | 0 (누락) | 선택: 캐나다 상장. 주식수 소스 확인 후 포함 |
| KIDZ | `classover-holdings` | 57,793 | 8.55M | 표시만(규모 작음) |
| GLXY, BTGO, EXOD 등 | – | – | – | 표시만. SOL이 자산의 일부인 사업회사라 mNAV 해석이 다름 |

Analyst 키로 엔티티·보유 차트(`days=max`)·거래내역(전체 페이지)을 받아 확인한 값이다(카탈로그 §3.1). 주가는 yfinance의 12/4 종가다.

| 항목 | DFDV | FWDI | UPXI | HSDT |
|---|---|---|---|---|
| 종가 (12/4) | $2.13 | $3.30 | $0.421 | $1.45 |
| CoinGecko `m_nav` | 0.86 | 0.47 | 1.77 | null |
| 차입금 / 우선주 / 현금 (SEC 10-Q, 기준일) | $121.0M / $11.3M / $11.2M (9/30) | $117.5M / – / $11.0M (6/30) | $220.7M / – / $6.4M (9/30) | 0 / – / $1.1M (9/30) |
| 시가총액 기준 mNAV (종가 × yfinance 주식수 / 보유 가치) | 0.54 | 0.51 | 0.28 | 0.72 |
| **EV 기준 mNAV** | **1.30** | **0.71** | **1.90** | 0.72 |
| CG 역산 주식수 / yfinance 주식수 | 32.6M / 40.05M | 76.3M / 81.4M | 88.2M / 88.9M | 65.1M / 62.9M |
| 엔티티 `average_entry_value_usd` | null | null | $149.71 | $220.44 |
| 거래 건수 / 최초 거래일 | 37 / 2025-04-08 | 10 / 2025-09-15 | 12 / 2025-04-29 | 4 / 2025-09-22 |
| 금액·평균원가가 0인 거래 | 13 / 37 | 7 / 10 | 6 / 12 | 3 / 4 |
| xStock | DFDVx(사용 가능) | 없음 | 없음 | HSDTx(풀·가격 없음) |

- CoinGecko `m_nav`는 시가총액 기준과도, EV 기준과도 일관되게 맞지 않는다. FWDI는 시가총액 기준, UPXI는 EV 기준에 가깝고, DFDV는 어느 쪽과도 다르다(F1). 지표는 자체 계산하고 CG 값은 참고용으로만 저장한다.
- 부채가 큰 기업은 두 mNAV가 크게 다르다. UPXI는 시가총액 기준 0.28, EV 기준 1.90이다. KIDZ는 현금이 시가총액과 부채의 합보다 많아 EV가 음수(약 −$11M)이므로 mNAV를 표시하지 않는다(§10.3).
- FWDI의 관계사 차입금 $105M은 회사 자체 XBRL 태그로 공시되어 SEC companyfacts에 없다. yfinance `totalDebt`와 비교해 발견했고 10-Q 본문에서 확인했다(§5.3).
- 기업별 CIK, XBRL 태그, xStock·LST 주소는 [`config/companies.yaml`](../config/companies.yaml)에 고정했다.
- 누락값은 기업 목록과 거래내역에서 **0**, 엔티티에서 **null**로 온다(F3). `transaction_value_usd`, `average_entry_value_usd`, `total_entry_value_usd`, `m_nav`의 0과 null은 모두 **누락**으로 처리한다.
- SOL 보유 기업 24개는 모두 `symbol`(`FWDI.US` 형식)로 `/entities/list`의 `id`와 1:1로 매핑된다.
- 거래내역 `date`는 대부분 공시일과 같다. URL에서 날짜를 읽을 수 있는 25건 중 22건이 같은 날이다. 늦게 공시된 경우는 3건이다: FWDI 2026-06-30 → 07-01(1일), DFDV 2026-10-19 → 10-26(7일), FWDI 2026-08-03 → 08-12(9일). 늦게 공시되는 경우가 있으므로 as-of 규칙이 필요하다(§5.6).
- FWDI·DFDV는 CoinGecko만으로 평균원가를 알 수 없다 → 공시에서 보완(§5.3).

---

## 5. 데이터 수집

### 5.1 CoinGecko REST (Analyst 키)

- Base URL `https://pro-api.coingecko.com/api/v3`, 헤더 `x-cg-pro-api-key`(확인함). **쿼리스트링 키는 쓰지 않는다**(URL이 로그·manifest에 남음).
- 프로젝트 키의 `/key` 응답은 플랜명 `Other`, 월 500,000크레딧, 분당 500요청이다. 해커톤 키 사용 기한은 **2026-12-31까지**다. 분당 시세 조회는 코인 ID를 묶으면 하루 1,440호출(30일 43,200호출)이다. 백필·배치·재시도는 별도 집계한다.
- 모든 응답은 먼저 PostgreSQL `raw.responses`에 저장한 뒤 ETL한다(§6.2).

| 데이터 | 엔드포인트 | 용도 | 주기 | 주의 |
|---|---|---|---|---|
| SOL 보유 기업 목록 | `/companies/public_treasury/solana` | 유니버스, 총 보유량, 원가 합계 | 매 실행 | `entity_id`가 응답에 없음 → `symbol`로 `/entities/list`와 매핑(24/24 일치 확인, `config/companies.yaml`에 고정). `total_entry_value_usd` 0은 누락 |
| 기업 스냅샷 | `/public_treasury/{entity_id}?holding_amount_change=7d,30d,90d` | `amount`, 평균원가, 미실현손익, `figi`. `m_nav`·`amount_per_share`는 참고값 | 매 실행 | 현재값만 제공 → 매 실행 스냅샷으로 이력 생성. `m_nav`는 정의가 다름(F1), 역산 주식수는 오래된 값(F4). 누락은 null |
| 보유량 이력 | `/public_treasury/{entity_id}/solana/holding_chart?days=max&include_empty_intervals=true` | **검증용.** 일별 보유량 계단 함수 | 매 실행 | 거래내역 `holding_balance`와 같은 값이다(F5). `holding_value_in_usd`는 2026-09-05부터 0이라 쓰지 않는다(F2). `days=max`는 Analyst 이상 |
| 매입 내역 | `/public_treasury/{entity_id}/transaction_history?coin_ids=solana&per_page=250&order=date_asc&page=N` | **보유량 이력의 원천.** 거래일, `buy`/`sell`, 수량, 금액, `holding_balance`, 평균원가, 공시 `source_url` | 매 실행 | 페이지 메타가 없음 → 받은 건수 < `per_page`일 때까지 반복(F9). 잔고가 순변화보다 크게 바뀌는 행이 있음 → 잔고 기준, 차이는 `unattributed_change`(F6). 금액·원가 0은 누락(96건 중 44건) |
| SOL 시간봉 | `/coins/solana/market_chart/range?interval=hourly` | 미국 장마감 시각의 SOL 가격 | 매 실행(최근 3일 재조회) | 요청당 최대 100일(2,400행 확인, 모두 정각). 값이 최대 2일까지 수정됨 |
| SOL·BTC 일봉 | `/coins/{id}/market_chart/range?interval=daily` | LightGBM 학습(2020년부터) | 매 실행(증분) | 00:00 UTC 기준, 전날 값은 00:35 UTC 이후 확정. SOL 2020-04-10~ 2,432행을 1회에 받음 |
| SOL OHLC | `/coins/solana/ohlc/range?interval=daily` | 실현변동성(Parkinson) | 매 실행 | Analyst 이상. 요청당 180일. **ts는 봉 마감 시각**(F15) |
| Solana 생태계 | `/coins/markets?category=solana-ecosystem` | "Solana token price" 패널, 생태계 강도 공변량 | 매 실행 | 카테고리 ID 확인함. 1페이지 250행을 넘으므로 상위 250개만 사용 |
| 시장 전체 | `/global` | 시장 체제 피처(시총, 도미넌스, `fear_and_greed_index`) | 매 실행 | 현재값 → 스냅샷으로 이력화(F16) |

트레저리 엔드포인트는 서버 캐시가 300초다. 5분보다 자주 호출해도 새 값이 나오지 않는다(카탈로그 §1).

#### 가격을 어느 간격으로 모을 수 있나

| 시계열 | 수집 계획 | 확인한 범위 |
|---|---|---|
| SOL 종합 현물가 | (선택) 로컬 수집기 `datrisk collect-spot`이 `/simple/price`를 60초마다 조회. 운영에는 상시 프로세스를 두지 않는다(2026-12-07 결정: VM 없음). 노트북이 켜져 있을 때만 쌓이는 보조 시계열이다 | 운영의 분 단위 SOL 가격은 SOL/USDC 풀 1분봉으로 대신한다. [현재가 API](https://docs.coingecko.com/reference/simple-price) |
| SOL 종합가격 이력 | `/coins/solana/market_chart?vs_currency=usd&days=1`을 12시간마다 호출해 최근 24시간의 약 5분 간격 관측을 누적. 더 오래된 이력은 시간 단위로 백필 | 과거 구간의 명시적 `interval=1m`은 Enterprise 베타(2026-06-01 이후, 요청당 1일), `interval=5m`도 Enterprise 전용(요청당 10일). Analyst의 시간 단위 요청은 최대 100일. [최근 시세](https://docs.coingecko.com/reference/coins-id-market-chart) · [기간 조회](https://docs.coingecko.com/reference/coins-id-market-chart-range) |
| Solana DEX 풀 | SOL/USDC 한 풀과 DAT 관련 풀부터 `/onchain/networks/solana/pools/{pool}/ohlcv/minute`로 1분 OHLCV 수집. `aggregate=1`, `currency=usd`, 대상 토큰 지정 | Analyst는 풀 추적 시작 시점까지 조회 가능(가장 이른 시점은 2021-09). 요청당 최대 1,000봉·6개월. 가장 오래된 봉의 시작 시각에서 1초를 뺀 값을 `before_timestamp`로 넘긴다. 프로젝트 키로 같은 풀의 `ohlcv/second?aggregate=1`도 확인했다. [풀 OHLCV](https://docs.coingecko.com/reference/pool-ohlcv-contract-address) |

12월 7일 프로젝트 키로 직접 확인한 결과는 다음과 같다.

- SOL 현재가와 `last_updated_at`을 수신했다. 최근 24시간(`market_chart?days=1`)은 288개 관측, 중앙 간격 300초였다. 과거 하루를 지정하면 `hourly`는 24개 관측을 반환했고, 같은 기간의 `1m`·`5m` 요청은 모두 HTTP 401이었다.
- SOL/USDC 풀에서 1분봉 100개(중앙 간격 60초)와 1초봉 100개(중앙 간격 1초)를 받았다. 선택한 풀의 최근 7일을 1분봉으로 채우고 SOL/USDC는 최근 1시간의 1초봉도 수집한다. dfdvSOL/SOL은 같은 요청에서 각 4개만 반환했다. 무거래 구간은 비워 두고 마지막 봉의 시각을 표시한다. [SOL/USDC 표본](https://api.geckoterminal.com/api/v2/networks/solana/pools/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE/ohlcv/minute?aggregate=1&limit=100) · [dfdvSOL/SOL 표본](https://api.geckoterminal.com/api/v2/networks/solana/pools/8GihPnBKAMfdhYC33ZMoC5t2L2EezAsUVsScfv5n1abc/ohlcv/minute?aggregate=1&limit=100)

종합가격을 더 촘촘하게 관측하는 확장안은 `CGSimplePrice` WebSocket이다. 공식 문서에 따르면 거래가 활발한 코인은 약 10초까지 갱신 간격이 짧아진다. 실제 SOL 수신 간격과 프로젝트 키의 구독 권한은 연결 후 측정한다. [WebSocket 시세 규격](https://docs.coingecko.com/websocket/cgsimpleprice)

### 5.2 주가 (CoinGecko에 없음 → 외부 소스)

- **어댑터**: `EquityPriceProvider` 인터페이스. 1순위는 `yfinance`(키 불필요, 히스토리 백필), 2순위는 Stooq CSV(또는 키가 필요한 Tiingo·Alpha Vantage). 행마다 `source` 컬럼을 남긴다.
- **검증 필요(Day 1)**: GitHub Actions runner IP에서 yfinance가 차단되는지 확인하고, 차단되면 2순위를 기본으로 전환한다.
- 범위: 코어 티커의 일봉 OHLCV. pivot date 이전 데이터도 받되, **모델 학습은 pivot 이후만 사용**한다. DFDV·UPXI는 2025-04경, FWDI·HSDT는 2025-09경이며, 정확한 날짜는 첫 매입 거래일로 `companies.yaml`에 확정한다.
- 증분: 매 실행마다 최근 10거래일을 재조회해 upsert한다(정정·분할 반영).
- **yfinance의 `Close`는 이후 분할이 모두 반영된 값이다.** 코어·표시 기업 7곳 모두 2024년 이후 분할이 있다(예: KIDZ 역분할 3회, SKYA 1:22와 1:300). 원값으로는 2025-04-07 KIDZ 종가가 $29,400이고 실제 거래가는 $3.92다. ETL은 분할 비율로 이후 분할을 되돌려 **실제 거래 가격**을 저장하고 분할일에 `split_ratio`를 남긴다(마이그레이션 002). 시가총액은 `close × 그날 공시 주식수`, 수익률은 `ln(close_t · split_ratio_t / close_{t−1})`로 계산한다.

### 5.3 발행주식수, 부채, 원가 보완

| 값 | 1순위 | 2순위 | 3순위 |
|---|---|---|---|
| 발행주식수 | SEC `data.sec.gov/api/xbrl/companyfacts/CIK##########.json`의 `dei:EntityCommonStockSharesOutstanding` (as-of = `filed`일) | yfinance `get_shares_full` 주식수 이력(날짜 다음 거래일부터 사용)과 `info.sharesOutstanding` 스냅샷. 같은 날이면 SEC 우선, 날짜가 더 최근이면 최근 값. CoinGecko `amount / amount_per_share`는 비교용(F4) | `core.manual_shares`(8-K·보도자료의 ATM 발행·자사주 매입. `source_url` 필수) |
| 평균 원가 | `core.manual_cost_basis`(10-Q·보도자료 평균 매입가, `source_url` 필수) | CoinGecko 엔티티 `average_entry_value_usd`(현재값 스냅샷) | 금액이 있는 매입의 가중평균 `Σvalue_usd / Σholding_net_change`. **CoinGecko 거래별 `average_entry_value_usd`는 그 거래의 단가이지 누적 평균이 아니다.** 금액이 있는 수량 비율(coverage)이 50% 미만이면 원가 여유를 계산하지 않는다(12/4 기준 UPXI 40%, HSDT 33%, KIDZ 11%) |
| **부채·우선주·현금(EV, P0)** | SEC XBRL companyfacts(10-Q·10-K, as-of = `filed`일). 기업별 태그는 `config/companies.yaml`에 고정했다(2026-12-07 확인). 디지털 자산은 현금에 넣지 않는다. 같은 금액의 파생자산과 상계되는 파생부채(DFDV $225.9M)는 부채에 넣지 않는다 | yfinance `totalDebt`·`totalCash` 스냅샷(현재값만 제공). SEC 합계와 10% 넘게 다르면 10-Q 본문을 확인한다 | `core.manual_balance_sheet`: companyfacts에 없는 회사 자체 태그 항목(FWDI 관계사 차입금 $105M)과 분기 사이의 전환사채 발행·상환. `companies.yaml`의 `manual_balance_sheet`에서 적재하며 `source_url` 필수 |

- SEC는 연락처가 포함된 User-Agent를 요구한다. `SEC_USER_AGENT` 환경변수로 받고 **repo에 하드코딩하지 않는다**. 요청은 초당 10회 이하로 제한한다.
- 주식수는 분기 공시 사이에 ATM 발행·자사주 매입으로 크게 변할 수 있다. 이것이 **가장 큰 데이터 품질 위험**이며, 세 소스 간 차이를 품질 지표로 노출한다.
- 부채도 분기 공시 사이에 전환사채 발행으로 크게 변할 수 있다. 8-K로 확인한 발행·상환은 수동 입력하고, 화면에 부채·현금 기준일을 표시한다. 2026-12-07 기준 최신 대차대조표는 FWDI만 2026-06-30(회계연도 9월 말, FY2026 10-K 미제출)이고 나머지 코어 기업은 2026-09-30이다.
- 부채와 우선주는 대차대조표 장부가를 쓴다. 원금·표시가치와는 차이가 있다. DFDV 전환사채는 원금 $126.05M, 장부가 $121.0M이다. CHAD(Variable Rate Series C Perpetual Preferred, 나스닥 상장, 메자닌 자본)는 표시가치 $15.8M, 장부가 $11.3M이다.
- **SEC companyfacts에는 표준 택소노미 태그만 들어 있다.** 회사가 자체 정의한 태그로 공시한 부채는 빠지므로 yfinance와의 대조가 필요하다. STKE는 IFRS·CAD로 공시하고 최신 값이 2025-12-31이라 EV를 계산하지 않는다.

### 5.4 Solana 온체인 (해커톤 필수 요건)

| 데이터 | 방법 | 의미 |
|---|---|---|
| DAT 토큰화 주식(xStocks) | **DFDVx만 해당**(mint `Xs2yquAgsHByNzx68WJC55WHjHBvG9JsMB7CWjTLyPy`). 온체인 `/tokens/{mint}/pools`로 풀을 고르고 `/pools/{pool}/ohlcv/minute?aggregate=1&token={mint}`로 수집. 백필은 `before_timestamp`로 183일 단위 | **주말·장외 24/7 DFDV 가격** → "주말 implied mNAV"와 나스닥 종가 대비 괴리. 12/4 DFDVx $2.11 vs 종가 $2.13. 유동성이 작아(풀 reserve 합계 $47k, DEX 24시간 거래량 $4.5k) 유동성과 마지막 거래 시각을 함께 표시한다. FWDI·UPXI는 xStock이 없고 HSDTx는 풀이 없다(F10) |
| DAT 발행 LST | **Solana RPC**: `getMultipleAccounts`로 stake pool 계정을 읽어 `total_lamports / pool_token_supply`를 계산한다(P1, `scripts/probe_lst_rpc.py`). 두 pool 모두 Sanctum의 `SanctumSpl` 프로그램(`SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY`)이 소유하고, SPL Stake Pool과 계정 구조가 같다(오프셋 162 `pool_mint`, 258 `total_lamports`, 266 `pool_token_supply`, u64 LE). dfdvSOL pool `pyZMBjpWsVjKANAYK5mpNbKiws2krjRPZ2N2UYCSnbP`, fwdSOL pool `2iZHumJq19hyCYkD3xFoZ6dbiFbJ5nqbwALMdJBYQsJa` | LST/SOL 환율 상승분 = 스테이킹 수익 → 트레저리 수익률 보조 지표. CoinGecko 집계 가격은 10/19 이후 멈춰 있고 DEX 거래가 거의 없어 가격으로는 환율을 구할 수 없다(F11). 2026-12-07(epoch 1107) 환율: dfdvSOL 1.111012, fwdSOL 1.061580. pool의 mint와 공급량이 mint 계정과 일치함을 확인했다. fwdSOL은 토큰 메타데이터 이름이 "Forward Industries Staked SOL"이고 FWDI 10-Q 디지털 자산 항목에 있다. Sanctum 공개 목록에는 같은 mint가 dumSOL로 남아 있다 |
| 홀더 추이(선택) | `/tokens/{mint}/holders_chart`(기본 7일, 약 30분 간격, ISO 시각) + `/tokens/{mint}/info`의 `holders.count` 스냅샷 | 토큰화 주식 보유자 저변. DFDVx 4,510명, 상위 10명이 98.6% |
| 직접 검증(P2) | LST stake pool 잔고와 공시 보유량 비교 | 공시 보유량의 일부를 온체인에서 교차 확인. 12/7 기준 dfdvSOL pool 2,178,934 SOL(DFDV 보유 2,600,948 SOL), fwdSOL pool 979,431 SOL(FWDI 보유 8,727,694 SOL). pool에는 외부 예치도 섞여 있어 하한이 아니라 참고값이다 |

온체인 응답의 숫자는 문자열이고(F13), OHLCV는 내림차순·Unix 초 단위다(F12).

### 5.5 시각 정렬

- **거래일**: NYSE 세션(`exchange_calendars` XNYS) 기준. 기업 지표의 기본 단위다.
- **SOL 가격**: 거래일 *d*의 실제 미국 장마감 직전의 가장 최근 CoinGecko 종합가격 관측(장마감 시각 포함). 원천 간격·시차도 기록하고 1시간보다 오래된 관측은 결측 처리한다. 00:00 UTC 일봉을 쓰면 주가와 3–4시간 어긋나 β가 과소추정된다. `sol_px_usclose`와 `sol_px_utc00`을 모두 저장한다.
- 주말·휴일 SOL 수익률은 직전 거래일 장마감 → 다음 거래일 장마감 구간으로 계산해 주가 수익률과 구간을 맞춘다.

### 5.6 시점(as-of) 규칙: 누출 방지

| 값 | 사용 가능 시각(`available_at`) |
|---|---|
| 보유량·원가(과거 백필) | **공시일 다음 거래일**. 공시일은 아래 순서로 정하고 출처를 `announced_date_source`에 기록한다. ① `source_url`의 `/YYYY/MM/DD/` 파싱(GlobeNewswire만 해당, 96건 중 25건, F7) ② SEC `data.sec.gov/submissions/CIK##########.json`에서 거래일 이후 14일 안에 제출된 첫 8-K(외국 기업은 6-K)의 `filingDate`. 96건 중 65건이 매칭된다. URL 날짜가 있는 24건과 비교하면 16건이 같은 날, 19건이 ±1일 이내다. 8-K가 URL 날짜보다 이른 경우가 1건 있어(매입과 무관한 8-K) ①을 우선한다 ③ 둘 다 없으면 거래일 + 10영업일(관측된 최대 지연 9일). SEC 등록 전인 STKE의 거래 16건이 여기에 해당한다. 공시일 < 거래일이면 품질 오류로 기록 |
| 보유량·원가(라이브) | 수집기가 처음 관측한 `first_seen_at` |
| SEC 주식수 | `filed` 다음 거래일 |
| SEC 부채·우선주·현금 | `filed` 다음 거래일. 수동 입력은 공시일 다음 거래일 |
| CoinGecko `m_nav` 스냅샷(참고용) | `fetched_at` |
| 주가·SOL | 해당 거래일 장마감 이후 |

백테스트와 예측 입력은 `available_at <= 원점 시각`인 값만 쓴다. 이를 위반하면 실패하는 테스트를 둔다.

---

## 6. 저장 설계 — PostgreSQL

### 6.1 원본에서 지표까지

수집기는 API 응답을 `raw`에 JSONB로 보존한다. ETL은 저장된 응답을 다시 읽어 `core`의 기업·시계열 테이블을 채운다. 배치는 SQL로 `mart`의 지표를 계산하고 예측과 평가는 `ml`에 기록한다. 운영과 로컬 개발 모두 같은 SQL 마이그레이션을 사용한다.

구현(12/7, `pipeline/datrisk/`):

- `raw.responses`는 내용이 같은 응답을 한 번만 저장한다(`raw_id` = 출처·경로·파라미터·응답의 SHA-256). 그래서 스냅샷 테이블의 시각은 응답이 아니라 **요청 시각**(`ops.requests.fetched_at`)이다. 같은 값이 다시 와도 그 시점의 관측으로 남는다.
- ETL은 요청 기록을 순서대로 다시 적용하므로 `datrisk etl`로 `core` 전체를 원본에서 다시 만들 수 있다. 파서는 응답 하나를 행으로 바꾸는 순수 함수이고, 적재는 자연키 upsert다.
- 소스 하나가 실패해도 다른 소스는 계속 수집하고, 실행 상태를 `partial`로 남긴다. 429·5xx·네트워크 오류는 지수 백오프로 최대 5회 재시도한다(`Retry-After` 우선).

### 6.2 원본과 실행 이력

| 테이블 | 내용 | 키와 재처리 규칙 |
|---|---|---|
| `raw.responses` | 출처, 엔드포인트, 인증값을 제외한 파라미터, 응답 JSONB, 스키마 버전 | `raw_id`는 출처·경로·정규화된 파라미터·응답 내용의 해시. 동일 응답은 한 번 저장 |
| `ops.runs`, `ops.requests` | 실행별 작업명·git SHA·시작/종료 시각. 요청별 HTTP 상태·수집 시각·오류·응답 참조 | 실행 PK는 `run_id`. 요청은 `(run_id, request_no)`로 식별하고 응답이 있으면 `raw_id`로 연결 |
| `ml.model_runs` | 예측 원점, 모델 버전, 설정 JSONB, 입력 쿼리와 스냅샷 해시, 출력 요약 | 예측 행에서 실행 ID 참조 |
| `raw.disclosures` (P1) | 공시 본문과 파싱 결과 | `source_url`로 조회 |

### 6.3 PostgreSQL 스키마

| 스키마.테이블 | 기본 키 / 제약 | 핵심 컬럼 |
|---|---|---|
| `core.companies` | PK `entity_id`; UNIQUE `ticker`, `cg_symbol` | `cik`, `exchange`, `country`, `figi`, `fiscal_year_end`, `pivot_date`, `xstock_mint`, `xstock_pool`, `lst_mint`, `lst_stake_pool`, `cohort`(core/case/display/optional), `config`(YAML 항목 전체 JSONB). `datrisk load-companies`가 `config/companies.yaml`에서 적재 |
| `core.treasury_company_snapshots` | PK `(coin_id, cg_symbol, fetched_at)` | `/companies/public_treasury/{coin}`의 기업별 보유량·원가·현재 가치. 표시 전용 기업도 포함하므로 `core.companies`를 참조하지 않는다 |
| `core.treasury_transactions` | PK `(entity_id, coin_id, tx_date, holding_balance)` | `type`(buy/sell), `holding_net_change`, `unattributed_change`(잔고 변화 − 순변화, F6), `value_usd NULL`, `avg_entry_usd NULL`, `source_url`, `announced_date`, `announced_date_source`, `available_at`, `raw_id` |
| `core.treasury_snapshots` | PK `(entity_id, coin_id, fetched_at)` | `amount`, `amount_per_share`, `cg_m_nav NULL`(참고용, F1), `cg_nav_per_share`, `avg_entry_usd NULL`, `current_value_usd`, `raw_id` |
| `core.market_snapshots` | PK `fetched_at` | `/global`의 총 시가총액, BTC·SOL 도미넌스, `fear_greed_value`, `raw_id` |
| `core.equity_prices_daily` | PK `(ticker, session_date)` | `open`, `high`, `low`, `close`, `volume`(모두 실제 거래 기준), `split_ratio`, `adj_close`(제공자 조정값, 참고), `source`, `available_at` |
| `core.shares_outstanding` | PK `(ticker, as_of, source)` | `shares`, `filed_at`, `available_at`, `source_url` |
| `core.balance_sheet` | PK `(ticker, as_of, source)` | `debt_total`, `debt_convertible`, `preferred`, `cash`, `xbrl_tags`, `filed_at`, `available_at`, `source_url` |
| `core.manual_cost_basis`, `core.manual_shares`, `core.manual_balance_sheet` | PK `(ticker, as_of)`. `manual_balance_sheet`만 `(ticker, as_of, item, label)` | `value`, `source_url NOT NULL`, `entered_by` |
| `core.coin_prices` | PK `(coin_id, series, source_ts)` | USD 가격, 수집 시각, 원본 ID. `series`로 실시간 스냅샷·5분·시간·일 단위 종합가격을 구분. 시총·24시간 거래량은 제공 시 저장 |
| `core.coin_ohlc_daily` | PK `(coin_id, day)` | `open`, `high`, `low`, `close`. API ts는 봉 마감 시각이므로 `day = ts − 1일`(F15) |
| `core.onchain_ohlcv` | PK `(network, pool_address, token_mint, timeframe, ts)` | `o`, `h`, `l`, `c`, `volume_usd`, `token_mint` |
| `core.lst_exchange_rates` (P1) | PK `(lst_mint, slot)` | `stake_pool`, `epoch`, `total_lamports`, `pool_token_supply`, `rate`, `observed_at`, `raw_id` |
| `mart.features_daily` | PK `(entity_id, session_date)` | §7의 모든 지표 + 품질 플래그 |
| `mart.risk_daily` | PK `(entity_id, session_date)` | 구성요소 점수, 종합 점수, 가중치 버전 |
| `ml.cov_forecasts` | UNIQUE `(origin, variable, horizon, model_ver)` | `q05…q95` |
| `ml.dat_forecasts` | UNIQUE `(origin, ticker, horizon, scenario, model_ver)` | 로그 주가 분위, mNAV 분위, SOL 시나리오 값 |
| `ml.forecast_scores` | PK = 예측 키 | 실현값, pinball loss, 구간 포함 여부 |
| `ml.backtest_metrics` | PK `(eval_id, variant, ticker, horizon)` | WQL, MASE, coverage, n |
| `ops.runs`, `ops.source_freshness`, `ops.builds`, `ops.schema_migrations` | – | 실행 상태, 소스별 최신 시각, 게시 이력 |

다음 SQL로 롤링 β를 계산하고 장마감 시점의 보유량을 조회한다.

```sql
-- 롤링 60거래일 β: 윈도 함수로 쓰는 집계 regr_slope
SELECT entity_id, session_date,
       regr_slope(r_px, r_sol) OVER w AS beta_60,
       corr(r_px, r_sol)       OVER w AS corr_60
FROM mart.returns_daily
WINDOW w AS (PARTITION BY entity_id ORDER BY session_date
             ROWS BETWEEN 59 PRECEDING AND CURRENT ROW);

-- as-of 조인: 장마감 시점에 이미 공시된 최신 보유량
SELECT d.entity_id, d.session_date, h.holding_balance
FROM mart.sessions d
LEFT JOIN LATERAL (
  SELECT holding_balance FROM core.treasury_transactions t
  WHERE t.entity_id = d.entity_id AND t.available_at <= d.session_close_utc
  ORDER BY t.available_at DESC, t.tx_date DESC LIMIT 1
) h ON true;
```

### 6.4 호스팅, 권한, 백업, 마이그레이션

| 항목 | 결정 |
|---|---|
| 운영 | Neon PostgreSQL Free(Vercel Storage로 생성한 Vercel 관리 조직, PostgreSQL 18.7, us-east-1. 2026-12-07 초기화: 마이그레이션 001–004, 백필 요청 111건 실패 0건, 빌드·예측·백테스트 완료. CI도 18, 로컬 docker는 17). 2026-12 기준 프로젝트당 저장 1GB, 컴퓨트 월 100 CU-시간, 5분 유휴 시 정지. 컴퓨트가 계속 깨어 있으면 약 180 CU-시간이므로, DB를 매분 깨우는 작업을 두지 않는다 |
| 로컬 | `docker compose up -d --wait`로 PostgreSQL 실행(`postgres:17.12-alpine`). 운영(Neon)은 18이고 CI가 18에서 같은 마이그레이션과 테스트를 돌리므로 둘 다 검증된다. README 재현 경로 |
| 계정 | 수집·배치는 `pipeline_rw`, 대시보드는 게시용 뷰와 필요한 정규화 테이블에 SELECT 권한만 가진 `dashboard_ro`를 사용 |
| 마이그레이션 | `db/migrations/NNN_*.sql`, `datrisk migrate`가 파일마다 한 트랜잭션으로 적용하고 `ops.schema_migrations`에 SHA-256과 함께 기록한다. 이미 적용한 파일이 바뀌면 실패한다. 001(12/7)은 `raw`·`ops`·`core` 테이블, 002(12/7)는 주가 분할 처리(§5.2), `mart`는 003(12/9), `ml`은 004(12/11) |
| 백업 | 주간 job: `pg_dump` → Actions artifact(보존 30일). `pg_dump`는 서버와 같은 메이저 버전이어야 하므로 `postgres:18.3-alpine` 이미지를 쓴다. Neon 자체 복구 기능은 보조 |
| 키 위생 | `.env`는 `.gitignore`. GitHub push protection 활성화. manifest·원본 문서에 키 없음 |

### 6.5 예상 규모(초기)

| 데이터 | 행 수(대략) |
|---|---:|
| SOL 분당 시세 / 풀 1분봉 | 각각 하루 최대 1,440행(풀당, 무거래 분 제외) |
| SOL/USDC 1초봉 | 시간당 최대 3,600행. 첫날 실제 테이블·인덱스·JSONB 용량을 측정해 보존 기간 결정 |
| SOL 시간봉 2025-01~ | 약 17k |
| SOL·BTC 일봉 2020~ | 약 5k |
| 코어 주가 일봉(pivot 이전 포함) | 수천 |
| 트레저리 거래(코어) | 100 미만 |
| 원본 문서 | 실행당 수십 건(내용이 같으면 중복 저장하지 않음) |

**코어 범위만으로는 대규모가 아니다.** 초기 백필 후 테이블별 행 수와 용량을 측정한다. P1에서 BTC·ETH·SOL 전체 트레저리 엔티티(`/entities/list` 기준 수백 개 기업)의 스냅샷·거래내역과 Solana 온체인 풀 OHLCV를 수집해 비교 패널("SOL DAT vs BTC DAT mNAV")을 만들면 규모와 유용성을 함께 키울 수 있다.

---

## 7. 지표(시계열) 정의 — `mart.features_daily`

회사 *i*, 거래일 *d*. *S* = 미국 장마감 SOL 가격, *H* = as-of 보유 SOL, *N* = as-of 발행주식수, *P* = 주가 종가, *C* = 평균 매입 단가(USD/SOL), *D* = as-of 차입금, *Pf* = as-of 우선주, *K* = as-of 현금·현금성자산.

| 지표 | 식 | 해석 |
|---|---|---|
| NAV | `H × S` | SOL 보유분 가치 |
| 시가총액 | `P × N` | |
| EV | `P·N + D + Pf − K` | 기업가치. 현금이 시가총액과 부채의 합보다 많으면 음수가 될 수 있다 |
| **mNAV** | `EV / (H·S)` | 기본 지표. 1 초과면 프리미엄, 1 미만이면 디스카운트. EV ≤ 0이거나 부채·현금 값이 없으면 계산하지 않는다. CoinGecko `m_nav`는 정의를 특정할 수 없어(F1) 참고값으로만 표시 |
| 시가총액 기준 mNAV | `P·N / (H·S)` | 보조 지표. mNAV와의 차이 `(D + Pf − K) / (H·S)`는 순부채가 보유 SOL 가치에서 차지하는 비율이다 |
| SOL/주 | `H / N` | 희석·매입이 주주에게 accretive한지 |
| 레버리지 β (30·60·90일) | `Cov(r_P, r_S) / Var(r_S)`, 로그수익률, 장마감 정렬 | "SOL 대비 몇 배 레버리지처럼 움직였나". mNAV가 일정하면 이론값 1이고, 1 초과분은 프리미엄의 경기순응성 |
| 하방 β | `r_S < 0`인 날만으로 추정한 β | 하락장 증폭 |
| 변동성 비율 | `σ(r_P) / σ(r_S)` | β 보조 지표 |
| 원가 여유 | `1 − C / S` | 양수: SOL이 그만큼 하락해야 원가에 닿음. 음수: 원가 회복에 `C/S − 1` 상승 필요(리스팅 요구 지표) |
| 리스크 구간(v1) | 구성요소마다 `mart.band_score(x, good, bad)`: 원가 여유 +50% → 0, −75% → 100 / max(β60, 하방 β60) 1 → 0, 3 → 100 / `|ln mNAV|` 0 → 0, ln 3 → 100 / SOL/주 63일 변화 +10% → 0, −20% → 100 | 사용할 수 있는 구성요소만 가중평균한다. SOL 보유량이 0이면 점수를 매기지 않는다 |
| 미실현 손익률 | `S / C − 1` | 보유 토큰 수익률 |
| 희석 속도 | `ln(N_d / N_{d−63})` | 분기 단위 주식수 증가 |
| 매입 강도 | `ln(H_d / H_{d−63})` | 분기 단위 SOL 증가 |
| 스테이킹 수익(보조) | LST/SOL 환율 30일 변화 연율화 | 온체인 |

**리스크 점수(0–100)**: 구성요소마다 **고정된, 문서화한 구간**으로 0–100 점수를 매기고 가중평균한다. 회사 수가 적어 횡단면 백분위는 불안정하므로 쓰지 않는다.

| 구성요소 | 가중치(초안) | 위험이 높은 경우 |
|---|---:|---|
| 원가 여유 | 30% | 원가 아래(음수)이고 회복 필요 상승률이 큼 |
| 레버리지(60일 β, 하방 β) | 25% | SOL 하락 시 낙폭 증폭 |
| mNAV 괴리 | 15% | 큰 프리미엄 → 압축 위험. 깊은 디스카운트 → 매도·희석 압력 |
| 희석 vs 매입 | 15% | SOL/주 감소 추세 |
| 예측 하방 | 15% | 20거래일 예측에서 mNAV < 0.8 또는 주가 −20% 이하의 분위 위치 |

화면에는 종합 점수와 **구성요소를 항상 함께** 표시하고, 보정된 확률이 아닌 휴리스틱이라고 명시한다.

> 2026-12-07 갱신: v1 점수는 이후 20거래일 최대 낙폭과 반대로 움직였다(ρ +0.25). v2 변형과 검증 규칙, 결과는 [`analysis-plan.md`](analysis-plan.md) §0.1과 C에 있다. 현재 대시보드는 검증을 통과한 종합 점수가 없어 종합 점수를 표시하지 않는다.

---

## 8. 예측 파이프라인

### 8.1 변수 역할 (가장 중요한 설계 결정)

Chronos-2는 `df`와 `future_df`에 **모두** 있는 컬럼을 known-future 공변량으로, `df`에만 있는 컬럼을 past-only 공변량으로 처리한다(공식 노트북 확인).

| 역할 | 변수 | 미래값 |
|---|---|---|
| **타깃** | `log(P)` | Chronos-2 |
| **past-only** | mNAV, 60일 β, 하방 β, 주가 실현변동성, 주식 거래량(log), xStock 괴리(DFDV만) | 넣지 않는다. 모두 P의 함수라서, 미래 mNAV·SOL·H·N·순부채를 주면 `P = (mNAV·H·S − D − Pf + K) / N`로 결정된다 → Chronos-2가 LightGBM의 mNAV 예측을 되풀이할 뿐이다 |
| **known-future: SOL 시장** | `log(S)`, SOL 20일 실현변동성 | **LightGBM 분위 예측**(§8.2) 또는 고정 스트레스 시나리오 |
| **past-only: Solana 네트워크 활동** (2026-12-07 추가) | DefiLlama DEX 거래량·체인 수수료(7일 평균), 스테이블코인 공급 | 넣지 않는다. 백테스트에서 오차를 줄일 때만 운영에 쓴다(현재 미사용, [`analysis-plan.md`](analysis-plan.md) §0.1 I) |
| **known-future: SOL 파생** | 원가 여유 `1 − C/S`, 미실현 손익률 | SOL 경로와 마지막 C로 결정론적 계산 |
| **known-future: 기업 상태** | SOL/주 `H/N`, 평균원가 `C` | 마지막 값 유지. 공시 이벤트로 바뀌는 계단 함수이고 이벤트가 수십 건뿐이라 LightGBM으로 예측하기 어렵다. "추가 매입 X SOL"은 시나리오 옵션 |

### 8.2 Stage A — LightGBM: SOL 공변량 예측

- **학습 데이터**: SOL·BTC 일봉(2020–현재, 2,000일 이상). DAT 이력(약 400거래일)보다 훨씬 길다.
- **타깃**: `ln(S_{t+h}/S_t)`, h ∈ {1…20} 거래일. 직접 다중 horizon 방식으로, horizon을 피처로 넣은 단일 모델이다. 목적함수 `quantile`, α ∈ {0.1, 0.5, 0.9}. 미래 20일 실현변동성은 별도 모델로 예측한다.
- **피처**: SOL 수익률 lag(1·3·7·14·30), 실현변동성(7·30, Parkinson), 90일 고점 대비 낙폭, BTC 수익률, SOL/BTC, 거래량 z-score, Solana 생태계 시총 변화, 글로벌 시총 도미넌스.
- **검증**: expanding-window 시계열 CV, gap = h. 기준선은 **랜덤워크(수익률 0, 과거 변동성)**. 중앙값 예측이 랜덤워크를 이기지 못하면 중앙 경로는 0 drift로 두고, LightGBM은 **분위 폭에만** 사용한다. 결과는 문서에 기록한다.
- **경로**: `S_{t+h}^{(q)} = S_t · exp(q̂_h)`로 q10·q50·q90 세 경로를 만든다. 표본 경로가 아니라 **분위 시나리오**로 표기한다.

### 8.3 Stage B — Chronos-2: DAT 주가 예측

```python
# chronos-forecasting>=2.2,<3  (2026-12-06 Chronos-3 공개로 최신 버전이 3.x)
from chronos import Chronos2Pipeline
pipe = Chronos2Pipeline.from_pretrained("amazon/chronos-2", device_map="cpu")  # 120M. 경량: autogluon/chronos-2-small(28M)

pred = pipe.predict_df(
    context_df,               # item_id=ticker, timestamp=영업일, log_px, past-only 컬럼, known-future 컬럼(과거 실현값)
    future_df=future_df,      # item_id, timestamp(다음 20영업일), known-future 컬럼만 (시나리오별 생성)
    id_column="item_id", timestamp_column="timestamp", target="log_px",
    prediction_length=20,
    quantile_levels=[0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95],
)
```

- **빈도**: 불규칙 timestamp 처리 방법이 문서에 없다. 영업일(`B`)로 재색인하고 휴일 행은 타깃·past 공변량을 NaN으로 둔다(논문상 context NaN은 마스킹된다). **Day 4에 작은 테스트로 검증한다.**
- **context**: pivot 이후만 사용(약 300–420거래일. 최대 8192).
- **실행 단위**: 시나리오 하나 × 코어 기업 전체를 `predict_df` 한 번으로. cross-learning 옵션 노출 여부는 문서에 없으므로 기본값을 쓴다.
- **시나리오 그리드**: (a) LightGBM q10·q50·q90 SOL 경로 3개, (b) 고정 스트레스: 20거래일 동안 SOL −40·−20·−10·0·+10·+20·+40%까지의 선형 로그 경로 7개.
- **fine-tuning**: MVP 범위 밖(zero-shot).

### 8.4 프리미엄(mNAV) 예측으로 변환

시나리오가 SOL 경로를 고정하고 N·D·Pf·K는 마지막 값을 유지하므로 `mNAV_h = (exp(log_px_h)·N + D + Pf − K) / (H · S_h^{scenario})`는 주가에 대해 단조 증가한다. 따라서 **같은 시나리오 안에서는 주가 분위를 그대로 mNAV 분위로 변환할 수 있다.**

- 기본 시나리오(LightGBM 중앙 SOL 경로)의 주가·mNAV 팬차트(20거래일)
- 스트레스 매트릭스: 기업 × SOL 시나리오 → 예상 주가 변화율, 예상 mNAV, "mNAV < 1" 분위 위치
- 한 줄 요약: "SOL이 X% 하락하면 이 기업 주가는 중앙값 기준 Y% 하락하고 프리미엄은 Z로 압축"

### 8.5 평가

- **롤링 원점 백테스트**: 최근 26주, 주 1회 원점, h = 5·10·20, 원점 시점 as-of 데이터만 사용.
- **비교군**: ① 랜덤워크 ② Chronos-2 단변량 ③ + past-only 공변량 ④ + LightGBM SOL 미래 공변량(제안 모델) ⑤ **oracle**(실현된 SOL 경로를 미래 공변량으로 준 상한).
- ⑤와 ④의 차이 = "SOL을 모르는 비용". 이 값을 화면에 그대로 보여주는 것이 가장 정직한 인사이트이고, 조건부(시나리오) 예측이 필요한 이유도 이것으로 설명된다.
- **지표**: 로그 주가의 WQL/CRPS, MASE, 80% 구간 커버리지, mNAV 변화 방향 적중률, 기업별 표본 수.
- **라이브**: 첫 배포일부터 매 영업일 예측을 append-only로 저장하고, 실현값이 생기면 `ml.forecast_scores`에 채점을 추가한다. 심사 시점(12/22)에는 라이브 표본이 1–2주뿐이므로 백테스트와 분리해 표기한다.

---

## 9. 에이전트(실행 주체)와 실행 위치

```mermaid
flowchart LR
  subgraph GH["GitHub Actions (cron, ubuntu CPU)"]
    I["ingest<br/>CoinGecko · 주가 · SEC · 온체인"] --> E["ETL<br/>문서 → 관계형 · as-of"]
    E --> T["SQL mart<br/>지표 · 리스크"]
    T --> F["forecast<br/>LightGBM → Chronos-2 · 시나리오"]
    F --> Q["quality gate → publish"]
  end
  CG[(CoinGecko Pro API)] --> I
  CG -. "선택: 로컬 60초 시세" .-> S["로컬 수집기 (노트북)"]
  S --> PG
  EQ[(주가 EOD)] --> I
  SEC[(SEC EDGAR)] --> I
  I -- "원본 응답 · 실행 기록" --> PG[("Neon PostgreSQL<br/>raw · core · mart · ml · ops")]
  PG -- "원본 JSONB" --> E
  E -- "정규화 시계열" --> PG
  T --> PG
  F -- "예측 · 모델 실행 기록" --> PG
  PG -- "읽기 전용 계정" --> V["Vercel · Next.js 대시보드"]
  CG -- "서버 라우트 프록시 (60초 캐시)<br/>SOL · xStock · LST 현재가" --> V
  V --> U["사용자"]
```

| 구성요소 | 실행 위치 | 트리거 | 비밀값 |
|---|---|---|---|
| 배치 에이전트(`datrisk` CLI) | GitHub Actions `ubuntu-latest` | cron + `workflow_dispatch` | `COINGECKO_API_KEY`, `SEC_USER_AGENT`, `DATABASE_URL`(pipeline_rw) (GitHub Secrets) |
| 분당 시세 수집기(선택) | 로컬 Docker Compose(`--profile collector`). 운영에는 두지 않는다. GCP VM 스크립트(`deploy/gcp/`)는 필요할 때를 위해 남겨 둔다 | 60초마다 조회, 10분마다 기록 | CoinGecko 키, `DATABASE_URL` |
| 정규화·지표·예측 | Neon PostgreSQL | 배치가 기록 | – |
| 대시보드 | Vercel (Next.js App Router, 서버 컴포넌트) | 요청 시 렌더링, `revalidate: 300` | `DATABASE_URL_READONLY`(dashboard_ro), `COINGECKO_API_KEY` (서버 전용) |
| 실시간 가격 | Vercel 서버 라우트 `/api/live` | 브라우저 요청, 60초 캐시 | 위와 동일. 브라우저에는 키를 전달하지 않음 |
| 로컬 개발 | 개발자 PC + Docker Compose | `uv run datrisk ...`, `npm run dev`(`web/`) | `.env`(커밋 금지) |

**GitHub Actions 세부 설정**

- `concurrency: { group: datrisk-pipeline, cancel-in-progress: false }`, `timeout-minutes: 30`.
- 캐시: `uv` 캐시와 Hugging Face 모델 캐시(`~/.cache/huggingface`, 키 = 모델 revision).
- 실패 정책: ingest 일부 실패 시 해당 소스만 stale로 표시하고 계속한다. 품질 게이트 실패 시에는 mart·예측을 갱신하지 않고 `ops.builds`에 실패를 기록한 뒤 workflow를 실패 처리한다(GitHub 알림).
- 백테스트는 주 1회 별도 job으로 돌린다.
- CoinGecko MCP·Agent Skill(`claude mcp add --transport http coingecko https://mcp.pro-api.coingecko.com/mcp`)은 **개발 보조용이며 런타임 의존성이 아니다.**

---

## 10. 업데이트 정책

### 10.1 스케줄 (UTC, 12월은 EST라 장마감 21:00 UTC)

| Cron | 이름 | 내용 |
|---|---|---|
| 로컬 (선택, 60초) | **spot** | 노트북에서 SOL 종합가격을 조회해 스풀 파일에 쌓았다가 10분마다 기록한다. 운영에서는 crypto-refresh의 5분 시계열과 pool-minute의 SOL/USDC 1분봉이 분 단위 가격을 대신한다 |
| `7 * * * *` | **pool-minute** | 매시간 풀별로 완료된 1분봉을 이전 수집 시각까지 겹쳐 조회하고 upsert. 첫 백필은 최근 7일. SOL/USDC는 같은 배치에서 직전 1시간의 완료된 1초봉도 페이지 단위로 조회 |
| `30 22 * * 1-5` | **daily-close** | 전체: ingest → ETL → SQL mart → 리스크 → LightGBM 추론 → Chronos-2(시나리오 그리드) → 채점 → publish. 예측 원점 = 당일 거래일 |
| `15 1,13 * * *` | **crypto-refresh** | 주말 포함 하루 2회: SOL 최근 24시간의 5분 가격, 트레저리 스냅샷·거래내역, SOL, 온체인. 주가는 직전 종가를 유지하고 `equity_stale`로 표시. **새 매입 공시 감지** 시 이벤트로 기록. 예측은 다시 만들지 않음 |
| `0 3 * * 0` | **weekly** | SEC companyfacts(주식수·부채·우선주·현금)와 submissions(8-K 목록) 갱신, LightGBM 재학습(모델 버전 증가), 백테스트, `pg_dump` 백업 |
| 수동 | **backfill** | 전체 이력: `days=max`, 거래내역 전체 페이지, SOL 시간봉 2025-01부터 100일 단위, 주가는 pivot 이전 포함 |

서머타임(EDT)에는 장마감이 20:00 UTC다. cron은 그대로 두고, 코드가 거래일별 장마감 시각을 캘린더로 계산한다.

### 10.2 증분, 멱등성, 게시

- 모든 실행에는 `run_id`(UUID)와 `as_of` 거래일이 붙는다.
- `core` 테이블은 자연키로 `INSERT … ON CONFLICT DO UPDATE` 한다. 같은 실행을 반복해도 결과가 같다.
- 예측 테이블은 append-only다. UNIQUE 키 + `ON CONFLICT DO NOTHING`이며, 이미 발행한 예측은 수정하지 않는다.
- 재조회 창: SOL 시간봉 최근 3일, 주가 최근 10거래일, 트레저리 거래내역 전체(건수가 작음).
- 거래내역에 새 행이 생기면 해당 날짜 이후의 보유량·원가·mart를 재계산한다. 과거 예측의 입력은 `ml.model_runs`의 스냅샷 해시로 보존된다.
- **게시는 하나의 PostgreSQL 트랜잭션**으로 한다. mart 갱신, 예측 insert, `ops.builds`(status = published, 소스별 최신 시각)를 함께 커밋해 대시보드가 중간 상태를 보지 않게 한다.

### 10.3 품질 게이트

| 검사 | 실패 시 |
|---|---|
| SOL 최신 시각 2시간 이내 | 전체 게시 중단 |
| 코어 기업 주가가 최근 거래일까지 있음 | 해당 기업 stale, 예측 생략 |
| 보유량 ≥ 0, 주식수 존재, 부채·현금 기준일이 최근 2개 분기 이내, mNAV ∈ [0.05, 20] | 해당 기업 제외, 사유 표시 |
| EV ≤ 0 | mNAV 미표시, "EV ≤ 0(현금 > 시가총액 + 부채)" 표시. 시가총액 기준 mNAV는 표시 |
| 자체 mNAV와 CoinGecko `m_nav` 차이 | 기록만 한다. CoinGecko 값은 정의가 달라(F1) 경고 기준으로 쓰지 않는다 |
| 거래내역 잔고와 `holding_chart`의 불일치, `unattributed_change` ≠ 0 | 경고 배지. 거래내역 잔고를 기준으로 계산 |
| 주식수 소스 간 차이 > 10% | 경고 배지와 소스별 값 표시 |
| xStock 풀 reserve < $5k 또는 마지막 거래 > 24시간 전 | 해당 시점의 주말 implied mNAV 미표시 |
| 예측 분위 단조성, NaN 없음 | 예측 미게시 |

### 10.4 키 만료 후 (2027-01-01~)

Analyst 접근은 2026-12-31에 끝난다. Demo로 내려가면 `holding_chart`는 최대 365일, 거래내역은 1페이지, `ohlc/range`는 사용할 수 없다. 클라이언트는 `COINGECKO_PLAN=pro|demo`로 base URL과 헤더를 바꾸고, 이미 저장한 이력에 증분만 붙인다. **12/31 이전에 전체 백필을 끝내 둔다.** OHLC 기반 변동성은 시간봉 종가 기반으로 대체한다.

---

## 11. 대시보드 (Next.js)

| 화면 | 내용 | 조회 |
|---|---|---|
| **Overview** | 현재 SOL 가격(라이브), 상장사 총 보유 SOL, 리스크 테이블(보유량, 평균원가, 원가 여유, mNAV, β60, 희석, 리스크 점수, 20일 기본 시나리오 mNAV 중앙값, 스파크라인) | `mart.risk_daily`, `ml.dat_forecasts`, `/api/live` |
| **Company** | 주가 vs NAV/주, mNAV 이력(EV 기준·시가총액 기준), EV 구성(시가총액·부채·현금과 기준일), 보유량 계단 차트와 **매입 마커**(클릭 시 공시 `source_url`), SOL 가격 vs 평균원가선, 롤링 β, 예측 팬차트(주가·mNAV), **SOL 시나리오 슬라이더**(사전 계산된 그리드) | `mart.features_daily`, `core.treasury_transactions`, `ml.dat_forecasts` |
| **Stress test** | 기업 × SOL 시나리오 매트릭스 | `ml.dat_forecasts` |
| **Onchain (Solana)** | DFDVx 24/7 가격 vs 나스닥 종가(주말 괴리, 풀 유동성 함께 표시), LST/SOL 환율(RPC, P1), Solana 생태계 토큰 가격 | `core.onchain_ohlcv`, `/api/live` |
| **Methodology & Track record** | 지표 정의, 리스크 가중치, 비교군 백테스트(oracle 포함), 라이브 채점, 데이터 품질과 소스별 최신 시각 | `ml.backtest_metrics`, `ml.forecast_scores`, `ops.builds` |

- 모든 화면 하단에 CoinGecko 출처 표기와 "not financial advice" 문구를 둔다.
- 차트: 처음에는 TradingView `lightweight-charts`를 썼고, 2026-12-08부터 페이지 색 변수를 그대로 쓰는 자체 SVG 컴포넌트(`web/src/components/chart.tsx`, `static-charts.tsx`)로 바꿨다. 예측 구간 띠, 끝값 라벨, 표 안 공유축 차트, 다크 모드 전환이 이유다.
- DB 접근은 서버 컴포넌트에서만 한다(`dashboard_ro`). 클라이언트 번들에는 연결 문자열이나 키가 들어가지 않는다.

---

## 12. 해커톤 제출 일정 (12/15 마감)

| 날짜 | 작업 | 완료 기준 |
|---|---|---|
| **12/7 (월)** | 프로젝트 키로 수집기 연결 확인. 새 repo 골격(`pipeline/`, `web/`, `db/migrations/`, `docker-compose.yml`, `.env.example`). Neon·로컬 PostgreSQL 설정. `companies.yaml` 확정(entity_id·ticker·CIK·pivot date·부채/현금 XBRL 태그). **GitHub runner에서 주가 소스 접근 테스트** | 모든 소스에서 실제 응답 1회 수신, 로컬·운영 DB 접속 |
| **12/8 (화)** | ingest 클라이언트(재시도·레이트리밋), 원본 응답·실행 기록 저장(§6.1), 마이그레이션 001, 원본 → `core` ETL, 분당 시세 수집 시작 및 풀 1분봉 백필 | `core` 테이블 행 수·기간 리포트 |
| **12/9 (수)** | as-of 규칙, SQL mart(지표·β·리스크), 품질 게이트, 게시 트랜잭션. **GitHub Actions 첫 가동** | 화요일 장마감 데이터 자동 반영 |
| **12/10 (목)** | Next.js Overview·Company, `/api/live`, Vercel 배포(읽기 전용 계정), CoinGecko attribution | 공개 URL에서 실데이터와 SOL 종합 시세·풀 1분봉의 출처/간격 표시 |
| **12/11 (금)** | LightGBM SOL 분위 모델, Chronos-2 예측·시나리오 그리드, mNAV 변환. **첫 라이브 예측 기록**(장마감 후) | `ml.dat_forecasts` 첫 행 |
| **12/12 (토)** | 기업 한 곳의 매입 공시와 대시보드 지표 대조. 비교군 백테스트 결과 검증 | 공시 출처에서 지표를 재현하고 평가 기간·표본 수 표시 |
| **12/13 (일)** | SOL/USDC와 DAT 관련 풀을 온체인 패널에 연결하고 무거래 구간 표시 확인 | 풀별 가격·거래량·마지막 관측 시각 확인 |
| **12/14 (월)** | 온체인 패널과 예측·스트레스 UI 검증, README(설정, `.env.example`, How CoinGecko/Solana is used, 스크린샷), 3분 데모 영상. 월요일 장마감 run 검증 | 온체인 데이터 시연, 새 클론에서 실행 성공, 영상 준비 |
| **12/15 (화)** | 버퍼, **12:00 UTC까지 제출**(마감 23:59 UTC) | 제출 완료 |

**진행 상황(2026-12-07)**: 12/7–12/13 항목을 로컬에서 끝까지 구현했다. 수집과 ETL, as-of 규칙, SQL 지표와 리스크(`datrisk build`), LightGBM SOL 분위 모델과 Chronos-2 시나리오 예측(`datrisk forecast`, 단계별 별도 프로세스), 백테스트(`datrisk backtest`: 20거래일 WQL oracle 0.0366, 랜덤워크 0.0627, SOL 보합 가정 0.0824), 대시보드 전 화면(Overview, Company, Stress test, Onchain, Methodology)과 GitHub Actions 워크플로를 만들었다. LightGBM은 교차검증에서 세 분위 모두 랜덤워크에 져서 SOL 경로는 랜덤워크로 생성된다(대시보드에 공개). 같은 날 운영 배포도 마쳤다: Neon 초기화, GitHub 비밀값 3개와 푸시로 Actions 예약 가동, Vercel 배포(https://sol-treasury-risk-tracker.vercel.app, 루트 `web`, 리전 iad1). runner 수동 실행으로 확인한 것: daily-close(요청 51건, yfinance·CoinGecko·Solana RPC 정상), weekly(SEC 14건 실패 0건, runner CPU에서 Chronos-2 백테스트가 로컬과 같은 수치, HF 모델 캐시 448MB 저장, `pg_dump` 백업 5.2MB). runner에서 새 원점의 예측이 처음 생성되는 것은 12/7 22:30 UTC daily-close다. 남은 일은 3분 데모 영상과 제출이다. 게시 지표의 진단과 분석 고도화 계획(리스크 점수 v2, 재무 레버리지, XBRL 원가, 주말 신호)은 [`analysis-plan.md`](analysis-plan.md)에 있다. 같은 날 그 계획의 해커톤 전 항목(A·B·C·F·G·K)을 구현해 운영에 반영했다(결과는 그 문서 §0.1).

**범위 축소 순서**: P2(RPC 보유량 교차 검증, 홀더 차트, fine-tuning, LLM 노트)부터 제외한다. 다음은 P1(스트레스 그리드 7 → 3개, 백테스트 원점 26 → 12, 전체 엔티티 확장은 해커톤 이후)이다. **해커톤 P0(수집, 원본·정규화 데이터 적재, 지표·리스크, 기본 시나리오 예측, 온체인 패널 1개 이상, Actions 자동 갱신, README·영상)은 유지한다.**

---

## 13. 위험 요소

| 위험 | 영향 | 대응 |
|---|---|---|
| 주식수 이력 부정확(ATM, 자사주 매입) | mNAV 오차 | 3중 소스 + 차이 노출 + 수동 입력 |
| 원가 누락(FWDI, DFDV 등) | 원가 여유 계산 불가 | 거래내역 평균원가 → 10-Q 수동. 없으면 "N/A"로 표시하고 추정하지 않음 |
| DAT 이력이 짧음(약 1.5년) | 예측 불확실성 큼 | Chronos-2 zero-shot, SOL은 장기 이력, 표본 수 표시 |
| SOL 예측력 부족 | 기본 시나리오가 랜덤워크 수준 | 시나리오 조건부 예측을 주 기능으로 두고 oracle 대비 차이를 공개 |
| yfinance 차단 | 일일 갱신 실패 | 어댑터 2순위로 자동 전환 |
| 생존 편향(SKYA 등) | 백테스트 과대평가 | 이탈 기업 포함, 이탈 이후 제외 사유 표시 |
| 수집기 중단·얇은 풀의 무거래 구간 | 분 단위 시계열에 공백 | 마지막 관측 시각·풀 주소·데이터 간격을 표시하고 실제 응답에서 복구 가능한 구간만 백필 |
| CoinGecko 파생 필드 결함(`m_nav` 정의 차이, `holding_value_in_usd` 0) | 잘못된 mNAV·NAV 표시 | 원천값(보유량·가격·주식수)으로 자체 계산. 주 1회 probe로 결함 상태 재확인 |
| xStock 유동성 부족(DFDVx 풀 reserve 합계 $47k) | 주말 가격이 소수 거래에 좌우됨 | 유동성·마지막 거래 시각 표시, 임계값 미만이면 미표시(§10.3) |
| 공시일 확인 불가(URL 파싱 25/96건) | as-of 지연 과소·과대 추정 | 8-K 제출일 매칭, 실패 시 고정 지연. 출처별 건수를 Methodology에 표시 |
| 부채 시점 차이(분기 사이 전환사채 발행·상환) | EV·mNAV 오차 | 8-K 수동 입력, 부채·현금 기준일 표시, yfinance 값과 대조 |
| EV ≤ 0(현금 > 시가총액 + 부채, 예: KIDZ) | mNAV 정의 불가 | 미표시하고 사유와 시가총액 기준 mNAV를 표시 |
| Chronos 버전 | API 변경 | `<3` 고정, 모델 revision을 `ml.model_runs`에 기록 |
| 주식 분할·역분할(7개 기업 모두 2024년 이후 발생) | 과거 시가총액·수익률 왜곡 | 실제 거래 가격과 `split_ratio` 저장(§5.2). 새 분할이 생겨도 저장된 행은 바뀌지 않는다 |

---

## 14. 확인한 사실과 출처 (2026-12-07)

- 해커톤 리스팅·요구사항: https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data
- 제출 마감 12/15 23:59 UTC, 빌드 기간 12/1–12/15, 결과 12/22: https://solanacompass.com/news/solana-perps-and-prediction-markets-hackathon-offers-51k-as-superteam-and-coingecko-open-the-long-tail-hackathon (리스팅 본문에는 마감일이 없으므로 제출 페이지에서 재확인)
- CoinGecko 트레저리 API: https://docs.coingecko.com/reference/public-treasury-entity, https://docs.coingecko.com/reference/public-treasury-entity-chart, https://docs.coingecko.com/reference/public-treasury-transaction-history, https://docs.coingecko.com/reference/companies-public-treasury, https://docs.coingecko.com/reference/entities-list
- CoinGecko 가격 API 세분도: https://docs.coingecko.com/reference/coins-id-market-chart-range, https://docs.coingecko.com/reference/coins-id-ohlc-range
- 실제 응답 확인(키 없이 호출): `/companies/public_treasury/solana`, `/entities/list?entity_type=company`, `/public_treasury/{defi-dev, forward-industries}`, 각각의 `/solana/holding_chart?days=365`와 `/transaction_history?coin_ids=solana`. 키 없는 호출은 몇 번 만에 429가 나므로 개발에도 키를 사용할 것
- Analyst 키 실측(68회, 전부 200): 트레저리 7개 기업 전체 이력, SOL·BTC 시세·OHLC, 카테고리 시장, xStock·LST 온체인. 결과와 발견 F1–F17은 [`coingecko-api-catalog.md`](coingecko-api-catalog.md). 재실행: `python3 scripts/probe_coingecko.py`
- 주가 소스: yfinance로 DFDV·FWDI·UPXI·HSDT·KIDZ의 12/4 종가와 주식수 수신(로컬 macOS. GitHub runner는 미확인)
- SEC EDGAR 실측(`scripts/probe_sec.py`, 15회 요청 모두 200): 7개 기업 CIK, 부채·우선주·현금 태그, 8-K·6-K 매칭. 연락처가 없는 User-Agent는 403으로 거부된다. FWDI 관계사 차입금은 10-Q 본문에서 확인: https://www.sec.gov/Archives/edgar/data/38264/000168316826006270/forward_i10q-063026.htm
- Chronos-2: https://huggingface.co/amazon/chronos-2, https://github.com/amazon-science/chronos-forecasting, https://arxiv.org/abs/2510.15821
- DFDVx: https://www.coingecko.com/en/coins/dfdv-xstock / dfdvSOL: https://www.theblock.co/post/356137/defi-development-corp-taps-liquid-staking
- SEC EDGAR 접근 규칙: https://www.sec.gov/os/accessing-edgar-data
