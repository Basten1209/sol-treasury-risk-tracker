# SOL Treasury Company Risk Tracker — 구현 계획

**작성 기준일: 2026-12-07 (월).** 이 문서는 구현 계획이다. 아직 코드, 수집기, DB, 대시보드, 모델은 없다. "확인함"은 2026-12-07에 공식 문서나 실제 API 응답으로 확인한 사실이고, "검증 필요"는 Day 1–4에 코드로 확인해야 하는 가정이다.

## 0. 요약

| 항목 | 결정 |
|---|---|
| 제품 | SOL을 보유한 상장사(DAT)마다 **원가 대비 여유, mNAV(시가총액 / 보유 SOL 가치), SOL 대비 레버리지(β)** 시계열을 만들고, 리스크 점수와 **SOL 경로 시나리오별 DAT 주가·mNAV 예측**을 보여주는 대시보드 |
| 용도 | ① Superteam Earn × CoinGecko "Long Tail: Analytics, Data & Media" 트랙 제출(리스팅 예시 주제 4번 "Treasury company risk tracker"와 일치) ② **IDSC501 데이터 엔지니어링 기말 프로젝트** |
| 마감 | 해커톤 **2026-12-15 23:59 UTC**(남은 기간 8일). CoinGecko Analyst 키 신청은 **2026-12-12 23:59 UTC**까지 → **오늘 신청**. 수업 기말 마감·형식은 미확인 |
| Repo | 새 public repo `Basten1209/sol-treasury-risk-tracker`. 기존 `idsc501`은 밈코인 제안서 아카이브로 유지 |
| 저장 | **MongoDB**: API 원본 응답 문서·실행 manifest·모델 실행 기록. **PostgreSQL**: 정규화 시계열·지표·예측·채점·운영 메타. MongoDB → PostgreSQL 단방향 ETL |
| 배치 에이전트 위치 | **GitHub Actions** cron(CPU runner). 수집 → ETL → SQL 지표 → LightGBM → Chronos-2 → 게시 |
| 서빙 | **Vercel(Next.js)**. 서버 컴포넌트가 PostgreSQL을 **읽기 전용 계정**으로 조회한다. 실시간 SOL·온체인 가격은 서버 라우트가 CoinGecko를 프록시하며, 키는 서버에만 둔다 |
| 운영 DB | Neon(PostgreSQL) 무료 티어, MongoDB Atlas M0 무료 티어. 로컬은 Docker Compose |
| 모델 수정 1 | mNAV·β·주식 거래량처럼 **타깃(주가)에서 파생된 변수는 미래 공변량으로 넣지 않는다**(past-only). 넣으면 미래 주가가 항등식으로 결정되는 순환 누출이 생긴다 |
| 모델 수정 2 | LightGBM은 **SOL 시장 공변량만** 예측한다(분위 경로). 보유량·주식수는 마지막 값 유지 또는 시나리오로 둔다. 효과는 naive·oracle 비교 백테스트로 보고한다 |
| 버전 고정 | Chronos-3가 2026-12-06에 공개되어 패키지 최신 버전이 3.x가 되었다 → **`chronos-forecasting>=2.2,<3`** |

---

## 1. 배경과 피봇 범위

### 1.1 이전 프로젝트

`Basten1209/idsc501`은 데이터 엔지니어링 수업(IDSC501 / IMEN891K / AXGS-501)의 **"Meme Coin Analysis Dashboard"** 제안서와 설계 문서다(설계 기준일 2026-10-15). 내용은 다음과 같다. CoinMarketCap 크롤링 가격 CSV 10종과 X(FxTwitter)·Reddit 소셜 텍스트를 PostgreSQL + MongoDB에 적재한다. 이를 입력으로 OpenAI API가 다음 UTC 종가의 상승·하락을 예측하는 Streamlit 대시보드를 설계했다. 실행 코드는 없다.

### 1.2 무엇이 바뀌고 무엇을 이어받나

| 구분 | 이전 (Meme Coin) | 피봇 후 (SOL DAT Risk Tracker) |
|---|---|---|
| 대상 | 밈코인 10종 | SOL 보유 상장사(코어 4–6개) + SOL·Solana 생태계 토큰 |
| 가격 소스 | CMC 크롤링 CSV(2026-10-07에서 멈춤) | CoinGecko API(Analyst) + 주가 EOD 소스 + SEC EDGAR |
| 텍스트·문서 | X·Reddit 소셜 | 매입 공시 보도자료(`source_url`). P1에서 본문을 수집해 공시일·원가 추출 |
| 예측 | OpenAI 방향(UP/DOWN) | LightGBM(SOL 공변량 분위 예측) → Chronos-2(DAT 주가 분위 예측) → mNAV 예측으로 변환 |
| 저장 | PostgreSQL + MongoDB + 파일 아카이브 | **PostgreSQL + MongoDB**(원본 아카이브는 MongoDB가 담당) |
| 화면 | Streamlit | Next.js on Vercel |

**이어받는 원칙**: 원본 응답 보존과 manifest, `run_id`·`fetched_at`·`available_at` 구분, as-of(시점) 조인으로 미래 정보 누출 방지, 문서 → 관계형 단방향 ETL, 예측은 append-only로 저장하고 사후 채점, 측정하지 않은 성능은 표시하지 않음.

### 1.3 Repo 분리

