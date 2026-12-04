import { icon } from './icons.js';
import { setupMapSheet } from './map-sheet.js';

const minute = 60_000;
const maxGap = 8 * minute;
const holdTime = minute;
const playbackRate = 120;
const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Vancouver', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

export function historyTracks(positions) {
  const tracks = new Map();
  for (const { id, ...point } of positions) {
    if (!tracks.has(id)) tracks.set(id, []);
    tracks.get(id).push(point);
  }
  for (const track of tracks.values()) track.sort((a, b) => a.time - b.time);
  return tracks;
}

export function historyReports(tracks, time) {
  const reports = new Map();
  for (const [id, track] of tracks) {
    let lo = 0;
    let hi = track.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (track[mid].time <= time) lo = mid + 1;
      else hi = mid;
    }
    const previous = track[lo - 1];
    const next = track[lo];
    if (!previous) continue;
    let position = previous;
    if (next && next.time - previous.time <= maxGap) {
      const progress = (time - previous.time) / (next.time - previous.time);
      position = {
        ...previous,
        lat: previous.lat + (next.lat - previous.lat) * progress,
        lon: previous.lon + (next.lon - previous.lon) * progress,
      };
    } else if (time - previous.time > holdTime) {
      continue;
    }
    reports.set(id, { id, position });
  }
  return reports;
}

export function setupVesselHistory(onFrame, compactLayout) {
  const byId = (id) => document.getElementById(id);
  const toggle = byId('history-toggle');
  const panel = byId('position-history');
  const back = byId('history-live');
  const play = byId('history-play');
  const slider = byId('history-time');
  const timestamp = byId('history-timestamp');
  const status = byId('history-status');
  const source = byId('history-attribution');
  const download = byId('history-download');
  const endpoint = '/api/vessel-history';
  const sheet = setupMapSheet(panel, compactLayout, close);
  let request;
  let tracks;
  let frame;
  let time;
  let lastFrame;
  let downloadUrl;

  function seek(next) {
    time = Math.max(Number(slider.min), Math.min(Number(slider.max), next));
    slider.value = time;
    const label = clock.format(time);
    if (timestamp.textContent !== label) {
      timestamp.textContent = label;
      slider.setAttribute('aria-valuetext', label);
    }
    const reports = historyReports(tracks, time);
    const message = reports.size ? '' : 'No recorded positions at this time.';
    if (status.textContent !== message) status.textContent = message;
    onFrame({ time, reports });
  }

  function stop() {
    if (frame === undefined) return;
    cancelAnimationFrame(frame);
    frame = undefined;
    play.firstElementChild.innerHTML = icon('play');
    play.setAttribute('aria-label', 'Play history');
  }

  function animate(now) {
    if (now - lastFrame >= 32) {
      seek(time + (now - lastFrame) * playbackRate);
      lastFrame = now;
    }
    if (time >= Number(slider.max)) stop();
    else frame = requestAnimationFrame(animate);
  }

  function close() {
    request?.abort();
    request = undefined;
    stop();
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    tracks = undefined;
    if (downloadUrl) {
      URL.revokeObjectURL(downloadUrl);
      download.removeAttribute('href');
      downloadUrl = undefined;
    }
    onFrame(null);
    toggle.focus({ preventScroll: true });
  }

  async function open() {
    if (!panel.hidden) {
      sheet.close();
      return;
    }
    panel.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    play.disabled = true;
    slider.disabled = true;
    slider.hidden = true;
    source.hidden = true;
    timestamp.textContent = 'Vessel history';
    status.textContent = 'Loading positions…';
    const controller = new AbortController();
    request = controller;
    try {
      const response = await fetch(endpoint, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('Archive unavailable');
      const data = await response.json();
      if (request !== controller) return;
      if (!data.positions.length) {
        status.textContent = 'No positions recorded in the last two hours.';
        return;
      }
      tracks = historyTracks(data.positions);
      const latest = Math.max(...Array.from(tracks.values(), (track) => track.at(-1).time));
      slider.min = data.start;
      slider.max = latest;
      slider.disabled = false;
      slider.hidden = false;
      play.disabled = false;
      downloadUrl = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
      download.href = downloadUrl;
      source.hidden = false;
      seek(latest);
    } catch {
      if (request === controller) status.textContent = 'Could not load vessel history. Close and reopen to retry.';
    } finally {
      if (request === controller) request = undefined;
    }
  }

  toggle.addEventListener('click', open);
  back.addEventListener('click', sheet.close);
  slider.addEventListener('input', () => {
    stop();
    seek(slider.valueAsNumber);
  });
  play.addEventListener('click', () => {
    if (frame !== undefined) {
      stop();
      return;
    }
    if (time >= Number(slider.max)) seek(Number(slider.min));
    lastFrame = performance.now();
    play.firstElementChild.innerHTML = icon('pause');
    play.setAttribute('aria-label', 'Pause history');
    frame = requestAnimationFrame(animate);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  fetch(endpoint, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(5000) })
    .then((response) => { toggle.hidden = response.status !== 204; })
    .catch(() => {});
}
