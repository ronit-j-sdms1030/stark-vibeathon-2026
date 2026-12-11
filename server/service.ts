import { randomUUID, randomBytes } from 'node:crypto';
import { readTx, writeTx, type DB } from './db.ts';
import {
  DAY,
  MINUTE,
  formatMinuteOfDay,
  formatTime,
  localDate,
  localToMs,
  minuteOfDay,
  msToLocal,
  parseTimestamp,
  toApiTime,
} from './time.ts';

/* ---------------------------------------------------------------- types */

export type ReservationStatus = 'booked' | 'arrived' | 'seated' | 'completed' | 'cancelled' | 'no_show';
export type TableStatus = 'ready' | 'occupied' | 'cleaning';
export type WaitlistStatus = 'waiting' | 'seated' | 'cancelled';

interface SettingsRow {
  name: string;
  timezone: string;
  open_minute: number;
  close_minute: number;
  default_duration_min: number;
  default_cleanup_min: number;
  demo_clock_ms: number | null;
}

interface TableRow {
  id: string;
  capacity: number;
  zone: string;
  shape: string;
  x: number;
  y: number;
  status: TableStatus;
  floor: 'ground' | 'upper';
  enabled: number;
}

interface ReservationRow {
  id: string;
  guest_name: string;
  guest_email: string;
  guest_phone: string;
  special_request: string;
  booking_reference: string;
  party_size: number;
  table_id: string;
  source: 'reservation' | 'walk-in';
  start_at: number;
  duration_min: number;
  cleanup_min: number;
  block_start: number;
  block_end: number;
  status: ReservationStatus;
  arrived_at: number | null;
  seated_at: number | null;
  completed_at: number | null;
  created_at: number;
  updated_at: number;
}

interface WaitlistRow {
  id: string;
  guest_name: string;
  party_size: number;
  arrived_at: number;
  status: WaitlistStatus;
  seated_reservation_id: string | null;
  created_at: number;
  updated_at: number;
}

/** Thrown for any request the API should answer with a 4xx. */
export class ApiError extends Error {
  status: number;
  code: string;
  field?: string;
  constructor(status: number, code: string, message: string, field?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

const bad = (code: string, message: string, field?: string) => new ApiError(400, code, message, field);
const conflict = (code: string, message: string, field?: string) => new ApiError(409, code, message, field);
const notFound = (code: string, message: string) => new ApiError(404, code, message);

/* ---------------------------------------------------------------- rules */

/** Only these statuses hold a table in the schedule. */
const BLOCKING: ReservationStatus[] = ['booked', 'arrived', 'seated'];
const BLOCKING_SQL = `('booked', 'arrived', 'seated')`;

export const ALLOWED_TRANSITIONS: Record<ReservationStatus, ReservationStatus[]> = {
  booked: ['arrived', 'cancelled', 'no_show'],
  arrived: ['seated', 'cancelled'],
  seated: ['completed'],
  completed: [],
  cancelled: [],
  no_show: [],
};

const STATUS_LABEL: Record<ReservationStatus, string> = {
  booked: 'booked',
  arrived: 'arrived',
  seated: 'seated',
  completed: 'completed',
  cancelled: 'cancelled',
  no_show: 'a no-show',
};

const MIN_DURATION = 30;
const MAX_DURATION = 240;
const BOOKING_HORIZON_DAYS = 60;
const MAX_NAME = 80;

/* ----------------------------------------------------------- validation */

function guestName(value: unknown): string {
  if (typeof value !== 'string') throw bad('INVALID_GUEST_NAME', 'Enter the guest name.', 'guestName');
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name) throw bad('INVALID_GUEST_NAME', 'Enter the guest name.', 'guestName');
  if (name.length > MAX_NAME) {
    throw bad('INVALID_GUEST_NAME', `Guest name must be ${MAX_NAME} characters or fewer.`, 'guestName');
  }
  return name;
}

function partySize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 50) {
    throw bad('INVALID_PARTY_SIZE', 'Party size must be a whole number of at least 1.', 'partySize');
  }
  return value;
}

function duration(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < MIN_DURATION || n > MAX_DURATION) {
    throw bad(
      'INVALID_DURATION',
      `Duration must be a whole number of minutes between ${MIN_DURATION} and ${MAX_DURATION}.`,
      'durationMinutes',
    );
  }
  return n;
}

function optionalId(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 64) throw bad('INVALID_ID', `${field} must be a string id.`, field);
  return value;
}

const tableNumber = (id: string) => Number(id.replace(/\D/g, '')) || 0;

/** Smallest capacity first, then table number, then id: deterministic. */
function compareTables(a: TableRow, b: TableRow): number {
  return a.capacity - b.capacity || Number(a.floor === 'upper') - Number(b.floor === 'upper') || tableNumber(a.id) - tableNumber(b.id) || a.id.localeCompare(b.id);
}

const newId = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;

/* ------------------------------------------------------------- service */

export interface TableOption {
  tableId: string;
  capacity: number;
  eligible: boolean;
  reason: string;
}

export interface SeatCheck {
  ok: boolean;
  code?: string;
  reason: string;
}

export class SeatFlowService {
  readonly db: DB;
  readonly demoMode: boolean;