- 해커톤 규칙: 프로젝트는 대회 기간(12/1 이후)에 만든 것이어야 한다. 새 repo의 첫 커밋은 2026-12-07이다. README에 "built during the hackathon"을 명시한다.
- `idsc501` repo는 이전 제안서(10월) 기록으로 그대로 둔다. 수업 기말 보고서에서 "제안 이후 주제 변경"을 설명할 때 이 repo를 참조한다.

---

## 2. 해커톤 요구사항 → 설계 대응

리스팅: https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data

| 요구사항 / 심사 기준 | 대응 |
|---|---|
| CoinGecko API가 제품의 핵심 | 트레저리 엔드포인트 5종, SOL 가격·OHLC, Solana 생태계 토큰, 온체인(GeckoTerminal) 풀·토큰 데이터 (§5.1) |
| Solana 사용 필수(온체인 데이터 / 지갑 / 프로그램 중 하나) | **온체인 Solana 데이터**: 토큰화 DAT 주식(xStocks, 예: DFDVx)의 24/7 가격·유동성, DAT 발행 LST(예: dfdvSOL)의 가격·환율 (§5.4) |
| 예시 4번이 요구하는 내용 | 보유 기업 목록, 원가 대비 시가, **매입 내역 전체**, 리스크 점수(원가 아래로 내려가기까지의 하락 여유, 보유자산 대비 밸류에이션) (§7) |
| 기업 시가총액은 "다른 소스" | 주가 EOD 소스 + 발행주식수(SEC EDGAR, CoinGecko `amount_per_share` 역산) (§5.2–5.3) |
| 제출물 | 라이브 앱 링크, public GitHub repo, 3분 이하 데모 영상. README에 설정 방법, `.env.example`, "How CoinGecko API is used", "How Solana is used", 스크린샷 2–4장 |
| 실격 사유 | API 키 커밋, 조작된 결과 → 키는 헤더로만 전송하고 manifest에서 제거. 백테스트·라이브 성능은 측정값만 표시 |
| CoinGecko 표기 | 데이터를 보여주는 모든 화면에 attribution 가이드를 따른 출처 표기 |
| 심사 순서 | Usefulness → CoinGecko data at work → Execution(README만으로 재현 가능) → Solana integration → Design & demo |

---

## 3. 수업 기말 프로젝트 정렬

이전 제안서의 근거(`idsc501/proposal/evidence-and-references.md`): 기말 40%, "large-scale database를 사용한 실제로 유용한 제품, LLM 통합 가능", 평가 기준 Novelty·Impact·Technology·Presentation.

| 강의 주제 | 이 프로젝트에서 보여줄 것 |
|---|---|
| 수집 (L2–5) | CoinGecko REST·온체인 API, SEC EDGAR XBRL API, 주가 API. P1: 공시 보도자료 페이지 크롤링 |
| 탐색·전처리 | 시간대 정렬(뉴욕 장마감 ↔ UTC 시간봉), 공시일 기준 as-of, "0 = 누락" 처리, 중복 제거, 분할·정정 반영 |
| SQL·관계·조인·집계 (L6–8) | 정규화 스키마와 제약, `LATERAL` as-of 조인, **윈도 함수 `regr_slope`로 롤링 β 계산**, 기업 × 거래일 mart |
| JSON·문서 DB (L9–10) | 엔드포인트마다 구조가 다른 원본 JSON을 MongoDB에 문서로 저장하고 PostgreSQL로 ETL. 단일 PostgreSQL(JSONB) 대안과의 비교를 결정 기록으로 남김 (§6.1) |
| 대규모 DB | 코어 범위만으로는 작다(§6.5). 실제 행 수를 보고하고, P1에서 **CoinGecko 전체 트레저리 엔티티(BTC·ETH·SOL)** 와 Solana 온체인 풀 OHLCV로 범위를 넓힌다 |
| LLM 통합(선택) | P2: 매일의 리스크 변화를 요약하는 노트 생성. 필수 아님 |
| Novelty / Impact / Technology / Presentation | 시나리오 조건부 DAT 프리미엄 예측 / DAT 투자자의 리스크 판단 / SQL·NoSQL 파이프라인 + ML / 해커톤 데모 영상·대시보드 재사용 |

수업 기말 마감과 제출 형식은 아직 확인하지 못했다. 해커톤 산출물을 먼저 완성한 뒤, 수업용 보고서와 발표를 그 위에 만든다.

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

엔티티·보유 차트·거래내역 응답에서 확인한 점(키 없이 호출해 `days=365`, 1페이지로 제한됨):

| 항목 | DFDV (`defi-dev`) | FWDI (`forward-industries`) |
|---|---|---|
| `m_nav` | 0.85 | **0.47** |
| `amount_per_share` → 역산 주식수 | 0.0797 → 약 32.6M주 | 0.1144 → 약 76.3M주 |
| 엔티티 `average_entry_value_usd` | null | null |
| 거래내역 건수 / 최초 거래일 | 37건 / 2025-04-08 | 10건 / 2025-09-15 |
| 거래 금액·평균원가가 **0으로 채워진** 건 | 13 / 37 | 7 / 10 |
| `holding_chart` 포인트(365일, 빈 구간 제외) | 13 | 7 |

- CoinGecko는 값이 없을 때 null 대신 **0**을 주는 경우가 많다. 따라서 `transaction_value_usd`, `average_entry_value_usd`, `total_entry_value_usd`의 0은 **누락**으로 처리한다.
- 거래내역 `date`는 매입일이고 공시는 더 늦다. 예: FWDI의 2026-08-03 매입은 2026-08-12 보도자료, DFDV의 2026-10-19 매입은 2026-10-26 보도자료 → as-of 규칙 필요(§5.6).
- FWDI·DFDV는 CoinGecko만으로 평균원가를 알 수 없다 → 공시에서 보완(§5.3).

