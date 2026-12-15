-- Turnover Pulse: Cloudflare D1 (SQLite) schema.
-- Domain tables mirror RapidEye's public Partner API names. The front end computes the same
-- health score in TypeScript (src/lib/score.ts); the view below is the SQL version of it.

-- ---------------------------------------------------------------- domain

CREATE TABLE IF NOT EXISTS accounts (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  pms                 TEXT NOT NULL CHECK (pms IN ('Breezeway','Guesty','Hostaway','Hospitable','OwnerRez','Boom','Streamline')),
  tier                TEXT NOT NULL CHECK (tier IN ('Photos','Operations','Scale')),
  home_count          INTEGER NOT NULL,
  connected_at        TEXT NOT NULL,           -- ISO date the PMS was connected
  renews_at           TEXT,                    -- ISO date the annual contract renews
  rollout_stage       TEXT NOT NULL DEFAULT 'expand' CHECK (rollout_stage IN ('connect','baseline','checklist','pilot','review','expand')),
  ops_lead_name       TEXT,
  ops_lead_email      TEXT
);

CREATE TABLE IF NOT EXISTS properties (
  id                  TEXT PRIMARY KEY,
  account_id          TEXT NOT NULL REFERENCES accounts(id),
  name                TEXT NOT NULL,
  baseline_count      INTEGER NOT NULL DEFAULT 0 CHECK (baseline_count BETWEEN 0 AND 4)  -- up to 4 baselines per home
);
CREATE INDEX IF NOT EXISTS idx_properties_account ON properties(account_id);

CREATE TABLE IF NOT EXISTS cleaners (
  id                  TEXT PRIMARY KEY,
  account_id          TEXT NOT NULL REFERENCES accounts(id),
  name                TEXT NOT NULL,
  language            TEXT NOT NULL CHECK (language IN ('en','es'))
);

CREATE TABLE IF NOT EXISTS reservations (
  id                  TEXT PRIMARY KEY,
  property_id         TEXT NOT NULL REFERENCES properties(id),
  guest               TEXT,
  check_in            TEXT NOT NULL,
  check_out           TEXT NOT NULL,           -- a check-out is a turnover
  task_type           TEXT NOT NULL DEFAULT 'Standard turnover'
);
CREATE INDEX IF NOT EXISTS idx_reservations_checkout ON reservations(check_out);

