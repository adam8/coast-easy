# Coast Easy

A Node.js ferry tracker with a map, fleet search, wakes, and a speed chart.

Run `npm ci` and `npm run dev` with Node.js 24 or later. The server defaults to port 3000 and honors `PORT`. The interactive demo uses simulated positions moving along published ferry routes. Set `AISSTREAM_API_KEY` as a server-side environment secret or in a local ignored `.env` file, then restart to receive live AIS reports. The key is never sent to the browser.

The Node server delivers live updates with server-sent events. The Cloudflare Worker uses a same-origin WebSocket. The service keeps the last report and up to 15 minutes of positions per vessel in memory. The roster comes from the [BC Ferries fleet directory](https://www.bcferries.com/on-the-ferry/our-fleet), with MMSIs matched against public AIS vessel listings. Vessels remain in the roster when reports are unavailable. The demo shows a subset of simulated vessels.

## Cloudflare deployment

In **Workers & Pages**, create a Worker by importing the GitHub repository. Use the Worker name `coast-easy`, the repository root, and the `main` production branch. Set the deploy command to `npm run deploy`. Wrangler builds the assets with `npm run build` from `wrangler.jsonc`. [Cloudflare Git integration](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/)

Add `AISSTREAM_API_KEY` as a **Secret** in the Worker's **Settings → Variables and Secrets**. The Worker serves the demo until the secret is set. With the secret configured, one Durable Object shares an AIS subscription across active viewers and stores last known positions. Test the generated `workers.dev` URL before connecting a custom domain. [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

Run `npm run deploy -- --dry-run` to package and check the build locally. Run `npx wrangler dev` for a local preview of the Worker.

## Planner and offline use

Open the app once while online over HTTPS or localhost so the browser can save the app, roster, routes, and coastline. On that browser, the app can then reopen offline. It keeps the latest AIS reports and up to 15 minutes of track history preceding each report on the device. The status badge shows when the browser is offline or the live feed is disconnected. Live updates resume when the connection recovers.

Vessel detail cards show Wikimedia Commons photos where available. Each thumbnail credits its photographer and links to the original file and license. The app loads photos on demand and keeps viewed thumbnails for offline use. The thumbnails in `public/vessels/` are resized WebP copies under the licenses in `public/vessel-photos.js`. The photo of Pune'luxutth shows the same vessel under its former name, Kuper.

To install Coast Easy, use the **Install** button when it appears or your browser's app installation menu. On iPhone and iPad, use Safari's **Share → Add to Home Screen**. The installed app opens in its own window and uses the same offline data.

The sailing planner covers ten crossings in both directions:

- Horseshoe Bay–Departure Bay, Tsawwassen–Swartz Bay, and Tsawwassen–Duke Point
- Horseshoe Bay–Langdale and Saltery Bay–Earls Cove
- Comox (Little River)–Powell River (Westview) and Westview–Blubber Bay (Texada Island)
- Horseshoe Bay–Snug Cove (Bowen Island), Nanaimo Harbour–Descanso Bay (Gabriola Island), and Swartz Bay–Fulford Harbour (Salt Spring Island)

Choose a departure date and swipe through its scheduled departure and arrival times. Select a sailing to see its crossing and the latest available arrival estimate on the map. The planner uses fresh estimates from the [BC Ferries API community feed](https://bcferriesapi.ca/) when available and the saved timetable offline. For a ferry already underway with no published ETA, it can estimate arrival from the reported departure and the scheduled crossing time. The timetable labels the source of each arrival time and displays scheduled and reported departures.

The Node server polls conditions every minute and keeps up to 30 days of departures observed while it is running in `data/observed-sailings.sqlite`. A static build stores the reports it sees while Coast Easy is open. To update the bundled timetable, download the [BC Ferries GTFS ZIP](https://data.trilliumtransit.com/gtfs/bcferries-bc-ca/bcferries-bc-ca.zip), run `python3 scripts/import-sailings.py path/to/feed.zip`, and rebuild.

Routes and terminal coordinates come from the [BC Ferries GTFS feed](https://www.transit.land/feeds/f-c0-bcferries~bc~ca) dated November 11, 2026. The basemap uses [OpenFreeMap](https://openfreemap.org/), OpenMapTiles and OpenStreetMap data. The fallback coastline uses [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/).

On phones, the sailing planner floats over the chart. Select a port to frame it and its available crossings on the map. Selecting both ports frames the chosen crossing. **Recenter map** returns to that view. **Map options** contains zoom controls, the region picker, and a toggle for other ferry routes.

Choose **Salish Sea (Protomaps pilot)** under **Map options** to try the regional basemap. The pilot covers the major crossings from zoom 0 through 12. **Download Salish Sea map** saves the 15.4 MB archive on the current device. The app renders the pilot labels locally and can reopen the saved map offline.

The included archive is an extract of the November 20, 2026 Protomaps basemap. It uses OpenStreetMap and Natural Earth data. The build divides the archive into 128 KiB files so the web app can load only the parts it needs on a static host. The archive is distributed as an ODbL Produced Work with attribution in MapLibre. [Protomaps basemap downloads and licensing](https://docs.protomaps.com/basemaps/downloads)

```sh
pmtiles extract https://build.protomaps.com/20261120.pmtiles public/maps/salish-sea-20261120.pmtiles \
  --bbox=-125.05,48.36,-122.50,49.95 --maxzoom=12
```

## Historical collection

`coast-easy-history` is a separate, scheduled-only Cloudflare Worker. It writes to the private `coast-easy-history` D1 database. The existing web Worker, AIS Durable Object, browser fallback, offline cache and local Node collector keep their current roles. Closing the site or losing every browser connection has no effect on the history cron.

- Every five minutes the Worker samples short Open Waters AIS streams with a snapshot request. It uses anonymous groups of up to 10 roster MMSIs and opens one group at a time for up to five seconds. This uses source-specific position packets and avoids running a second permanent socket or paying to keep a Durable Object active. Each sample keeps the latest eligible fix it receives for a vessel. D1 keeps the first accepted fix in each vessel's UTC minute. Late fixes in empty minutes can be stored within a two-minute freshness window. Unobserved minutes stay empty.
- On the same five-minute tick, the sailing job polls the two existing community Conditions API feeds using the shared decoder. It requires a fresh timestamp on both the route and the individual sailing. It stores observed changes to each direction and scheduled departure, including estimated times, actual times when published, vessel and status. Equal or older timestamps than the latest stored observation are ignored. Published actual times later than their observation are discarded. A repeat with identical fields does not create another row. The route set comes from the planner, and the provider may omit arrival or status observations.
- All stored times are UTC Unix milliseconds except the position bucket, which is the UTC Unix minute. Scheduled, actual and estimated sailing clocks are converted from the planner's BC Pacific time convention (UTC−07:00). The provider's original observation time is separate from the scheduled run time. The position primary key covers per-vessel minute ranges. Multiple vessels can share a single playback timeline by querying their keys together and ordering by `observed_at_ms`.
- Each job records its scheduled and finished times, status, received, eligible and written counts, and any error. A successful poll can have zero observations. `last_write_at_ms` in `collection_health` distinguishes actual writes from successful empty polls. `partial` reports a failed upstream batch with other results still committed. The retention job reports the total rows removed in `received_count`.
- Hourly cleanup expires positions by observation minute, sailing observations by observation time, and logs by scheduled time. `HISTORY_RETENTION_DAYS` defaults to 30. Each cleanup removes up to 3,000 expired rows per table. A large reduction in retention takes multiple runs. A completely missed poll leaves a gap. The collector does not backfill or interpolate.

### Data permissions

The position archive accepts only real Open Waters receiver packets marked `CC0-1.0` from volunteer UDP or authenticated stations. It credits the provider in the source ID and stores normalized fixes rather than raw messages. Coast Easy offers the two-hour playback dataset as JSON under ODbL 1.0 with Open Waters attribution and a description of the sampling and normalization. **Download positions** saves the exact snapshot used by the map. The public endpoint serves only the playback window. Confirm a suitable hosted plan with Open Waters for commercial use. [Open Waters source policy](https://openwaters.io/ais/#license) · [Open Waters API](https://openwaters.io/api/ais/)

AISHub permits attributed map display and restricts redistribution of raw positions and tracks. It is excluded from D1. AIS Stream remains a live source in the existing app. Its published docs announce a December 31, 2026 shutdown, and no grant for historical storage or redistribution was found. Its packets, including copies re-served by Open Waters, are excluded. [AISHub terms](https://www.aishub.net/terms) · [AIS Stream documentation](https://aisstream.io/documentation/) · [AIS Stream licensing discussion](https://github.com/aisstream/issues/issues/290)

The project configuration enables collection of normalized sailing observations for this private archive. Set `HISTORY_SAILINGS_AUTHORIZED` to `false` to pause it. The community Conditions API repository's MIT license covers its code. Its public documentation does not specify archival or redistribution terms for the upstream sailing data. Confirm reuse terms before publishing any historical Conditions data. [Conditions API and code license](https://github.com/samuel-pratt/bc-ferries-api)

### Deploy on Cloudflare

Use a Wrangler login or token with Workers and D1 access. The history config's all-zero ID is for local use. Keep the real database ID in the ignored deployment config, or set it in a separate CI configuration for this Worker.

```sh
npx wrangler d1 create coast-easy-history --update-config=false
cp wrangler.history.jsonc wrangler.history.local.jsonc
# Replace database_id in wrangler.history.local.jsonc with the returned UUID.
npx wrangler d1 migrations apply HISTORY --remote --config wrangler.history.local.jsonc
npx wrangler deploy --config wrangler.history.local.jsonc
```

Set retention and polling cadence in the deployment config. The cron expression controls both collectors. If you already made a deployment copy, update its cron to `*/5 * * * *` and set `HISTORY_SAILINGS_AUTHORIZED` to `true` before redeploying. The database is bound as `HISTORY`. Apply migrations before deploying changes that depend on them. The scheduled Worker has no public route. Check its Cron Trigger and Recent Events in Cloudflare after deployment.

### Vessel playback

The public map Worker binds the archive as `HISTORY` and enables playback with `HISTORY_PLAYBACK_PUBLIC`. The **History** button opens a shared timeline for a two-hour snapshot that refreshes every five minutes and ends at the latest recorded fix in the snapshot. Play advances two minutes per second. The map estimates positions between fixes up to eight minutes apart and leaves longer gaps visible. **Back to live** restores the current feed.

`GET /api/vessel-history` returns the positions and data license notice. The map Worker can reuse a snapshot across visitors at the same Cloudflare edge. Requests use a fixed time window, and the query only reads archived volunteer vessel positions. The GitHub deployment uses the existing D1 schema.

### Preview vessel playback locally

With Wrangler signed in and the database ID set in `wrangler.history.local.jsonc`, run `npm run preview:history` and open `http://127.0.0.1:8787` on the machine running Wrangler. The generated and ignored `wrangler.playback.local.jsonc` binds the remote archive to a local copy of the map Worker. For an isolated D1 preview, run the local migrations, then run `node scripts/configure-history-preview.mjs --local` and `npx wrangler dev --ip 127.0.0.1 --config wrangler.playback.local.jsonc`.

### Verify with no browsers connected

Close any Coast Easy tabs, wait for the next five-minute tick after the trigger starts, and run these against the archive. New `positions` and `sailings` runs confirm that both collectors ran. A newer `last_write` and new UTC rows confirm that eligible reports arrived. If there are successful polls with no writes, inspect the eligible counts. Repeated sailing conditions can produce successful runs with zero writes.

```sh
npx wrangler d1 execute HISTORY --remote --config wrangler.history.local.jsonc \
  --command "SELECT collector, datetime(last_run_at_ms / 1000, 'unixepoch') AS last_run_utc, datetime(last_success_at_ms / 1000, 'unixepoch') AS last_success_utc, datetime(last_write_at_ms / 1000, 'unixepoch') AS last_write_utc, observations_written, runs_with_failures FROM collection_health"
npx wrangler d1 execute HISTORY --remote --config wrangler.history.local.jsonc \
  --command "SELECT datetime(scheduled_at_ms / 1000, 'unixepoch') AS run_utc, collector, status, received_count, eligible_count, written_count, error FROM collection_runs ORDER BY scheduled_at_ms DESC LIMIT 12"
```

For a future shared timeline, bind one millisecond start (inclusive) and end (exclusive) and their corresponding Unix minute bounds. For example, this queries two vessels over the previous hour and uses the primary key for the minute range.

```sql
SELECT vessel_id, observed_at_ms, latitude, longitude,
       speed_knots, course_degrees, heading_degrees, source
FROM vessel_positions
WHERE vessel_id IN ('ORCA', 'ISKY')
  AND observed_minute BETWEEN unixepoch('now', '-1 hour') / 60 AND unixepoch('now') / 60
  AND observed_at_ms >= unixepoch('now', '-1 hour') * 1000
  AND observed_at_ms < unixepoch('now') * 1000
ORDER BY observed_at_ms, vessel_id;
```

### Local verification

Run `npm test` for deterministic fixtures that exercise UTC conversion, source and stale-report filtering, D1-compatible SQLite deduplication, and both scheduled jobs without browser activity. `npm run dev` still starts the regular Node app. To exercise a real local D1 database and Wrangler scheduler, use two terminals.

```sh
npx wrangler d1 migrations apply HISTORY --local --config wrangler.history.jsonc
npx wrangler dev --test-scheduled --config wrangler.history.jsonc --port 8788
```

```sh
curl --fail 'http://127.0.0.1:8788/__scheduled?cron=*/5%20*%20*%20*%20*'
npx wrangler d1 execute HISTORY --local --config wrangler.history.jsonc \
  --command "SELECT * FROM collection_health"
```

This calls Open Waters and the community Conditions API. The fixture suite is the deterministic check when provider access is unavailable. Keep the same persistence directory for local migration, dev and querying.

### Size and cost

At 40 vessels and one fix per vessel every five minutes, the maximum is 11,520 position rows/day and 345,600 over 30 days, assuming one execution per tick. Budget roughly 20–40 MB for position rows and SQLite overhead at that volume. The sampling primary key also provides the playback index without a separate index write for each fix. Actual volume depends on licensed coverage and observed sailing changes.

At full coverage, position insertions plus expiry account for about 23,040 row writes/day in steady state. D1 Free includes 100,000 rows written/day, 5 million rows read/day, and 500 MB per database, leaving room for sailing observations and job logs. Watch D1 row and size metrics and Workers Cron CPU metrics. Workers Free provides 10 ms CPU per cron invocation. The five-second network windows primarily use wall time, and the Worker uses at most four AIS requests and two conditions requests per tick with the current roster. Workers Paid starts at $5/month. Provider plans are separate. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
