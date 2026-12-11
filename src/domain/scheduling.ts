import {
  BLOCKING_STATUSES,
  CLEANUP_BUFFER_MIN,
  DEFAULT_DURATION_MIN,
  LATE_AFTER_MIN,
} from './rules';
import { addMinutes, datePart, formatTime, minutesBetween, toMs } from './time';
import type { AppState, PhysicalStatus, Reservation, Table } from './types';

/** Half-open interval in epoch ms: [start, end). */
export interface Interval {
  start: number;
  end: number;
}

/** A seated party's visit runs from when they actually sat down. */
export function visitStart(r: Reservation): string {
  return r.status === 'seated' && r.seatedAt ? r.seatedAt : r.start;
}

/** Blocked interval = [start, start + duration + cleanup buffer). */
export function blockedInterval(start: string, durationMin: number): Interval {
  const s = toMs(start);
  return { start: s, end: s + (durationMin + CLEANUP_BUFFER_MIN) * 60_000 };
}

export function reservationInterval(r: Reservation): Interval {
  return blockedInterval(visitStart(r), r.durationMin);
}

/** candidateStart < existingEnd AND existingStart < candidateEnd. Touching edges do not overlap. */
export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

export function isBlocking(r: Reservation): boolean {
  return BLOCKING_STATUSES.includes(r.status);
}

const tableNumber = (id: string) => Number(id.replace(/\D/g, '')) || 0;

/** Smallest capacity first, then table number: a stable, deterministic order. */
export function compareTables(a: Table, b: Table): number {
  return a.capacity - b.capacity || Number(a.floor === 'upper') - Number(b.floor === 'upper') || tableNumber(a.id) - tableNumber(b.id);
}

export function heldUntil(r: Reservation): string {
  return addMinutes(visitStart(r), r.durationMin + CLEANUP_BUFFER_MIN);
}

export function describeHold(r: Reservation): string {
  return `${formatTime(visitStart(r))}–${formatTime(heldUntil(r))} incl. cleanup`;
}

export function findConflicts(
  tableId: string,
  start: string,
  durationMin: number,
  reservations: Reservation[],
  excludeId?: string,
): Reservation[] {
  const candidate = blockedInterval(start, durationMin);
  return reservations
    .filter(
      (r) =>
        r.tableId === tableId &&
        r.id !== excludeId &&
        isBlocking(r) &&
        overlaps(candidate, reservationInterval(r)),
    )
    .sort((a, b) => toMs(visitStart(a)) - toMs(visitStart(b)));
}

export interface BookingRequest {
  partySize: number;
  start: string;
  durationMin: number;
  excludeId?: string;
}

export interface TableOption {
  table: Table;
  eligible: boolean;
  /** Short reason shown next to the table in the picker. */
  reason: string;
  conflicts: Reservation[];
}

export function evaluateTables(
  req: BookingRequest,
  tables: Table[],
  reservations: Reservation[],
): TableOption[] {
  return [...tables].sort(compareTables).map((table) => {
    if (table.enabled === false) return { table, eligible: false, reason: 'Not accepting bookings', conflicts: [] };
    if (table.capacity < req.partySize) {
      return {
        table,
        eligible: false,
        reason: `Seats ${table.capacity}, too small`,
        conflicts: [],
      };
    }
    const conflicts = findConflicts(table.id, req.start, req.durationMin, reservations, req.excludeId);
    if (conflicts.length > 0) {
      const c = conflicts[0];
      return {
        table,
        eligible: false,
        reason: `Held for ${c.guestName}, ${describeHold(c)}`,
        conflicts,
      };
    }
    return { table, eligible: true, reason: `Seats ${table.capacity}, free for the full visit`, conflicts: [] };
  });
}

export interface Recommendation {
  table?: Table;
  options: TableOption[];
  eligible: Table[];
  explanation: string;
}

export function explainChoice(table: Table, req: BookingRequest): string {
  const until = addMinutes(req.start, req.durationMin + CLEANUP_BUFFER_MIN);
  return `${table.id} seats ${table.capacity}, fits your party of ${req.partySize}, and is free for the full visit plus ${CLEANUP_BUFFER_MIN}-minute cleanup (held until ${formatTime(until)}).`;
}

export function explainNoTable(req: BookingRequest, options: TableOption[]): string {
  const max = Math.max(...options.map((o) => o.table.capacity));
  if (req.partySize > max) {
    return `No single table seats ${req.partySize}. The largest table seats ${max}, and combining tables isn't supported in this prototype.`;
  }
  const until = addMinutes(req.start, req.durationMin + CLEANUP_BUFFER_MIN);
  const fitting = options.filter((o) => o.table.capacity >= req.partySize);
  const held = fitting
    .map((o) => `${o.table.id} (${o.conflicts[0]?.guestName ?? 'held'}, ${o.conflicts[0] ? formatTime(visitStart(o.conflicts[0])) : ''})`)
    .join(', ');
  return `All ${fitting.length} tables that seat ${req.partySize} or more are held between ${formatTime(req.start)} and ${formatTime(until)}: ${held}. Try another time or add the party to the waitlist.`;
}