CREATE TABLE IF NOT EXISTS inspections (
  id                  TEXT PRIMARY KEY,
  account_id          TEXT NOT NULL REFERENCES accounts(id),
  property_id         TEXT NOT NULL REFERENCES properties(id),
  reservation_id      TEXT REFERENCES reservations(id),
  cleaner_id          TEXT REFERENCES cleaners(id),
  status              TEXT NOT NULL CHECK (status IN ('pending','recording','processing','completed','failed')),
  failure_reason      TEXT CHECK (failure_reason IN ('analysis failed','analysis cancelled','inspection too short','inspection could not be completed')),
  delivery_sent       INTEGER,
  delivery_reason     TEXT CHECK (delivery_reason IN ('findings','missed_checklist_steps','below_threshold','clean')),
  report_url          TEXT,
  video_url           TEXT,
  created_at          TEXT NOT NULL,
  completed_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_inspections_account_created ON inspections(account_id, created_at);

CREATE TABLE IF NOT EXISTS checklist_items (
  id                  TEXT PRIMARY KEY,
  inspection_id       TEXT NOT NULL REFERENCES inspections(id),
  name                TEXT NOT NULL,           -- e.g. 'Kitchen: counters wiped'
  state               TEXT NOT NULL CHECK (state IN ('verified','missed','explained','not_checked','pending')),
  timestamp_seconds   INTEGER,
  image_url           TEXT,
  reason              TEXT,                    -- only when state = 'explained'
  CHECK (reason IS NULL OR state = 'explained')
);
CREATE INDEX IF NOT EXISTS idx_checklist_inspection ON checklist_items(inspection_id);

CREATE TABLE IF NOT EXISTS findings (
  id                      TEXT PRIMARY KEY,
  inspection_id           TEXT NOT NULL REFERENCES inspections(id),
  description             TEXT NOT NULL,
  room                    TEXT NOT NULL,
  severity                TEXT NOT NULL CHECK (severity IN ('MINOR','MODERATE','MAJOR')),
  category                TEXT NOT NULL CHECK (category IN ('damage','cleaning','lost_item')),
  comparison              TEXT NOT NULL CHECK (comparison IN ('new','pre_existing','not_compared')),
  video_timestamp_seconds INTEGER,
  detected_at             TEXT NOT NULL,
  status                  TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','accepted','task_created','claimed','dismissed')),
  dismiss_reason          TEXT CHECK (dismiss_reason IS NULL OR dismiss_reason IN ('lighting','staging_change','pre_existing','wrong_room','other')),
  claimable               INTEGER NOT NULL DEFAULT 0,   -- new damage that could be claimed
  estimated_cost          INTEGER
);
CREATE INDEX IF NOT EXISTS idx_findings_inspection ON findings(inspection_id);

-- ---------------------------------------------------------------- webhooks & operations

CREATE TABLE IF NOT EXISTS webhook_events (
  webhook_id          TEXT PRIMARY KEY,        -- dedupe key: delivery is at-least-once
  type                TEXT NOT NULL,
  inspection_id       TEXT,
  source              TEXT NOT NULL CHECK (source IN ('signed','demo')),
  payload             TEXT NOT NULL,
  received_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_received ON webhook_events(received_at);

-- One row per draft request: provider, latency, why it fell back. No message content is stored.
CREATE TABLE IF NOT EXISTS draft_log (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  provider            TEXT NOT NULL,           -- groq | gemini | workers-ai | template
  model               TEXT,
  latency_ms          INTEGER NOT NULL,
  fallback_reason     TEXT,
  cached              INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_draft_log_created ON draft_log(created_at);

-- Rate-limit counters. Kept in D1 (100k free writes/day) rather than KV (1k free writes/day).
CREATE TABLE IF NOT EXISTS rate_counters (
  key                 TEXT PRIMARY KEY,
  count               INTEGER NOT NULL,
  expires_at          INTEGER NOT NULL
);

-- Health score (0..100), the SQL twin of src/lib/score.ts. Six signals:
-- coverage 25, recording success 20, checklist 15, report delivery 10, FAR 20, false-positive 10.
-- FAR (findings actioned rate) = findings whose status is not 'new' / findings delivered.
-- False-positive signal = 1 - (dismissed / delivered) / 0.25, clamped to 0..1.
-- NULLIF guards every division; COALESCE supplies the same fallbacks as the TypeScript version
-- (0 when there is no evidence, 1 for FAR when there were no findings, 1 for false-positive likewise).
-- trend_points is the change vs the prior 14 days, or NULL when there was nothing to compare with.

DROP VIEW IF EXISTS account_health_14d;
CREATE VIEW account_health_14d AS
WITH win AS (
  SELECT 'cur' AS w, date('now', '-13 days') AS d0, date('now', '+1 day') AS d1
  UNION ALL
  SELECT 'prior', date('now', '-27 days'), date('now', '-13 days')
),
turn AS (
  SELECT p.account_id, win.w, COUNT(*) AS turnovers
  FROM reservations r
  JOIN properties p ON p.id = r.property_id
  JOIN accounts a ON a.id = p.account_id
  JOIN win ON r.check_out >= win.d0 AND r.check_out < win.d1
  WHERE r.check_out >= a.connected_at
  GROUP BY p.account_id, win.w
),
insp AS (
  SELECT i.account_id, win.w,
         COUNT(*)                                            AS inspections,
         SUM(i.status = 'failed')                            AS failed,
         SUM(i.status = 'completed' AND i.report_url IS NOT NULL) AS with_report
  FROM inspections i
  JOIN win ON i.created_at >= win.d0 AND i.created_at < win.d1
  GROUP BY i.account_id, win.w
),
chk AS (
  SELECT i.account_id, win.w,
         SUM(c.state = 'verified') AS verified,
         SUM(c.state = 'missed')   AS missed
  FROM checklist_items c
  JOIN inspections i ON i.id = c.inspection_id
  JOIN win ON i.created_at >= win.d0 AND i.created_at < win.d1
  GROUP BY i.account_id, win.w
),
fnd AS (
  SELECT i.account_id, win.w,
         COUNT(*)                          AS findings,
         SUM(f.status != 'new')            AS actioned,
         SUM(f.status = 'dismissed')       AS dismissed
  FROM findings f
  JOIN inspections i ON i.id = f.inspection_id
  JOIN win ON f.detected_at >= win.d0 AND f.detected_at < win.d1
  GROUP BY i.account_id, win.w
),
parts AS (
  SELECT a.id AS account_id, win.w,
    MIN(1.0, COALESCE(1.0 * insp.inspections / NULLIF(turn.turnovers, 0), 0))        AS coverage,
    COALESCE(1.0 - 1.0 * insp.failed / NULLIF(insp.inspections, 0), 0)                AS recording,
    COALESCE(1.0 * chk.verified / NULLIF(chk.verified + chk.missed, 0), 0)            AS checklist,
    COALESCE(1.0 * insp.with_report / NULLIF(insp.inspections, 0), 0)                 AS delivery,
    COALESCE(1.0 * fnd.actioned / NULLIF(fnd.findings, 0), 1)                         AS far,
    MAX(0.0, MIN(1.0, 1.0 - COALESCE(1.0 * fnd.dismissed / NULLIF(fnd.findings, 0), 0) / 0.25)) AS kept,
    COALESCE(turn.turnovers, 0) + COALESCE(insp.inspections, 0)                       AS has_data
  FROM accounts a
  CROSS JOIN win
  LEFT JOIN turn ON turn.account_id = a.id AND turn.w = win.w
  LEFT JOIN insp ON insp.account_id = a.id AND insp.w = win.w
  LEFT JOIN chk  ON chk.account_id  = a.id AND chk.w  = win.w
  LEFT JOIN fnd  ON fnd.account_id  = a.id AND fnd.w  = win.w
),
scored AS (
  SELECT *, 25 * coverage + 20 * recording + 15 * checklist + 10 * delivery + 20 * far + 10 * kept AS score
  FROM parts
)
SELECT
  c.account_id,
  ROUND(c.coverage * 100, 1)  AS coverage_pct,
  ROUND(c.recording * 100, 1) AS recording_success_pct,
  ROUND(c.checklist * 100, 1) AS checklist_pct,
  ROUND(c.delivery * 100, 1)  AS delivery_pct,
  ROUND(c.far * 100, 1)       AS far_pct,
  ROUND(c.kept * 100, 1)      AS findings_kept_pct,
  ROUND(c.score, 1)           AS health_score,
  CASE WHEN p.has_data = 0 THEN NULL ELSE ROUND(c.score - p.score, 1) END AS trend_points,
  CASE
    WHEN ROUND(c.score) >= 80 THEN 'healthy'
    WHEN ROUND(c.score) >= 60 THEN 'watch'
    ELSE 'at_risk'
  END AS status
FROM scored c
JOIN scored p ON p.account_id = c.account_id AND p.w = 'prior'
WHERE c.w = 'cur';

-- Agent run traces (M4). One row per orchestrated agent run. No finding text, no names: counts and timings only.
CREATE TABLE IF NOT EXISTS agent_traces (
  id            TEXT PRIMARY KEY,
  created_at    TEXT NOT NULL,
  agent         TEXT NOT NULL,
  account_id    TEXT NOT NULL,
  provider      TEXT NOT NULL,
  model         TEXT,
  cached        INTEGER NOT NULL DEFAULT 0,
  fell_back     INTEGER NOT NULL DEFAULT 0,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_ms      INTEGER NOT NULL DEFAULT 0,
  injections    INTEGER NOT NULL DEFAULT 0,
  pii_masked    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_agent_traces_created ON agent_traces (created_at);
