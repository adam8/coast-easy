import { createReplay } from './demo.js';
import { setupInfoDialogDismissal, setupMapSheet } from './map-sheet.js';
import { icon } from './icons.js';
import { supplementalAttribution, supplementalFeedUrl, supplementalMaxAge, supplementalPosition } from './open-waters.js';
import { loadReports, mergeReport, recentTrail, saveReports, trailWindow } from './report-cache.js';
import { hasSavedSalishMap, salishBasemap, salishMapBounds, saveSalishMap } from './salish-map.js';
import { connectedPorts, terminals } from './sailings.js';
import { chooseDepartureRoute, chooseMapPort, mapPortAction, showSailings } from './sailings-view.js';
import { setupVesselHistory } from './vessel-history.js';
import { vesselPhotos } from './vessel-photos.js';

const byId = (id) => document.getElementById(id);
const fleetList = byId('fleet-list');
const fleetPanel = byId('fleet-panel');
const appDrawer = byId('app-drawer');
const menuToggle = byId('menu-toggle');
const drawerClose = byId('drawer-close');
const drawerDetailClose = byId('drawer-detail-close');
const drawerBack = byId('drawer-back');
const drawerMenu = byId('drawer-menu');
const drawerDetail = byId('drawer-detail');
const drawerPanel = byId('drawer-panel');
const drawerTitle = byId('drawer-title');
const drawerEntries = Array.from(drawerMenu.querySelectorAll('button[aria-controls]'), (button) => {
  const content = byId(button.getAttribute('aria-controls'));
  const home = content.parentElement;
  const summary = home.querySelector(':scope > summary');
  return { button, content, home, homeHidden: content.hidden, next: content.nextElementSibling, summary, caption: summary?.lastElementChild };
});
const compactDrawerEntries = drawerEntries.filter(({ home }) => home.closest('main'));
const timetableEntry = drawerEntries.find(({ content }) => content.id === 'trip-timetable');
const feedBadge = byId('feed-badge');
const masthead = document.querySelector('.masthead');
const planner = byId('sailings');
const plannerSheet = byId('planner-sheet');
const plannerToggle = byId('planner-toggle');
const plannerRouteSummary = byId('planner-route-summary');
const plannerCards = byId('route-cards');
const mapContainer = byId('map');
const mapBottomControls = document.querySelector('.map-bottom-controls');
const mapToolbar = byId('map-toolbar');
const mapViewActions = byId('map-view-actions');
const mapSectionHeader = byId('map-view').querySelector('.map-section-header');
const sailingSummary = byId('map-sailing');
const mapMessage = byId('map-message');
const mapRegion = byId('map-region');
const mapBasemap = byId('map-basemap');
const mapDownload = byId('map-download');
const mapDownloadStatus = byId('map-download-status');
const vesselDetails = byId('vessel-details');
const vesselRail = byId('vessel-cards');
const vesselTemplate = byId('vessel-card-template');
const vesselPrevious = byId('vessel-previous');
const vesselNext = byId('vessel-next');
const vesselCardPosition = byId('vessel-card-position');
const vesselPositionSource = byId('vessel-position-source');
const vesselPhotoCredit = byId('vessel-photo-credit');
const vesselPhotoSource = byId('vessel-photo-source');
const vesselPhotoLicense = byId('vessel-photo-license');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const mapMoveDuration = () => reducedMotion.matches ? 0 : 500;
const compactLayout = matchMedia('(max-width: 710px), (max-width: 950px) and (max-height: 500px)');
const sidePlanner = matchMedia('(min-width: 640px) and (max-width: 950px) and (max-height: 500px)');
const minute = 60_000;
const mapTerminalNames = { CMX: 'Little River', PWR: 'Westview', PPH: 'Port Hardy' };
const mapTerminalName = (code) => mapTerminalNames[code] ?? terminals[code];
const mapTerminalCodes = new Map(Object.keys(terminals).map((code) => [mapTerminalName(code), code]));
const terminalPointLayers = ['terminal-points', 'planned-terminal-points'];
const terminalLayers = [...terminalPointLayers, 'terminal-labels', 'planned-terminal-labels'];
const regions = {
  salish: salishMapBounds,
  coast: [[-132.60, 48.26], [-122.42, 54.63]],
  north: [[-132.60, 51.64], [-126.80, 54.58]],
};
const feedLabels = {
  replay: 'Demo replay',
  offline: 'Offline',
  connecting: 'Connecting',
  connected: 'AIS connected',
  reconnecting: 'Feed disconnected',
  'subscription-error': 'AIS key or feed error',
};
const compactFeedLabels = {
  replay: 'Demo',
  offline: 'Offline',
  connecting: 'Syncing',
  connected: 'Live',
  reconnecting: 'No signal',
  'subscription-error': 'Feed error',
};

const state = {
  mode: 'replay',
  feed: 'connecting',
  offline: !navigator.onLine,
  fleet: [],
  reports: new Map(),
  now: Date.now(),
  selected: null,
  filter: 'all',
  search: '',
  region: 'salish',
  routesVisible: true,
  elapsed: 0,
  paused: false,
};
const markers = new Map();
const vesselCards = new Map();
const supplementalReports = new Map();
const emptyFeatures = { type: 'FeatureCollection', features: [] };
let map;
let mapAttribution;
let terminalPopup;
let geography;
let mapReady = false;
let activeBasemap = 'standard';
let basemapRequest = 0;
let prefersSalish = false;
let salishSaved = false;
let savingSalish = false;
let mapLoadTimer;
let tileErrors = 0;
let eventStream;
let supplementalStream;
let useLiveWebSocket = false;
let heartbeatTimer;
let saveTimer;
let listSignature = '';
let renderQueued = false;
let tripPorts;
let plannedCrossing;
let plannedTerminals = [];
let cameraFocus = 'region';
let layoutFrame = 0;
let animatePlanFit = false;
let drawerExit;
let drawerEntry;
let drawerTrigger;
let drawerDrag;
let historyFrame;
let pendingVesselFocus;
let displayedVesselId;

try { prefersSalish = localStorage.getItem('coast-easy:basemap') === 'salish'; } catch { /* The map also works without storage. */ }

for (const element of document.querySelectorAll('[data-icon]')) element.innerHTML = icon(element.dataset.icon);

const infoDialog = byId('info-dialog');
setupInfoDialogDismissal(infoDialog);
let infoTrigger;
function showInfo(id, trigger) {
  const content = byId(id);
  for (const section of infoDialog.querySelectorAll('.info-copy')) section.hidden = section !== content;
  byId('info-title').textContent = content.dataset.title;
  infoTrigger = trigger;
  infoDialog.showModal();
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-info-target]');
  if (button) showInfo(button.dataset.infoTarget, button);
});
byId('info-close').addEventListener('click', () => infoDialog.close());
infoDialog.addEventListener('close', () => infoTrigger?.focus({ preventScroll: true }));

if (navigator.maxTouchPoints > 0) {
  // Safari also reports viewport pinches as gesture events, separate from the map's touch events.
  const preventPageZoom = (event) => event.preventDefault();
  document.addEventListener('gesturestart', preventPageZoom, { passive: false });
  document.addEventListener('gesturechange', preventPageZoom, { passive: false });
}

const installButton = byId('install-toggle');
let installPrompt;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  installButton.hidden = false;
});
installButton.addEventListener('click', async () => {
  const prompt = installPrompt;
  if (!prompt) return;
  installPrompt = undefined;
  installButton.hidden = true;
  await prompt.prompt().catch(() => {});
});
window.addEventListener('appinstalled', () => {
  installPrompt = undefined;
  installButton.hidden = true;
});

function statusFor(position) {
  if (!position) return 'waiting';
  if (!historyFrame && state.mode === 'live' && state.now - position.time > 5 * minute) return 'stale';
  if (position.speed === null) return 'reporting';
  return position.speed > 1 ? 'underway' : 'still';
}

function reportFor(id) {
  if (historyFrame) return historyFrame.reports.get(id);
  const primary = state.reports.get(id);
  const supplemental = supplementalReports.get(id);
  if (!supplemental || state.now - supplemental.position.time > supplementalMaxAge) return primary;
  if (!primary || (statusFor(primary.position) === 'stale' && supplemental.position.time > primary.position.time)) return supplemental;
  return primary;
}

function statusLabel(status) {
  return { waiting: 'Awaiting report', reporting: 'Reporting', underway: 'Underway', still: 'Still', stale: 'Last seen' }[status];
}

function elapsedLabel(time) {
  const seconds = Math.max(0, Math.floor(((historyFrame?.time ?? state.now) - time) / 1000));
  if (seconds < 10) return 'Just now';
  if (seconds < 60) return seconds + 's ago';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' h ago';
  return Math.floor(seconds / 86400) + ' d ago';
}

function direction(course) {
  if (typeof course !== 'number') return '—';
  const compass = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return Math.round(course) % 360 + '° ' + compass[Math.round(course / 45) % compass.length];
}

