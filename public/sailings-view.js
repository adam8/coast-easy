import {
  clock, connectedPorts, dateOf, departureDelay, directions, fetchConditions, isFresh, localNow,
  mergeReports, midnight, minutesPerDay, shortDate, terminals, timetable, weekdayName,
} from './sailings.js';

const byId = (id) => document.getElementById(id);
const fromInput = byId('trip-from');
const toInput = byId('trip-to');
const portInputs = { from: fromInput, to: toInput };
const portPlaceholders = { from: fromInput.options[0], to: toInput.options[0] };
const swapPorts = byId('trip-swap');
const bidirectionalArrow = swapPorts.querySelector('[data-icon="swap"]');
const oneWayArrow = swapPorts.querySelector('[data-icon="arrow-right"]');
const dateInput = byId('trip-date');
const dateWeekday = byId('trip-date-weekday');
const miniCalendar = byId('trip-mini-calendar');
const pills = byId('trip-pills');
const pillsMessage = byId('trip-pills-message');
const routeCards = byId('route-cards');
const plannerCard = routeCards.querySelector('.sailings-layout');
const conditionsLink = byId('trip-conditions-link');
const conditionsIndex = conditionsLink.href;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const previewDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'UTC', weekday: 'long', month: 'short', day: 'numeric', year: 'numeric',
});
const storageKey = 'coast-easy:sailing-reports:v1';
const portLabels = {
  BKY: 'Buckley Bay (Vancouver Island)',
  BOW: 'Snug Cove (Bowen Island)',
  COR: 'Whaletown (Cortes Island)',
  DNE: 'Gravelly Bay (Denman Island)',
  NAN: 'Departure Bay (Nanaimo)',
  DUK: 'Duke Point (Nanaimo)',
  ERL: 'Earls Cove (Sunshine Coast)',
  FUL: 'Fulford Harbour (Salt Spring Island)',
  GAB: 'Descanso Bay (Gabriola Island)',
  HSB: 'Horseshoe Bay (Vancouver)',
  HRB: 'Heriot Bay (Quadra Island)',
  HRN: 'Shingle Spit (Hornby Island)',
  KTS: 'Keats Landing (Keats Island)',
  LNG: 'Langdale (Sunshine Coast)',
  CMX: 'Little River (Comox)',
  NBN: 'New Brighton (Gambier Island)',
  PLH: 'Long Harbour (Salt Spring Island)',
  POB: 'Otter Bay (Pender Island)',
  PSB: 'Sturdies Bay (Galiano Island)',
  PST: 'Lyall Harbour (Saturna Island)',
  PVB: 'Village Bay (Mayne Island)',
  QDR: 'Quathiaski Cove (Quadra Island)',
  SLT: 'Saltery Bay (Powell River)',
  SWB: 'Swartz Bay (Victoria)',
  TSA: 'Tsawwassen (Vancouver)',
  PWR: 'Westview (Powell River)',
  TEX: 'Blubber Bay (Texada Island)',
  VES: 'Vesuvius Bay (Salt Spring Island)',
};
let schedule;
let scheduleRequest;
let conditions = loadSaved();
let refreshInProgress = false;
let updatedRoutes = new Set();
let preferredDeparture = null;
let renderedDay;
let displayedDate;
let updateMap;
let routeAnchor;
let displayedRoute;

dateInput.value = dateOf(localNow());
const allPorts = Object.keys(terminals).sort((a, b) => portName(a).localeCompare(portName(b)));
setPortOptions('from', allPorts);
setPortOptions('to', allPorts);

function portName(code) {
  return portLabels[code] ?? terminals[code];
}

const oppositePort = (side) => side === 'from' ? 'to' : 'from';
const routeOrder = Object.fromEntries(['from', 'to'].map((side) => [
  side, Object.keys(directions).sort((a, b) => {
    const first = directions[a];
    const second = directions[b];
    const other = oppositePort(side);
    return portName(first[side]).localeCompare(portName(second[side]))
      || portName(first[other]).localeCompare(portName(second[other]));
  }),
]));

function setPortOptions(side, ports, preferred = portInputs[side].value) {
  const input = portInputs[side];
  input.replaceChildren(portPlaceholders[side], ...ports.map((code) => new Option(portName(code), code)));
  input.value = ports.includes(preferred) ? preferred : ports.length === 1 ? ports[0] : '';
}