---

## 5. 데이터 수집

### 5.1 CoinGecko REST (Analyst 키)

- Base URL `https://pro-api.coingecko.com/api/v3`, 헤더 `x-cg-pro-api-key`(확인함). **쿼리스트링 키는 쓰지 않는다**(URL이 로그·manifest에 남음).
- 해커톤 Analyst 한도: 월 500k 호출, 500 RPM, **2026-12-31까지**. 예상 사용량은 하루 2k 호출 미만이다.
- 모든 응답은 먼저 MongoDB `raw_responses`에 저장한 뒤 ETL한다(§6.2).

| 데이터 | 엔드포인트 | 용도 | 주기 | 주의 |
|---|---|---|---|---|
| SOL 보유 기업 목록 | `/companies/public_treasury/solana` | 유니버스, 총 보유량, 원가 합계 | 매 실행 | `entity_id`가 응답에 없음 → `symbol`로 `/entities/list`와 매핑(`config/companies.yaml`에 고정) |
| 기업 스냅샷 | `/public_treasury/{entity_id}?holding_amount_change=7d,30d,90d` | `m_nav`, `amount_per_share`, 평균원가, 미실현손익 | 매 실행 | `m_nav`는 현재값만 제공 → **매 실행 스냅샷으로 자체 이력 생성** |
| 보유량 이력 | `/public_treasury/{entity_id}/solana/holding_chart?days=max&include_empty_intervals=true` | 일별 보유량 계단 함수 | 매 실행 | `days=max`는 Analyst 이상. 키 없음·Demo는 최대 365일 |
| 매입 내역 | `/public_treasury/{entity_id}/transaction_history?coin_ids=solana&per_page=250&order=date_asc` | 매입일, 수량, 금액, `holding_balance`, `average_entry_value_usd`, 공시 `source_url` | 매 실행 | `page>1`은 Analyst 이상. 날짜는 거래일이고 공시일과 다름(§5.6). 금액·원가의 0은 누락 |
| SOL 시간봉 | `/coins/solana/market_chart/range?interval=hourly` | 미국 장마감 시각의 SOL 가격 | 매 실행(최근 3일 재조회) | 요청당 최대 100일. 값이 최대 2일까지 수정됨 |
| SOL·BTC 일봉 | `/coins/{id}/market_chart/range?interval=daily` | LightGBM 학습(2020년부터) | 매 실행(증분) | 00:00 UTC 기준, 전날 값은 00:35 UTC 이후 확정 |
| SOL OHLC | `/coins/solana/ohlc/range?interval=daily` | 실현변동성(Parkinson) | 매 실행 | Analyst 이상. 요청당 180일 |
| Solana 생태계 | `/coins/markets?category=solana-ecosystem` | "Solana token price" 패널, 생태계 강도 공변량 | 매 실행 | 카테고리 ID는 Day 1에 `/coins/categories/list`로 확인 |
| 시장 전체 | `/global` | 시장 체제 피처 | 매 실행 | 현재값 → 스냅샷으로 이력화 |

### 5.2 주가 (CoinGecko에 없음 → 외부 소스)

- **어댑터**: `EquityPriceProvider` 인터페이스. 1순위는 `yfinance`(키 불필요, 히스토리 백필), 2순위는 Stooq CSV(또는 키가 필요한 Tiingo·Alpha Vantage). 행마다 `source` 컬럼을 남긴다.
- **검증 필요(Day 1)**: GitHub Actions runner IP에서 yfinance가 차단되는지 확인하고, 차단되면 2순위를 기본으로 전환한다.
- 범위: 코어 티커의 일봉 OHLCV. pivot date 이전 데이터도 받되, **모델 학습은 pivot 이후만 사용**한다. DFDV·UPXI는 2025-04경, FWDI·HSDT는 2025-09경이며, 정확한 날짜는 첫 매입 거래일로 `companies.yaml`에 확정한다.
- 증분: 매 실행마다 최근 10거래일을 재조회해 upsert한다(정정·분할 반영).

### 5.3 발행주식수, 부채, 원가 보완

| 값 | 1순위 | 2순위 | 3순위 |
|---|---|---|---|
| 발행주식수 | SEC `data.sec.gov/api/xbrl/companyfacts/CIK##########.json`의 `dei:EntityCommonStockSharesOutstanding` (as-of = `filed`일) | CoinGecko `amount / amount_per_share` 스냅샷 | `core.manual_shares`(8-K·보도자료의 ATM 발행·자사주 매입. `source_url` 필수) |
| 평균 원가 | CoinGecko 엔티티 `average_entry_value_usd`(0·null이 아닐 때) | 거래내역 `average_entry_value_usd` 또는 `Σtransaction_value_usd / Σholding_net_change`(0인 행 제외. 제외 비율 기록) | `core.manual_cost_basis`(10-Q·보도자료 평균 매입가, `as_of`·`source_url` 필수). **FWDI·DFDV는 사실상 이 경로가 기본** |
| 부채·현금(EV 기반 mNAV, P2) | SEC XBRL `us-gaap` 부채·현금 항목 | – | 수동 |