function renderFleet() {
  const vessels = state.fleet.map((vessel) => {
    const report = reportFor(vessel.id);
    return { ...vessel, report, status: statusFor(report?.position) };
  });
  const tracked = vessels.filter(({ status }) => ['underway', 'still', 'reporting'].includes(status)).length;
  const underway = vessels.filter(({ status }) => status === 'underway').length;
  const still = vessels.filter(({ status }) => status === 'still').length;
  byId('tracked-count').textContent = tracked;
  byId('underway-count').textContent = underway;
  byId('still-count').textContent = still;
  byId('fleet-caption').textContent = state.fleet.length + ' vessels in the fleet roster';

  const visible = vessels.filter((vessel) => {
    const matchesFilter = state.filter === 'all' || vessel.status === state.filter;
    const searchable = [vessel.name, vessel.mmsi, vessel.report?.route?.name].join(' ').toLowerCase();
    return matchesFilter && searchable.includes(state.search);
  }).sort((a, b) => {
    const rank = (vessel) => vessel.id === state.selected ? 0 : vessel.report ? 1 : 2;
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });

  const signature = JSON.stringify(visible.map(({ id, status }) => [id, status, id === state.selected]));
  if (signature === listSignature) return;
  listSignature = signature;
  const scroll = fleetList.scrollTop;
  const focusedId = document.activeElement?.dataset?.vesselId;
  const fragment = document.createDocumentFragment();
  if (!visible.length) {
    const message = document.createElement('p');
    message.className = 'empty-list';
    message.textContent = 'No vessels match this view.';
    fragment.append(message);
  }
  for (const vessel of visible) {
    const button = document.createElement('button');
    button.className = 'fleet-row';
    button.type = 'button';
    button.dataset.vesselId = vessel.id;
    button.setAttribute('aria-pressed', String(vessel.id === state.selected));
    button.innerHTML = '<span class="fleet-avatar">' + icon('ship') + '</span>'
      + '<span><span class="row-name"></span><span class="row-secondary"></span></span>'
      + '<span class="row-state"><i class="dot"></i><span></span></span>';
    button.querySelector('.row-name').textContent = vessel.name;
    button.querySelector('.row-secondary').textContent = vessel.report?.route?.name
      ?? (vessel.mmsi ? 'MMSI ' + vessel.mmsi : 'BC Ferries roster');
    const status = button.querySelector('.row-state');
    status.dataset.status = vessel.status;
    status.lastElementChild.textContent = statusLabel(vessel.status);
    status.firstElementChild.classList.add(vessel.status);
    button.addEventListener('click', () => {
      selectVessel(vessel.id, true);
      closeDrawer();
    });
    fragment.append(button);
  }
  fleetList.replaceChildren(fragment);
  fleetList.scrollTop = scroll;
  if (focusedId) {
    fleetList.querySelector('[data-vessel-id="' + CSS.escape(focusedId) + '"]')?.focus({ preventScroll: true });
  }
}

function renderFeed() {
  if (historyFrame) {
    feedBadge.dataset.feed = 'history';
    byId('feed-label').textContent = 'Vessel history';
    byId('compact-feed-label').textContent = 'History';
    byId('replay-toggle').hidden = true;
    byId('fleet-source').textContent = 'Recorded positions from Open Waters AIS';
    return;
  }
  const status = state.offline ? 'offline' : state.feed;
  feedBadge.dataset.feed = status;
  byId('feed-label').textContent = feedLabels[status] ?? 'Connecting';
  byId('compact-feed-label').textContent = compactFeedLabels[status] ?? 'Syncing';
  const toggle = byId('replay-toggle');
  toggle.hidden = state.mode !== 'replay';
  toggle.firstElementChild.innerHTML = icon(state.paused ? 'play' : 'pause');
  byId('replay-label').textContent = state.paused ? 'Play' : 'Pause';
  if (state.mode === 'replay') {
    byId('fleet-source').textContent = 'Simulated positions along BC Ferries routes';
  } else if (state.offline || state.feed !== 'connected') {
    byId('fleet-source').textContent = state.reports.size ? 'Showing last known AIS positions' : 'Waiting for an AIS connection';
  } else {
    byId('fleet-source').textContent = 'Vessel positions via AIS Stream and Open Waters AIS';
  }
}

function createVesselCard(vessel) {
  const element = vesselTemplate.content.firstElementChild.cloneNode(true);
  for (const item of element.querySelectorAll('[data-icon]')) item.innerHTML = icon(item.dataset.icon);
  element.querySelector('h2').textContent = vessel.name;
  const image = element.querySelector('img');
  const photo = vesselPhotos[vessel.id];
  if (photo) {
    const avatar = image.parentElement;
    avatar.classList.add('has-photo');
    image.alt = 'Photo of ' + vessel.name;
    image.addEventListener('load', () => {
      image.hidden = false;
      avatar.firstElementChild.hidden = true;
      if (element.isConnected && displayedVesselId === vessel.id) vesselPhotoCredit.hidden = false;
    });
    image.src = '/vessels/' + vessel.id + '.webp';
  }
  return {
    element, image, photo,
    route: element.querySelector('.card-top p'),
    speed: element.querySelector('[data-reading="speed"]'),
    course: element.querySelector('[data-reading="course"]'),
    seen: element.querySelector('[data-reading="seen"]'),
  };
}

function updateVesselCard(card, vessel, selected) {
  const report = reportFor(vessel.id);
  const position = report?.position;
  card.element.inert = !selected;
  if (selected) card.element.removeAttribute('aria-hidden');
  else card.element.setAttribute('aria-hidden', 'true');
  card.route.textContent = report?.route
    ? 'Route ' + report.route.number + ' · ' + report.route.name
    : (vessel.mmsi ? 'MMSI ' + vessel.mmsi : 'BC Ferries roster');
  card.speed.textContent = Number.isFinite(position?.speed) ? position.speed.toFixed(1) + ' kn' : '—';
  card.course.textContent = direction(position?.course ?? position?.heading);
  card.seen.textContent = position ? elapsedLabel(position.time) : historyFrame ? 'No report' : 'Awaiting';
  if (!selected) return;
  const positionSource = !position ? 'No position report for this vessel.'
    : historyFrame ? 'Recorded positions from Open Waters AIS.'
      : report.supplemental ? 'Positions from Open Waters AIS.'
        : state.mode === 'live' ? 'Positions from AIS Stream.' : 'Simulated vessel positions.';
  if (vesselPositionSource.textContent !== positionSource) vesselPositionSource.textContent = positionSource;
  vesselPhotoCredit.hidden = card.image.hidden;
  const { photo } = card;
  if (photo && displayedVesselId !== vessel.id) {
    vesselPhotoSource.href = photo.source;
    vesselPhotoSource.textContent = 'Photo: ' + photo.author;
    vesselPhotoSource.title = photo.title + ' (resized thumbnail)';
    vesselPhotoLicense.href = photo.licenseUrl;
    vesselPhotoLicense.textContent = photo.license;
  }
}

function vesselCardOffset(element) {
  const rail = vesselRail.getBoundingClientRect();
  const card = element.getBoundingClientRect();
  return card.left + card.width / 2 - (rail.left + rail.width / 2);
}

function renderDetails() {
  const index = state.fleet.findIndex(({ id }) => id === state.selected);
  const visible = index < 0 ? [] : state.fleet.slice(Math.max(0, index - 1), index + 2);
  vesselDetails.hidden = index < 0;
  let cardsChanged = false;
  for (const [id, card] of vesselCards) {
    if (visible.some((vessel) => vessel.id === id)) continue;
    card.element.remove();
    vesselCards.delete(id);
    cardsChanged = true;
  }
  const active = state.fleet[index];
  if (!active) {
    displayedVesselId = undefined;
    return;
  }
  for (const [slot, vessel] of visible.entries()) {
    let card = vesselCards.get(vessel.id);
    if (!card) {
      card = createVesselCard(vessel);
      vesselCards.set(vessel.id, card);
    }
    if (card.element !== vesselRail.children[slot]) {
      vesselRail.insertBefore(card.element, vesselRail.children[slot] ?? null);
      cardsChanged = true;
    }
    updateVesselCard(card, vessel, vessel === active);
  }
  if (cardsChanged || displayedVesselId !== active.id) {
    vesselRail.scrollLeft += vesselCardOffset(vesselCards.get(active.id).element);
    displayedVesselId = active.id;
  }
  const positionLabel = (index + 1) + ' / ' + state.fleet.length;
  if (vesselCardPosition.textContent !== positionLabel) {
    vesselCardPosition.textContent = positionLabel;
    vesselCardPosition.setAttribute('aria-label', active.name + ', vessel ' + (index + 1) + ' of ' + state.fleet.length);
  }
  vesselPrevious.disabled = index === 0;
  vesselNext.disabled = index === state.fleet.length - 1;
}

function filteredMarkers(vessel, report) {
  if (vessel.id === state.selected) return true;
  const filter = state.filter === 'all' || state.filter === statusFor(report?.position);
  const search = [vessel.name, vessel.mmsi, report?.route?.name].join(' ').toLowerCase().includes(state.search);
  return filter && search;
}