function setConnectedPorts(preferred) {
  const otherSide = oppositePort(routeAnchor);
  const anchorPort = portInputs[routeAnchor].value;
  const connected = anchorPort ? connectedPorts(anchorPort, routeAnchor) : allPorts;
  setPortOptions(otherSide, connected, preferred);
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function routeCardOffset(card) {
  const rail = routeCards.getBoundingClientRect();
  const bounds = card.getBoundingClientRect();
  return bounds.left + bounds.width / 2 - (rail.left + rail.width / 2);
}

function makeRoutePreview(direction) {
  const { from, to } = directions[direction];
  const card = element('button', '', 'route-preview');
  card.type = 'button';
  card.tabIndex = -1;
  card.dataset.direction = direction;
  card.setAttribute('aria-label', `${terminals[from]} to ${terminals[to]}`);
  const ports = element('span', '', 'route-preview-ports');
  ports.append(element('span', portName(from)), element('span', '→'), element('span', portName(to)));
  const date = element('time', '', 'route-preview-date');
  card.append(
    ports,
    date,
    element('span', '', 'route-preview-times'),
  );
  return card;
}

function renderRouteCards(direction) {
  const selected = directions[direction];
  const key = selected ? routeAnchor + ':' + direction : '';
  if (key === displayedRoute) return;
  displayedRoute = key;
  for (const preview of routeCards.querySelectorAll('.route-preview')) preview.remove();
  routeCards.classList.toggle('is-browsable', Boolean(selected));
  routeCards.tabIndex = selected ? 0 : -1;
  if (!selected) {
    routeCards.setAttribute('aria-label', 'Browse crossings');
    return;
  }

  const order = routeOrder[routeAnchor];
  const index = order.indexOf(direction);
  if (index > 0) plannerCard.before(makeRoutePreview(order[index - 1]));
  if (index < order.length - 1) plannerCard.after(makeRoutePreview(order[index + 1]));
  routeCards.setAttribute('aria-label', `Browse crossings. ${terminals[selected.from]} to ${terminals[selected.to]}`);
  routeCards.scrollLeft += routeCardOffset(plannerCard);
}

function selectSnappedRoute() {
  const activeDistance = Math.abs(routeCardOffset(plannerCard));
  const preview = Array.from(routeCards.querySelectorAll('.route-preview'))
    .find((card) => Math.abs(routeCardOffset(card)) < activeDistance);
  if (!preview) return;
  const route = directions[preview.dataset.direction];
  setPortOptions(routeAnchor, allPorts, route[routeAnchor]);
  setConnectedPorts(route[oppositePort(routeAnchor)]);
  editPlan();
}

function scrollToRoute(card) {
  if (card) routeCards.scrollBy({ left: routeCardOffset(card), behavior: reducedMotion.matches ? 'instant' : 'smooth' });
}

function loadSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved?.routes && Array.isArray(saved.reports)) return saved;
  } catch {
    // The planner also works when browser storage is disabled.
  }
  return { routes: {}, reports: [] };
}

function saveReports() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(conditions));
  } catch {
    // Keep the current session usable when storage is full.
  }
}

function timeWithDay(stamp, date) {
  return clock(stamp) + (dateOf(stamp) === date ? '' : ' · ' + shortDate(stamp));
}

function arrivalLabel(trip) {
  if (Number.isFinite(trip.report?.actualArrival)) return 'Arrived';
  if (Number.isFinite(trip.expected)) return 'Expected arrival';
  if (Number.isFinite(trip.inferredArrival)) return 'Estimated from departure';
  return trip.approximate ? 'Approx. arrival' : 'Scheduled arrival';
}

function makeSailingTimes(departure, arrival, arrivalDay) {
  const times = element('span', '', 'trip-pill-times');
  times.append(element('span', departure), ' ', element('span', `→ ${arrival}`));
  if (arrivalDay) times.append(' ', element('span', `· ${arrivalDay}`));
  return times;
}

function hasRouteUpdates(direction) {
  return navigator.onLine && updatedRoutes.has(direction);
}

