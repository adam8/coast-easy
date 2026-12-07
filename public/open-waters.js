const positionTypes = new Set(['PositionReport', 'StandardClassBPositionReport', 'ExtendedClassBPositionReport']);
const priorityVessels = new Set(['ORCA', 'IDSC', 'ISKY', 'NEXP', 'NADV']);
export const supplementalMaxAge = 30 * 60_000;
export const supplementalAttribution = '<a href="https://openwaters.io/ais/">Open Waters AIS</a>'
  + ' · Data: <a href="https://www.aishub.net">AISHub contributors</a>';

export function supplementalFeedUrl(fleet, reports) {
  const lastReport = ({ id }) => reports.get(id)?.position.time ?? 0;
  const priority = ({ id }) => Number(priorityVessels.has(id));
  const mmsis = fleet.filter(({ mmsi }) => mmsi)
    .sort((a, b) => priority(b) - priority(a) || lastReport(a) - lastReport(b))
    .slice(0, 10).map(({ mmsi }) => mmsi).sort((a, b) => a - b);
  if (!mmsis.length) return null;

  const url = new URL('https://ais.openwaters.io/v1/stream');
  url.searchParams.set('mmsi', mmsis.join(','));
  url.searchParams.set('snapshot', '1');
  return url.href;
}

function inRange(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

export function supplementalPosition(event, now) {
  if (event?.type !== 'event' || !positionTypes.has(event.msg_type) || !event.message || event.message.Valid === false) return null;
  if (typeof event.source !== 'string' || !/^(aishub$|aisstream$|udp:|station:|mmsi:)/.test(event.source)) return null;
  const { lat, lon } = event;
  const time = Date.parse(event.time);
  if (!inRange(lat, 46, 57) || !inRange(lon, -137, -121) || !inRange(time, now - supplementalMaxAge, now + 60_000)) return null;

  const { Sog, Cog, TrueHeading } = event.message;
  return {
    lat, lon, time,
    speed: inRange(Sog, 0, 102.2) ? Sog : null,
    course: inRange(Cog, 0, 359.9) ? Cog : null,
    heading: inRange(TrueHeading, 0, 359) ? TrueHeading : null,
  };
}