function updateVesselMarkerScales() {
  const vessels = [];
  for (const { marker, element } of markers.values()) {
    if (element.isConnected) vessels.push({ element, point: map.project(marker.getLngLat()) });
  }
  if (!vessels.length) return;

  const zoom = map.getZoom();
  const overviewProgress = Math.max(0, Math.min(1, (zoom - 5) / (9 - 5)));
  const closeProgress = Math.max(0, Math.min(1, (zoom - 9) / (12 - 9)));
  const zoomScale = .44 + overviewProgress * .44 + closeProgress * .12;
  const terminals = geography.terminals.features.map(({ geometry }) => map.project(geometry.coordinates));
  const vesselRadius = 34;
  const terminalRadius = 28;

  // Use screen distances so zooming in gives closely spaced vessels room to grow.
  for (const vessel of vessels) {
    let vesselDistance = vesselRadius;
    let terminalDistance = terminalRadius;
    for (const other of vessels) {
      if (other !== vessel) vesselDistance = Math.min(vesselDistance, vessel.point.dist(other.point));
    }
    for (const terminal of terminals) {
      terminalDistance = Math.min(terminalDistance, vessel.point.dist(terminal));
    }
    const spacingScale = .7 + .3 * vesselDistance / vesselRadius;
    const terminalScale = .72 + .28 * terminalDistance / terminalRadius;
    const scale = Math.max(.4, zoomScale * spacingScale * terminalScale).toFixed(3);
    if (vessel.element.style.getPropertyValue('--vessel-marker-scale') !== scale) {
      vessel.element.style.setProperty('--vessel-marker-scale', scale);
    }
  }
}

function closestTerminal(features, point, maxDistance = Infinity) {
  let closest;
  for (const feature of features) {
    const distance = map.project(feature.geometry.coordinates).dist(point);
    if (distance < maxDistance) {
      maxDistance = distance;
      closest = feature;
    }
  }
  return closest;
}

function terminalAt(point) {
  if (!mapReady) return;
  const hits = map.queryRenderedFeatures(point, { layers: terminalLayers });
  if (hits.length) {
    const dots = hits.filter(({ layer }) => terminalPointLayers.includes(layer.id));
    return closestTerminal(dots.length ? dots : hits, point);
  }

  const radius = 14;
  const box = [[point.x - radius, point.y - radius], [point.x + radius, point.y + radius]];
  const nearby = map.queryRenderedFeatures(box, { layers: terminalPointLayers });
  return closestTerminal(nearby, point, radius);
}

function openTerminalPopup(popup) {
  terminalPopup?.remove();
  terminalPopup = popup;
  popup.once('close', () => { terminalPopup = null; });
  popup.addTo(map);
}

function activateTerminal(terminal) {
  const name = terminal.properties.name;
  const port = mapTerminalCodes.get(name);
  if (port) {
    const previousPorts = tripPorts;
    chooseMapPort(port);
    if (tripPorts === previousPorts) focusPlan();
    else if (compactLayout.matches && (plannerCards.inert || plannerMotion)) {
      plannerTouch = undefined;
      settlePlanner(false);
    }
    return;
  }
  openTerminalPopup(new maplibregl.Popup({ offset: 6, closeButton: false })
    .setLngLat(terminal.geometry.coordinates)
    .setText(name + ' ferry terminal'));
}

function openTerminalChoices(terminal, vessel, point, trigger) {
  const name = terminal.properties.name;
  const side = mapPortAction(mapTerminalCodes.get(name));
  const content = document.createElement('div');
  content.className = 'terminal-choice-actions';
  content.setAttribute('role', 'group');
  content.setAttribute('aria-label', 'Choose a map item');

  const view = mapContainer.getBoundingClientRect();
  const card = planner.getBoundingClientRect();
  const besideCard = sidePlanner.matches && point.x >= card.right - view.left;
  const overlay = besideCard ? masthead.getBoundingClientRect() : card;
  const top = Math.max(view.top, compactLayout.matches ? overlay.bottom : 0) - view.top;
  const attribution = mapAttribution?.getBoundingClientRect();
  const bottom = Math.min(window.innerHeight, attribution?.height ? attribution.top : view.bottom) - view.top;
  const left = besideCard ? card.right - view.left : 0;
  const maxWidth = Math.min(220, view.width - left - 16);
  const vertical = point.y < (top + bottom) / 2 ? 'top' : 'bottom';
  const horizontal = point.x < left + maxWidth / 2 + 8 ? '-left' : point.x > view.width - maxWidth / 2 - 8 ? '-right' : '';
  const popup = new maplibregl.Popup({
    anchor: vertical + horizontal, className: 'terminal-choice-popup',
    maxWidth: maxWidth + 'px', offset: 10, closeButton: false, closeOnMove: true,
  }).setLngLat(map.unproject(point));

  for (const [label, action] of [
    [side ? `Sail ${side} ${name}` : `View ${name} terminal`, () => activateTerminal(terminal)],
    ['View ' + vessel.name, () => selectVessel(vessel.id)],
  ]) {
    const button = document.createElement('button');
    button.className = 'map-button';
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {
      popup.remove();
      trigger.focus({ preventScroll: true });
      action();
    });
    content.append(button);
  }
  content.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    popup.remove();
    trigger.focus({ preventScroll: true });
  });
  openTerminalPopup(popup.setDOMContent(content));
}

function positionMarker(vessel, position, status) {
  let item = markers.get(vessel.id);
  if (!item) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'marker';
    element.title = vessel.name;
    element.setAttribute('aria-label', 'Select ' + vessel.name);
    const symbol = document.createElement('span');
    symbol.className = 'marker-symbol';
    symbol.setAttribute('aria-hidden', 'true');
    element.append(symbol);
    element.addEventListener('click', (event) => {
      event.stopPropagation();
      const view = mapContainer.getBoundingClientRect();
      const point = new maplibregl.Point(event.clientX - view.left, event.clientY - view.top);
      const terminal = event.detail > 0 && terminalAt(point);
      if (terminal) {
        openTerminalChoices(terminal, vessel, point, element);
        return;
      }
      terminalPopup?.remove();
      selectVessel(vessel.id);
    });
    const marker = new maplibregl.Marker({ element, rotationAlignment: 'map' });
    item = { marker, element, symbol };
    markers.set(vessel.id, item);
  }
  if (item.element.dataset.status !== status) {
    item.element.dataset.status = status;
    item.symbol.innerHTML = status === 'still' ? icon('anchor') : '<span class="pointer"></span>';
  }
  item.element.classList.toggle('is-selected', state.selected === vessel.id);
  item.marker.setLngLat([position.lon, position.lat]).setRotation(status === 'still' ? 0 : (position.course ?? position.heading ?? 0));
  if (!item.element.isConnected) item.marker.addTo(map);
}