  constructor(db: DB, opts: { demoMode: boolean }) {
    this.db = db;
    this.demoMode = opts.demoMode;
  }

  /* ---------- low-level reads ---------- */

  private settingsRow(): SettingsRow {
    const row = this.db.prepare('SELECT * FROM settings WHERE id = 1').get() as SettingsRow | undefined;
    if (!row) throw new Error('Database is not seeded. Run `npm run db:reset`.');
    return row;
  }

  private get tz(): string {
    return this.settingsRow().timezone;
  }

  /**
   * The operational clock. Real time, unless demo mode is on and a simulated
   * service time has been set on the server.
   */
  now(): number {
    const s = this.settingsRow();
    return this.demoMode && s.demo_clock_ms !== null ? s.demo_clock_ms : Date.now();
  }

  private tables(): TableRow[] {
    return (this.db.prepare('SELECT * FROM tables').all() as unknown as TableRow[]).sort(compareTables);
  }

  private table(id: string): TableRow | undefined {
    return this.db.prepare('SELECT * FROM tables WHERE id = ?').get(id) as TableRow | undefined;
  }

  private reservation(id: string): ReservationRow | undefined {
    return this.db.prepare('SELECT * FROM reservations WHERE id = ?').get(id) as ReservationRow | undefined;
  }

  /** Active reservations on a table whose window overlaps [start, end). Touching edges don't overlap. */
  private conflicts(tableId: string, start: number, end: number, excludeId?: string): ReservationRow[] {
    return this.db
      .prepare(
        `SELECT * FROM reservations
          WHERE table_id = ? AND status IN ${BLOCKING_SQL}
            AND block_start < ? AND ? < block_end
            AND id IS NOT ?
          ORDER BY block_start, id`,
      )
      .all(tableId, end, start, excludeId ?? null) as unknown as ReservationRow[];
  }

  private holdText(r: ReservationRow): string {
    return `${formatTime(r.block_start, this.tz)}–${formatTime(r.block_end, this.tz)} incl. cleanup`;
  }

  private maxCapacity(): number {
    const row = this.db.prepare('SELECT MAX(capacity) AS m FROM tables WHERE enabled=1').get() as { m: number | null };
    return row.m ?? 0;
  }

  /* ---------- scheduling ---------- */

  /** Future-booking eligibility for every table. Physical readiness is deliberately not considered. */
  private evaluate(req: { start: number; durationMin: number; cleanupMin: number; partySize: number; excludeId?: string }) {
    const end = req.start + (req.durationMin + req.cleanupMin) * MINUTE;
    return this.tables().map((table) => {
      if (!table.enabled) return { table, eligible: false, reason: 'Not accepting bookings', conflicts: [] as ReservationRow[] };
      if (table.capacity < req.partySize) {
        return { table, eligible: false, reason: `Seats ${table.capacity}, too small`, conflicts: [] as ReservationRow[] };
      }
      const conflicts = this.conflicts(table.id, req.start, end, req.excludeId);
      if (conflicts.length > 0) {
        const c = conflicts[0];
        return { table, eligible: false, reason: `Held for ${c.guest_name}, ${this.holdText(c)}`, conflicts };
      }
      return { table, eligible: true, reason: `Seats ${table.capacity}, free for the full visit`, conflicts };
    });
  }

  private explain(
    req: { start: number; durationMin: number; cleanupMin: number; partySize: number },
    options: ReturnType<SeatFlowService['evaluate']>,
  ): string {
    const tz = this.tz;
    const until = formatTime(req.start + (req.durationMin + req.cleanupMin) * MINUTE, tz);
    const pick = options.find((o) => o.eligible);
    if (pick) {
      return `${pick.table.id} seats ${pick.table.capacity}, fits your party of ${req.partySize}, and is free for the full visit plus ${req.cleanupMin}-minute cleanup (held until ${until}).`;
    }
    const max = Math.max(0, ...options.map((o) => o.table.capacity));
    if (req.partySize > max) {
      return `No single table seats ${req.partySize}. The largest table seats ${max}, and combining tables isn't supported.`;
    }
    const fitting = options.filter((o) => o.table.capacity >= req.partySize);
    const held = fitting
      .map((o) => `${o.table.id} (${o.conflicts[0]?.guest_name ?? 'held'}, ${o.conflicts[0] ? formatTime(o.conflicts[0].block_start, tz) : ''})`)
      .join(', ');
    return `All ${fitting.length} tables that seat ${req.partySize} or more are held between ${formatTime(req.start, tz)} and ${until}: ${held}. Try another time or add the party to the waitlist.`;
  }

  /** The visit [start, start + duration] must sit inside opening hours. Cleanup may run past closing. */
  private assertOpeningHours(start: number, durationMin: number): void {
    const s = this.settingsRow();
    const startMin = minuteOfDay(start, s.timezone);
    if (startMin < s.open_minute || startMin + durationMin > s.close_minute) {
      throw bad(
        'OUTSIDE_OPENING_HOURS',
        `The visit must fit within opening hours (${formatMinuteOfDay(s.open_minute)} to ${formatMinuteOfDay(s.close_minute)}). Cleanup may run past closing.`,
        'startAt',
      );
    }
  }