- SEC는 연락처가 포함된 User-Agent를 요구한다. `SEC_USER_AGENT` 환경변수로 받고 **repo에 하드코딩하지 않는다**. 요청은 초당 10회 이하로 제한한다.
- 주식수는 분기 공시 사이에 ATM 발행·자사주 매입으로 크게 변할 수 있다. 이것이 **가장 큰 데이터 품질 위험**이며, 세 소스 간 차이를 품질 지표로 노출한다.

### 5.4 Solana 온체인 (해커톤 필수 요건)

| 데이터 | 방법 | 의미 |
|---|---|---|
| DAT 토큰화 주식(xStocks) | CoinGecko 코인(`dfdv-xstock` 등) + 온체인 `/onchain/networks/solana/tokens/{mint}/pools`, `/onchain/networks/solana/pools/{pool}/ohlcv/hour` | **주말·장외 24/7 DAT 가격** → "주말 implied mNAV"와 나스닥 종가 대비 괴리. 코어 티커별 xStock 존재 여부는 Day 1에 `xstocks-ecosystem` 카테고리로 확인 |
| DAT 발행 LST | 온체인 토큰 가격(dfdvSOL 등) | LST/SOL 환율 상승분 = 스테이킹 수익 → 트레저리 수익률 보조 지표 |
| 홀더 추이(선택) | 온체인 holders 차트(Analyst) | 토큰화 주식 보유자 저변 |
| 직접 검증(P2) | Solana RPC로 LST stake pool 계정 조회 | 공시 보유량의 일부를 온체인에서 교차 확인 |

### 5.5 시각 정렬

- **거래일**: NYSE 세션(`exchange_calendars` XNYS) 기준. 기업 지표의 기본 단위다.
- **SOL 가격**: 거래일 *d*의 미국 장마감(16:00 America/New_York, 12월은 21:00 UTC)에 해당하는 CoinGecko 시간봉 값. 00:00 UTC 일봉을 쓰면 주가와 3–4시간 어긋나 β가 과소추정된다. `sol_px_usclose`와 `sol_px_utc00`을 모두 저장한다.
- 주말·휴일 SOL 수익률은 직전 거래일 장마감 → 다음 거래일 장마감 구간으로 계산해 주가 수익률과 구간을 맞춘다.

### 5.6 시점(as-of) 규칙: 누출 방지

| 값 | 사용 가능 시각(`available_at`) |
|---|---|
| 보유량·원가(과거 백필) | **공시일 다음 거래일**. 공시일은 `source_url`에서 파싱한다(예: GlobeNewswire URL의 `/YYYY/MM/DD/`). 파싱하지 못하면 거래일 + 10영업일(관측된 최대 지연 9일). 공시일 < 거래일이면 품질 오류로 기록 |
| 보유량·원가(라이브) | 수집기가 처음 관측한 `first_seen_at` |
| SEC 주식수 | `filed` 다음 거래일 |
| CoinGecko `m_nav` 스냅샷 | `fetched_at` |
| 주가·SOL | 해당 거래일 장마감 이후 |

백테스트와 예측 입력은 `available_at <= 원점 시각`인 값만 쓴다. 이를 위반하면 실패하는 테스트를 둔다.

---

## 6. 저장 설계 — PostgreSQL + MongoDB

### 6.1 결정 기록

| 저장소 | 소유 데이터 | 이유 |
|---|---|---|
| **MongoDB** | API 원본 응답, 실행 manifest, 모델 실행 기록, (P1) 공시 본문 | 엔드포인트마다 구조가 다른 중첩 JSON(엔티티, `[ts, value]` 배열, 거래 리스트, 온체인 풀)을 원형 그대로 보관하는 **재처리(re-ETL)의 원천** |
| **PostgreSQL** | 기업·시계열·as-of 값·지표 mart·예측·채점·운영 메타 | 키와 제약, as-of 조인, 윈도 함수(롤링 β), 대시보드 조회 |

- 흐름은 **MongoDB → ETL → PostgreSQL 단방향**이다. 대시보드는 PostgreSQL만 읽는다.
- 대안인 **PostgreSQL 단일(JSONB 원본 테이블)** 은 운영이 더 단순하다. 그래도 두 저장소를 택한 이유는, 수업 목표인 문서 → 관계형 ETL을 구현·평가하고 이전 제안서의 DB 결정과 연속성을 유지하기 위해서다. 비용은 서비스 두 개의 운영·백업·자격증명 관리다. 성능상 이점은 주장하지 않는다.
- 이전 계획안의 "Parquet + `data` 브랜치"는 폐기한다. 재현용 스냅샷은 P2로 주간 Parquet export만 남긴다.

### 6.2 MongoDB (`datrisk` DB)

| 컬렉션 | 문서 | 인덱스·규칙 |
|---|---|---|
| `raw_responses` | `{_id: sha256(endpoint + 정규화 params + payload), source, endpoint, params(키 제외), http_status, first_fetched_at, last_fetched_at, run_ids[], schema_ver, payload}` | upsert: `$setOnInsert`(payload 등), `$max`(last_fetched_at), `$addToSet`(run_ids). 내용이 같으면 새 문서를 만들지 않는다. 인덱스 `(source, endpoint, params.entity_id, last_fetched_at)` |
| `runs` | 실행 manifest: `run_id`, job, 시작·종료, git SHA, 요청 목록과 결과 문서 `_id`, 실패 사유 | `run_id` unique |
| `model_runs` | LightGBM·Chronos-2 설정, 모델 revision 해시, 입력 스냅샷 쿼리와 행 해시, 피처 중요도, 원 출력 요약 | `(origin, model_ver)` |
| `disclosures` (P1) | `source_url`, 수집 HTML의 본문 텍스트, 파싱한 공시일·매입 수량·평균가 | `source_url` unique |