function wakeFeatures() {
  if (historyFrame) return emptyFeatures;
  const features = [];
  for (const vessel of state.fleet) {
    const report = reportFor(vessel.id);
    if (!report?.trail || !filteredMarkers(vessel, report)) continue;
    if (statusFor(report.position) === 'still') continue;
    const end = report.position.time;
    const points = recentTrail(report.trail, end);
    const strength = statusFor(report.position) === 'stale' ? .4 : 1;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (b.time - a.time > 2 * minute || (a.lon === b.lon && a.lat === b.lat)) continue;
      features.push({
        type: 'Feature',
        properties: { selected: vessel.id === state.selected, freshness: strength * (1 - (end - b.time) / trailWindow) },
        geometry: { type: 'LineString', coordinates: [[a.lon, a.lat], [b.lon, b.lat]] },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

function renderMap() {
  if (!mapReady) return;
  for (const vessel of state.fleet) {
    const report = reportFor(vessel.id);
    if (report?.position && filteredMarkers(vessel, report)) {
      positionMarker(vessel, report.position, statusFor(report.position));
    } else {
      markers.get(vessel.id)?.marker.remove();
    }
  }
  updateVesselMarkerScales();
  map.getSource('wakes')?.setData(wakeFeatures());
  const route = reportFor(state.selected)?.route;
  map.setFilter('route-selected', ['==', ['get', 'id'], route?.id ?? '']);
}

function render() {
  renderQueued = false;
  renderFleet();
  renderDetails();
  renderMap();
  if (pendingVesselFocus && mapReady) {
    const { id, zoomIn } = pendingVesselFocus;
    pendingVesselFocus = undefined;
    centerVessel(id, zoomIn);
  }
}

function queueRender() {
  if (!renderQueued) {
    renderQueued = true;
    requestAnimationFrame(render);
  }
}

function selectVessel(id, zoomIn = false) {
  if (id) vesselSheet.reset();
  const position = reportFor(id)?.position;
  if (position && state.region === 'salish' &&
      (position.lon < salishMapBounds[0][0] || position.lon > salishMapBounds[1][0] ||
       position.lat < salishMapBounds[0][1] || position.lat > salishMapBounds[1][1])) {
    state.region = mapRegion.value = 'coast';
    refreshBasemap();
  }
  state.selected = id;
  pendingVesselFocus = id ? { id, zoomIn } : undefined;
  if (id && position) cameraFocus = null;
  queueRender();
}

function vesselMapOffset() {
  const view = mapContainer.getBoundingClientRect();
  const card = planner.getBoundingClientRect();
  const left = sidePlanner.matches ? Math.max(view.left, card.right) : view.left;
  const overlay = sidePlanner.matches ? masthead.getBoundingClientRect() : card;
  const top = Math.max(view.top, overlay.bottom);
  // Measure the sheet stack in its resting position while its cards slide in.
  const sheetTop = mapBottomControls.getBoundingClientRect().top;
  const attributionHeight = mapAttribution?.offsetHeight ?? 0;
  const bottom = Math.max(top, Math.min(view.bottom, sheetTop - attributionHeight - 3));
  return [(left - view.left) / 2, (top + bottom - view.top - view.bottom) / 2];
}

function centerVessel(id, zoomIn) {
  const pos = reportFor(id)?.position;
  if (!mapReady || !pos) return;
  map.easeTo({
    center: [pos.lon, pos.lat],
    zoom: zoomIn ? Math.max(8.2, map.getZoom()) : map.getZoom(),
    offset: compactLayout.matches ? vesselMapOffset() : [0, zoomIn ? -45 : 0],
    duration: mapMoveDuration(),
  });
}

function compactMapPadding() {
  const view = mapContainer.getBoundingClientRect();
  const card = planner.getBoundingClientRect();
  const topOverlay = sidePlanner.matches ? masthead.getBoundingClientRect() : card;
  const attribution = mapAttribution?.getBoundingClientRect();
  const attributionTop = attribution?.height ? attribution.top : view.bottom;
  const clearance = 20;
  const bottom = Math.min(Math.max(clearance, view.bottom - attributionTop + clearance), view.height * .32);
  return {
    top: Math.max(16, Math.min(topOverlay.bottom - view.top + clearance, view.height - bottom - 48)),
    right: 54,
    bottom,
    left: sidePlanner.matches ? card.right - view.left + 54 : 54,
  };
}

function fitRegion(animated = false) {
  if (!map) return;
  cameraFocus = 'region';
  map.fitBounds(regions[state.region], {
    padding: compactLayout.matches ? compactMapPadding() : { top: 50, left: 25, right: 25, bottom: 75 },
    duration: animated ? mapMoveDuration() : 0,
    linear: true,
    maxZoom: 9.4,
  });
}

function terminalPoint(name) {
  return geography.terminals.features.find(({ properties }) => properties.name === name)?.geometry.coordinates;
}

function setUpLocationTracking() {
  const button = byId('location-toggle');
  const status = byId('location-status');
  const preference = 'coast-easy-location-enabled';
  let tracking;
  let statusTimer;
  let nearest;
  let positionMarker;
  let terminalMarker;

  function showStatus(message) {
    clearTimeout(statusTimer);
    status.textContent = message;
    if (message) statusTimer = setTimeout(() => { status.textContent = ''; }, 5000);
  }

  function showLocationHelp() {
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
      || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    const platform = ios ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : 'browser';
    for (const group of byId('location-help').querySelectorAll('[data-platform]')) {
      group.hidden = group.dataset.platform !== platform;
    }
    showInfo('location-help', button);
  }

  function remember(enabled) {
    try {
      if (enabled) localStorage.setItem(preference, 'true');
      else localStorage.removeItem(preference);
    } catch {
      // Tracking also works when browser storage is disabled.
    }
  }

  function marker(className, label) {
    const element = document.createElement('div');
    element.className = className;
    element.setAttribute('role', 'img');
    element.setAttribute('aria-label', label);
    element.title = label;
    return new maplibregl.Marker({ element });
  }

  function stop() {
    navigator.geolocation.clearWatch(tracking.id);
    tracking = undefined;
    button.setAttribute('aria-pressed', 'false');
    button.removeAttribute('aria-busy');
    button.title = 'Track my location';
    positionMarker?.remove();
    terminalMarker?.remove();
    positionMarker = terminalMarker = nearest = undefined;
    showStatus('');
  }

  const departures = geography.terminals.features.filter(({ properties }) => {
    const code = mapTerminalCodes.get(properties.name);
    return code && connectedPorts(code, 'from').length;
  });

  function start() {
    if (tracking) return;
    if (!navigator.geolocation) {
      showStatus('Location is unavailable in this browser.');
      return;
    }
    const watch = {};
    tracking = watch;
    button.setAttribute('aria-pressed', 'true');
    button.setAttribute('aria-busy', 'true');
    button.title = 'Stop tracking my location';
    showStatus('Finding your location…');
    watch.id = navigator.geolocation.watchPosition(({ coords }) => {
      if (tracking !== watch) return;
      const point = new maplibregl.LngLat(coords.longitude, coords.latitude);
      let closest;
      let distance = Infinity;
      for (const terminal of departures) {
        const meters = point.distanceTo(maplibregl.LngLat.convert(terminal.geometry.coordinates));
        if (meters < distance) {
          closest = terminal;
          distance = meters;
        }
      }
      const firstFix = !positionMarker;
      if (firstFix) {
        positionMarker = marker('user-location-marker', 'Your location').setLngLat(point).addTo(map);
        remember(true);
        button.removeAttribute('aria-busy');
      } else {
        positionMarker.setLngLat(point);
      }
      if (closest !== nearest) {
        nearest = closest;
        terminalMarker?.remove();
        const name = closest.properties.name;
        terminalMarker = marker('nearest-terminal-marker', 'Closest ferry departure: ' + name)
          .setLngLat(closest.geometry.coordinates).addTo(map);
        showStatus('Closest ferry departure: ' + name);
      } else if (firstFix) {
        showStatus('');
      }
      if (firstFix) {
        const bounds = new maplibregl.LngLatBounds(point, point);
        if (closest) {
          chooseDepartureRoute(mapTerminalCodes.get(closest.properties.name));
          for (const routePoint of planPoints()) bounds.extend(routePoint);
        }
        cameraFocus = null;
        map.fitBounds(bounds, {
          padding: compactLayout.matches ? compactMapPadding() : 55,
          duration: mapMoveDuration(),
          maxZoom: 12,
        });
      }
    }, ({ code }) => {
      if (tracking !== watch) return;
      stop();
      if (code === 1) {
        remember(false);
        showLocationHelp();
      } else {
        showStatus('Couldn’t find your location. Try again.');
      }
    }, { timeout: 15_000 });
  }

  byId('location-retry').addEventListener('click', () => {
    infoDialog.close();
    start();
  });
  button.disabled = false;
  button.addEventListener('click', () => {
    if (tracking) {
      stop();
      remember(false);
    } else {
      start();
    }
  });

  async function resume() {
    try {
      if (localStorage.getItem(preference) !== 'true') return;
      const permission = await navigator.permissions?.query({ name: 'geolocation' });
      if (permission?.state === 'granted' && localStorage.getItem(preference) === 'true') start();
    } catch {
      // Browsers without a permission query can still start tracking with a tap.
    }
  }
  resume();
}

function updatePlannedCrossings() {
  const { from, to } = tripPorts ?? {};
  const destinations = from && !to ? connectedPorts(from, 'from') : [];
  const origins = to && !from ? connectedPorts(to, 'to') : [];
  const pairs = from && to ? [[from, to]] : [
    ...destinations.map((port) => [from, port]),
    ...origins.map((port) => [port, to]),
  ];
  plannedTerminals = [from, to, ...destinations, ...origins].filter(Boolean).map(mapTerminalName);
  const coordinates = pairs.map(([origin, destination]) => geography?.crossings?.[origin + destination]).filter(Boolean);
  plannedCrossing = coordinates.length ? { type: 'MultiLineString', coordinates } : null;
}

function planPoints() {
  if (!geography) return [];
  return [...plannedTerminals.map(terminalPoint), ...(plannedCrossing?.coordinates.flat() ?? [])].filter(Boolean);
}

function fitPlan(animated = false) {
  if (!map) return false;
  const points = planPoints();
  if (!points.length) return false;
  cameraFocus = 'plan';
  const bounds = new maplibregl.LngLatBounds();
  for (const point of points) bounds.extend(point);
  map.fitBounds(bounds, {
    padding: compactLayout.matches ? compactMapPadding() : { top: 82, right: 56, bottom: 69, left: 38 },
    duration: animated ? mapMoveDuration() : 0,
    linear: true,
    maxZoom: 10,
  });
  return true;
}

function focusPlan() {
  if (compactLayout.matches) {
    cameraFocus = 'plan';
    animatePlanFit = true;
    updateMapLayout();
  } else {
    fitPlan(true);
  }
}

function fitMap(animated = false) {
  if (!fitPlan(animated)) fitRegion(animated);
}

function updateMapLayout() {
  if (!compactLayout.matches || layoutFrame || plannerSheet.classList.contains('is-moving')) return;
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = 0;
    if (!compactLayout.matches || plannerSheet.classList.contains('is-moving')) return;
    const animated = animatePlanFit;
    animatePlanFit = false;
    const overlay = sidePlanner.matches ? masthead : planner;
    const depth = overlay.getBoundingClientRect().bottom - mapContainer.getBoundingClientRect().top;
    mapContainer.parentElement.style.setProperty('--planner-depth', Math.max(0, depth) + 'px');
    if (!map || !cameraFocus) return;
    map.resize();
    if (!animated && map.isEasing()) return;
    if (cameraFocus === 'plan') fitPlan(animated);
    else if (cameraFocus === 'region') fitRegion();
  });
}

function updateSailingMap({ from, to, summary }) {
  if (sailingSummary.textContent !== summary) sailingSummary.textContent = summary;
  sailingSummary.hidden = !summary;
  if (from !== tripPorts?.from || to !== tripPorts?.to) {
    terminalPopup?.remove();
    if (!vesselDetails.hidden) {
      pendingVesselFocus = undefined;
      vesselSheet.close();
    }
    tripPorts = { from, to };
    if ((from === 'PPH' || to === 'PPH' || from === 'PPR' || to === 'PPR') && state.region === 'salish') {
      state.region = mapRegion.value = 'coast';
      refreshBasemap();
    }
    updatePlannedCrossings();
    const crossing = byId('map-crossing');
    crossing.textContent = from && to ? `${terminals[from]} → ${terminals[to]}` : '';
    plannerRouteSummary.textContent = crossing.textContent || terminals[from || to] || 'Choose a route';
    crossing.hidden = !from || !to;
    updateCrossingLayers();
    if (from || to) focusPlan();
    else if (cameraFocus === 'plan') cameraFocus = null;
  }
}

function updateCrossingLayers() {
  if (!map?.getSource('planned-crossing')) return;
  map.getSource('planned-crossing').setData(plannedCrossing ?? emptyFeatures);
  const isPlanned = ['in', ['get', 'name'], ['literal', plannedTerminals]];
  map.setFilter('terminal-points', ['!', isPlanned]);
  map.setFilter('terminal-labels', ['!', isPlanned]);
  map.setFilter('planned-terminal-points', isPlanned);
  map.setFilter('planned-terminal-labels', isPlanned);
}

function addIslandLabels() {
  const islands = geography.islands;
  if (!islands?.features.length) return;
  map.addSource('ferry-islands', { type: 'geojson', data: islands });
  map.addLayer({
    id: 'ferry-island-labels', source: 'ferry-islands', type: 'symbol', minzoom: 5,
    filter: ['<=', ['get', 'minZoom'], ['zoom']],
    layout: {
      'text-field': ['get', 'name'],
      'text-font': map.getStyle().glyphs ? ['Noto Sans Italic'] : ['Arial'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 5, 11, 9, 12, 13, 15],
      'text-max-width': 10,
      'text-padding': 3,
      'symbol-sort-key': ['get', 'minZoom'],
    },
    paint: { 'text-color': '#476174', 'text-halo-color': '#f3f6f9', 'text-halo-width': 1.3 },
  });

  if (map.getLayer('label_other')) {
    const names = islands.features.map(({ properties }) => properties.name);
    const duplicate = ['all',
      ['in', ['get', 'class'], ['literal', ['island', 'islet']]],
      ['in', ['coalesce', ['get', 'name_en'], ['get', 'name'], ''], ['literal', names]],
    ];
    map.setFilter('label_other', ['all', map.getFilter('label_other'), ['!', duplicate]]);
  }
}

function addMarineLayers() {
  map.addSource('routes', { type: 'geojson', data: geography.routes });
  map.addSource('terminals', { type: 'geojson', data: geography.terminals });
  map.addSource('wakes', { type: 'geojson', data: emptyFeatures });
  map.addSource('planned-crossing', { type: 'geojson', data: plannedCrossing ?? emptyFeatures });
  map.addLayer({
    id: 'route-lines', source: 'routes', type: 'line',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#527796', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1, 9, 1.4, 14, 2], 'line-dasharray': [2, 2.7], 'line-opacity': .38 },
  });
  map.addLayer({
    id: 'route-selected', source: 'routes', type: 'line',
    filter: ['==', ['get', 'id'], ''],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#527796', 'line-width': 2.5, 'line-opacity': .76, 'line-dasharray': [1.6, 2] },
  });
  map.addLayer({
    id: 'route-planned-outline', source: 'planned-crossing', type: 'line',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#f6faff', 'line-width': 6, 'line-opacity': .9 },
  });
  map.addLayer({
    id: 'route-planned', source: 'planned-crossing', type: 'line',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#17558f', 'line-width': 3.5 },
  });
  map.addLayer({
    id: 'wakes', source: 'wakes', type: 'line',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['case', ['get', 'selected'], '#104477', '#397eae'],
      'line-width': ['case', ['get', 'selected'], 4, 2.8],
      'line-opacity': ['interpolate', ['linear'], ['get', 'freshness'], 0, .07, 1, .95],
    },
  });
  map.addLayer({
    id: 'terminal-points', source: 'terminals', type: 'circle',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 1.75, 8, 2.75, 12, 4.5, 16, 5.25],
      'circle-color': '#f5faff', 'circle-stroke-color': '#527796', 'circle-stroke-width': 1.25, 'circle-stroke-opacity': .75,
    },
  });
  addIslandLabels();
  const terminalText = {
    'text-field': ['get', 'name'],
    'text-font': map.getStyle().glyphs ? ['Noto Sans Regular'] : ['Arial'],
    'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
    'text-radial-offset': .68, 'text-padding': 4, 'text-max-width': 14,
  };
  map.addLayer({
    id: 'terminal-labels', source: 'terminals', type: 'symbol',
    layout: {
      ...terminalText,
      'text-size': ['interpolate', ['linear'], ['zoom'], 5, 9, 9, 10, 13, 13.5, 16, 14.5],
      'text-variable-anchor': ['top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'],
      'text-padding': 2,
      'symbol-sort-key': ['case', ['==', ['get', 'label'], true], 0, 1],
    },
    paint: { 'text-color': '#36546f', 'text-halo-color': '#eef2f5', 'text-halo-width': 1.4 },
  });
  map.addLayer({
    id: 'planned-terminal-points', source: 'terminals', type: 'circle',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 4.5, 12, 5.75, 16, 6.5],
      'circle-color': '#f5faff', 'circle-stroke-color': '#17558f', 'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id: 'planned-terminal-labels', source: 'terminals', type: 'symbol',
    layout: {
      ...terminalText,
      'text-size': ['interpolate', ['linear'], ['zoom'], 9, 13, 13, 15, 16, 16.5],
      'text-allow-overlap': true,
    },
    paint: { 'text-color': '#163d63', 'text-halo-color': '#f6faff', 'text-halo-width': 2 },
  });
  updateCrossingLayers();
  setRoutesVisibility();
  mapReady = true;
  queueRender();
}

