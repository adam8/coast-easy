const minute = 60_000;
const historyWindow = 120 * minute;
const cacheWindow = 5 * minute;
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const headers = {
  'Content-Type': 'application/json',
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
const dataLicense = {
  attribution: 'Contains information from the Open Waters AIS volunteer database.',
  source: 'https://openwaters.io/ais/#license',
  license: 'ODbL 1.0',
  licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
  processing: 'Volunteer positions sampled about every five minutes and normalized to latitude, longitude and UTC timestamps.',
};

export async function vesselHistory(request, db, { publicPlayback = false, cache, waitUntil, now = Date.now() } = {}) {
  const url = new URL(request.url);
  if (!db || (!publicPlayback && !localHosts.has(url.hostname))) {
    return new Response(null, { status: 404, headers });
  }
  if (request.method === 'HEAD') return new Response(null, { status: 204, headers });

  const end = publicPlayback ? Math.floor(now / cacheWindow) * cacheWindow : now;
  const start = end - historyWindow;
  // All visitors at the same edge can share a single two-hour snapshot.
  const key = publicPlayback && cache && waitUntil
    ? new Request(new URL('/api/vessel-history?window=' + end, url.origin))
    : null;
  if (key) {
    const saved = await cache.match(key).catch(() => undefined);
    if (saved?.ok) return saved;
  }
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
    `).bind(Math.floor(start / minute), Math.floor(end / minute), start, end).all();
    const response = Response.json({ start, end, positions, ...dataLicense }, {
      headers: publicPlayback ? {
        'Cache-Control': 'public, max-age=60, s-maxage=300',
        'Access-Control-Allow-Origin': '*',
      } : headers,
    });
    if (key) waitUntil(cache.put(key, response.clone()).catch(() => {}));
    return response;
  } catch (error) {
    console.warn('Vessel history query failed:', error.message);
    return new Response(null, { status: 503, headers });
  }
}
