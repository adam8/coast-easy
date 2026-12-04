const minute = 60_000;
const historyWindow = 120 * minute;
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const headers = {
  'Content-Type': 'application/json',
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export async function vesselHistory(request, db, now = Date.now()) {
  // The preview config binds D1 only for local development.
  if (!db || !localHosts.has(new URL(request.url).hostname)) {
    return new Response(null, { status: 404, headers });
  }
  if (request.method === 'HEAD') return new Response(null, { status: 204, headers });

  const start = now - historyWindow;
  try {
    const { results: positions } = await db.prepare(`
      SELECT vessel_id AS id, observed_at_ms AS time,
             latitude AS lat, longitude AS lon, speed_knots AS speed,
             course_degrees AS course, heading_degrees AS heading
      FROM vessel_positions
      WHERE vessel_id IN (SELECT vessel_id FROM position_vessels)
        AND observed_minute BETWEEN ? AND ?
        AND observed_at_ms BETWEEN ? AND ?
        AND (source GLOB 'open-waters:udp:*' OR source GLOB 'open-waters:station:*')
      ORDER BY vessel_id, observed_minute
    `).bind(Math.floor(start / minute), Math.floor(now / minute), start, now).all();
    return Response.json({ start, end: now, positions }, { headers });
  } catch (error) {
    console.warn('Vessel history query failed:', error.message);
    return new Response(null, { status: 503, headers });
  }
}