const emptyDay = 'No sailings are scheduled for this date.';

function renderRoutePreviews(date, start, now, timetableNote) {
  for (const preview of routeCards.querySelectorAll('.route-preview')) {
    const { direction } = preview.dataset;
    const day = preview.querySelector('.route-preview-date');
    day.textContent = start === null ? 'Choose a day' : previewDateFormat.format(start * 60_000);
    if (start === null) day.removeAttribute('datetime');
    else day.dateTime = date;

    const trips = timetableNote ? [] : timetable(schedule, direction, date, conditions, now, hasRouteUpdates(direction));
    const times = preview.querySelector('.route-preview-times');
    if (!trips.length) {
      times.replaceChildren(element('span', timetableNote || emptyDay, 'route-preview-note'));
      continue;
    }
    const next = trips.findIndex((trip) => trip.selectable);
    const first = next < 0 ? Math.max(0, trips.length - 2) : next;
    times.replaceChildren(...trips.slice(first, first + 2).map((trip) => {
      const pill = element('span', '', 'route-preview-sailing');
      pill.classList.toggle('is-unavailable', !trip.selectable);
      pill.append(makeSailingTimes(
        clock(trip.scheduled), clock(trip.arrival), dateOf(trip.arrival) === date ? '' : shortDate(trip.arrival),
      ));
      if (trip.status && trip.status !== 'Scheduled') {
        pill.append(element('span', trip.status, 'trip-pill-status'));
      }
      return pill;
    }));
  }
}

function makePill(trip, date, selected) {
  const pill = element('button', '', 'trip-pill');
  const departure = clock(trip.scheduled);
  const arrival = clock(trip.arrival);
  const arrivalDay = dateOf(trip.arrival) === date ? '' : shortDate(trip.arrival);
  const details = [trip.status === 'Scheduled' ? '' : trip.status, trip.approximate ? 'Approx. arrival' : '']
    .filter(Boolean).join(' · ');
  pill.type = 'button';
  pill.disabled = !trip.selectable;
  pill.dataset.departure = String(trip.scheduled);
  pill.setAttribute('aria-pressed', String(selected));
  pill.setAttribute('aria-label', `Departs ${departure}, arrives ${arrival}${arrivalDay ? ' · ' + arrivalDay : ''}${details ? ', ' + details : ''}`);
  pill.append(makeSailingTimes(departure, arrival, arrivalDay));
  if (details) pill.append(element('span', details, 'trip-pill-status'));
  return pill;
}

function updatePillTabStop() {
  pills.tabIndex = pills.scrollWidth > pills.clientWidth + 1 ? 0 : -1;
}

function pillScrollPosition(pill) {
  const left = pills.scrollLeft + pill.getBoundingClientRect().left - pills.getBoundingClientRect().left;
  return Math.max(0, Math.min(left, pills.scrollWidth - pills.clientWidth));
}

function renderPills(trips, selected, direction, date, message = '') {
  if (pillsMessage.textContent !== message) pillsMessage.textContent = message;
  pills.hidden = !trips.length;
  const dayKey = trips.length ? `${direction}:${date}` : undefined;
  const sameDay = dayKey === renderedDay;
  const buttons = trips.map((trip) => makePill(trip, date, trip === selected));
  if (sameDay && buttons.length === pills.childElementCount &&
    buttons.every((button, index) => button.isEqualNode(pills.children[index]))) return;

  const focused = pills.contains(document.activeElement) ? document.activeElement.dataset.departure : undefined;
  const oldScroll = pills.scrollLeft;
  pills.replaceChildren(...buttons);
  renderedDay = dayKey;
  if (!buttons.length) return;
  const selectedPill = buttons[trips.indexOf(selected)];
  pills.scrollTo({ left: sameDay ? oldScroll : selectedPill ? pillScrollPosition(selectedPill) : 0, behavior: 'instant' });
  updatePillTabStop();
  if (focused !== undefined) {
    const replacement = sameDay && buttons.find((button) => button.dataset.departure === focused && !button.disabled);
    (replacement || pills).focus({ preventScroll: true });
  }
}

