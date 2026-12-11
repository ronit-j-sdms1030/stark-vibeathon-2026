import {
  CLOSE_MIN,
  DEFAULT_DURATION_MIN,
  HOURS_LABEL,
  OPEN_MIN,
  STATUS_LABEL,
  canTransition,
} from './rules';
import { checkSeating, physicalStatus, recommendTable } from './scheduling';
import { combine, datePart, formatDate, formatTime, minutesOfDay, toMs } from './time';
import type { AppState, Reservation, ReservationStatus, Result } from './types';

let seq = 0;
export function newId(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}

export interface BookingInput {
  guestName: string;
  partySize: number;
  date: string;
  time: string;
  durationMin: number;
  /** Optional manual choice; otherwise the recommendation is used. */
  tableId?: string;
}

export type BookingErrors = Partial<Record<'guestName' | 'partySize' | 'date' | 'time' | 'durationMin', string>>;

export function maxCapacity(state: AppState): number {
  return Math.max(...state.tables.map((t) => t.capacity));
}

export function validateBooking(input: BookingInput, state: AppState): BookingErrors {
  const errors: BookingErrors = {};
  if (!input.guestName.trim()) errors.guestName = 'Enter the guest name.';
  const max = maxCapacity(state);
  if (!Number.isInteger(input.partySize) || input.partySize < 1) {
    errors.partySize = 'Party size must be at least 1.';
  } else if (input.partySize > max) {
    errors.partySize = `The largest table seats ${max}. Larger parties need combined tables, which this prototype doesn't support.`;
  }
  if (!input.date) errors.date = 'Choose a date.';
  if (!input.time) errors.time = 'Choose a start time.';
  if (!Number.isFinite(input.durationMin) || input.durationMin < 30) errors.durationMin = 'Choose a duration.';
  if (input.date && input.time && !errors.durationMin) {
    const start = combine(input.date, input.time);
    const startMin = minutesOfDay(start);
    if (startMin < OPEN_MIN || startMin + input.durationMin > CLOSE_MIN) {
      errors.time = `The visit must fit within opening hours (${HOURS_LABEL}).`;
    } else if (toMs(start) < toMs(state.serviceTime)) {
      errors.time = `That time has already passed. The service time is ${formatTime(state.serviceTime)}, ${formatDate(state.serviceTime)}.`;
    }
  }
  return errors;
}

export function createReservation(state: AppState, input: BookingInput): Result {
  const errors = validateBooking(input, state);
  const firstError = Object.values(errors)[0];
  if (firstError) return { ok: false, error: firstError };

  const start = combine(input.date, input.time);
  const req = { partySize: input.partySize, start, durationMin: input.durationMin };
  // Re-evaluated at save time against the latest state, never trusted from the form.
  const rec = recommendTable(req, state.tables, state.reservations);
  let tableId = rec.table?.id;
  if (input.tableId) {
    const option = rec.options.find((o) => o.table.id === input.tableId);
    if (!option) return { ok: false, error: `Table ${input.tableId} doesn't exist.` };
    if (!option.eligible) return { ok: false, error: `${input.tableId} can't take this booking: ${option.reason}.` };
    tableId = input.tableId;
  }
  if (!tableId) return { ok: false, error: rec.explanation };

  const reservation: Reservation = {
    id: newId('r'),
    guestName: input.guestName.trim(),
    partySize: input.partySize,
    start,
    durationMin: input.durationMin,
    tableId,
    status: 'booked',
    source: 'reservation',
  };
  return {
    ok: true,
    state: { ...state, reservations: [...state.reservations, reservation] },
    message: `${reservation.guestName} (${reservation.partySize}) booked at ${tableId}, ${formatTime(start)} on ${formatDate(start)}.`,
    changedId: reservation.id,
  };
}

function updateReservation(state: AppState, id: string, patch: Partial<Reservation>): AppState {
  return {
    ...state,
    reservations: state.reservations.map((r) => (r.id === id ? { ...r, ...patch } : r)),
  };
}

function findReservation(state: AppState, id: string) {
  return state.reservations.find((r) => r.id === id);
}

function invalidTransition(r: Reservation, to: ReservationStatus): Result {
  return {
    ok: false,
    error: `${r.guestName} is ${STATUS_LABEL[r.status].toLowerCase()}, so they can't be marked ${STATUS_LABEL[to].toLowerCase()}.`,
  };
}

/** Simple status changes: arrived, cancelled, no-show. */
export function setStatus(state: AppState, id: string, to: 'arrived' | 'cancelled' | 'no_show'): Result {
  const r = findReservation(state, id);
  if (!r) return { ok: false, error: 'Reservation not found.' };
  if (!canTransition(r.status, to)) return invalidTransition(r, to);
  const messages = {
    arrived: `${r.guestName} has arrived. Seat them when ${r.tableId} is ready.`,
    cancelled: `${r.guestName}'s booking was cancelled. ${r.tableId} is released for that time.`,
    no_show: `${r.guestName} marked as a no-show. ${r.tableId} is released.`,
  };
  return { ok: true, state: updateReservation(state, id, { status: to }), message: messages[to], changedId: id };
}