/** Deterministic smallest-fit recommendation. Ties break by table number. */
export function recommendTable(
  req: BookingRequest,
  tables: Table[],
  reservations: Reservation[],
): Recommendation {
  const options = evaluateTables(req, tables, reservations);
  const eligible = options.filter((o) => o.eligible).map((o) => o.table);
  if (eligible.length > 0) {
    return { table: eligible[0], options, eligible, explanation: explainChoice(eligible[0], req) };
  }
  return { options, eligible, explanation: explainNoTable(req, options) };
}

/* ---------- Physical state (what the host sees in the room right now) ---------- */

export function seatedPartyAt(state: AppState, tableId: string): Reservation | undefined {
  return state.reservations.find((r) => r.tableId === tableId && r.status === 'seated');
}

export function physicalStatus(state: AppState, tableId: string): PhysicalStatus {
  if (seatedPartyAt(state, tableId)) return 'occupied';
  if (state.cleaningTableIds.includes(tableId)) return 'cleaning';
  return 'ready';
}

export function isLate(r: Reservation, serviceTime: string): boolean {
  return r.status === 'booked' && minutesBetween(r.start, serviceTime) > LATE_AFTER_MIN;
}

/** Booked or arrived parties for this table later in the selected service. */
export function upcomingForTable(state: AppState, tableId: string): Reservation[] {
  const day = datePart(state.serviceTime);
  return state.reservations
    .filter(
      (r) =>
        r.tableId === tableId &&
        (r.status === 'booked' || r.status === 'arrived') &&
        datePart(r.start) === day &&
        toMs(heldUntil(r)) > toMs(state.serviceTime),
    )
    .sort((a, b) => toMs(a.start) - toMs(b.start));
}

export interface WindowInfo {
  free: boolean;
  /** Very short label for the floor plan, e.g. "Next 7:45 PM". */
  label: string;
  detail: string;
}

/** Reservation availability for a default-length visit starting at the selected service time. */
export function bookingWindow(state: AppState, tableId: string, durationMin = DEFAULT_DURATION_MIN): WindowInfo {
  const now = state.serviceTime;
  const conflicts = findConflicts(tableId, now, durationMin, state.reservations);
  if (conflicts.length > 0) {
    const c = conflicts[0];
    if (c.status === 'seated') {
      return {
        free: false,
        label: `In use to ${formatTime(heldUntil(c))}`,
        detail: `${c.guestName}'s visit holds this table until ${formatTime(heldUntil(c))}, including cleanup.`,
      };
    }
    const due = toMs(c.start) <= toMs(now);
    const prefix = c.status === 'arrived' ? 'Arrived' : due ? 'Due' : 'Booked';
    return {
      free: false,
      label: `${prefix} ${formatTime(c.start)}`,
      detail: `${c.guestName} (${c.partySize}) holds it ${describeHold(c)}, which overlaps a ${durationMin}-minute visit starting at ${formatTime(now)}.`,
    };
  }
  const next = upcomingForTable(state, tableId)[0];
  if (next) {
    return {
      free: true,
      label: `Next ${formatTime(next.start)}`,
      detail: `Free for a ${durationMin}-minute visit from ${formatTime(now)}. Next booking: ${next.guestName} at ${formatTime(next.start)}.`,
    };
  }
  return { free: true, label: 'Open', detail: 'No more bookings on this table for the rest of the service.' };
}

/* ---------- Seating checks (run again right before anyone is seated) ---------- */

export type SeatingCheck =
  | { ok: true }
  | { ok: false; code: 'capacity' | 'occupied' | 'cleaning' | 'reserved' | 'unknown' | 'disabled'; reason: string; short: string };