function setRoutesVisibility() {
  const visibility = state.routesVisible ? 'visible' : 'none';
  for (const layer of ['route-lines', 'route-selected', 'terminal-points', 'terminal-labels']) {
    if (map?.getLayer(layer)) map.setLayoutProperty(layer, 'visibility', visibility);
  }
}

function coastStyle() {
  return {
    version: 8,
    sources: { coastline: { type: 'geojson', data: '/coast.json', attribution: 'Natural Earth' } },
    layers: [
      { id: 'water', type: 'background', paint: { 'background-color': '#c8dff0' } },
      { id: 'land', type: 'fill', source: 'coastline', paint: { 'fill-color': '#eef2f5', 'fill-outline-color': '#bccbd6' } },
    ],
  };
}

function updateMapMessage() {
  const message = activeBasemap === 'coast'
    ? (state.offline ? 'Offline map · Coastline and ferry routes' : 'Using the built-in coastline while basemap tiles are unavailable.')
    : activeBasemap === 'salish-saved' && state.offline ? 'Offline map · Saved Salish Sea' : '';
  if (mapMessage.textContent !== message) mapMessage.textContent = message;
  mapMessage.hidden = !message;
}

function watchBasemap() {
  clearTimeout(mapLoadTimer);
  tileErrors = 0;
  if (activeBasemap !== 'coast') {
    mapLoadTimer = setTimeout(() => {
      if (!mapReady) useFallbackMap();
    }, 9000);
  }
  updateMapMessage();
}

async function setBasemap(next) {
  const request = ++basemapRequest;
  if (!map || activeBasemap === next) return;
  let style;
  try {
    if (next === 'standard') style = '/basemap.json';
    else if (next === 'coast') style = coastStyle();
    else style = await salishBasemap(next === 'salish-saved');
  } catch {
    if (request === basemapRequest) useFallbackMap(next);
    return;
  }
  if (request !== basemapRequest) return;
  activeBasemap = next;
  mapReady = false;
  map.setMaxBounds(next.startsWith('salish') ? salishMapBounds : null);
  map.setStyle(style, { diff: false });
  watchBasemap();
}

function useFallbackMap(failed = activeBasemap) {
  if (failed.startsWith('salish')) {
    mapDownloadStatus.textContent = 'The Salish Sea map could not load.';
    void setBasemap(state.offline ? 'coast' : 'standard');
  } else void setBasemap('coast');
}

function syncMapOptions() {
  mapBasemap.value = prefersSalish ? 'salish' : 'standard';
  mapDownload.hidden = !prefersSalish && !salishSaved;
  mapDownload.disabled = savingSalish || salishSaved || state.offline;
  mapDownload.textContent = salishSaved ? 'Salish Sea map saved' : savingSalish ? 'Downloading Salish Sea map…' : 'Download Salish Sea map · 15.4 MB';
}

function refreshBasemap() {
  syncMapOptions();
  if (prefersSalish && state.region === 'salish' && salishSaved) void setBasemap('salish-saved');
  else if (prefersSalish && state.region === 'salish' && !state.offline) void setBasemap('salish');
  else void setBasemap(state.offline ? 'coast' : 'standard');
  if (map) updateMapMessage();
}

function selectBasemap(salish) {
  prefersSalish = salish;
  if (salish) state.region = mapRegion.value = 'salish';
  mapDownloadStatus.textContent = salish && state.offline && !salishSaved ? 'Connect to download the Salish Sea map.' : '';
  try { localStorage.setItem('coast-easy:basemap', salish ? 'salish' : 'standard'); } catch { /* Keep the selection for this session. */ }
  refreshBasemap();
}

