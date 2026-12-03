CREATE TABLE vessel_positions (
  vessel_id TEXT NOT NULL,
  observed_minute INTEGER NOT NULL,
  observed_at_ms INTEGER NOT NULL,
  mmsi INTEGER NOT NULL,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  speed_knots REAL,
  course_degrees REAL,
  heading_degrees REAL,
  source TEXT NOT NULL,
  PRIMARY KEY (vessel_id, observed_minute),
  CHECK (observed_minute = observed_at_ms / 60000)
) WITHOUT ROWID;

-- Keep an inexpensive list of keys for indexed expiry, including retired vessels.
CREATE TABLE position_vessels (
  vessel_id TEXT PRIMARY KEY
) WITHOUT ROWID;

CREATE TABLE sailing_observations (
  direction TEXT NOT NULL,
  scheduled_departure_ms INTEGER NOT NULL,
  observed_at_ms INTEGER NOT NULL,
  actual_departure_ms INTEGER,
  estimated_departure_ms INTEGER,
  estimated_arrival_ms INTEGER,
  actual_arrival_ms INTEGER,
  vessel TEXT NOT NULL,
  status TEXT NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY (direction, scheduled_departure_ms, observed_at_ms)
) WITHOUT ROWID;
CREATE INDEX sailing_observations_expiry ON sailing_observations (observed_at_ms);

CREATE TABLE collection_runs (
  scheduled_at_ms INTEGER NOT NULL,
  collector TEXT NOT NULL,
  finished_at_ms INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'partial', 'failed', 'disabled')),
  received_count INTEGER NOT NULL,
  eligible_count INTEGER NOT NULL,
  written_count INTEGER NOT NULL,
  error TEXT,
  PRIMARY KEY (scheduled_at_ms, collector)
) WITHOUT ROWID;

CREATE VIEW collection_health AS
SELECT collector, max(finished_at_ms) AS last_run_at_ms,
       max(CASE WHEN status = 'ok' THEN finished_at_ms END) AS last_success_at_ms,
       max(CASE WHEN written_count > 0 THEN finished_at_ms END) AS last_write_at_ms,
       sum(written_count) AS observations_written,
       sum(status IN ('partial', 'failed')) AS runs_with_failures
FROM collection_runs GROUP BY collector;