  /** Can a party sit down at this table right now? Used for seating and walk-in suggestions. */
  private seatCheck(table: TableRow, party: number, durationMin: number, cleanupMin: number, now: number, excludeId?: string): SeatCheck {
    if (!table.enabled) return { ok: false, code: 'TABLE_DISABLED', reason: `${table.id} is not accepting bookings.` };
    if (table.capacity < party) {
      return { ok: false, code: 'TABLE_TOO_SMALL', reason: `${table.id} seats ${table.capacity}; the party has ${party}.` };
    }
    if (table.status === 'occupied') {
      const p = this.db
        .prepare(`SELECT guest_name FROM reservations WHERE table_id = ? AND status = 'seated'`)
        .get(table.id) as { guest_name: string } | undefined;
      return {
        ok: false,
        code: 'TABLE_OCCUPIED',
        reason: `${table.id} is occupied by ${p?.guest_name ?? 'another party'}. Complete that visit first.`,
      };
    }
    if (table.status === 'cleaning') {
      return { ok: false, code: 'TABLE_CLEANING', reason: `${table.id} is being cleaned. Mark it ready before seating anyone.` };
    }
    const end = now + (durationMin + cleanupMin) * MINUTE;
    const c = this.conflicts(table.id, now, end, excludeId)[0];
    if (c) {
      return {
        ok: false,
        code: 'TABLE_RESERVED',
        reason: `${table.id} is reserved for ${c.guest_name} at ${formatTime(c.block_start, this.tz)}, so a ${durationMin}-minute visit plus cleanup starting now would overlap.`,
      };
    }
    return { ok: true, reason: `${table.id} seats ${table.capacity}, is ready, and stays clear of bookings for a ${durationMin}-minute visit plus cleanup.` };
  }

  private assertSeatable(table: TableRow, party: number, durationMin: number, cleanupMin: number, now: number, excludeId?: string) {
    const s = this.settingsRow();
    const nowMin = minuteOfDay(now, s.timezone);
    if (nowMin < s.open_minute || nowMin >= s.close_minute) {
      throw conflict(
        'RESTAURANT_CLOSED',
        `Seating is only possible during opening hours (${formatMinuteOfDay(s.open_minute)} to ${formatMinuteOfDay(s.close_minute)}).`,
      );
    }
    const check = this.seatCheck(table, party, durationMin, cleanupMin, now, excludeId);
    if (!check.ok) {
      throw check.code === 'TABLE_TOO_SMALL'
        ? bad(check.code, check.reason, 'tableId')
        : conflict(check.code!, check.reason, 'tableId');
    }
  }

  private requireTable(id: string | undefined, field = 'tableId'): TableRow {
    if (!id) throw bad('TABLE_REQUIRED', 'Choose a table.', field);
    const table = this.table(id);
    if (!table) throw bad('UNKNOWN_TABLE', `Table ${id} doesn't exist.`, field);
    return table;
  }

  /* ---------- serialization ---------- */

  settings() {
    const s = this.settingsRow();
    const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    return {
      name: s.name,
      timezone: s.timezone,
      openingTime: hhmm(s.open_minute),
      closingTime: hhmm(s.close_minute),
      defaultDurationMinutes: s.default_duration_min,
      defaultCleanupMinutes: s.default_cleanup_min,
      cleanupMayExtendPastClosing: true,
      maxBookingDaysAhead: BOOKING_HORIZON_DAYS,
      demoMode: this.demoMode,
      clockSimulated: this.demoMode && s.demo_clock_ms !== null,
      now: toApiTime(this.now(), s.timezone),
    };
  }

  private tableDto(t: TableRow) {
    return { id: t.id, name: t.id, capacity: t.capacity, zone: t.zone, shape: t.shape, x: t.x, y: t.y, floor: t.floor, enabled: Boolean(t.enabled), status: t.status };
  }

  private reservationDto(r: ReservationRow) {
    const tz = this.tz;
    return {
      id: r.id,
      guestName: r.guest_name,
      guestEmail: r.guest_email,
      guestPhone: r.guest_phone,
      specialRequest: r.special_request,
      bookingReference: r.booking_reference || r.id,
      partySize: r.party_size,
      tableId: r.table_id,
      source: r.source,
      startAt: toApiTime(r.start_at, tz),
      durationMinutes: r.duration_min,
      cleanupMinutes: r.cleanup_min,
      blockedFrom: toApiTime(r.block_start, tz),
      blockedUntil: toApiTime(r.block_end, tz),
      status: r.status,
      arrivedAt: toApiTime(r.arrived_at, tz),
      seatedAt: toApiTime(r.seated_at, tz),
      completedAt: toApiTime(r.completed_at, tz),
      createdAt: toApiTime(r.created_at, tz),
      updatedAt: toApiTime(r.updated_at, tz),
    };
  }

  private waitlistDto(w: WaitlistRow) {
    const tz = this.tz;
    return {
      id: w.id,
      guestName: w.guest_name,
      partySize: w.party_size,
      arrivedAt: toApiTime(w.arrived_at, tz),
      status: w.status,
      seatedReservationId: w.seated_reservation_id,
    };
  }

  /* ---------- queries ---------- */

  listTables() {
    return readTx(this.db, () => this.tables().map((t) => this.tableDto(t)));
  }