function setUpMapCredits(attribution) {
  const summary = attribution.querySelector('summary');
  const credits = attribution.querySelector('.maplibregl-ctrl-attrib-inner');
  if (!summary || !credits) return;
  summary.title = 'Map credits';
  summary.setAttribute('aria-label', 'Map credits');
  let collapseTimer;
  let fade;
  const expanded = () => attribution.classList.contains('maplibregl-compact-show');
  summary.addEventListener('click', () => {
    clearTimeout(collapseTimer);
    fade?.cancel();
    fade = null;
  });
  const showCredits = () => {
    if (!credits.textContent.trim()) return;
    if (!expanded()) summary.click();
    clearTimeout(collapseTimer);
    fade?.cancel();
    fade = null;
    collapseTimer = setTimeout(() => {
      if (!expanded()) return;
      if (reducedMotion.matches) {
        summary.click();
        return;
      }
      fade = credits.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 350, fill: 'forwards' });
      fade.onfinish = () => { if (expanded()) summary.click(); };
    }, 5_000);
  };
  new MutationObserver(showCredits).observe(credits, { childList: true });
  showCredits();
}

function initMap() {
  activeBasemap = state.offline ? 'coast' : 'standard';
  try {
    map = new maplibregl.Map({
      container: 'map', style: state.offline ? coastStyle() : '/basemap.json',
      center: [-123.78, 49.2], zoom: 7.6, minZoom: 4, maxZoom: 16,
      attributionControl: { compact: true, customAttribution: state.mode === 'live' ? supplementalAttribution : undefined },
      dragRotate: false, pitchWithRotate: false,
      cooperativeGestures: !compactLayout.matches,
    });
  } catch {
    mapMessage.textContent = 'This browser could not open the interactive map.';
    mapMessage.hidden = false;
    return;
  }
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  mapAttribution = mapContainer.querySelector('.maplibregl-ctrl-attrib');
  if (mapAttribution) {
    setUpMapCredits(mapAttribution);
  }
  map.on('zoom', updateVesselMarkerScales);
  fitMap();
  map.on('movestart', (event) => { if (event.originalEvent) cameraFocus = null; });
  map.on('error', (event) => {
    if (activeBasemap.startsWith('salish') && event.sourceId === 'salish') useFallbackMap();
    else if (activeBasemap !== 'coast' && ++tileErrors >= 4) useFallbackMap();
  });
  map.on('style.load', addMarineLayers);
  watchBasemap();
  map.on('click', ({ point }) => {
    const terminal = terminalAt(point);
    if (terminal) activateTerminal(terminal);
  });
  map.on('mouseenter', terminalLayers, () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', terminalLayers, () => { map.getCanvas().style.cursor = ''; });
  if (prefersSalish) refreshBasemap();
  setUpLocationTracking();
}

showSailings(updateSailingMap);
setupVesselHistory((frame) => {
  const changedMode = Boolean(historyFrame) !== Boolean(frame);
  historyFrame = frame;
  if (changedMode) renderFeed();
  queueRender();
}, compactLayout);

function loadSnapshot(snapshot) {
  state.feed = snapshot.feed;
  state.fleet = snapshot.fleet;
  const vesselIds = new Set(state.fleet.map(({ id }) => id));
  const reports = new Map([...state.reports].filter(([id]) => vesselIds.has(id)));
  for (const report of snapshot.reports) {
    if (vesselIds.has(report.id)) reports.set(report.id, mergeReport(reports.get(report.id), report));
  }
  state.reports = reports;
}

function flushReports() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  saveReports(state.reports);
}

function scheduleSave() {
  saveTimer ??= setTimeout(flushReports, 1200);
}

function markFeedInterrupted() {
  state.feed = 'reconnecting';
  flushReports();
  renderFeed();
}

function watchFeed(delay = 45_000) {
  clearTimeout(heartbeatTimer);
  heartbeatTimer = setTimeout(() => {
    markFeedInterrupted();
    connectLive();
  }, delay);
}

function connectLive() {
  eventStream?.close();
  eventStream = null;
  clearTimeout(heartbeatTimer);
  if (state.offline) return;
  const handlers = {
    heartbeat() {},
    transport(transport) {
      if (transport === 'websocket' && !useLiveWebSocket) {
        useLiveWebSocket = true;
        connectLive();
      }
    },
    snapshot(snapshot) {
      if (snapshot.mode !== 'live') {
        markFeedInterrupted();
        return;
      }
      loadSnapshot(snapshot);
      scheduleSave();
      renderFeed();
      queueRender();
    },
    feed({ feed }) {
      state.feed = feed;
      renderFeed();
    },
    position({ id, position }) {
      const prior = state.reports.get(id);
      if (prior && prior.position.time >= position.time) return;
      state.now = Date.now();
      state.reports.set(id, {
        id, position, trail: recentTrail([...(prior?.trail ?? []), position], position.time),
      });
      scheduleSave();
      queueRender();
    },
  };
  const receive = (event, value) => {
    if (!Object.hasOwn(handlers, event)) return;
    watchFeed();
    handlers[event](value);
  };
  watchFeed();

  if (useLiveWebSocket) {
    const url = new URL('/api/events', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url);
    eventStream = socket;
    socket.addEventListener('message', ({ data }) => {
      if (eventStream !== socket) return;
      let message;
      try { message = JSON.parse(data); } catch { return; }
      if (message) receive(message.event, message.value);
    });
    socket.addEventListener('close', () => {
      if (eventStream !== socket) return;
      markFeedInterrupted();
      watchFeed(2000);
    });
    return;
  }

  const events = new EventSource('/api/events');
  eventStream = events;
  for (const event of Object.keys(handlers)) {
    events.addEventListener(event, ({ data }) => {
      if (eventStream === events) receive(event, JSON.parse(data));
    });
  }
  events.addEventListener('error', () => {
    if (eventStream === events) markFeedInterrupted();
  });
}

function syncSupplementalFeed() {
  const url = state.offline || document.hidden ? null : supplementalFeedUrl(state.fleet, state.reports);
  if (url && supplementalStream?.url === url && supplementalStream.readyState !== EventSource.CLOSED) return;
  supplementalStream?.close();
  supplementalStream = null;
  if (!url) return;

  const events = new EventSource(url);
  supplementalStream = events;
  events.addEventListener('message', ({ data }) => {
    if (supplementalStream !== events) return;
    let event;
    try { event = JSON.parse(data); } catch { return; }
    const vessel = state.fleet.find(({ mmsi }) => mmsi === event?.mmsi);
    if (!vessel) return;
    const now = Date.now();
    const position = supplementalPosition(event, now);
    if (!position || supplementalReports.get(vessel.id)?.position.time >= position.time) return;
    state.now = now;
    supplementalReports.set(vessel.id, { id: vessel.id, position, trail: [], supplemental: true });
    queueRender();
  });
}

function startLive() {
  saveReports(state.reports);
  connectLive();
  syncSupplementalFeed();
  setInterval(syncSupplementalFeed, 60_000);
  document.addEventListener('visibilitychange', syncSupplementalFeed);
  setInterval(() => {
    state.now = Date.now();
    queueRender();
  }, 5000);
  window.addEventListener('pagehide', flushReports);
}

function startReplay() {
  const replay = createReplay(geography);
  const update = () => {
    const { now, reports } = replay(state.elapsed);
    state.now = now;
    state.reports = new Map(reports.map((report) => [report.id, report]));
    queueRender();
  };

  update();
  setInterval(() => {
    if (state.paused) return;
    state.elapsed += 12_000;
    update();
  }, 1000);
}

function closeDrawerLayer(layer, velocity = 0, distance = 0) {
  if (!appDrawer.open || drawerExit) return;
  drawerDrag = undefined;
  const finish = () => layer === drawerDetail ? backToDrawerMenu() : appDrawer.close();
  if (reducedMotion.matches) {
    layer.style.removeProperty('transform');
    finish();
    return;
  }
  const transform = getComputedStyle(layer).transform;
  for (const animation of layer.getAnimations()) animation.cancel();
  layer.style.removeProperty('transform');
  const duration = velocity > 0
    ? Math.max(90, Math.min(220, (layer.offsetWidth - distance) / (velocity + .8)))
    : 220;
  const exit = layer.animate([
    { transform },
    { transform: 'translateX(100%)' },
  ], { duration, easing: velocity > 0 ? 'ease-out' : 'ease-in', fill: 'forwards' });
  drawerExit = exit;
  exit.finished.then(() => {
    if (drawerExit !== exit) return;
    finish();
    drawerExit = undefined;
    exit.cancel();
  }, () => {});
}

function closeDrawer() {
  closeDrawerLayer(appDrawer);
}

function returnDrawerDrag() {
  const drag = drawerDrag;
  drawerDrag = undefined;
  if (!drag?.active) return;
  if (appDrawer.open && !reducedMotion.matches) {
    drag.layer.animate([
      { transform: drag.layer.style.transform },
      { transform: 'none' },
    ], { duration: 180, easing: 'ease-out' });
  }
  drag.layer.style.removeProperty('transform');
}

function restoreDrawerEntry({ content, home, homeHidden, next, caption, summary }) {
  home.insertBefore(content, next);
  content.hidden = homeHidden;
  if (caption) summary.append(caption);
}

function showDrawerView(entry) {
  if (drawerEntry && drawerEntry !== entry && drawerEntry.home !== drawerPanel &&
      (!compactLayout.matches || !compactDrawerEntries.includes(drawerEntry))) {
    restoreDrawerEntry(drawerEntry);
  }
  if (entry && entry.content.parentElement !== drawerPanel) drawerPanel.append(entry.content);
  drawerEntry = entry;
  drawerClose.inert = Boolean(entry);
  appDrawer.setAttribute('aria-labelledby', entry ? 'drawer-title' : 'drawer-menu-title');
  drawerDetail.hidden = !entry;
  drawerTitle.textContent = entry?.button.textContent.trim() ?? '';
  for (const item of drawerEntries) {
    const { button, content, caption, summary } = item;
    const active = item === entry;
    if (compactDrawerEntries.includes(item)) button.hidden = !compactLayout.matches && !active;
    button.setAttribute('aria-expanded', String(active));
    if (content.parentElement !== drawerPanel) continue;
    content.hidden = !active;
    if (caption) (active ? drawerTitle.parentElement : summary).append(caption);
  }
  byId('drawer-record-empty').hidden = !entry || entry.content === fleetPanel || entry.content.hasChildNodes();
  drawerPanel.scrollTop = 0;
}