function fillTable(container, labels, rows, emptyText) {
  if (!rows.length) {
    container.replaceChildren(element('p', emptyText, 'trip-table-message'));
    return;
  }
  const wrap = element('div', '', 'trip-table-wrap');
  const table = element('table', '', 'trip-table');
  const heading = table.createTHead().insertRow();
  for (const label of labels) {
    const header = element('th', label);
    header.scope = 'col';
    heading.append(header);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const value of row) {
      const td = tr.insertCell();
      if (Array.isArray(value)) {
        td.textContent = value[0];
        if (value[1]) td.append(element('small', value[1]));
      } else td.textContent = value;
    }
  }
  wrap.append(table);
  container.replaceChildren(wrap);
}

function renderHistory(direction, now) {
  const cutoff = localNow(now) - 30 * minutesPerDay;
  const history = conditions.reports.filter((trip) => trip.direction === direction &&
    Number.isFinite(trip.actual) && trip.scheduled >= cutoff).sort((a, b) => b.scheduled - a.scheduled);
  byId('trip-history-count').textContent = history.length ? 'Latest ' + Math.min(history.length, 20) + ' of ' + history.length : '';
  fillTable(byId('trip-history'), ['Date', 'Scheduled', 'Departed', 'Difference'], history.slice(0, 20).map((trip) => [
    shortDate(trip.scheduled), [clock(trip.scheduled), trip.vessel],
    timeWithDay(trip.actual, dateOf(trip.scheduled)), departureDelay(trip),
  ]), 'Confirmed departures will appear here as reports come in.');
}

function renderPortValue(input) {
  const display = input.previousElementSibling;
  if (!display?.classList.contains('trip-port-value')) return;
  const label = input.selectedOptions[0]?.text ?? input.options[0].text;
  if (display.textContent !== label) display.textContent = label;
  display.hidden = false;
}

function renderDate(date, start) {
  if (date === displayedDate) return;
  displayedDate = date;
  dateWeekday.textContent = start === null ? 'Choose a day' : weekdayName(start) + ',';
  if (!miniCalendar) return;
  miniCalendar.hidden = start === null;
  if (start === null) {
    miniCalendar.replaceChildren();
    return;
  }

  const month = new Date(date + 'T00:00:00Z');
  const selectedDay = month.getUTCDate();
  month.setUTCDate(1);
  const firstColumn = month.getUTCDay() + 1;
  month.setUTCMonth(month.getUTCMonth() + 1, 0);
  const days = Array.from({ length: month.getUTCDate() }, (_, index) => {
    const dot = element('span', '', 'trip-calendar-day');
    dot.classList.toggle('is-selected', index + 1 === selectedDay);
    return dot;
  });
  days[0].style.gridColumnStart = String(firstColumn);
  miniCalendar.replaceChildren(...days);
}

