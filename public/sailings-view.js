import { icon } from './icons.js';
import {
  clock, connectedPorts, dateOf, departureDelay, directions, fetchConditions, isFresh, localNow,
  mergeReports, midnight, minutesPerDay, sailingClocks, shortDate, terminals, timetable, weekdayName,
} from './sailings.js';

const byId = (id) => document.getElementById(id);
const routeCards = byId('route-cards');
const initialCard = routeCards.firstElementChild;
const cardTemplate = initialCard.cloneNode(true);
const conditionsLink = byId('trip-conditions-link');
const conditionsIndex = conditionsLink.href;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const dateBrowseDays = 7;
const datePreviewCount = 3;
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
let updateMap;
let routeAnchor;
let displayedRoute;
let activeCard;
let visibleCards = [];
let cardCount = 0;

const allPorts = Object.keys(terminals).sort((a, b) => portName(a).localeCompare(portName(b)));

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

function setPortOptions(card, side, ports, preferred = card.ports[side].value) {
  const input = card.ports[side];
  input.replaceChildren(card.placeholders[side], ...ports.map((code) => new Option(portName(code), code)));
  input.value = ports.includes(preferred) ? preferred : ports.length === 1 ? ports[0] : '';
}

function setConnectedPorts(card, preferred) {
  const otherSide = oppositePort(routeAnchor);
  const anchorPort = card.ports[routeAnchor].value;
  const connected = anchorPort ? connectedPorts(anchorPort, routeAnchor) : allPorts;
  setPortOptions(card, otherSide, connected, preferred);
}

