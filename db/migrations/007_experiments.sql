-- 007_experiments: ablation runs for the forecast models (`datrisk experiment`,
-- docs/analysis-plan.md, I). Each run tries covariate sets, transforms and targets under
-- the same evaluation as production and stores the scores; the methodology page shows the
-- latest run per kind. Append-only, like the other ml tables.

CREATE TABLE ml.experiments (
    experiment_id uuid PRIMARY KEY,
    kind          text NOT NULL CHECK (kind IN ('sol', 'dat')),  -- sol = LightGBM, dat = Chronos-2
    created_at    timestamptz NOT NULL DEFAULT now(),
    origin        date NOT NULL,          -- last session the run could see
    model_ver     text NOT NULL,
    config        jsonb NOT NULL,
    results       jsonb NOT NULL
);
CREATE INDEX experiments_kind_idx ON ml.experiments (kind, created_at DESC);