function syncDrawerLayout() {
  returnDrawerDrag();
  const directEntry = drawerMenu.hidden ? drawerEntry : undefined;
  if (compactLayout.matches) {
    drawerPanel.append(...compactDrawerEntries.map(({ content }) => content));
    showDrawerView(directEntry);
    menuToggle.before(mapViewActions);
    planner.append(mapMessage);
  } else {
    showDrawerView(directEntry);
    for (const entry of compactDrawerEntries) {
      if (entry !== directEntry) restoreDrawerEntry(entry);
    }
    mapToolbar.append(mapViewActions);
    mapSectionHeader.append(sailingSummary);
    mapToolbar.after(mapMessage);
  }
  if (!map) return;
  if (compactLayout.matches) map.cooperativeGestures.disable();
  else map.cooperativeGestures.enable();
  map.resize();
  fitMap();
}

function openDrawer(trigger, entry) {
  if (appDrawer.open) return;
  drawerTrigger = trigger;
  drawerMenu.hidden = Boolean(entry);
  showDrawerView(entry);
  appDrawer.showModal();
  menuToggle.setAttribute('aria-expanded', String(!entry));
  (entry ? drawerDetailClose : drawerClose).focus({ preventScroll: true });
}

menuToggle.addEventListener('click', () => openDrawer(menuToggle));
plannerCards.addEventListener('click', (event) => {
  const button = event.target.closest('.trip-timetable-button');
  if (button) openDrawer(button, timetableEntry);
});
for (const entry of drawerEntries) {
  entry.button.title = entry.button.textContent.trim();
  entry.button.addEventListener('click', () => {
    if (drawerExit || entry === drawerEntry) return;
    const entering = !drawerEntry;
    showDrawerView(entry);
    if (entering && !reducedMotion.matches) {
      drawerDetail.animate([{ transform: 'translateX(100%)' }, { transform: 'none' }], { duration: 220, easing: 'ease-out' });
    }
    drawerBack.focus({ preventScroll: true });
  });
}
function backToDrawerMenu() {
  const previous = drawerEntry;
  showDrawerView();
  const target = previous && !previous.button.hidden ? previous.button : drawerClose;
  target.focus({ preventScroll: true });
}
drawerBack.addEventListener('click', () => closeDrawerLayer(drawerDetail));
drawerClose.addEventListener('click', () => closeDrawer());
drawerDetailClose.addEventListener('click', () => closeDrawer());
appDrawer.addEventListener('touchstart', (event) => {
  if (event.touches.length !== 1) {
    returnDrawerDrag();
    return;
  }
  if (drawerExit || [...appDrawer.getAnimations(), ...drawerDetail.getAnimations()].some((animation) => animation.playState === 'running')) return;
  const { identifier, clientX, clientY } = event.touches[0];
  const target = document.elementFromPoint(clientX, clientY);
  if (!target || target === appDrawer || !appDrawer.contains(target) ||
    target.closest('input, select, textarea, [contenteditable]')) return;
  const table = target.closest('.trip-table-wrap');
  if (table?.scrollLeft > 1) return;
  const layer = !drawerMenu.hidden && drawerDetail.contains(target) ? drawerDetail : appDrawer;
  drawerDrag = {
    layer, identifier, clientX, clientY, active: false,
    samples: [{ x: clientX, time: event.timeStamp }],
  };
}, { passive: true });
appDrawer.addEventListener('touchmove', (event) => {
  const drag = drawerDrag;
  if (!drag) return;
  const touch = event.touches[0];
  if (event.touches.length !== 1 || touch.identifier !== drag.identifier || !event.cancelable) {
    returnDrawerDrag();
    return;
  }
  const horizontal = touch.clientX - drag.clientX;
  const vertical = Math.abs(touch.clientY - drag.clientY);
  if (!drag.active) {
    if (Math.max(Math.abs(horizontal), vertical) < 8) return;
    if (horizontal < 8 || horizontal < vertical * 1.5) {
      drawerDrag = undefined;
      return;
    }
    drag.active = true;
  }
  event.preventDefault();
  const distance = Math.max(0, Math.min(drag.layer.offsetWidth, horizontal));
  drag.layer.style.transform = `translateX(${distance}px)`;
  drag.samples = drag.samples.filter(({ time }) => time >= event.timeStamp - 100);
  drag.samples.push({ x: touch.clientX, time: event.timeStamp });
}, { passive: false });
appDrawer.addEventListener('touchcancel', returnDrawerDrag);
appDrawer.addEventListener('touchend', (event) => {
  const drag = drawerDrag;
  if (!drag) return;
  const touch = event.changedTouches[0];
  if (!drag.active || event.touches.length || touch?.identifier !== drag.identifier) {
    returnDrawerDrag();
    return;
  }
  if (event.cancelable) event.preventDefault();
  const distance = Math.max(0, Math.min(drag.layer.offsetWidth, touch.clientX - drag.clientX));
  const recent = drag.samples.find(({ time }) => event.timeStamp - time <= 100 && event.timeStamp > time);
  const velocity = recent ? (touch.clientX - recent.x) / (event.timeStamp - recent.time) : 0;
  const flicked = velocity >= .5 && distance >= 12;
  if (distance >= 36 || flicked) {
    drag.layer.style.transform = `translateX(${distance}px)`;
    closeDrawerLayer(drag.layer, flicked ? velocity : 0, distance);
  } else {
    returnDrawerDrag();
  }
}, { passive: false });
appDrawer.addEventListener('click', (event) => {
  if (event.target === appDrawer) closeDrawer();
});
appDrawer.addEventListener('cancel', (event) => {
  event.preventDefault();
  closeDrawerLayer(drawerEntry && !drawerMenu.hidden ? drawerDetail : appDrawer);
});
appDrawer.addEventListener('close', () => {
  for (const animation of [...appDrawer.getAnimations(), ...drawerDetail.getAnimations()]) animation.cancel();
  drawerExit = undefined;
  drawerDrag = undefined;
  appDrawer.style.removeProperty('transform');
  drawerDetail.style.removeProperty('transform');
  menuToggle.setAttribute('aria-expanded', 'false');
  drawerMenu.hidden = false;
  showDrawerView();
  (drawerTrigger?.getClientRects().length ? drawerTrigger : menuToggle).focus({ preventScroll: true });
  drawerTrigger = undefined;
});
compactLayout.addEventListener('change', syncDrawerLayout);
syncDrawerLayout();

let plannerMotion;
let plannerTouch;

function setPlannerMinimized(minimized) {
  const focused = document.activeElement;
  const moveFocus = minimized ? plannerCards.contains(focused) : focused === plannerToggle;
  cancelAnimationFrame(plannerMotion?.frame);
  plannerMotion = undefined;
  plannerSheet.classList.remove('is-moving');
  plannerSheet.style.removeProperty('height');
  plannerSheet.style.removeProperty('--planner-slide');
  plannerSheet.style.removeProperty('--planner-progress');
  planner.classList.toggle('is-minimized', minimized);
  plannerCards.inert = minimized;
  plannerToggle.inert = !minimized;
  if (minimized) planner.scrollTop = 0;
  if (moveFocus && compactLayout.matches) {
    const target = minimized ? plannerToggle : plannerCards.querySelector('.sailings-layout:not(.is-adjacent) .planner-card-handle');
    target?.focus({ preventScroll: true });
  }
  updateMapLayout();
}

function startPlannerMotion() {
  if (plannerMotion) return plannerMotion;
  const expandedHeight = plannerCards.offsetHeight;
  plannerMotion = {
    expandedHeight,
    travel: Math.max(1, expandedHeight - plannerToggle.offsetHeight),
    progress: Number(plannerCards.inert),
  };
  return plannerMotion;
}

function movePlanner(motion, progress) {
  motion.progress = Math.max(0, Math.min(1, progress));
  const slide = motion.travel * motion.progress;
  plannerSheet.style.height = (motion.expandedHeight - slide) + 'px';
  plannerSheet.style.setProperty('--planner-slide', -slide + 'px');
  plannerSheet.style.setProperty('--planner-progress', motion.progress);
  plannerSheet.classList.add('is-moving');
}

function settlePlanner(minimized) {
  if (reducedMotion.matches) {
    setPlannerMinimized(minimized);
    return;
  }
  const motion = startPlannerMotion();
  const from = motion.progress;
  const to = Number(minimized);
  if (from === to) {
    setPlannerMinimized(minimized);
    return;
  }
  cancelAnimationFrame(motion.frame);
  movePlanner(motion, from);
  const start = performance.now();
  const duration = 120 + 110 * Math.abs(to - from);
  function animate(now) {
    const fraction = Math.max(0, Math.min(1, (now - start) / duration));
    if (fraction === 1) {
      setPlannerMinimized(minimized);
      return;
    }
    const eased = 1 - (1 - fraction) ** 3;
    movePlanner(motion, from + (to - from) * eased);
    motion.frame = requestAnimationFrame(animate);
  }
  motion.frame = requestAnimationFrame(animate);
}