function setCardDirection(card, direction) {
  const route = directions[direction];
  setPortOptions(card, routeAnchor, allPorts, route[routeAnchor]);
  setConnectedPorts(card, route[oppositePort(routeAnchor)]);
  card.direction = direction;
  card.anchor = routeAnchor;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function centerOffset(strip, item) {
  const rail = strip.getBoundingClientRect();
  const bounds = item.getBoundingClientRect();
  return bounds.left + bounds.width / 2 - (rail.left + rail.width / 2);
}

function dateStripStart(strip) {
  return strip.getBoundingClientRect().left + parseFloat(getComputedStyle(strip).scrollPaddingLeft);
}

function alignSelectedDate(strip) {
  if (!strip.clientWidth) return;
  const slot = strip.querySelector('.trip-date-field').parentElement;
  strip.scrollLeft += slot.getBoundingClientRect().left - dateStripStart(strip);
  updateDateSelectionProgress(strip);
}

function updateDateSelectionProgress(strip) {
  if (!strip.clientWidth) return;
  const start = dateStripStart(strip);
  const gap = parseFloat(getComputedStyle(strip).columnGap);
  const dates = Array.from(strip.children, (slot) => {
    const tile = slot.firstElementChild;
    if (tile.hidden) return null;
    const { left, width } = slot.getBoundingClientRect();
    return { tile, offset: left - start, spacing: width + gap };
  }).filter(Boolean);
  // Expand the artwork without changing the scroll snap points.
  let expansionBefore = 0;
  for (const { tile, offset, spacing } of dates) {
    const distance = Math.abs(offset);
    const progress = distance < .75 ? 1 : Math.max(0, 1 - distance / spacing);
    const leavingLeft = offset < 0 && distance <= spacing + 1;
    const displayProgress = leavingLeft ? 1 : progress;
    if (tile.matches('.trip-date-neighbor') && displayProgress > .15) renderFullNeighborDate(tile);
    // Keep the outgoing date at full width and move its extra width past the left edge.
    tile.style.setProperty('--date-shift', expansionBefore + progress - displayProgress);
    tile.style.setProperty('--date-selection-progress', String(displayProgress));
    expansionBefore += progress;
  }
}

function createRouteCard(element) {
  const nodes = Object.fromEntries(Array.from(element.querySelectorAll('[id]'), (node) => [node.id, node]));
  if (element !== initialCard) {
    const suffix = '-' + ++cardCount;
    for (const node of Object.values(nodes)) node.id += suffix;
    for (const label of element.querySelectorAll('label[for]')) label.htmlFor += suffix;
    nodes['trip-date'].setAttribute('aria-describedby', nodes['trip-date-weekday'].id);
  }
  // Detached neighbors need their icons before they enter the rail.
  for (const item of element.querySelectorAll('[data-icon]')) item.innerHTML = icon(item.dataset.icon);
  const timetableButton = document.createElement('button');
  timetableButton.className = 'trip-pill trip-timetable-button';
  timetableButton.type = 'button';
  timetableButton.textContent = 'Full timetable';
  timetableButton.setAttribute('aria-haspopup', 'dialog');
  timetableButton.setAttribute('aria-controls', 'app-drawer');
  const card = {
    element,
    nodes,
    ports: { from: nodes['trip-from'], to: nodes['trip-to'] },
    dateInput: nodes['trip-date'],
    dateStrip: element.querySelector('.trip-date-strip'),
    pills: nodes['trip-pills'],
    timetableButton,
    swap: nodes['trip-swap'],
    direction: '',
  };
  card.placeholders = { from: card.ports.from.options[0], to: card.ports.to.options[0] };
  card.arrows = {
    swap: card.swap.querySelector('[data-icon="swap"]'),
    oneWay: card.swap.querySelector('[data-icon="arrow-right"]'),
  };
  for (const direction of [-1, 1]) {
    let edge = card.dateStrip.querySelector(`[data-step="${direction}"]`).parentElement;
    // Keep three dates beyond the last forward snap point ready to slide in.
    const days = direction < 0 ? dateBrowseDays : dateBrowseDays + datePreviewCount;
    for (let distance = 2; distance <= days; distance++) {
      const slot = edge.cloneNode(true);
      slot.firstElementChild.dataset.step = String(direction * distance);
      slot.inert = distance > dateBrowseDays;
      if (direction < 0) edge.before(slot);
      else edge.after(slot);
      edge = slot;
    }
  }
  bindCardControls(card);
  pillResize.observe(card.pills);
  dateResize.observe(card.dateStrip);
  return card;
}

function setCardInteractive(card, interactive) {
  card.element.classList.toggle('is-adjacent', !interactive);
  if (!interactive && card.element.contains(document.activeElement)) routeCards.focus({ preventScroll: true });
  for (const child of card.element.children) child.inert = !interactive;
}

function syncRouteCards(direction) {
  const selected = directions[direction];
  const key = selected ? routeAnchor + ':' + direction : '';
  activeCard.direction = direction;
  activeCard.anchor = routeAnchor;
  if (key === displayedRoute) return;
  displayedRoute = key;
  routeCards.classList.toggle('is-browsable', Boolean(selected));
  routeCards.tabIndex = selected ? 0 : -1;

  function neighbor(code) {
    if (!code) return [];
    const card = visibleCards.find((candidate) => candidate !== activeCard && candidate.direction === code)
      ?? createRouteCard(cardTemplate.cloneNode(true));
    if (card.direction !== code || card.anchor !== routeAnchor) setCardDirection(card, code);
    return [card];
  }

  const order = selected ? routeOrder[routeAnchor] : [];
  const index = order.indexOf(direction);
  const cards = [...neighbor(order[index - 1]), activeCard, ...neighbor(order[index + 1])];
  for (const card of visibleCards) {
    if (cards.includes(card)) continue;
    pillResize.unobserve(card.pills);
    dateResize.unobserve(card.dateStrip);
    card.element.remove();
  }
  for (const [slot, card] of cards.entries()) {
    if (routeCards.children[slot] !== card.element) {
      routeCards.insertBefore(card.element, routeCards.children[slot] ?? null);
    }
    setCardInteractive(card, card === activeCard);
  }
  visibleCards = cards;
  routeCards.setAttribute('aria-label', selected
    ? `Browse crossings. ${terminals[selected.from]} to ${terminals[selected.to]}`
    : 'Browse crossings');
  routeCards.scrollLeft += centerOffset(routeCards, activeCard.element);
}

function selectSnappedRoute() {
  const activeDistance = Math.abs(centerOffset(routeCards, activeCard.element));
  const incoming = visibleCards.find((card) => card !== activeCard &&
    Math.abs(centerOffset(routeCards, card.element)) < activeDistance);
  if (!incoming) return;
  activeCard = incoming;
  editPlan();
}

function scrollToRoute(card) {
  if (card) routeCards.scrollBy({ left: centerOffset(routeCards, card), behavior: reducedMotion.matches ? 'instant' : 'smooth' });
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
  times.append(element('span', departure), ' ', element('span', `→ ${arrival}`, 'trip-pill-arrival'));
  if (arrivalDay) times.append(' ', element('span', `· ${arrivalDay}`, 'trip-pill-arrival'));
  return times;
}

function hasRouteUpdates(direction) {
  return navigator.onLine && updatedRoutes.has(direction);
}

const emptyDay = 'No sailings are scheduled for this date.';

function makePill(trip, date, selected) {
  const pill = element('button', '', 'trip-pill');
  const { departure, arrival, shortArrival } = sailingClocks(trip.scheduled, trip.arrival);
  const arrivalDay = dateOf(trip.arrival) === date ? '' : shortDate(trip.arrival);
  const details = [trip.status === 'Scheduled' ? '' : trip.status, trip.approximate ? 'Approx. arrival' : '']
    .filter(Boolean).join(' · ');
  pill.type = 'button';
  pill.disabled = !trip.selectable;
  pill.dataset.departure = String(trip.scheduled);
  pill.setAttribute('aria-pressed', String(selected));
  pill.setAttribute('aria-label', `Departs ${departure}, arrives ${arrival}${arrivalDay ? ' · ' + arrivalDay : ''}${details ? ', ' + details : ''}`);
  pill.append(makeSailingTimes(departure, shortArrival, arrivalDay));
  if (details) pill.append(element('span', details, 'trip-pill-status'));
  return pill;
}

function updatePillTabStop(pills) {
  pills.tabIndex = pills.scrollWidth > pills.clientWidth + 1 ? 0 : -1;
}

function pillScrollPosition(pills, pill) {
  const inset = parseFloat(getComputedStyle(pills).scrollPaddingLeft) || 0;
  const left = pills.scrollLeft + pill.getBoundingClientRect().left - pills.getBoundingClientRect().left - inset;
  return Math.max(0, Math.min(left, pills.scrollWidth - pills.clientWidth));
}

function renderPills(card, trips, selected, date, message = '') {
  const { pills } = card;
  const pillsMessage = card.nodes['trip-pills-message'];
  if (pillsMessage.textContent !== message) pillsMessage.textContent = message;
  pills.hidden = !trips.length;
  const dayKey = trips.length ? `${card.direction}:${date}` : undefined;
  const sameDay = dayKey === card.renderedDay;
  const buttons = trips.map((trip) => makePill(trip, date, trip === selected));
  if (buttons.length) buttons.push(card.timetableButton);
  if (sameDay && buttons.length === pills.childElementCount &&
    buttons.every((button, index) => button.isEqualNode(pills.children[index]))) return;

  const focused = pills.contains(document.activeElement) ? document.activeElement : null;
  const oldScroll = pills.scrollLeft;
  pills.replaceChildren(...buttons);
  card.renderedDay = dayKey;
  if (!buttons.length) return;
  const selectedPill = buttons[trips.indexOf(selected)];
  pills.scrollTo({ left: sameDay ? oldScroll : selectedPill ? pillScrollPosition(pills, selectedPill) : 0, behavior: 'instant' });
  updatePillTabStop(pills);
  if (focused) {
    const replacement = focused === card.timetableButton ? card.timetableButton : sameDay && buttons.find((button) =>
      button.dataset.departure === focused.dataset.departure && !button.disabled);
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

function renderMiniCalendar(calendar, date) {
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
  calendar.replaceChildren(...days);
}

function renderFullNeighborDate(button) {
  const date = button.dataset.date;
  if (button.dataset.expandedDate === date) return;
  const stamp = midnight(date);
  button.querySelector('.trip-date-weekday').textContent = weekdayName(stamp);
  button.querySelector('.trip-date-value').textContent = shortDate(stamp);
  renderMiniCalendar(button.querySelector('.trip-date-full .trip-mini-calendar'), date);
  button.dataset.expandedDate = date;
}

function renderShortDate(tile, date, weekday) {
  const short = tile.querySelector('.trip-date-short');
  short.firstElementChild.textContent = weekday.slice(0, 3);
  short.lastElementChild.textContent = date ? String(Number(date.slice(-2))) : '';
}

function renderDateNeighbors(card, date, start) {
  const rangeKey = date + ':' + (schedule?.validFrom ?? '') + ':' + (schedule?.validTo ?? '');
  if (card.dateRangeKey === rangeKey) return;
  card.dateRangeKey = rangeKey;
  let endPreviews = 0;
  for (const button of card.dateStrip.querySelectorAll('.trip-date-neighbor')) {
    const step = Number(button.dataset.step);
    const stamp = start === null ? null : start + step * minutesPerDay;
    const neighbor = stamp === null ? '' : dateOf(stamp);
    button.hidden = !neighbor || Boolean(schedule && (neighbor < schedule.validFrom || neighbor > schedule.validTo));
    button.dataset.date = neighbor;
    if (button.hidden) continue;
    if (button.parentElement.inert) endPreviews++;
    const weekday = weekdayName(stamp);
    renderShortDate(button, neighbor, weekday);
    if (Math.abs(step) === 1) renderFullNeighborDate(button);
    const label = step === -1 ? 'Previous day' : step === 1 ? 'Next day' : 'Sailing date';
    button.setAttribute('aria-label', `${label}, ${weekday}, ${shortDate(stamp)}`);
  }
  card.dateStrip.style.setProperty('--date-end-previews', endPreviews);
  alignSelectedDate(card.dateStrip);
}

function renderDate(card, date, start) {
  if (card.dateInput.value !== date) card.dateInput.value = date;
  if (schedule) {
    card.dateInput.min = schedule.validFrom;
    card.dateInput.max = schedule.validTo;
  }
  renderDateNeighbors(card, date, start);
  if (date === card.displayedDate) return;
  card.displayedDate = date;
  const dateWeekday = card.nodes['trip-date-weekday'];
  const miniCalendar = card.nodes['trip-mini-calendar'];
  const weekday = start === null ? '' : weekdayName(start);
  dateWeekday.textContent = weekday || 'Choose a day';
  card.nodes['trip-date-value'].textContent = start === null ? '' : shortDate(start);
  renderShortDate(card.dateInput.closest('label'), date, weekday);
  if (!miniCalendar) return;
  miniCalendar.hidden = start === null;
  if (start === null) {
    miniCalendar.replaceChildren();
    return;
  }

  renderMiniCalendar(miniCalendar, date);
}

function renderCard(card, date, start, now, timetableNote) {
  const { ports, direction, nodes } = card;
  renderPortValue(ports.from);
  renderPortValue(ports.to);
  renderDate(card, date, start);
  const route = directions[direction];
  const oneWay = Boolean(route && !directions[ports.to.value + ports.from.value]);
  card.swap.disabled = !route || oneWay;
  card.arrows.swap.hidden = oneWay;
  card.arrows.oneWay.hidden = !oneWay;

  const online = hasRouteUpdates(direction);
  const trips = route && !timetableNote ? timetable(schedule, direction, date, conditions, now, online) : [];
  const chosen = (card === activeCard && trips.find((trip) => trip.selectable && trip.scheduled === preferredDeparture))
    || trips.find((trip) => trip.selectable);
  const timingUpdates = [];
  if (Number.isFinite(chosen?.estimatedDeparture) && chosen.estimatedDeparture !== chosen.scheduled) {
    timingUpdates.push(`Expected departure ${timeWithDay(chosen.estimatedDeparture, date)}`);
  }
  if (chosen && chosen.effectiveArrival !== chosen.arrival) {
    timingUpdates.push(`${arrivalLabel(chosen)} ${timeWithDay(chosen.effectiveArrival, date)}`);
  }
  const summary = timingUpdates.join(' · ');
  const summaryNode = nodes['trip-summary'];
  if (summaryNode.textContent !== summary) summaryNode.textContent = summary;
  summaryNode.hidden = !summary;
  nodes['trip-sailing-step'].hidden = !route;
  nodes['trip-service'].hidden = !route;
  const needsBooking = direction === 'HSBNAN';
  const travelNotice = nodes['trip-booking'];
  const travelText = needsBooking ? 'Vehicle booking required' : 'Foot passengers only';
  travelNotice.hidden = !needsBooking && !route?.passengerOnly;
  if (travelNotice.textContent !== travelText) travelNotice.textContent = travelText;
  if (!route) {
    renderPills(card, [], null, date);
    return { summary, trips };
  }

  const source = conditions.routes[direction];
  const fresh = Boolean(online && source?.available && isFresh(source.observedAt, now));
  nodes['trip-info'].hidden = !fresh;
  const status = nodes['trip-freshness'];
  const savedAt = Number.isFinite(source?.observedAt) ? localNow(source.observedAt) : null;
  status.dataset.live = String(fresh);
  let statusText = navigator.onLine ? '' : 'Offline · Saved timetable';
  if (savedAt !== null) {
    const state = !navigator.onLine ? 'Offline' : fresh ? 'Live conditions' : 'Saved conditions';
    statusText = state + ' · Checked ' + shortDate(savedAt) + ', ' + clock(savedAt);
  }
  if (status.textContent !== statusText) status.textContent = statusText;
  status.hidden = !statusText;
  const missingInsidePassage = ['PPHPPR', 'PPRPPH'].includes(direction) && !schedule?.directions[direction];
  const emptyMessage = missingInsidePassage ? 'Timetable unavailable here. ' : emptyDay;
  renderPills(card, trips, chosen, date, trips.length ? '' : timetableNote || emptyMessage);
  if (missingInsidePassage && !trips.length && !timetableNote) {
    const link = document.createElement('a');
    link.href = `https://www.bcferries.com/routes-fares/schedules/seasonal/${direction.slice(0, 3)}-${direction.slice(3)}`;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Check BC Ferries sailings';
    nodes['trip-pills-message'].append(link);
  }
  return { summary, trips };
}

function render() {
  const { ports, dateInput } = activeCard;
  const from = ports.from.value;
  const to = ports.to.value;
  const direction = from + to;
  const route = directions[direction];
  const date = dateInput.value;
  const start = midnight(date);
  const now = Date.now();
  const validDate = schedule && start !== null && date >= schedule.validFrom && date <= schedule.validTo;
  const timetableNote = validDate ? '' : start === null ? 'Choose a sailing date.' : schedule
    ? 'The saved timetable covers ' + shortDate(midnight(schedule.validFrom)) + ' to ' + shortDate(midnight(schedule.validTo)) + '.'
    : scheduleRequest ? 'Loading timetable…' : 'The timetable is unavailable. Reopen Coast Easy while online to save a copy.';
  syncRouteCards(direction);
  const { summary, trips } = renderCard(activeCard, date, start, now, timetableNote);
  for (const card of visibleCards) {
    if (card !== activeCard) renderCard(card, date, start, now, timetableNote);
  }
  updateMap({ from, to, summary });
  byId('trip-records').hidden = !route;
  conditionsLink.href = route?.conditions ?? conditionsIndex;
  byId('trip-booking-details').hidden = direction !== 'HSBNAN';
  if (!route) {
    byId('trip-timetable-date').textContent = '';
    byId('trip-timetable').replaceChildren();
    byId('trip-history-count').textContent = '';
    byId('trip-history').replaceChildren();
    return;
  }
  renderHistory(direction, now);
  byId('trip-timetable-date').textContent = validDate ? shortDate(start) : '';
  if (!validDate) {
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
  ]), ['PPHPPR', 'PPRPPH'].includes(direction) && !schedule?.directions[direction]
    ? 'Timetable unavailable here. Check BC Ferries for sailings.' : emptyDay);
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
  const anchor = activeCard.ports[routeAnchor]?.value;
  if (port === anchor) return routeAnchor;
  return anchor && connectedPorts(anchor, routeAnchor).includes(port) ? oppositePort(routeAnchor) : 'from';
}

export function chooseDepartureRoute(port) {
  const destinations = connectedPorts(port, 'from');
  if (!destinations.length) return;

  const destination = destinations.reduce((shortest, candidate) =>
    directions[port + candidate].duration < directions[port + shortest].duration ? candidate : shortest);
  if (activeCard.ports.from.value === port && activeCard.ports.to.value === destination) return;

  routeAnchor = 'from';
  setCardDirection(activeCard, port + destination);
  editPlan();
}

export function chooseMapPort(port) {
  const side = mapPortAction(port);
  const { ports } = activeCard;
  if (!side || ports[side].value === port) return;
  const direction = side === 'from' ? port + ports.to.value : ports.from.value + port;
  if (side !== routeAnchor && directions[direction]) {
    ports[side].value = port;
  } else {
    routeAnchor = 'from';
    setPortOptions(activeCard, 'from', allPorts, port);
    setConnectedPorts(activeCard, '');
  }
  editPlan();
}

routeCards.addEventListener('click', (event) => {
  const preview = event.target.closest('.sailings-layout.is-adjacent');
  if (!preview) return;
  routeCards.focus({ preventScroll: true });
  scrollToRoute(preview);
});
routeCards.addEventListener('keydown', (event) => {
  if (event.target !== routeCards || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const { element } = activeCard;
  scrollToRoute(event.key === 'ArrowLeft' ? element.previousElementSibling : element.nextElementSibling);
});
function onScrollSettled(strip, select) {
  if ('onscrollend' in strip) {
    strip.addEventListener('scrollend', (event) => {
      if (event.target === strip) select();
    });
    return;
  }
  let scrollIdle;
  let touching = false;
  const settleScroll = () => {
    clearTimeout(scrollIdle);
    if (!touching) scrollIdle = setTimeout(select, 150);
  };
  strip.addEventListener('scroll', settleScroll, { passive: true });
  strip.addEventListener('touchstart', () => {
    touching = true;
    settleScroll();
  }, { passive: true });
  for (const event of ['touchend', 'touchcancel']) {
    strip.addEventListener(event, () => {
      touching = false;
      settleScroll();
    }, { passive: true });
  }
}
onScrollSettled(routeCards, selectSnappedRoute);

function bindCardControls(card) {
  const { ports, pills, dateInput, dateStrip, swap } = card;
  pills.addEventListener('click', (event) => {
    const pill = event.target.closest('.trip-pill[data-departure]:not(:disabled)');
    if (!pill) return;
    preferredDeparture = Number(pill.dataset.departure);
    render();
  });
  pills.addEventListener('keydown', (event) => {
    if (event.target !== pills || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const step = event.key === 'ArrowLeft' ? -1 : 1;
    const stops = Array.from(pills.children, (pill) => pillScrollPosition(pills, pill));
    if (step < 0) stops.reverse();
    const left = stops.find((stop) => (stop - pills.scrollLeft) * step > 1);
    if (left !== undefined) pills.scrollTo({ left, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
  });
  for (const side of ['from', 'to']) {
    ports[side].addEventListener('change', () => {
      if (!routeAnchor || !ports[routeAnchor].value) routeAnchor = side;
      if (routeAnchor === side) setConnectedPorts(card);
      editPlan();
    });
  }
  swap.addEventListener('click', () => {
    const reversed = ports.to.value + ports.from.value;
    routeAnchor = oppositePort(routeAnchor);
    setCardDirection(card, reversed);
    editPlan();
  });
  const dateField = dateInput.closest('label');
  dateField.addEventListener('click', (event) => {
    if (typeof dateInput.showPicker !== 'function') return;
    dateInput.focus({ preventScroll: true });
    try {
      dateInput.showPicker();
      event.preventDefault();
    } catch {
      // Let the label activate the input if the browser cannot open the picker here.
    }
  });
  dateInput.addEventListener('input', editPlan);

  const chooseDate = (button) => {
    if (card !== activeCard || !button || button.hidden) return;
    dateInput.value = button.dataset.date;
    editPlan();
  };
  const moveToDate = (button) => {
    if (!button || button.hidden || card !== activeCard) return;
    if (reducedMotion.matches) {
      chooseDate(button);
      return;
    }
    dateStrip.scrollBy({ left: button.parentElement.getBoundingClientRect().left - dateStripStart(dateStrip), behavior: 'smooth' });
  };
  dateStrip.addEventListener('click', (event) => moveToDate(event.target.closest('.trip-date-neighbor')));
  dateStrip.addEventListener('scroll', () => updateDateSelectionProgress(dateStrip), { passive: true });
  dateStrip.addEventListener('keydown', (event) => {
    if (event.target !== dateStrip || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const step = event.key === 'ArrowLeft' ? -1 : 1;
    moveToDate(dateStrip.querySelector(`[data-step="${step}"]`));
  });
  onScrollSettled(dateStrip, () => {
    if (card !== activeCard) return;
    const start = dateStripStart(dateStrip);
    let neighbor;
    let nearestDistance = Math.abs(dateField.parentElement.getBoundingClientRect().left - start);
    for (const button of dateStrip.querySelectorAll('.trip-date-slot:not([inert]) > .trip-date-neighbor:not([hidden])')) {
      const distance = Math.abs(button.parentElement.getBoundingClientRect().left - start);
      if (distance >= nearestDistance) continue;
      nearestDistance = distance;
      neighbor = button;
    }
    chooseDate(neighbor);
  });
}

const pillResize = new ResizeObserver((entries) => {
  for (const { target } of entries) updatePillTabStop(target);
});
const dateResize = new ResizeObserver((entries) => {
  for (const { target } of entries) alignSelectedDate(target);
});
activeCard = createRouteCard(initialCard);
visibleCards = [activeCard];
activeCard.dateInput.value = dateOf(localNow());
setPortOptions(activeCard, 'from', allPorts);
setPortOptions(activeCard, 'to', allPorts);

window.addEventListener('offline', () => render());
window.addEventListener('online', loadSchedule);
setInterval(() => { if (!document.hidden) void refresh(); }, 60_000);
