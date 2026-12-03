const insertVessels = `
  INSERT INTO position_vessels (vessel_id)
  SELECT DISTINCT json_extract(value, '$.id') FROM json_each(?)
  WHERE true ON CONFLICT DO NOTHING
`;

const insertPositions = `
  INSERT INTO vessel_positions (
    vessel_id, observed_minute, observed_at_ms, mmsi, latitude, longitude,
    speed_knots, course_degrees, heading_degrees, source
  )
  SELECT json_extract(value, '$.id'), json_extract(value, '$.time') / 60000,
         json_extract(value, '$.time'), json_extract(value, '$.mmsi'),
         json_extract(value, '$.lat'), json_extract(value, '$.lon'),
         json_extract(value, '$.speed'), json_extract(value, '$.course'),
         json_extract(value, '$.heading'), json_extract(value, '$.source')
  FROM json_each(?) WHERE true
  ON CONFLICT DO NOTHING
`;

const insertSailings = `
  WITH incoming AS (
    SELECT json_extract(value, '$.direction') AS direction,
           json_extract(value, '$.scheduled') AS scheduled_departure_ms,
           json_extract(value, '$.observedAt') AS observed_at_ms,
           json_extract(value, '$.actual') AS actual_departure_ms,
           json_extract(value, '$.estimatedDeparture') AS estimated_departure_ms,
           json_extract(value, '$.estimatedArrival') AS estimated_arrival_ms,
           json_extract(value, '$.actualArrival') AS actual_arrival_ms,
           json_extract(value, '$.vessel') AS vessel,
           json_extract(value, '$.status') AS status
    FROM json_each(?)
  )
  INSERT INTO sailing_observations (
    direction, scheduled_departure_ms, observed_at_ms, actual_departure_ms,
    estimated_departure_ms, estimated_arrival_ms, actual_arrival_ms, vessel, status, source
  )
  SELECT i.*, 'bcferriesapi.ca'
  FROM incoming i
  LEFT JOIN sailing_observations p
    ON p.direction = i.direction AND p.scheduled_departure_ms = i.scheduled_departure_ms
    AND p.observed_at_ms = (
      SELECT max(observed_at_ms) FROM sailing_observations
      WHERE direction = i.direction AND scheduled_departure_ms = i.scheduled_departure_ms
    )
  WHERE p.observed_at_ms IS NULL OR (
    i.observed_at_ms > p.observed_at_ms AND (
      i.actual_departure_ms IS NOT p.actual_departure_ms
      OR i.estimated_departure_ms IS NOT p.estimated_departure_ms
      OR i.estimated_arrival_ms IS NOT p.estimated_arrival_ms
      OR i.actual_arrival_ms IS NOT p.actual_arrival_ms
      OR i.vessel IS NOT p.vessel OR i.status IS NOT p.status
    )
  )
  ON CONFLICT DO NOTHING
`;

export async function writePositions(db, rows) {
  if (!rows.length) return 0;
  const json = JSON.stringify(rows);
  const [, result] = await db.batch([
    db.prepare(insertVessels).bind(json),
    db.prepare(insertPositions).bind(json),
  ]);
  return result.meta.changes;
}

export async function writeSailings(db, rows) {
  if (!rows.length) return 0;
  const result = await db.prepare(insertSailings).bind(JSON.stringify(rows)).run();
  return result.meta.changes;
}

export async function pruneHistory(db, cutoff) {
  const expired = await db.batch([
    db.prepare(`DELETE FROM vessel_positions WHERE (vessel_id, observed_minute) IN (
      SELECT vessel_id, observed_minute FROM vessel_positions
      WHERE vessel_id IN (SELECT vessel_id FROM position_vessels) AND observed_minute < ?
      LIMIT 3000
    )`).bind(Math.floor(cutoff / 60_000)),
    db.prepare(`DELETE FROM sailing_observations WHERE (direction, scheduled_departure_ms, observed_at_ms) IN (
      SELECT direction, scheduled_departure_ms, observed_at_ms FROM sailing_observations
      WHERE observed_at_ms < ? ORDER BY observed_at_ms LIMIT 3000
    )`).bind(cutoff),
    db.prepare(`DELETE FROM collection_runs WHERE (scheduled_at_ms, collector) IN (
      SELECT scheduled_at_ms, collector FROM collection_runs
      WHERE scheduled_at_ms < ? ORDER BY scheduled_at_ms LIMIT 3000
    )`).bind(cutoff),
  ]);
  return expired.reduce((count, result) => count + result.meta.changes, 0);
}

export function recordRun(db, run) {
  return db.prepare(`
    INSERT INTO collection_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (scheduled_at_ms, collector) DO UPDATE SET
      finished_at_ms = excluded.finished_at_ms,
      status = excluded.status,
      received_count = excluded.received_count,
      eligible_count = excluded.eligible_count,
      written_count = collection_runs.written_count + excluded.written_count,
      error = excluded.error
  `).bind(run.scheduledAt, run.collector, run.finishedAt, run.status, run.received, run.eligible,
    run.written, run.error).run();
}
