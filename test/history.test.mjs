import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from '../cloudflare/history-worker.mjs';
import { historicPosition, historicSailings } from '../cloudflare/history-sources.mjs';
import { pruneHistory, writePositions, writeSailings } from '../cloudflare/history-store.mjs';
import { decodeConditions } from '../public/sailings.js';
import { vesselHistory } from '../cloudflare/vessel-history.mjs';
import { historyReports, historyTracks } from '../public/vessel-history.js';

const now = Date.parse('2026-12-03T08:05:00Z');
const minute = 60_000;
const vessel = { id: 'ORCA', mmsi: 316030627 };
const vessels = new Map([[vessel.mmsi, vessel]]);
const event = {
  type: 'event', msg_type: 'PositionReport', mmsi: vessel.mmsi,
  time: '2026-12-03T00:04:52-08:00', license: 'CC0-1.0', source: 'udp:volunteer', synthesized: false,
  lat: 49.8, lon: -124.9,
  message: { Valid: true, Latitude: 49.77, Longitude: -124.73, Sog: 16, Cog: 245.2, TrueHeading: 511 },
};
const position = historicPosition(event, vessels, now);
const conditionsFixture = {
  routes: [{
    routeCode: 'PWRCMX', dataStatus: 'available', observedAt: '2026-12-03T08:04:55Z',
    sailings: [{
      serviceDate: '2026-12-02', arrivalDate: '2026-12-03', scheduledTime: '11:15 PM',
      actualDepartureTime: '11:22 PM', estimatedDepartureTime: '11:20 PM',
      estimatedArrivalTime: '12:52 AM', actualArrivalTime: '12:54 AM',
      vesselName: 'Salish Orca', status: 'arrived', statusObservedAt: '2026-12-03T08:04:00Z',
    }],
  }],
};