### 6.3 PostgreSQL 스키마

| 스키마.테이블 | 기본 키 / 제약 | 핵심 컬럼 |
|---|---|---|
| `core.companies` | PK `entity_id`; UNIQUE `ticker` | `cik`, `exchange`, `country`, `pivot_date`, `xstock_mint`, `lst_mint`, `cohort`(core/display/case) |
| `core.treasury_transactions` | PK `(entity_id, coin_id, tx_date, holding_balance)` | `type`, `holding_net_change`, `value_usd NULL`, `avg_entry_usd NULL`, `source_url`, `announced_date`, `available_at`, `raw_id` |
| `core.treasury_snapshots` | PK `(entity_id, coin_id, fetched_at)` | `amount`, `amount_per_share`, `m_nav`, `avg_entry_usd`, `current_value_usd`, `raw_id` |
| `core.equity_prices_daily` | PK `(ticker, session_date)` | `open`, `high`, `low`, `close`, `volume`, `source`, `available_at` |
| `core.shares_outstanding` | PK `(ticker, as_of, source)` | `shares`, `filed_at`, `available_at`, `source_url` |
| `core.manual_cost_basis`, `core.manual_shares` | PK `(ticker, as_of)` | `value`, `source_url NOT NULL`, `entered_by` |
| `core.coin_prices_hourly` | PK `(coin_id, ts)` | `price`, `market_cap`, `volume` |
| `core.coin_ohlc_daily` | PK `(coin_id, day)` | `open`, `high`, `low`, `close` |
| `core.onchain_ohlcv` | PK `(network, pool_address, timeframe, ts)` | `o`, `h`, `l`, `c`, `volume_usd`, `token_mint` |
| `mart.features_daily` | PK `(entity_id, session_date)` | §7의 모든 지표 + 품질 플래그 |
| `mart.risk_daily` | PK `(entity_id, session_date)` | 구성요소 점수, 종합 점수, 가중치 버전 |
| `ml.cov_forecasts` | UNIQUE `(origin, variable, horizon, model_ver)` | `q05…q95` |
| `ml.dat_forecasts` | UNIQUE `(origin, ticker, horizon, scenario, model_ver)` | 로그 주가 분위, mNAV 분위, SOL 시나리오 값 |
| `ml.forecast_scores` | PK = 예측 키 | 실현값, pinball loss, 구간 포함 여부 |
| `ml.backtest_metrics` | PK `(eval_id, variant, ticker, horizon)` | WQL, MASE, coverage, n |
| `ops.runs`, `ops.source_freshness`, `ops.builds`, `ops.schema_migrations` | – | 실행 상태, 소스별 최신 시각, 게시 이력 |

수업에서 보여줄 SQL 예시(mart 계산을 SQL로 수행):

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
| 운영 | Neon PostgreSQL(무료, Vercel 연동), MongoDB Atlas M0(무료 512MB) |
| 로컬 | `docker compose up`으로 PostgreSQL·MongoDB 실행(이미지 버전은 첫 구현 때 고정). README 재현 경로 |
| 계정 | PostgreSQL `pipeline_rw`(Actions), `dashboard_ro`(Vercel, `mart`·`ml`·`ops` SELECT만). Atlas `pipeline` 사용자(`datrisk` DB readWrite만) |
| 네트워크 | GitHub Actions IP는 고정되지 않아 Atlas 허용 목록을 `0.0.0.0/0`로 두어야 한다 → 강한 비밀번호 + 최소 권한 사용자로 위험을 제한(§13) |
| 마이그레이션 | `db/migrations/NNN_*.sql`, `datrisk migrate`가 적용하고 `ops.schema_migrations`에 기록 |
| 백업 | 주간 job: `pg_dump` + `mongodump` → Actions artifact(보존 30일). Neon 자체 복구 기능은 보조 |
| 키 위생 | `.env`는 `.gitignore`. GitHub push protection 활성화. manifest·원본 문서에 키 없음 |

### 6.5 예상 규모(초기)

| 데이터 | 행 수(대략) |
|---|---:|
| SOL 시간봉 2025-01~ | 약 17k |
| SOL·BTC 일봉 2020~ | 약 5k |
| 코어 주가 일봉(pivot 이전 포함) | 수천 |
| 트레저리 거래(코어) | 100 미만 |
| 원본 문서 | 실행당 수십 건(내용이 같으면 중복 저장하지 않음) |

**코어 범위만으로는 대규모가 아니다.** 수업 보고서에는 실측 행 수와 용량을 그대로 쓴다. P1에서 BTC·ETH·SOL 전체 트레저리 엔티티(`/entities/list` 기준 수백 개 기업)의 스냅샷·거래내역과 Solana 온체인 풀 OHLCV를 수집해 비교 패널("SOL DAT vs BTC DAT mNAV")을 만들면 규모와 유용성을 함께 키울 수 있다.

---

## 7. 지표(시계열) 정의 — `mart.features_daily`

회사 *i*, 거래일 *d*. *S* = 미국 장마감 SOL 가격, *H* = as-of 보유 SOL, *N* = as-of 발행주식수, *P* = 주가 종가, *C* = 평균 매입 단가(USD/SOL).