export function seatReservation(state: AppState, id: string, tableId?: string): Result {
  const r = findReservation(state, id);
  if (!r) return { ok: false, error: 'Reservation not found.' };
  if (!canTransition(r.status, 'seated')) {
    return r.status === 'booked'
      ? { ok: false, error: `Mark ${r.guestName} as arrived before seating them.` }
      : invalidTransition(r, 'seated');
  }
  const target = tableId ?? r.tableId;
  // Re-check physical readiness and upcoming bookings right before seating.
  const check = checkSeating(state, target, r.partySize, r.durationMin, r.id);
  if (!check.ok) return { ok: false, error: check.reason };
  return {
    ok: true,
    state: updateReservation(state, id, { status: 'seated', tableId: target, seatedAt: state.serviceTime }),
    message: `${r.guestName} (${r.partySize}) seated at ${target}.`,
    changedId: id,
  };
}

export function completeReservation(state: AppState, id: string): Result {
  const r = findReservation(state, id);
  if (!r) return { ok: false, error: 'Reservation not found.' };
  if (!canTransition(r.status, 'completed')) return invalidTransition(r, 'completed');
  const next = updateReservation(state, id, { status: 'completed', completedAt: state.serviceTime });
  return {
    ok: true,
    state: { ...next, cleaningTableIds: [...new Set([...next.cleaningTableIds, r.tableId])] },
    message: `${r.guestName}'s visit is complete. ${r.tableId} is now being cleaned.`,
    changedId: id,
  };
}

export function markTableReady(state: AppState, tableId: string): Result {
  if (physicalStatus(state, tableId) !== 'cleaning') {
    return { ok: false, error: `${tableId} isn't being cleaned.` };
  }
  return {
    ok: true,
    state: { ...state, cleaningTableIds: state.cleaningTableIds.filter((t) => t !== tableId) },
    message: `${tableId} is ready for the next party.`,
    changedId: tableId,
  };
}

export interface WalkInInput {
  guestName: string;
  partySize: number;
  arrivedTime: string;
}

export type WalkInErrors = Partial<Record<'guestName' | 'partySize' | 'arrivedTime', string>>;

export function validateWalkIn(input: WalkInInput, state: AppState): WalkInErrors {
  const errors: WalkInErrors = {};
  if (!input.guestName.trim()) errors.guestName = 'Enter the guest name.';
  const max = maxCapacity(state);
  if (!Number.isInteger(input.partySize) || input.partySize < 1) errors.partySize = 'Party size must be at least 1.';
  else if (input.partySize > max) errors.partySize = `The largest table seats ${max}.`;
  if (!input.arrivedTime) errors.arrivedTime = 'Enter the arrival time.';
  else if (toMs(combine(datePart(state.serviceTime), input.arrivedTime)) > toMs(state.serviceTime)) {
    errors.arrivedTime = `Arrival can't be later than the current service time (${formatTime(state.serviceTime)}).`;
  }
  return errors;
}

export function addWalkIn(state: AppState, input: WalkInInput): Result {
  const errors = validateWalkIn(input, state);
  const firstError = Object.values(errors)[0];
  if (firstError) return { ok: false, error: firstError };
  const walkIn = {
    id: newId('w'),
    guestName: input.guestName.trim(),
    partySize: input.partySize,
    arrivedAt: combine(datePart(state.serviceTime), input.arrivedTime),
    status: 'waiting' as const,
  };
  return {
    ok: true,
    state: { ...state, walkIns: [...state.walkIns, walkIn] },
    message: `${walkIn.guestName} (${walkIn.partySize}) added to the waitlist.`,
    changedId: walkIn.id,
  };
}

export function seatWalkIn(state: AppState, walkInId: string, tableId: string): Result {
  const w = state.walkIns.find((x) => x.id === walkInId);
  if (!w || w.status !== 'waiting') return { ok: false, error: 'That party is no longer waiting.' };
  const check = checkSeating(state, tableId, w.partySize, DEFAULT_DURATION_MIN);
  if (!check.ok) return { ok: false, error: check.reason };
  const reservation: Reservation = {
    id: newId('r'),
    guestName: w.guestName,
    partySize: w.partySize,
    start: state.serviceTime,
    durationMin: DEFAULT_DURATION_MIN,
    tableId,
    status: 'seated',
    source: 'walk-in',
    seatedAt: state.serviceTime,
  };
  return {
    ok: true,
    state: {
      ...state,
      reservations: [...state.reservations, reservation],
      walkIns: state.walkIns.map((x) =>
        x.id === walkInId ? { ...x, status: 'seated' as const, reservationId: reservation.id } : x,
      ),
    },
    message: `${w.guestName} (${w.partySize}) seated at ${tableId}.`,
    changedId: walkInId,
  };
}

export function removeWalkIn(state: AppState, walkInId: string): Result {
  const w = state.walkIns.find((x) => x.id === walkInId);
  if (!w || w.status !== 'waiting') return { ok: false, error: 'That party is no longer waiting.' };
  return {
    ok: true,
    state: { ...state, walkIns: state.walkIns.map((x) => (x.id === walkInId ? { ...x, status: 'left' as const } : x)) },
    message: `${w.guestName} removed from the waitlist.`,
    changedId: walkInId,
  };
}

export function setServiceTime(state: AppState, serviceTime: string): AppState {
  return { ...state, serviceTime };
}
