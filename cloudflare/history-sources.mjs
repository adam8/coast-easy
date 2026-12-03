import { supplementalPosition } from '../public/open-waters.js';
import { fetchConditions, freshFor, sailingTimeUtc } from '../public/sailings.js';

const openWatersUrl = 'https://ais.openwaters.io/v1/stream';
const userAgent = 'Coast Easy History/1.0 (https://github.com/adam8/coast-easy)';
const positionFreshness = 120_000;

export function historicPosition(event, vessels, now) {
  const vessel = vessels.get(event?.mmsi);
  if (!vessel || event.license !== 'CC0-1.0' || event.synthesized !== false ||
      typeof event.source !== 'string' || !/^(?:udp|station):.+$/.test(event.source) ||
      event.stale === true || event.implausible === true || event.message?.Valid !== true ||
      !/(?:Z|[+-]\d{2}:\d{2})$/i.test(event.time ?? '')) return null;

  // The stream envelope can carry cached coordinates. Archive the packet's own fix.
  const position = supplementalPosition({
    ...event, lat: event.message.Latitude, lon: event.message.Longitude,
  }, now);
  if (!position || position.time > now || now - position.time > positionFreshness) return null;
  return { ...position, id: vessel.id, mmsi: vessel.mmsi, source: 'open-waters:' + event.source };
}

export function historicSailings(conditions, now) {
  const rows = new Map();
  for (const report of conditions.reports) {
    const route = conditions.routes[report.direction];
    if (!route?.available || !Number.isFinite(route.observedAt) || route.observedAt > now ||
        now - route.observedAt > freshFor || !Number.isFinite(report.observedAt) ||
        report.observedAt > now || now - report.observedAt > freshFor) continue;
    const key = report.direction + ':' + report.scheduled;
    if (rows.get(key)?.observedAt >= report.observedAt) continue;
    const actual = sailingTimeUtc(report.actual);
    const actualArrival = sailingTimeUtc(report.actualArrival);
    rows.set(key, {
      direction: report.direction,
      observedAt: report.observedAt,
      scheduled: sailingTimeUtc(report.scheduled),
      actual: actual !== null && actual <= report.observedAt ? actual : null,
      estimatedDeparture: sailingTimeUtc(report.estimatedDeparture),
      estimatedArrival: sailingTimeUtc(report.estimatedArrival),
      actualArrival: actualArrival !== null && actualArrival <= report.observedAt ? actualArrival : null,
      vessel: report.vessel.slice(0, 200),
      status: typeof report.status === 'string' ? report.status.slice(0, 60) : 'unknown',
    });
  }
  return [...rows.values()];
}

async function sampleGroup(vessels, request, timeoutMs) {
  const url = new URL(openWatersUrl);
  url.searchParams.set('mmsi', [...vessels.keys()].join(','));
  url.searchParams.set('snapshot', '1');
  const signal = AbortSignal.timeout(timeoutMs);
  const response = await request(url, { signal, headers: {
    Accept: 'text/event-stream', 'User-Agent': userAgent,
  } });
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    await response.body?.cancel();
    throw new Error('Open Waters stream returned HTTP ' + response.status);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const newest = new Map();
  let welcomed = false;
  let received = 0;
  let buffer = '';
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 512_000) throw new Error('Open Waters snapshot exceeded size limit');
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const event = JSON.parse(line.slice(6));
        if (event.type === 'error') throw new Error('Open Waters rejected the subscription');
        if (event.type === 'welcome') welcomed = true;
        if (event.type !== 'event') continue;
        received++;
        const position = historicPosition(event, vessels, Date.now());
        if (position && !(newest.get(position.id)?.time >= position.time)) newest.set(position.id, position);
      }
    }
  } catch (error) {
    if (!welcomed || !signal.aborted) throw error;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!welcomed) throw new Error('Open Waters snapshot did not start');
  return { rows: [...newest.values()], received };
}

export async function collectPositions(fleet, request = fetch, timeoutMs = 5000) {
  const vessels = fleet.filter(({ mmsi }) => mmsi);
  const rows = [];
  const errors = [];
  let received = 0;
  let successfulGroups = 0;
  // Anonymous subscriptions allow ten MMSIs per stream. Open one at a time.
  for (let offset = 0; offset < vessels.length; offset += 10) {
    const group = new Map(vessels.slice(offset, offset + 10).map((vessel) => [vessel.mmsi, vessel]));
    try {
      const sample = await sampleGroup(group, request, timeoutMs);
      rows.push(...sample.rows);
      received += sample.received;
      successfulGroups++;
    } catch (error) {
      errors.push('Group ' + (offset / 10 + 1) + ': ' + error.message);
    }
  }
  if (!successfulGroups) throw new Error(errors.join(' | ') || 'No vessels with MMSIs');
  return { rows, received, errors };
}

export async function collectSailingReports(request = fetch) {
  const errors = [];
  const conditions = await fetchConditions(async (url) => {
    const response = await request(url, {
      signal: AbortSignal.timeout(10_000),
      headers: { Accept: 'application/json', 'User-Agent': userAgent },
    });
    if (!response.ok) throw new Error('Sailing conditions returned HTTP ' + response.status);
    return response.json();
  }, { requireSailingTimestamp: true, onError: (error) => errors.push(error.message) });

  const now = Date.now();
  if (!Object.values(conditions.routes).some((route) => route.available &&
    Number.isFinite(route.observedAt) && route.observedAt <= now && now - route.observedAt <= freshFor)) {
    throw new Error('No fresh sailing conditions for the supported routes');
  }
  return { rows: historicSailings(conditions, now), received: conditions.reports.length, errors };
}
