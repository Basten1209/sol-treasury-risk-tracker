import "server-only";
import { cacheLife } from "next/cache";
import { completeGrid, isSessionDate, type Brief, type BriefCompany } from "./brief";
import { hasDatabase, query } from "./db";
import example from "../app/brief/2026-12-11.json";

// If credentials are absent, only the named, recorded close can be served.
// A missing session in the live database never falls back to the recording.
export async function getBrief(date: string | null): Promise<Brief | null> {
  if (date !== null && !isSessionDate(date)) return null;
  if (!hasDatabase()) return date == null || date === example.date ? example : null;
  return getPublishedBrief(date);
}

// Join by the run's origin, including when a new close precedes its forecast.
// A shared date must never silently resolve to a different session.
async function getPublishedBrief(date: string | null): Promise<Brief | null> {
  "use cache";
  cacheLife("dashboard");
  const rows = await query<BriefCompany & { date: string; sol: number }>(
    `WITH run AS (
       SELECT origin, model_run_id FROM ml.model_runs
       WHERE stage = 'dat_scenarios' AND ($1::date IS NULL OR origin = $1::date)
       ORDER BY origin DESC, created_at DESC LIMIT 1
     )
     SELECT r.origin::text AS date, f.sol_usclose::float8 AS sol, c.ticker,
            f.close::float8 AS close, f.holdings::float8 AS holdings,
            f.net_claims::float8 AS "netClaims", f.locked_share::float8 AS "lockedShare",
            g.grid
     FROM run r
     JOIN core.companies c ON c.cohort = 'core'
     LEFT JOIN mart.features_daily f ON f.session_date = r.origin AND c.entity_id = f.entity_id
     JOIN LATERAL (
       SELECT json_agg(json_build_object('move', substring(d.scenario FROM 8)::float8 / 100, 'px', d.px_q50)
                       ORDER BY substring(d.scenario FROM 8)::float8) AS grid
       FROM ml.dat_forecasts d
       WHERE d.model_run_id = r.model_run_id AND d.ticker = f.ticker
         AND d.horizon = 20 AND d.scenario ~ '^stress_[+-]?[0-9]+$'
     ) g ON true
     ORDER BY CASE WHEN f.net_claims > 0 THEN f.cover_margin END NULLS LAST, c.ticker`,
    [date],
  );
  if (
    !rows.length ||
    rows.some(
      (r) =>
        !Number.isFinite(r.sol) ||
        r.sol <= 0 ||
        r.sol !== rows[0].sol ||
        !Number.isFinite(r.close) ||
        r.close <= 0 ||
        !completeGrid(r.grid),
    )
  )
    return null;
  return {
    date: rows[0].date,
    sol: rows[0].sol,
    companies: rows.map(({ ticker, close, holdings, netClaims, lockedShare, grid }) => ({
      ticker,
      close,
      holdings,
      netClaims,
      lockedShare,
      grid,
    })),
  };
}