  listReservations(dateParam: unknown) {
    return readTx(this.db, () => {
      const tz = this.tz;
      const date = dateParam === undefined ? localDate(this.now(), tz) : dateParam;
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(localToMs(`${date}T00:00`, tz))) {
        throw bad('INVALID_DATE', 'date must be YYYY-MM-DD.', 'date');
      }
      const from = localToMs(`${date}T00:00`, tz);
      const rows = this.db
        .prepare('SELECT * FROM reservations WHERE start_at >= ? AND start_at < ? ORDER BY start_at, id')
        .all(from, from + DAY) as unknown as ReservationRow[];
      return rows.map((r) => this.reservationDto(r));
    });
  }

  availability(q: Record<string, unknown>) {
    return readTx(this.db, () => {
      const s = this.settingsRow();
      const start = parseTimestamp(q.startAt, s.timezone);
      if (Number.isNaN(start)) throw bad('INVALID_START', 'startAt must be a valid time.', 'startAt');
      const party = partySize(typeof q.partySize === 'string' ? Number(q.partySize) : q.partySize);
      const durationMin = duration(q.durationMinutes, s.default_duration_min);
      const req = { start, durationMin, cleanupMin: s.default_cleanup_min, partySize: party };
      const options = this.evaluate(req);
      const eligible = options.filter((o) => o.eligible);
      return {
        available: eligible.length > 0,
        recommendedTableId: eligible[0]?.table.id ?? null,
        alternatives: eligible.slice(1).map((o) => o.table.id),
        explanation: this.explain(req, options),
        blockedFrom: toApiTime(start, s.timezone),
        blockedUntil: toApiTime(start + (durationMin + s.default_cleanup_min) * MINUTE, s.timezone),
        options: options.map<TableOption>((o) => ({
          tableId: o.table.id,
          capacity: o.table.capacity,
          eligible: o.eligible,
          reason: o.reason,
        })),
      };
    });
  }

  publicSettings() {
    const s = this.settings();
    return { name: s.name, timezone: s.timezone, openingTime: s.openingTime, closingTime: s.closingTime,
      defaultDurationMinutes: s.defaultDurationMinutes, defaultCleanupMinutes: s.defaultCleanupMinutes,
      maxBookingDaysAhead: s.maxBookingDaysAhead, now: s.now, demoMode: s.demoMode };
  }

  publicTables() {
    return this.listTables().filter(t => t.enabled).map(({ id, capacity, zone, shape, x, y, floor }) => ({ id, capacity, zone, shape, x, y, floor, enabled: true }));
  }

  publicAvailability(q: Record<string, unknown>) {
    const settings = this.settingsRow();
    const start = parseTimestamp(q.startAt, settings.timezone);
    if (Number.isNaN(start)) throw bad('INVALID_START', 'Choose a valid date and time.', 'startAt');
    const dining = duration(q.durationMinutes, settings.default_duration_min);
    if (start < this.now()) throw bad('START_IN_PAST', 'Choose a future reservation time.', 'startAt');
    if (start > this.now() + BOOKING_HORIZON_DAYS * DAY) throw bad('START_TOO_FAR', `Book up to ${BOOKING_HORIZON_DAYS} days ahead.`, 'startAt');
    this.assertOpeningHours(start, dining);
    const result = this.availability(q);
    const party = Number(q.partySize);
    return {
      available: result.available, recommendedTableId: result.recommendedTableId,
      alternatives: result.alternatives, blockedFrom: result.blockedFrom, blockedUntil: result.blockedUntil,
      explanation: result.recommendedTableId
        ? `${result.recommendedTableId} is the smallest suitable available table for your party of ${party}, including ${settings.default_cleanup_min} minutes for cleanup.`
        : 'No suitable table is available for this visit. Try another time or a smaller party.',
      options: result.options.filter(o => this.table(o.tableId)?.enabled).map(o => ({ tableId: o.tableId, capacity: o.capacity, eligible: o.eligible,
        reason: o.eligible ? 'Available for your full visit' : o.capacity < party ? `Seats ${o.capacity}; too small for your party` : 'Unavailable for this time window' })),
    };
  }

  /** Waiting parties oldest first. The oldest party that fits gets first pick of each table. */
  private waitlistWithSuggestions() {
    const s = this.settingsRow();
    const now = this.now();
    const waiting = this.db
      .prepare(`SELECT * FROM waitlist WHERE status = 'waiting' ORDER BY arrived_at, id`)
      .all() as unknown as WaitlistRow[];
    const tables = this.tables();
    const claimed = new Set<string>();
    return waiting.map((w) => {
      const fitting = tables.filter((t) => t.enabled && t.capacity >= w.party_size);
      const checks = fitting.map((t) => ({ t, check: this.seatCheck(t, w.party_size, s.default_duration_min, s.default_cleanup_min, now) }));
      const pick = checks.find((c) => c.check.ok && !claimed.has(c.t.id));
      let suggestion: { tableId: string | null; reason: string };
      if (pick) {
        claimed.add(pick.t.id);
        suggestion = { tableId: pick.t.id, reason: pick.check.reason };
      } else if (fitting.length === 0) {
        suggestion = { tableId: null, reason: `No single table seats ${w.party_size}.` };
      } else if (checks.some((c) => c.check.ok)) {
        suggestion = { tableId: null, reason: 'The tables that fit are offered to parties who have waited longer.' };
      } else {
        suggestion = { tableId: null, reason: 'No ready table fits right now without overlapping a booking.' };
      }
      return { ...this.waitlistDto(w), suggestion };
    });
  }

  listWaitlist() {
    return readTx(this.db, () => this.waitlistWithSuggestions());
  }

  /** One consistent snapshot for the host dashboard. */
  snapshot() {
    return readTx(this.db, () => {
      const tz = this.tz;
      const now = this.now();
      const dayStart = localToMs(`${localDate(now, tz)}T00:00`, tz);
      const reservations = this.db
        .prepare(
          `SELECT * FROM reservations
            WHERE (start_at >= ? AND start_at < ?) OR status IN ${BLOCKING_SQL}
            ORDER BY start_at, id`,
        )
        .all(dayStart - DAY, dayStart + (BOOKING_HORIZON_DAYS + 1) * DAY) as unknown as ReservationRow[];
      const waitlist = this.db
        .prepare(`SELECT * FROM waitlist WHERE arrived_at >= ? OR status = 'waiting' ORDER BY arrived_at, id`)
        .all(dayStart) as unknown as WaitlistRow[];
      return {
        settings: this.settings(),
        tables: this.tables().map((t) => this.tableDto(t)),
        reservations: reservations.map((r) => this.reservationDto(r)),
        waitlist: waitlist.map((w) => this.waitlistDto(w)),
      };
    });
  }

  /* ---------- reservations ---------- */

  createReservation(body: Record<string, unknown>, mode: { publicBooking?: boolean } = {}) {
    return writeTx(this.db, () => {
      const s = this.settingsRow();
      const tz = s.timezone;
      const now = this.now();
      const name = guestName(body.guestName);
      const email = typeof body.guestEmail === 'string' ? body.guestEmail.trim().toLowerCase() : '';
      const phone = typeof body.guestPhone === 'string' ? body.guestPhone.trim() : '';
      const specialRequest = typeof body.specialRequest === 'string' ? body.specialRequest.trim() : '';
      if ((mode.publicBooking || email) && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)) throw bad('INVALID_EMAIL', 'Enter a valid email address.', 'guestEmail');
      if ((mode.publicBooking || phone) && (!/^[+\d() .-]{7,25}$/.test(phone) || phone.replace(/\D/g, '').length < 7)) throw bad('INVALID_PHONE', 'Enter a valid phone number.', 'guestPhone');
      if (specialRequest.length > 500) throw bad('INVALID_REQUEST', 'Special requests must be 500 characters or fewer.', 'specialRequest');
      const party = partySize(body.partySize);
      const start = parseTimestamp(body.startAt, tz);
      if (Number.isNaN(start)) throw bad('INVALID_START', 'Choose a valid date and start time.', 'startAt');
      const durationMin = duration(body.durationMinutes, s.default_duration_min);
      const requestedTable = optionalId(body.tableId, 'tableId');

      if (start < now) {
        throw bad('START_IN_PAST', `That time has already passed. It is now ${formatTime(now, tz)}, ${localDate(now, tz)}.`, 'startAt');
      }
      if (start > now + BOOKING_HORIZON_DAYS * DAY) {
        throw bad('START_TOO_FAR', `Bookings can be made up to ${BOOKING_HORIZON_DAYS} days ahead.`, 'startAt');
      }
      this.assertOpeningHours(start, durationMin);
      const max = this.maxCapacity();
      if (party > max) {
        throw bad('PARTY_TOO_LARGE', `The largest table seats ${max}. Combining tables isn't supported.`, 'partySize');
      }

      const req = { start, durationMin, cleanupMin: s.default_cleanup_min, partySize: party };
      // Re-evaluated under the write lock: a recommendation the client saw earlier is only advisory.
      const options = this.evaluate(req);
      let tableId: string;
      if (requestedTable) {
        const opt = options.find((o) => o.table.id === requestedTable);
        if (!opt) throw bad('UNKNOWN_TABLE', `Table ${requestedTable} doesn't exist.`, 'tableId');
        if (opt.table.capacity < party) {
          throw bad('TABLE_TOO_SMALL', `${opt.table.id} seats ${opt.table.capacity}; the party has ${party}.`, 'tableId');
        }
        if (!opt.eligible) {
          throw conflict('TABLE_UNAVAILABLE', `Table ${opt.table.id} is reserved during this visit: ${opt.reason}.`, 'tableId');
        }
        tableId = opt.table.id;
      } else {
        const pick = options.find((o) => o.eligible);
        if (!pick) throw conflict('NO_TABLE_AVAILABLE', this.explain(req, options), 'startAt');
        tableId = pick.table.id;
      }

      const id = newId('r');
      const bookingReference = 'SF-' + randomBytes(12).toString('hex').toUpperCase();
      const blockEnd = start + (durationMin + s.default_cleanup_min) * MINUTE;
      this.db
        .prepare(
          `INSERT INTO reservations
            (id, guest_name, party_size, table_id, source, start_at, duration_min, cleanup_min,
             block_start, block_end, status, created_at, updated_at, guest_email, guest_phone, special_request, booking_reference)
           VALUES (?, ?, ?, ?, 'reservation', ?, ?, ?, ?, ?, 'booked', ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, name, party, tableId, start, durationMin, s.default_cleanup_min, start, blockEnd, now, now, email, phone, specialRequest, bookingReference);
      return {
        reservation: this.reservationDto(this.reservation(id)!),
        message: `${name} (${party}) booked at ${tableId}, ${formatTime(start, tz)} on ${localDate(start, tz)}.`,
      };
    });
  }

  transition(id: string, body: Record<string, unknown>) {
    return writeTx(this.db, () => {
      const to = body.to as ReservationStatus;
      if (typeof to !== 'string' || !(to in ALLOWED_TRANSITIONS)) {
        throw bad('INVALID_STATUS', 'to must be one of arrived, seated, completed, cancelled, no_show.', 'to');
      }
      const r = this.reservation(id);
      if (!r) throw notFound('RESERVATION_NOT_FOUND', 'Reservation not found.');
      if (!ALLOWED_TRANSITIONS[r.status].includes(to)) {
        const msg =
          r.status === 'booked' && to === 'seated'
            ? `Mark ${r.guest_name} as arrived before seating them.`
            : `${r.guest_name} is ${STATUS_LABEL[r.status]}, so they can't be marked ${STATUS_LABEL[to]}.`;
        throw conflict('INVALID_TRANSITION', msg, 'to');
      }
      const now = this.now();
      let message: string;
      switch (to) {
        case 'arrived':
          this.db.prepare(`UPDATE reservations SET status = 'arrived', arrived_at = ?, updated_at = ? WHERE id = ?`).run(now, now, id);
          message = `${r.guest_name} has arrived. Seat them when ${r.table_id} is ready.`;
          break;
        case 'cancelled':
        case 'no_show':
          this.db.prepare(`UPDATE reservations SET status = ?, updated_at = ? WHERE id = ?`).run(to, now, id);
          message =
            to === 'cancelled'
              ? `${r.guest_name}'s booking was cancelled. ${r.table_id} is released for that time.`
              : `${r.guest_name} marked as a no-show. ${r.table_id} is released.`;
          break;
        case 'seated': {
          const table = this.requireTable(optionalId(body.tableId, 'tableId') ?? r.table_id);
          // Re-check readiness, capacity and the schedule from the actual seating time.
          this.assertSeatable(table, r.party_size, r.duration_min, r.cleanup_min, now, r.id);
          const blockEnd = now + (r.duration_min + r.cleanup_min) * MINUTE;
          this.db
            .prepare(
              `UPDATE reservations
                  SET status = 'seated', table_id = ?, seated_at = ?, block_start = ?, block_end = ?, updated_at = ?
                WHERE id = ?`,
            )
            .run(table.id, now, now, blockEnd, now, id);
          this.db.prepare(`UPDATE tables SET status = 'occupied', updated_at = ? WHERE id = ?`).run(now, table.id);
          message = `${r.guest_name} (${r.party_size}) seated at ${table.id}.`;
          break;
        }
        case 'completed':
          this.db
            .prepare(`UPDATE reservations SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?`)
            .run(now, now, id);
          this.db.prepare(`UPDATE tables SET status = 'cleaning', updated_at = ? WHERE id = ?`).run(now, r.table_id);
          message = `${r.guest_name}'s visit is complete. ${r.table_id} is now being cleaned.`;
          break;
        default:
          throw bad('INVALID_STATUS', `Can't move a reservation to ${to}.`, 'to');
      }
      return { reservation: this.reservationDto(this.reservation(id)!), message };
    });
  }

  /* ---------- tables ---------- */

  updateLayout(body: Record<string, unknown>) {
    return writeTx(this.db, () => {
      if (!Array.isArray(body.tables) || body.tables.length < 1 || body.tables.length > 60) throw bad('INVALID_LAYOUT', 'Provide between 1 and 60 tables.');
      const existing = this.tables();
      const ids = new Set<string>();
      const next = body.tables.map((value: unknown) => {
        if (!value || typeof value !== 'object') throw bad('INVALID_TABLE', 'Every table must be an object.');
        const t = value as Record<string, unknown>;
        if (typeof t.id !== 'string' || !/^[A-Z][A-Z0-9-]{0,15}$/.test(t.id) || ids.has(t.id)) throw bad('INVALID_TABLE_ID', 'Use unique table IDs with uppercase letters, numbers, or hyphens.');
        ids.add(t.id);
        if (typeof t.capacity !== 'number' || !Number.isInteger(t.capacity) || t.capacity < 1 || t.capacity > 12) throw bad('INVALID_CAPACITY', `${t.id}: seats must be a whole number from 1 to 12.`);
        if (!['round','square','rect'].includes(String(t.shape))) throw bad('INVALID_SHAPE', `${t.id}: choose a valid table shape.`);
        if (t.floor !== 'ground' && t.floor !== 'upper') throw bad('INVALID_FLOOR', `${t.id}: choose ground or upper floor.`);
        if (typeof t.zone !== 'string' || !t.zone.trim() || t.zone.trim().length > 40) throw bad('INVALID_ZONE', `${t.id}: enter a zone of 1–40 characters.`);
        if (typeof t.enabled !== 'boolean') throw bad('INVALID_BOOKABILITY', `${t.id}: bookable must be true or false.`);
        for (const axis of ['x','y']) if (typeof t[axis] !== 'number' || !Number.isFinite(t[axis]) || Number(t[axis]) < 6 || Number(t[axis]) > 94) throw bad('INVALID_POSITION', `${t.id}: position must be between 6% and 94%.`);
        const old = existing.find(e => e.id === t.id);
        if (old) {
          const commitments = this.db.prepare("SELECT MAX(party_size) AS largest, COUNT(*) AS count FROM reservations WHERE table_id=? AND status IN ('booked','arrived','seated') AND (block_end>? OR status='seated')").get(t.id, this.now()) as { largest: number | null; count: number };
          if (commitments.largest && t.capacity < commitments.largest) throw conflict('CAPACITY_COMMITMENT', `${t.id} has a reservation for ${commitments.largest}. Keep at least that many seats.`);
          if (commitments.count && (!t.enabled || t.floor !== old.floor)) throw conflict('TABLE_COMMITMENT', `${t.id} has active reservations. Keep its floor and booking availability until they are resolved.`);
          if (old.status !== 'ready' && (!t.enabled || t.floor !== old.floor || t.capacity !== old.capacity || t.shape !== old.shape)) throw conflict('TABLE_IN_USE', `${t.id} must be ready before changing its capacity, shape, floor, or availability.`);
        }
        return { id: t.id, capacity: t.capacity, zone: t.zone.trim(), shape: String(t.shape), floor: t.floor, x: Number(t.x), y: Number(t.y), enabled: t.enabled };
      });
      if (existing.some(t => !ids.has(t.id))) throw bad('MISSING_TABLE', 'Keep existing tables in the layout. Turn off Bookable to take an unused table out of service.');
      const half = (t: typeof next[number]) => ({ x: t.shape === 'rect' ? 10 : t.shape === 'square' ? 6 : 5, y: t.shape === 'round' ? 8 : 9 });
      for (const t of next) {
        const h=half(t);
        if(t.x-h.x<1 || t.x+h.x>99 || t.y-h.y<1 || t.y+h.y>99) throw bad('LAYOUT_BOUNDS', `${t.id} must fit inside the room.`);
        if(t.enabled && t.floor==='ground' && t.x+h.x>80 && t.y-h.y<72) throw conflict('SERVICE_AREA', `${t.id} overlaps the bar or service area.`);
        if(t.enabled && t.floor==='upper' && t.x+h.x>61 && t.x-h.x<85 && t.y+h.y>78) throw conflict('SERVICE_AREA', `${t.id} overlaps the upstairs lounge. Move it clear of the lounge.`);
      }
      for (let i=0;i<next.length;i++) for(let j=i+1;j<next.length;j++) {
        const a=next[i],b=next[j]; if(a.floor!==b.floor || !a.enabled || !b.enabled)continue;
        const ah=half(a),bh=half(b);
        if(Math.abs(a.x-b.x)<ah.x+bh.x && Math.abs(a.y-b.y)<ah.y+bh.y) throw conflict('LAYOUT_OVERLAP', `${a.id} and ${b.id} overlap. Leave space between tables on the same floor.`);
      }
      const save = this.db.prepare(`INSERT INTO tables (id,capacity,zone,shape,x,y,floor,enabled,status,updated_at)
        VALUES (?,?,?,?,?,?,?,?,'ready',?) ON CONFLICT(id) DO UPDATE SET capacity=excluded.capacity,zone=excluded.zone,shape=excluded.shape,
        x=excluded.x,y=excluded.y,floor=excluded.floor,enabled=excluded.enabled,updated_at=excluded.updated_at`);
      for (const t of next) save.run(t.id,t.capacity,t.zone,t.shape,t.x,t.y,t.floor,Number(t.enabled),this.now());
      return { message: 'Layout saved. Table positions, seats, and booking availability are updated.', tables: this.tables().map(t => this.tableDto(t)) };
    });
  }

  markReady(tableId: string) {
    return writeTx(this.db, () => {
      const table = this.table(tableId);
      if (!table) throw notFound('TABLE_NOT_FOUND', `Table ${tableId} doesn't exist.`);
      if (table.status !== 'cleaning') throw conflict('TABLE_NOT_CLEANING', `${tableId} isn't being cleaned.`);
      this.db.prepare(`UPDATE tables SET status = 'ready', updated_at = ? WHERE id = ?`).run(this.now(), tableId);
      return { table: this.tableDto(this.table(tableId)!), message: `${tableId} is ready for the next party.` };
    });
  }

  /* ---------- waitlist ---------- */

  addToWaitlist(body: Record<string, unknown>) {
    return writeTx(this.db, () => {
      const tz = this.tz;
      const now = this.now();
      const name = guestName(body.guestName);
      const party = partySize(body.partySize);
      const max = this.maxCapacity();
      if (party > max) throw bad('PARTY_TOO_LARGE', `The largest table seats ${max}.`, 'partySize');
      let arrivedAt = now;
      if (body.arrivedAt !== undefined && body.arrivedAt !== null && body.arrivedAt !== '') {
        const raw = body.arrivedAt;
        // "HH:mm" means that time today, in the restaurant's zone.
        arrivedAt =
          typeof raw === 'string' && /^\d{2}:\d{2}$/.test(raw)
            ? localToMs(`${localDate(now, tz)}T${raw}`, tz)
            : parseTimestamp(raw, tz);
        if (Number.isNaN(arrivedAt)) throw bad('INVALID_ARRIVAL', 'Enter a valid arrival time.', 'arrivedAt');
        if (arrivedAt > now) {
          throw bad('INVALID_ARRIVAL', `Arrival can't be later than the current service time (${formatTime(now, tz)}).`, 'arrivedAt');
        }
        if (arrivedAt < now - 12 * 60 * MINUTE) throw bad('INVALID_ARRIVAL', 'Arrival must be within the last 12 hours.', 'arrivedAt');
      }
      const id = newId('w');
      this.db
        .prepare(
          `INSERT INTO waitlist (id, guest_name, party_size, arrived_at, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'waiting', ?, ?)`,
        )
        .run(id, name, party, arrivedAt, now, now);
      const row = this.db.prepare('SELECT * FROM waitlist WHERE id = ?').get(id) as unknown as WaitlistRow;
      return { entry: this.waitlistDto(row), message: `${name} (${party}) added to the waitlist.` };
    });
  }

  seatFromWaitlist(entryId: string, body: Record<string, unknown>) {
    return writeTx(this.db, () => {
      const s = this.settingsRow();
      const w = this.db.prepare('SELECT * FROM waitlist WHERE id = ?').get(entryId) as WaitlistRow | undefined;
      if (!w) throw notFound('WAITLIST_NOT_FOUND', 'Waitlist entry not found.');
      if (w.status !== 'waiting') throw conflict('WAITLIST_NOT_WAITING', `${w.guest_name} is no longer waiting.`);
      const now = this.now();
      const requested = optionalId(body.tableId, 'tableId');
      let table: TableRow;
      if (requested) {
        table = this.requireTable(requested);
      } else {
        const pick = this.tables().find(
          (t) => this.seatCheck(t, w.party_size, s.default_duration_min, s.default_cleanup_min, now).ok,
        );
        if (!pick) throw conflict('NO_TABLE_AVAILABLE', `No ready table fits ${w.guest_name}'s party of ${w.party_size} right now.`);
        table = pick;
      }
      this.assertSeatable(table, w.party_size, s.default_duration_min, s.default_cleanup_min, now);

      const resId = newId('r');
      const blockEnd = now + (s.default_duration_min + s.default_cleanup_min) * MINUTE;
      this.db
        .prepare(
          `INSERT INTO reservations
            (id, guest_name, party_size, table_id, source, start_at, duration_min, cleanup_min,
             block_start, block_end, status, arrived_at, seated_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'walk-in', ?, ?, ?, ?, ?, 'seated', ?, ?, ?, ?)`,
        )
        .run(resId, w.guest_name, w.party_size, table.id, now, s.default_duration_min, s.default_cleanup_min, now, blockEnd, w.arrived_at, now, now, now);
      this.db.prepare(`UPDATE tables SET status = 'occupied', updated_at = ? WHERE id = ?`).run(now, table.id);
      const updated = this.db
        .prepare(`UPDATE waitlist SET status = 'seated', seated_reservation_id = ?, updated_at = ? WHERE id = ? AND status = 'waiting'`)
        .run(resId, now, entryId);
      if (updated.changes !== 1) throw conflict('WAITLIST_NOT_WAITING', `${w.guest_name} is no longer waiting.`);
      return {
        reservation: this.reservationDto(this.reservation(resId)!),
        message: `${w.guest_name} (${w.party_size}) seated at ${table.id}.`,
      };
    });
  }

  cancelWaitlist(entryId: string) {
    return writeTx(this.db, () => {
      const w = this.db.prepare('SELECT * FROM waitlist WHERE id = ?').get(entryId) as WaitlistRow | undefined;
      if (!w) throw notFound('WAITLIST_NOT_FOUND', 'Waitlist entry not found.');
      if (w.status !== 'waiting') throw conflict('WAITLIST_NOT_WAITING', `${w.guest_name} is no longer waiting.`);
      this.db.prepare(`UPDATE waitlist SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(this.now(), entryId);
      return { message: `${w.guest_name} removed from the waitlist.` };
    });
  }

  /* ---------- demo clock (development only) ---------- */

  private assertDemo() {
    if (!this.demoMode) throw new ApiError(403, 'DEMO_MODE_DISABLED', 'The simulated clock and reset are only available in demo mode.');
  }

  setDemoClock(body: Record<string, unknown>) {
    this.assertDemo();
    return writeTx(this.db, () => {
      const tz = this.tz;
      const ms = parseTimestamp(body.now, tz);
      if (Number.isNaN(ms) || Math.abs(ms - Date.now()) > 366 * DAY) {
        throw bad('INVALID_CLOCK', 'now must be a valid time within a year of today.', 'now');
      }
      this.db.prepare('UPDATE settings SET demo_clock_ms = ? WHERE id = 1').run(ms);
      return { now: toApiTime(ms, tz), message: `Simulated service time set to ${formatTime(ms, tz)}, ${msToLocal(ms, tz).slice(0, 10)}.` };
    });
  }

  ensureDemo() {
    this.assertDemo();
  }
}

export { BLOCKING };