export function checkSeating(
  state: AppState,
  tableId: string,
  partySize: number,
  durationMin = DEFAULT_DURATION_MIN,
  excludeId?: string,
): SeatingCheck {
  const table = state.tables.find((t) => t.id === tableId);
  if (!table) return { ok: false, code: 'unknown', reason: `Table ${tableId} doesn't exist.`, short: `${tableId} unknown` };
  if (table.enabled === false) return { ok: false, code: 'disabled', reason: `${tableId} is not accepting bookings.`, short: `${tableId} off` };
  if (table.capacity < partySize) {
    return {
      ok: false,
      code: 'capacity',
      reason: `${table.id} seats ${table.capacity}; the party has ${partySize}.`,
      short: `${table.id} too small`,
    };
  }
  const status = physicalStatus(state, tableId);
  if (status === 'occupied') {
    const p = seatedPartyAt(state, tableId);
    return {
      ok: false,
      code: 'occupied',
      reason: `${table.id} is occupied by ${p?.guestName ?? 'another party'}. Complete that visit first.`,
      short: `${table.id} occupied`,
    };
  }
  if (status === 'cleaning') {
    return {
      ok: false,
      code: 'cleaning',
      reason: `${table.id} is being cleaned. Mark it ready before seating anyone.`,
      short: `${table.id} cleaning`,
    };
  }
  const conflicts = findConflicts(tableId, state.serviceTime, durationMin, state.reservations, excludeId);
  if (conflicts.length > 0) {
    const c = conflicts[0];
    return {
      ok: false,
      code: 'reserved',
      reason: `${table.id} is reserved for ${c.guestName} at ${formatTime(c.start)}, so a ${durationMin}-minute visit plus cleanup starting now would overlap.`,
      short: `${table.id} booked ${formatTime(c.start)}`,
    };
  }
  return { ok: true };
}

export interface SeatOption {
  table: Table;
  check: SeatingCheck;
}

export function seatOptions(
  state: AppState,
  partySize: number,
  durationMin = DEFAULT_DURATION_MIN,
  excludeId?: string,
): SeatOption[] {
  return [...state.tables]
    .sort(compareTables)
    .filter((t) => t.capacity >= partySize)
    .map((table) => ({ table, check: checkSeating(state, table.id, partySize, durationMin, excludeId) }));
}

/* ---------- Walk-in suggestions ---------- */

export interface WalkInSuggestion {
  table?: Table;
  reason: string;
}

/**
 * Oldest waiting party gets first pick. Each party is offered the smallest
 * ready table that fits and stays clear of upcoming reservations.
 */
export function suggestWalkIns(state: AppState): Record<string, WalkInSuggestion> {
  const waiting = state.walkIns
    .filter((w) => w.status === 'waiting')
    .sort((a, b) => toMs(a.arrivedAt) - toMs(b.arrivedAt) || a.id.localeCompare(b.id));
  const claimed = new Set<string>();
  const out: Record<string, WalkInSuggestion> = {};

  for (const w of waiting) {
    const options = seatOptions(state, w.partySize);
    const pick = options.find((o) => o.check.ok && !claimed.has(o.table.id));
    if (pick) {
      claimed.add(pick.table.id);
      out[w.id] = {
        table: pick.table,
        reason: `${pick.table.id} seats ${pick.table.capacity}, is ready, and stays clear of bookings for a ${DEFAULT_DURATION_MIN}-minute visit plus cleanup.`,
      };
      continue;
    }
    if (options.length === 0) {
      out[w.id] = { reason: `No single table seats ${w.partySize}.` };
      continue;
    }
    if (options.some((o) => o.check.ok)) {
      out[w.id] = { reason: 'The tables that fit are offered to parties who have waited longer.' };
      continue;
    }
    const blockers = options.map((o) => (o.check.ok ? '' : o.check.short)).filter(Boolean);
    out[w.id] = { reason: `No ready table fits right now: ${blockers.join(', ')}.` };
  }
  return out;
}

/* ---------- Summary numbers ---------- */

export function summarize(state: AppState) {
  const day = datePart(state.serviceTime);
  const forService = state.reservations.filter(
    (r) => r.source === 'reservation' && datePart(r.start) === day && r.status !== 'cancelled',
  );
  const seated = state.reservations.filter((r) => r.status === 'seated');
  const statuses = state.tables.filter(t=>t.enabled!==false).map((t) => physicalStatus(state, t.id));
  const waiting = state.walkIns.filter((w) => w.status === 'waiting');
  const longestWait = waiting.reduce((m, w) => Math.max(m, minutesBetween(w.arrivedAt, state.serviceTime)), 0);
  const toArrive = forService.filter((r) => r.status === 'booked').sort((a, b) => toMs(a.start) - toMs(b.start));
  const seatableNow = Object.values(suggestWalkIns(state)).filter((s) => s.table).length;
  return {
    reservations: forService.length,
    toArrive: toArrive.length,
    nextArrival: toArrive[0],
    nextArrivalLate: toArrive[0] ? isLate(toArrive[0], state.serviceTime) : false,
    seatableNow,
    guestsSeated: seated.reduce((n, r) => n + r.partySize, 0),
    tablesSeated: seated.length,
    readyTables: statuses.filter((s) => s === 'ready').length,
    cleaningTables: statuses.filter((s) => s === 'cleaning').length,
    totalTables: state.tables.filter(t=>t.enabled!==false).length,
    waitingParties: waiting.length,
    longestWait,
  };
}