function render() {
  renderPortValue(fromInput);
  renderPortValue(toInput);
  const direction = fromInput.value + toInput.value;
  const route = directions[direction];
  renderRouteCards(direction);
  const date = dateInput.value;
  const start = midnight(date);
  const now = Date.now();
  const online = hasRouteUpdates(direction);
  const oneWay = Boolean(route && !directions[toInput.value + fromInput.value]);
  swapPorts.disabled = !route || oneWay;
  bidirectionalArrow.hidden = oneWay;
  oneWayArrow.hidden = !oneWay;
  renderDate(date, start);
  const validDate = schedule && start !== null && date >= schedule.validFrom && date <= schedule.validTo;
  const timetableNote = validDate ? '' : start === null ? 'Choose a sailing date.' : schedule
    ? 'The saved timetable covers ' + shortDate(midnight(schedule.validFrom)) + ' to ' + shortDate(midnight(schedule.validTo)) + '.'
    : scheduleRequest ? 'Loading timetable…' : 'The timetable is unavailable. Reopen Coast Easy while online to save a copy.';
  renderRoutePreviews(date, start, now, timetableNote);
  const trips = route && validDate ? timetable(schedule, direction, date, conditions, now, online) : [];
  const chosen = trips.find((trip) => trip.selectable && trip.scheduled === preferredDeparture)
    ?? trips.find((trip) => trip.selectable);
  const timingUpdates = [];
  if (Number.isFinite(chosen?.estimatedDeparture) && chosen.estimatedDeparture !== chosen.scheduled) {
    timingUpdates.push(`Expected departure ${timeWithDay(chosen.estimatedDeparture, date)}`);
  }
  if (chosen && chosen.effectiveArrival !== chosen.arrival) {
    timingUpdates.push(`${arrivalLabel(chosen)} ${timeWithDay(chosen.effectiveArrival, date)}`);
  }
  updateMap({ from: fromInput.value, to: toInput.value, summary: timingUpdates.join(' · ') });
  byId('trip-sailing-step').hidden = !route;
  byId('trip-service').hidden = !route;
  byId('trip-records').hidden = !route;
  conditionsLink.href = route?.conditions ?? conditionsIndex;
  const needsBooking = direction === 'HSBNAN';
  const travelNotice = byId('trip-booking');
  travelNotice.hidden = !needsBooking && !route?.passengerOnly;
  travelNotice.textContent = needsBooking ? 'Vehicle booking required' : 'Foot passengers only';
  byId('trip-booking-details').hidden = !needsBooking;
  if (!route) {
    renderPills([], null, direction, date);
    byId('trip-timetable-date').textContent = '';
    byId('trip-timetable').replaceChildren();
    byId('trip-history-count').textContent = '';
    byId('trip-history').replaceChildren();
    return;
  }
  const source = conditions.routes[direction];
  const fresh = Boolean(online && source?.available && isFresh(source.observedAt, now));
  byId('trip-info').hidden = !fresh;
  const status = byId('trip-freshness');
  const savedAt = Number.isFinite(source?.observedAt) ? localNow(source.observedAt) : null;
  status.dataset.live = String(fresh);
  if (savedAt !== null) {
    const state = !navigator.onLine ? 'Offline' : fresh ? 'Live conditions' : 'Saved conditions';
    status.textContent = state + ' · Checked ' + shortDate(savedAt) + ', ' + clock(savedAt);
  } else {
    status.textContent = navigator.onLine ? '' : 'Offline · Saved timetable';
  }
  status.hidden = !status.textContent;
  renderHistory(direction, now);

  byId('trip-timetable-date').textContent = validDate ? shortDate(start) : '';
  if (!validDate) {
    renderPills([], null, direction, date, timetableNote);
    fillTable(byId('trip-timetable'), [], [], timetableNote);
    return;
  }

  fillTable(byId('trip-timetable'), ['Scheduled', 'Reported departure', 'Arrival', 'Status'], trips.map((trip) => [
    [timeWithDay(trip.scheduled, date), trip.report?.vessel],
    Number.isFinite(trip.report?.actual)
      ? [timeWithDay(trip.report.actual, date), departureDelay(trip.report)]
      : trip.estimatedDeparture === null ? '—' : [timeWithDay(trip.estimatedDeparture, date), 'Expected'],
    trip.cancelled ? '—' : [timeWithDay(trip.effectiveArrival, date), arrivalLabel(trip)],
    trip.status,
  ]), emptyDay);
  renderPills(trips, chosen, direction, date, trips.length ? '' : emptyDay);
}

async function json(url, timeout = 6000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error('Sailing data request failed');
  return response.json();
}

async function refresh() {
  if (refreshInProgress || !navigator.onLine) return;
  refreshInProgress = true;
  try {
    const backend = await json('/api/sailings', 3000).catch(() => null);
    const archived = (backend?.history ?? []).map((record) => ({
      ...record, estimatedArrival: null, estimatedDeparture: null,
      status: record.actualArrival !== null ? 'arrived' : 'departed',
    }));
    const next = backend?.conditions ?? await fetchConditions(json).catch(() => null);
    const cutoff = localNow() - 30 * minutesPerDay;
    const saved = loadSaved();
    conditions = {
      routes: { ...saved.routes, ...conditions.routes, ...next?.routes },
      reports: mergeReports(mergeReports(saved.reports, conditions.reports), [...archived, ...(next?.reports ?? [])])
        .filter((trip) => trip.scheduled >= cutoff),
    };
    updatedRoutes = new Set(Object.keys(next?.routes ?? {}));
    saveReports();
  } catch {
    updatedRoutes.clear();
  } finally {
    refreshInProgress = false;
    render();
  }
}