| 지표 | 식 | 해석 |
|---|---|---|
| NAV | `H × S` | SOL 보유분 가치 |
| 시가총액 | `P × N` | |
| mNAV | `P·N / (H·S)` | 1 초과면 프리미엄, 1 미만이면 디스카운트. CoinGecko `m_nav` 스냅샷과의 차이를 품질 지표로 기록 |
| SOL/주 | `H / N` | 희석·매입이 주주에게 accretive한지 |
| 레버리지 β (30·60·90일) | `Cov(r_P, r_S) / Var(r_S)`, 로그수익률, 장마감 정렬 | "SOL 대비 몇 배 레버리지처럼 움직였나". mNAV가 일정하면 이론값 1이고, 1 초과분은 프리미엄의 경기순응성 |
| 하방 β | `r_S < 0`인 날만으로 추정한 β | 하락장 증폭 |
| 변동성 비율 | `σ(r_P) / σ(r_S)` | β 보조 지표 |
| 원가 여유 | `1 − C / S` | 양수: SOL이 그만큼 하락해야 원가에 닿음. 음수: 원가 회복에 `C/S − 1` 상승 필요(리스팅 요구 지표) |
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

---

## 8. 예측 파이프라인

### 8.1 변수 역할 (가장 중요한 설계 결정)

Chronos-2는 `df`와 `future_df`에 **모두** 있는 컬럼을 known-future 공변량으로, `df`에만 있는 컬럼을 past-only 공변량으로 처리한다(공식 노트북 확인).

| 역할 | 변수 | 미래값 |
|---|---|---|
| **타깃** | `log(P)` | Chronos-2 |
| **past-only** | mNAV, 60일 β, 하방 β, 주가 실현변동성, 주식 거래량(log), xStock 괴리 | 넣지 않는다. 모두 P의 함수라서, 미래 mNAV·SOL·H/N을 주면 `P = mNAV·H·S/N`로 결정된다 → Chronos-2가 LightGBM의 mNAV 예측을 되풀이할 뿐이다 |
| **known-future: SOL 시장** | `log(S)`, SOL 20일 실현변동성 | **LightGBM 분위 예측**(§8.2) 또는 고정 스트레스 시나리오 |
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

시나리오가 SOL 경로를 고정하므로 `mNAV_h = exp(log_px_h) · N / (H · S_h^{scenario})`는 주가에 대해 단조다. 따라서 **같은 시나리오 안에서는 주가 분위를 그대로 mNAV 분위로 변환할 수 있다.**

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
  EQ[(주가 EOD)] --> I
  SEC[(SEC EDGAR)] --> I
  I -- "원본 응답 · manifest" --> M[("MongoDB Atlas<br/>raw_responses · runs · model_runs")]
  M --> E
  E --> PG[("PostgreSQL (Neon)<br/>core · mart · ml · ops")]
  T --> PG
  F -- "예측 · 모델 실행 기록" --> PG
  F -. "설정 · 입력 스냅샷" .-> M
  PG -- "읽기 전용 계정" --> V["Vercel · Next.js 대시보드"]
  CG -- "서버 라우트 프록시 (60초 캐시)<br/>SOL · xStock · LST 현재가" --> V
  V --> U["사용자"]