function database(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL('../cloudflare/migrations/0001_history.sql', import.meta.url), 'utf8'));
  const db = {
    prepare(sql) {
      return { bind: (...values) => ({
        run: () => ({ meta: sqlite.prepare(sql).run(...values) }),
        all: () => ({ results: sqlite.prepare(sql).all(...values) }),
      }) };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((statement) => statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { sqlite, db };
}

test('archive actual licensed fixes with their original offset timestamp and raw coordinates', () => {
  assert.equal(position.time, Date.parse('2026-12-03T08:04:52Z'));
  assert.equal(position.lat, event.message.Latitude);
  assert.equal(position.heading, null);
  assert.equal(position.source, 'open-waters:udp:volunteer');
});

test('serve only recent eligible positions through a local archive binding', async (t) => {
  const { db } = database(t);
  await writePositions(db, [
    { ...position, time: now - 119 * minute },
    { ...position, time: now - 121 * minute },
    { ...position, time: now + minute },
    { ...position, time: now - minute, source: 'aisstream' },
  ]);
  const path = '/api/vessel-history';
  const local = new Request('http://127.0.0.1:8787' + path);
  assert.equal((await vesselHistory(new Request('https://coasteasy.com' + path), db, { now })).status, 404);
  assert.equal((await vesselHistory(local, undefined, { now })).status, 404);
  assert.equal((await vesselHistory(new Request(local, { method: 'HEAD' }), db, { now })).status, 204);
  const response = await vesselHistory(local, db, { now });
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  const data = await response.json();
  assert.equal(data.start, now - 120 * minute);
  assert.deepEqual(data.positions.map(({ time }) => time), [now - 119 * minute]);
});

test('public playback offers licensed JSON and shares the same snapshot across query strings', async (t) => {
  const { db } = database(t);
  await writePositions(db, [{ ...position, time: now - minute }]);
  const snapshots = new Map();
  const options = {
    now,
    publicPlayback: true,
    waitUntil: () => {},
    cache: {
      match: async (request) => snapshots.get(request.url)?.clone(),
      put: async (request, response) => snapshots.set(request.url, response),
    },
  };
  const url = 'https://coasteasy.com/api/vessel-history';
  const response = await vesselHistory(new Request(url), db, options);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  const data = await response.json();
  assert.equal(data.license, 'ODbL 1.0');
  assert.equal(data.positions.length, 1);
  const cached = await vesselHistory(new Request(url + '?extra=ignored'), {
    prepare: () => assert.fail('The cached snapshot needs no database query'),
  }, { ...options, now: now + minute });
  assert.deepEqual(await cached.json(), data);
  assert.equal(snapshots.size, 1);
});

test('scrub vessels together and leave gaps beyond the interpolation limit', () => {
  const point = { id: 'ORCA', time: now, lat: 49, lon: -124, speed: 10, course: 90 };
  const tracks = historyTracks([
    { ...point, time: now + 5 * minute, lat: 49.1 },
    point,
    { ...point, time: now + 20 * minute, lat: 49.2 },
    { ...point, id: 'ISKY', time: now + 2 * minute },
  ]);
  assert.equal(historyReports(tracks, now - 1).size, 0);
  const frame = historyReports(tracks, now + 2.5 * minute);
  assert.equal(frame.get('ORCA').position.lat, 49.05);
  assert.equal(frame.get('ORCA').position.time, now);
  assert(frame.has('ISKY'));
  assert(!historyReports(tracks, now + 10 * minute).has('ORCA'));
  assert.equal(historyReports(tracks, now + 20 * minute).get('ORCA').position.lat, 49.2);
});

test('reject stale, future, simulated, unauthorized and positionless reports', () => {
  for (const overrides of [
    { time: '2026-12-03T08:02:59Z' }, { time: '2026-12-03T08:05:01Z' },
    { time: '2026-12-03T08:04:52' }, { time: 'invalid' }, { time: null },
    { synthesized: true }, { synthesized: undefined }, { license: 'aishub-terms' },
    { source: 'aishub' }, { source: 'aisstream' }, { mmsi: 999999999 },
    { msg_type: 'StaticDataReport' }, { message: { Valid: true } },
    { message: { ...event.message, Valid: false } },
  ]) assert.equal(historicPosition({ ...event, ...overrides }, vessels, now), null, JSON.stringify(overrides));
});

test('positions deduplicate by vessel and UTC minute and keep valid out-of-order buckets', async (t) => {
  const { db, sqlite } = database(t);
  assert.equal(await writePositions(db, [position]), 1);
  assert.equal(await writePositions(db, [position, { ...position, time: position.time - 1 }]), 0);
  assert.equal(await writePositions(db, [{ ...position, time: position.time - minute }]), 1);
  assert.equal(await writePositions(db, [{ ...position, id: 'retired' }]), 1);
  const rows = sqlite.prepare('SELECT observed_at_ms FROM vessel_positions WHERE vessel_id=? AND observed_minute BETWEEN ? AND ? ORDER BY observed_at_ms').all('ORCA', now / minute - 2, now / minute);
  assert.deepEqual(rows.map((row) => row.observed_at_ms), [position.time - minute, position.time]);
  assert.equal(await pruneHistory(db, now), 3);
});

test('sailing times convert Pacific dates through midnight to UTC and require real fresh timestamps', () => {
  const read = (fixture = conditionsFixture) => historicSailings(decodeConditions(fixture, { requireSailingTimestamp: true }), now);
  const [row] = read();
  assert.equal(row.observedAt, Date.parse('2026-12-03T08:04:00Z'));
  assert.equal(row.scheduled, Date.parse('2026-12-03T06:15:00Z'));
  assert.equal(row.actual, Date.parse('2026-12-03T06:22:00Z'));
  assert.equal(row.estimatedArrival, Date.parse('2026-12-03T07:52:00Z'));
  assert.equal(row.actualArrival, Date.parse('2026-12-03T07:54:00Z'));
  for (const value of [undefined, '2026-12-03T07:54:59Z', '2026-12-03T08:04:00', '2026-12-03T08:05:01Z']) {
    const altered = structuredClone(conditionsFixture);
    altered.routes[0].sailings[0].statusObservedAt = value;
    assert.deepEqual(read(altered), []);
  }
  assert.deepEqual(read({ ...conditionsFixture, meta: { stale: true } }), []);
});

test('sailing history stores changed reports and rejects repeats and older updates', async (t) => {
  const { db, sqlite } = database(t);
  const [row] = historicSailings(decodeConditions(conditionsFixture), now);
  assert.equal(await writeSailings(db, [row]), 1);
  assert.equal(await writeSailings(db, [row, { ...row, observedAt: row.observedAt + 1 }]), 0);
  assert.equal(await writeSailings(db, [{ ...row, observedAt: row.observedAt + 2, status: 'delayed' }]), 1);
  assert.equal(await writeSailings(db, [{ ...row, observedAt: row.observedAt + 1, status: 'cancelled' }]), 0);
  assert.equal(sqlite.prepare('SELECT count(*) AS total FROM sailing_observations').get().total, 2);
  assert.equal(await pruneHistory(db, now), 2);
});

test('scheduled handler writes both datasets without HTTP requests from a visitor', async (t) => {
  const { db, sqlite } = database(t);
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('openwaters.io')) {
      const mmsis = url.searchParams.get('mmsi').split(',');
      const events = [{ type: 'welcome' }, ...(mmsis.includes(String(vessel.mmsi)) ? [event] : [])];
      return new Response(events.map((value) => 'data: ' + JSON.stringify(value) + '\n\n').join(''), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    if (String(url).includes('/noncapacity/')) {
      return Response.json({ routes: conditionsFixture.routes.map(({ routeCode, ...route }) => ({ routeCode, currentConditions: route })) });
    }
    return Response.json(conditionsFixture);
  });
  const config = JSON.parse(readFileSync(new URL('../wrangler.history.jsonc', import.meta.url), 'utf8'));
  assert.deepEqual(config.triggers.crons, ['*/5 * * * *']);
  const env = { HISTORY: db, ...config.vars };
  await worker.scheduled({ scheduledTime: now }, env);
  await worker.scheduled({ scheduledTime: now }, env);
  const health = sqlite.prepare('SELECT collector, observations_written FROM collection_health ORDER BY collector').all();
  assert.deepEqual(health.map((row) => [row.collector, row.observations_written]), [['positions', 1], ['sailings', 1]]);
  assert.equal(worker.fetch().status, 404);
});

test('scheduled failures are recorded and sailing collection can be disabled', async (t) => {
  const { db, sqlite } = database(t);
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.hostname, 'ais.openwaters.io');
    requests++;
    return new Response(null, { status: 429 });
  });
  const env = { HISTORY: db, HISTORY_SAILINGS_AUTHORIZED: 'false' };
  await assert.rejects(worker.scheduled({ scheduledTime: now }, env), /collection failed/);
  assert.equal(requests, 4);
  const runs = sqlite.prepare('SELECT collector, status, error FROM collection_runs ORDER BY collector').all();
  assert.deepEqual(runs.map((run) => run.status), ['failed', 'disabled']);
  assert.match(runs[0].error, /HTTP 429/);
});