function loadSchedule() {
  scheduleRequest ??= json('/sailings-schedule.json').then((value) => {
    schedule = value;
    dateInput.min = value.validFrom;
    dateInput.max = value.validTo;
    render();
  }).catch(() => {
    scheduleRequest = undefined;
    render();
  });
  render();
  void refresh();
}

export function showSailings(onMapChange) {
  updateMap = onMapChange;
  loadSchedule();
}

function editPlan() {
  preferredDeparture = null;
  render();
}

export function mapPortAction(port) {
  if (!Object.hasOwn(terminals, port)) return null;
  const anchor = portInputs[routeAnchor]?.value;
  if (port === anchor) return routeAnchor;
  return anchor && connectedPorts(anchor, routeAnchor).includes(port) ? oppositePort(routeAnchor) : 'from';
}

export function chooseMapPort(port) {
  const side = mapPortAction(port);
  if (!side || portInputs[side].value === port) return;
  const direction = side === 'from' ? port + toInput.value : fromInput.value + port;
  if (side !== routeAnchor && directions[direction]) {
    portInputs[side].value = port;
  } else {
    routeAnchor = 'from';
    setPortOptions('from', allPorts, port);
    setConnectedPorts('');
  }
  editPlan();
}

routeCards.addEventListener('click', (event) => {
  const preview = event.target.closest('.route-preview');
  if (!preview) return;
  routeCards.focus({ preventScroll: true });
  scrollToRoute(preview);
});
routeCards.addEventListener('keydown', (event) => {
  if (event.target !== routeCards || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  scrollToRoute(event.key === 'ArrowLeft' ? plannerCard.previousElementSibling : plannerCard.nextElementSibling);
});
if ('onscrollend' in routeCards) {
  routeCards.addEventListener('scrollend', selectSnappedRoute);
} else {
  let scrollIdle;
  let touching = false;
  const settleScroll = () => {
    clearTimeout(scrollIdle);
    if (!touching) scrollIdle = setTimeout(selectSnappedRoute, 150);
  };
  routeCards.addEventListener('scroll', settleScroll, { passive: true });
  routeCards.addEventListener('touchstart', () => {
    touching = true;
    settleScroll();
  }, { passive: true });
  for (const event of ['touchend', 'touchcancel']) {
    routeCards.addEventListener(event, () => {
      touching = false;
      settleScroll();
    }, { passive: true });
  }
}

pills.addEventListener('click', (event) => {
  const pill = event.target.closest('.trip-pill:not(:disabled)');
  if (!pill) return;
  preferredDeparture = Number(pill.dataset.departure);
  render();
});
pills.addEventListener('keydown', (event) => {
  if (event.target !== pills || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const step = event.key === 'ArrowLeft' ? -1 : 1;
  const stops = Array.from(pills.children, pillScrollPosition);
  if (step < 0) stops.reverse();
  const left = stops.find((stop) => (stop - pills.scrollLeft) * step > 1);
  if (left !== undefined) pills.scrollTo({ left, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
});
new ResizeObserver(updatePillTabStop).observe(pills);

for (const side of ['from', 'to']) {
  portInputs[side].addEventListener('change', () => {
    if (!routeAnchor || !portInputs[routeAnchor].value) routeAnchor = side;
    if (routeAnchor === side) setConnectedPorts();
    editPlan();
  });
}
swapPorts.addEventListener('click', () => {
  const swapped = { from: toInput.value, to: fromInput.value };
  routeAnchor = oppositePort(routeAnchor);
  setPortOptions(routeAnchor, allPorts, swapped[routeAnchor]);
  setConnectedPorts(swapped[oppositePort(routeAnchor)]);
  editPlan();
});
dateInput.closest('label')?.addEventListener('click', (event) => {
  if (event.target === dateInput || typeof dateInput.showPicker !== 'function') return;
  dateInput.focus({ preventScroll: true });
  try {
    dateInput.showPicker();
    event.preventDefault();
  } catch {
    // Let the label activate the input if the browser cannot open the picker here.
  }
});
dateInput.addEventListener('input', editPlan);
window.addEventListener('offline', () => render());
window.addEventListener('online', loadSchedule);
setInterval(() => { if (!document.hidden) void refresh(); }, 60_000);