plannerSheet.addEventListener('click', (event) => {
  if (!plannerMotion?.frame && event.target.closest('.planner-card-handle, .planner-toggle')) {
    settlePlanner(!plannerCards.inert);
  }
});
compactLayout.addEventListener('change', () => {
  if (!compactLayout.matches) {
    plannerTouch = undefined;
    setPlannerMinimized(false);
  }
});

plannerSheet.addEventListener('touchstart', (event) => {
  const onHandle = event.target.closest('.planner-card-handle, .planner-toggle');
  plannerTouch = undefined;
  if (plannerMotion && !plannerMotion.frame) settlePlanner(plannerCards.inert);
  if (!compactLayout.matches || plannerMotion?.frame || event.touches.length !== 1 ||
      (!onHandle && planner.scrollHeight > planner.clientHeight + 1)) return;
  const { clientX, clientY } = event.touches[0];
  plannerTouch = { clientX, clientY, axis: null };
}, { passive: true });
plannerSheet.addEventListener('touchmove', (event) => {
  if (!plannerTouch || event.touches.length !== 1) return;
  const { clientX, clientY } = event.touches[0];
  const x = Math.abs(clientX - plannerTouch.clientX);
  const y = clientY - plannerTouch.clientY;
  if (!plannerTouch.axis && Math.max(x, Math.abs(y)) >= 8) plannerTouch.axis = Math.abs(y) > x ? 'vertical' : 'horizontal';
  if (plannerTouch.axis !== 'vertical') return;
  if (event.cancelable) event.preventDefault();
  if (!reducedMotion.matches) {
    const motion = startPlannerMotion();
    movePlanner(motion, Number(plannerCards.inert) - y / motion.travel);
  }
}, { passive: false });
plannerSheet.addEventListener('touchend', (event) => {
  const touch = plannerTouch;
  plannerTouch = undefined;
  if (touch?.axis !== 'vertical' || plannerMotion?.frame) return;
  const { clientX, clientY } = event.changedTouches[0];
  const y = clientY - touch.clientY;
  if (event.cancelable) event.preventDefault();
  const moved = Math.abs(y) >= 35 && Math.abs(y) > Math.abs(clientX - touch.clientX);
  settlePlanner(moved ? y < 0 : plannerCards.inert);
});
plannerSheet.addEventListener('touchcancel', () => {
  plannerTouch = undefined;
  if (plannerMotion && !plannerMotion.frame) settlePlanner(plannerCards.inert);
});

const mapLayoutObserver = new ResizeObserver(updateMapLayout);
mapLayoutObserver.observe(planner);
mapLayoutObserver.observe(mapContainer);
const sheetLayoutObserver = new ResizeObserver(() => {
  vesselDetails.classList.toggle('is-scrollable', vesselDetails.scrollHeight > vesselDetails.clientHeight + 1);
});
sheetLayoutObserver.observe(vesselDetails);
sheetLayoutObserver.observe(vesselRail);
new ResizeObserver(([entry]) => {
  mapContainer.parentElement.style.setProperty('--map-sheet-height', entry.contentRect.height + 'px');
}).observe(mapBottomControls);
sidePlanner.addEventListener('change', updateMapLayout);

byId('fleet-search').addEventListener('input', (event) => {
  state.search = event.target.value.trim().toLowerCase();
  queueRender();
});
for (const button of document.querySelectorAll('[data-filter]')) {
  button.addEventListener('click', () => {
    state.filter = button.dataset.filter;
    for (const item of document.querySelectorAll('[data-filter]')) {
      item.setAttribute('aria-pressed', String(item === button));
    }
    queueRender();
  });
}
byId('replay-toggle').addEventListener('click', () => {
  state.paused = !state.paused;
  renderFeed();
});
mapRegion.addEventListener('change', (event) => {
  state.region = event.target.value;
  if (state.region !== 'salish' && prefersSalish) selectBasemap(false);
  closeDrawer();
  fitRegion(true);
});
mapBasemap.addEventListener('change', () => {
  selectBasemap(mapBasemap.value === 'salish');
  fitMap(true);
});
mapDownload.addEventListener('click', async () => {
  if (savingSalish || salishSaved || state.offline) return;
  savingSalish = true;
  mapDownloadStatus.textContent = '';
  syncMapOptions();
  try {
    await saveSalishMap();
    salishSaved = true;
    mapDownloadStatus.textContent = 'The detailed map is ready for offline use.';
  } catch {
    mapDownloadStatus.textContent = 'The map could not be saved. Try again when connected.';
  } finally {
    savingSalish = false;
    refreshBasemap();
  }
});
byId('reset-view').addEventListener('click', () => fitMap(true));
for (const [id, zoom] of [['zoom-in', 1], ['zoom-out', -1]]) {
  byId(id).addEventListener('click', () => {
    if (!map) return;
    cameraFocus = null;
    map.zoomTo(map.getZoom() + zoom, { duration: mapMoveDuration() });
    closeDrawer();
  });
}
byId('routes-toggle').addEventListener('click', (event) => {
  state.routesVisible = !state.routesVisible;
  event.currentTarget.setAttribute('aria-pressed', String(state.routesVisible));
  setRoutesVisibility();
});
const vesselSheet = setupMapSheet(vesselDetails, compactLayout, () => selectVessel(null), { fullSurface: true });
byId('dismiss-vessel').addEventListener('click', vesselSheet.close);
function scrollToAdjacentVessel(step) {
  const index = state.fleet.findIndex(({ id }) => id === state.selected);
  const adjacent = state.fleet[index + step];
  const card = vesselCards.get(adjacent?.id);
  if (card) vesselRail.scrollBy({ left: vesselCardOffset(card.element), behavior: reducedMotion.matches ? 'instant' : 'smooth' });
}
vesselPrevious.addEventListener('click', () => scrollToAdjacentVessel(-1));
vesselNext.addEventListener('click', () => scrollToAdjacentVessel(1));

function selectSnappedVessel() {
  if (vesselDetails.hidden || displayedVesselId !== state.selected) return;
  let closestId = state.selected;
  let closestDistance = Infinity;
  for (const [id, card] of vesselCards) {
    const distance = Math.abs(vesselCardOffset(card.element));
    if (distance >= closestDistance) continue;
    closestId = id;
    closestDistance = distance;
  }
  if (closestId !== state.selected) selectVessel(closestId);
}
if ('onscrollend' in vesselRail) {
  vesselRail.addEventListener('scrollend', selectSnappedVessel);
} else {
  let scrollIdle;
  let touching = false;
  const settleScroll = () => {
    clearTimeout(scrollIdle);
    if (!touching) scrollIdle = setTimeout(selectSnappedVessel, 150);
  };
  vesselRail.addEventListener('scroll', settleScroll, { passive: true });
  vesselRail.addEventListener('touchstart', () => {
    touching = true;
    settleScroll();
  }, { passive: true });
  for (const event of ['touchend', 'touchcancel']) {
    vesselRail.addEventListener(event, () => {
      touching = false;
      settleScroll();
    }, { passive: true });
  }
}
document.addEventListener('pointerdown', (event) => {
  if (terminalPopup && !terminalPopup.getElement().contains(event.target)) terminalPopup.remove();
});
window.addEventListener('resize', queueRender);

function setOffline(offline) {
  if (state.offline === offline) return;
  state.offline = offline;
  if (state.mode === 'live') {
    markFeedInterrupted();
    connectLive();
    syncSupplementalFeed();
  } else {
    renderFeed();
  }
  refreshBasemap();
  queueRender();
}

async function checkOrigin() {
  if (!navigator.onLine) return;
  try {
    const response = await fetch('/bootstrap.json', {
      method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(3500),
    });
    if (navigator.onLine) setOffline(!response.ok);
  } catch {
    if (navigator.onLine) setOffline(true);
  }
}

async function getJson(path) {
  const response = await fetch(path, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Could not load ' + path);
  return { value: await response.json(), offline: response.headers.has('X-Coast-Easy-Offline') };
}

try {
  const live = navigator.onLine ? getJson('/api/bootstrap').catch(() => null) : null;
  const [{ value: routes }, bundled, backend] = await Promise.all([getJson('/geography.json'), getJson('/bootstrap.json'), live]);
  const saved = loadReports();
  const snapshot = backend?.value ?? bundled.value;
  geography = routes;
  updatePlannedCrossings();
  state.mode = backend ? snapshot.mode : (saved ? 'live' : 'replay');
  state.offline = !navigator.onLine || bundled.offline;
  if (state.mode === 'live') state.reports = new Map((saved ?? []).map((report) => [report.id, report]));
  loadSnapshot(snapshot);
  if (state.mode === 'live' && !backend) state.feed = 'reconnecting';
  renderFeed();
  if (state.mode === 'live') startLive();
  else startReplay();
  salishSaved = await hasSavedSalishMap();
  syncMapOptions();
  initMap();
  window.addEventListener('offline', () => setOffline(true));
  window.addEventListener('online', checkOrigin);
  setInterval(() => {
    if (state.mode === 'replay' || state.offline) checkOrigin();
  }, 20_000);
  queueRender();
} catch {
  byId('fleet-caption').textContent = 'The fleet data could not be loaded. Refresh to retry.';
  byId('feed-label').textContent = navigator.onLine ? 'Data unavailable' : 'Offline';
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