```

| 구성요소 | 실행 위치 | 트리거 | 비밀값 |
|---|---|---|---|
| 배치 에이전트(`datrisk` CLI) | GitHub Actions `ubuntu-latest` | cron + `workflow_dispatch` | `COINGECKO_API_KEY`, `SEC_USER_AGENT`, `DATABASE_URL`(pipeline_rw), `MONGODB_URI` (GitHub Secrets) |
| 원본·실행 기록 | MongoDB Atlas M0 | 배치가 기록 | – |
| 정규화·지표·예측 | Neon PostgreSQL | 배치가 기록 | – |
| 대시보드 | Vercel (Next.js App Router, 서버 컴포넌트) | 요청 시 렌더링, `revalidate: 300` | `DATABASE_URL_READONLY`(dashboard_ro), `COINGECKO_API_KEY` (서버 전용) |
| 실시간 가격 | Vercel 서버 라우트 `/api/live` | 브라우저 요청, 60초 캐시 | 위와 동일. 브라우저에는 키를 전달하지 않음 |
| 로컬 개발 | 개발자 PC + Docker Compose | `uv run datrisk ...`, `pnpm dev` | `.env`(커밋 금지) |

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
| `30 22 * * 1-5` | **daily-close** | 전체: ingest → ETL → SQL mart → 리스크 → LightGBM 추론 → Chronos-2(시나리오 그리드) → 채점 → publish. 예측 원점 = 당일 거래일 |
| `15 1,13 * * *` | **crypto-refresh** | 주말 포함 하루 2회: 트레저리 스냅샷·거래내역, SOL, 온체인. 주가는 직전 종가를 유지하고 `equity_stale`로 표시. **새 매입 공시 감지** 시 이벤트로 기록. 예측은 다시 만들지 않음 |
| `0 3 * * 0` | **weekly** | SEC companyfacts 갱신, LightGBM 재학습(모델 버전 증가), 백테스트, `pg_dump`·`mongodump` 백업 |
| 수동 | **backfill** | 전체 이력: `days=max`, 거래내역 전체 페이지, SOL 시간봉 2025-01부터 100일 단위, 주가는 pivot 이전 포함 |

서머타임(EDT)에는 장마감이 20:00 UTC다. cron은 그대로 두고, 코드가 거래일별 장마감 시각을 캘린더로 계산한다.

### 10.2 증분, 멱등성, 게시

- 모든 실행에는 `run_id`(UUID)와 `as_of` 거래일이 붙는다.
- `core` 테이블은 자연키로 `INSERT … ON CONFLICT DO UPDATE` 한다. 같은 실행을 반복해도 결과가 같다.
- 예측 테이블은 append-only다. UNIQUE 키 + `ON CONFLICT DO NOTHING`이며, 이미 발행한 예측은 수정하지 않는다.
- 재조회 창: SOL 시간봉 최근 3일, 주가 최근 10거래일, 트레저리 거래내역 전체(건수가 작음).
- 거래내역에 새 행이 생기면 해당 날짜 이후의 보유량·원가·mart를 재계산한다. 과거 예측의 입력은 `model_runs`의 스냅샷 해시로 보존된다.
- **게시는 하나의 PostgreSQL 트랜잭션**으로 한다. mart 갱신, 예측 insert, `ops.builds`(status = published, 소스별 최신 시각)를 함께 커밋해 대시보드가 중간 상태를 보지 않게 한다.

### 10.3 품질 게이트

| 검사 | 실패 시 |
|---|---|
| SOL 최신 시각 2시간 이내 | 전체 게시 중단 |
| 코어 기업 주가가 최근 거래일까지 있음 | 해당 기업 stale, 예측 생략 |
| 보유량 ≥ 0, 주식수 존재, mNAV ∈ [0.05, 20] | 해당 기업 제외, 사유 표시 |
| 자체 mNAV와 CoinGecko `m_nav` 차이 > 25% | 경고 배지(정의 차이일 수 있어 차단하지 않음) |
| 예측 분위 단조성, NaN 없음 | 예측 미게시 |

### 10.4 키 만료 후 (2027-01-01~)

Analyst 접근은 2026-12-31에 끝난다. Demo로 내려가면 `holding_chart`는 최대 365일, 거래내역은 1페이지, `ohlc/range`는 사용할 수 없다. 클라이언트는 `COINGECKO_PLAN=pro|demo`로 base URL과 헤더를 바꾸고, 이미 저장한 이력에 증분만 붙인다. **12/31 이전에 전체 백필을 끝내 둔다.** OHLC 기반 변동성은 시간봉 종가 기반으로 대체한다.

---

## 11. 대시보드 (Next.js)

| 화면 | 내용 | 조회 |
|---|---|---|
| **Overview** | 현재 SOL 가격(라이브), 상장사 총 보유 SOL, 리스크 테이블(보유량, 평균원가, 원가 여유, mNAV, β60, 희석, 리스크 점수, 20일 기본 시나리오 mNAV 중앙값, 스파크라인) | `mart.risk_daily`, `ml.dat_forecasts`, `/api/live` |
| **Company** | 주가 vs NAV/주, mNAV 이력, 보유량 계단 차트와 **매입 마커**(클릭 시 공시 `source_url`), SOL 가격 vs 평균원가선, 롤링 β, 예측 팬차트(주가·mNAV), **SOL 시나리오 슬라이더**(사전 계산된 그리드) | `mart.features_daily`, `core.treasury_transactions`, `ml.dat_forecasts` |
| **Stress test** | 기업 × SOL 시나리오 매트릭스 | `ml.dat_forecasts` |
| **Onchain (Solana)** | xStock 24/7 가격 vs 나스닥 종가(주말 괴리), LST/SOL 환율, Solana 생태계 토큰 가격 | `core.onchain_ohlcv`, `/api/live` |
| **Methodology & Track record** | 지표 정의, 리스크 가중치, 비교군 백테스트(oracle 포함), 라이브 채점, 데이터 품질과 소스별 최신 시각 | `ml.backtest_metrics`, `ml.forecast_scores`, `ops.builds` |

- 모든 화면 하단에 CoinGecko 출처 표기와 "not financial advice" 문구를 둔다.
- 차트: TradingView `lightweight-charts`(시계열), Recharts(표·매트릭스).
- DB 접근은 서버 컴포넌트에서만 한다(`dashboard_ro`). 클라이언트 번들에는 연결 문자열이나 키가 들어가지 않는다.

---

## 12. 8일 일정 (12/7–12/15)

| 날짜 | 작업 | 완료 기준 |
|---|---|---|
| **12/7 (월)** | Analyst 키 신청. 새 repo 골격(`pipeline/`, `web/`, `db/migrations/`, `docker-compose.yml`, `.env.example`). Neon·Atlas 생성, 계정·권한 설정. `companies.yaml` 확정(entity_id·ticker·CIK·pivot date). **GitHub runner에서 주가 소스 접근 테스트** | 모든 소스에서 실제 응답 1회 수신, 로컬·운영 DB 접속 |
| **12/8 (화)** | ingest 클라이언트(재시도·레이트리밋), MongoDB `raw_responses`·`runs`, 마이그레이션 001, Mongo → `core` ETL, 전체 백필 | `core` 테이블 행 수·기간 리포트 |
| **12/9 (수)** | as-of 규칙, SQL mart(지표·β·리스크), 품질 게이트, 게시 트랜잭션. **GitHub Actions 첫 가동** | 화요일 장마감 데이터 자동 반영 |
| **12/10 (목)** | Next.js Overview·Company, `/api/live`, Vercel 배포(읽기 전용 계정), CoinGecko attribution | 공개 URL에서 실데이터 표시 |
| **12/11 (금)** | LightGBM SOL 분위 모델, Chronos-2 예측·시나리오 그리드, mNAV 변환. **첫 라이브 예측 기록**(장마감 후) | `ml.dat_forecasts` 첫 행 |
| **12/12 (토)** | 백테스트(비교군 ①–⑤), 예측·스트레스 UI. 키 신청 마감일이므로 미수령 시 지원 채널에 문의 | Track record에 측정값 표시 |
| **12/13 (일)** | 온체인 패널(xStock·LST·생태계 토큰), Methodology, 버그 수정 | Solana 요건 화면 완성 |
| **12/14 (월)** | README(설정, `.env.example`, How CoinGecko/Solana is used, 스크린샷), 3분 데모 영상. 월요일 장마감 run 검증 | 새 클론에서 README대로 실행 성공 |
| **12/15 (화)** | 버퍼, **12:00 UTC까지 제출**(마감 23:59 UTC) | 제출 완료 |
| 12/16~ | 수업 기말: P1 범위 확장(전체 트레저리 엔티티, 공시 본문), 보고서·발표 | 수업 마감 확인 후 확정 |

**범위 축소 순서**: P2(EV 기반 mNAV, RPC 검증, 홀더 차트, fine-tuning, LLM 노트)부터 제외한다. 다음은 P1(스트레스 그리드 7 → 3개, 백테스트 원점 26 → 12, 전체 엔티티 확장은 해커톤 이후)이다. **P0(수집, MongoDB·PostgreSQL 적재, 지표·리스크, 기본 시나리오 예측, 온체인 패널 1개 이상, Actions 자동 갱신, README·영상)은 유지한다.**

---

## 13. 위험 요소와 남은 질문

| 위험 | 영향 | 대응 |
|---|---|---|
| 주식수 이력 부정확(ATM, 자사주 매입) | mNAV 오차 | 3중 소스 + 차이 노출 + 수동 입력 |
| 원가 누락(FWDI, DFDV 등) | 원가 여유 계산 불가 | 거래내역 평균원가 → 10-Q 수동. 없으면 "N/A"로 표시하고 추정하지 않음 |
| DAT 이력이 짧음(약 1.5년) | 예측 불확실성 큼 | Chronos-2 zero-shot, SOL은 장기 이력, 표본 수 표시 |
| SOL 예측력 부족 | 기본 시나리오가 랜덤워크 수준 | 시나리오 조건부 예측을 주 기능으로 두고 oracle 대비 차이를 공개 |
| yfinance 차단 | 일일 갱신 실패 | 어댑터 2순위로 자동 전환 |
| 생존 편향(SKYA 등) | 백테스트 과대평가 | 이탈 기업 포함, 이탈 이후 제외 사유 표시 |
| Atlas `0.0.0.0/0` 허용 | 자격증명 유출 시 노출 | 최소 권한 사용자, 강한 비밀번호, 원본 데이터만 저장(개인정보 없음) |
| DB 두 개 운영 부담(8일 일정) | 일정 지연 | Mongo 사용은 원본 저장·manifest로 한정, 쿼리 경로는 PostgreSQL 하나 |
| Chronos 버전 | API 변경 | `<3` 고정, 모델 revision을 `model_runs`에 기록 |

**남은 질문**

1. 수업 기말의 마감과 제출 형식(보고서·발표·데모)이 언제, 무엇인지.
2. 팀 구성과 역할 분담(파이프라인 / DB / 모델 / 프론트엔드).
3. 수업에서 MongoDB 사용이 필수인지. 필수가 아니고 일정이 밀리면 원본을 PostgreSQL JSONB로 옮기는 단순화를 쓸 수 있다.

---

## 14. 확인한 사실과 출처 (2026-12-07)

- 해커톤 리스팅·요구사항: https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data
- 제출 마감 12/15 23:59 UTC, 빌드 기간 12/1–12/15, 결과 12/22: https://solanacompass.com/news/solana-perps-and-prediction-markets-hackathon-offers-51k-as-superteam-and-coingecko-open-the-long-tail-hackathon (리스팅 본문에는 마감일이 없으므로 제출 페이지에서 재확인)
- CoinGecko 트레저리 API: https://docs.coingecko.com/reference/public-treasury-entity, https://docs.coingecko.com/reference/public-treasury-entity-chart, https://docs.coingecko.com/reference/public-treasury-transaction-history, https://docs.coingecko.com/reference/companies-public-treasury, https://docs.coingecko.com/reference/entities-list
- CoinGecko 가격 API 세분도: https://docs.coingecko.com/reference/coins-id-market-chart-range, https://docs.coingecko.com/reference/coins-id-ohlc-range
- 실제 응답 확인(키 없이 호출): `/companies/public_treasury/solana`, `/entities/list?entity_type=company`, `/public_treasury/{defi-dev, forward-industries}`, 각각의 `/solana/holding_chart?days=365`와 `/transaction_history?coin_ids=solana`. 키 없는 호출은 몇 번 만에 429가 나므로 개발에도 키를 사용할 것
- Chronos-2: https://huggingface.co/amazon/chronos-2, https://github.com/amazon-science/chronos-forecasting, https://arxiv.org/abs/2510.15821
- DFDVx: https://www.coingecko.com/en/coins/dfdv-xstock / dfdvSOL: https://www.theblock.co/post/356137/defi-development-corp-taps-liquid-staking
- SEC EDGAR 접근 규칙: https://www.sec.gov/os/accessing-edgar-data
- 이전 제안서·수업 요구사항 근거: https://github.com/Basten1209/idsc501 (`proposal/evidence-and-references.md`)
