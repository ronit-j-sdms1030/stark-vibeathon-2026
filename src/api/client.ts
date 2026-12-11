/**
 * Typed client for the SeatFlow API. The server (SQLite) is the source of
 * truth; this maps its responses onto the AppState shape the UI renders.
 *
 * API timestamps carry the restaurant's offset (e.g. 2026-12-11T19:00:00+05:30),
 * so their first 16 characters are the restaurant's local wall-clock time,
 * which is the "YYYY-MM-DDTHH:mm" format the UI works in.
 */
import type { BookingInput, WalkInInput } from '../domain/actions';
import type { AppState, Reservation, ReservationStatus, TableShape, WalkIn } from '../domain/types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field?: string;
  constructor(status: number, code: string, message: string, field?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

interface SettingsDto {
  name: string;
  timezone: string;
  openingTime: string;
  closingTime: string;
  defaultDurationMinutes: number;
  defaultCleanupMinutes: number;
  demoMode: boolean;
  clockSimulated: boolean;
  now: string;
}

interface TableDto {
  id: string;
  capacity: number;
  zone: string;
  shape: TableShape;
  floor: 'ground' | 'upper';
  enabled: boolean;
  x: number;
  y: number;
  status: 'ready' | 'occupied' | 'cleaning';
}

interface ReservationDto {
  id: string;
  guestName: string;
  guestEmail?: string;
  guestPhone?: string;
  specialRequest?: string;
  bookingReference?: string;
  partySize: number;
  tableId: string;
  source: 'reservation' | 'walk-in';
  startAt: string;
  durationMinutes: number;
  status: ReservationStatus;
  seatedAt: string | null;
  completedAt: string | null;
}

interface WaitlistDto {
  id: string;
  guestName: string;
  partySize: number;
  arrivedAt: string;
  status: 'waiting' | 'seated' | 'cancelled';
  seatedReservationId: string | null;
}

interface StateDto {
  settings: SettingsDto;
  tables: TableDto[];
  reservations: ReservationDto[];
  waitlist: WaitlistDto[];
}

export interface ServerMeta {
  demoMode: boolean;
  clockSimulated: boolean;
  timezone: string;
  openingTime: string;
  closingTime: string;
}

export interface Mutation {
  message: string;
  changedId?: string;
}

const local = (iso: string) => iso.slice(0, 16);

async function request<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', "Can't reach the SeatFlow server. Check that it is running (npm run dev), then try again.");
  }
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) window.dispatchEvent(new Event('seatflow:unauthorized'));
    const e = (data as { error?: { code?: string; message?: string; field?: string } } | null)?.error;
    throw new ApiError(res.status, e?.code ?? `HTTP_${res.status}`, e?.message ?? `The server answered ${res.status}. Please try again.`, e?.field);
  }
  return data as T;
}

export function toAppState(dto: StateDto): AppState {
  const reservations: Reservation[] = dto.reservations.map((r) => ({
    id: r.id,
    guestName: r.guestName,
    guestEmail: r.guestEmail,
    guestPhone: r.guestPhone,
    specialRequest: r.specialRequest,
    bookingReference: r.bookingReference,
    partySize: r.partySize,
    start: local(r.startAt),
    durationMin: r.durationMinutes,
    tableId: r.tableId,
    status: r.status,
    source: r.source,
    ...(r.seatedAt ? { seatedAt: local(r.seatedAt) } : {}),
    ...(r.completedAt ? { completedAt: local(r.completedAt) } : {}),
  }));
  const walkIns: WalkIn[] = dto.waitlist.map((w) => ({
    id: w.id,
    guestName: w.guestName,
    partySize: w.partySize,
    arrivedAt: local(w.arrivedAt),
    status: w.status === 'cancelled' ? 'left' : w.status,
    ...(w.seatedReservationId ? { reservationId: w.seatedReservationId } : {}),
  }));
  return {
    version: 1,
    restaurantName: dto.settings.name,
    serviceTime: local(dto.settings.now),
    tables: dto.tables.map(({ id, capacity, zone, shape, x, y, floor, enabled }) => ({ id, capacity, zone, shape, x, y, floor, enabled })),
    reservations,
    walkIns,
    cleaningTableIds: dto.tables.filter((t) => t.status === 'cleaning').map((t) => t.id),
  };
}

export const api = {
  async saveLayout(tables: AppState['tables']): Promise<Mutation> {
    return request<Mutation>('PUT', '/layout', { tables: tables.map(t => ({ ...t, floor: t.floor ?? 'ground', enabled: t.enabled !== false })) });
  },
  async loadState(): Promise<{ state: AppState; meta: ServerMeta }> {
    const dto = await request<StateDto>('GET', '/state');
    const { demoMode, clockSimulated, timezone, openingTime, closingTime } = dto.settings;
    return { state: toAppState(dto), meta: { demoMode, clockSimulated, timezone, openingTime, closingTime } };
  },

  async createReservation(input: BookingInput): Promise<Mutation> {
    const res = await request<{ reservation: ReservationDto; message: string }>('POST', '/reservations', {
      guestName: input.guestName,
      partySize: input.partySize,
      startAt: `${input.date}T${input.time}`,
      durationMinutes: input.durationMin,
      tableId: input.tableId,
    });
    return { message: res.message, changedId: res.reservation.id };
  },

  async transition(id: string, to: ReservationStatus, tableId?: string): Promise<Mutation> {
    const res = await request<{ message: string }>('POST', `/reservations/${encodeURIComponent(id)}/transition`, { to, tableId });
    return { message: res.message, changedId: id };
  },

  async markReady(tableId: string): Promise<Mutation> {
    const res = await request<{ message: string }>('POST', `/tables/${encodeURIComponent(tableId)}/ready`);
    return { message: res.message, changedId: tableId };
  },

  async addWalkIn(input: WalkInInput): Promise<Mutation> {
    const res = await request<{ entry: WaitlistDto; message: string }>('POST', '/waitlist', {
      guestName: input.guestName,
      partySize: input.partySize,
      arrivedAt: input.arrivedTime,
    });
    return { message: res.message, changedId: res.entry.id };
  },

  async seatWalkIn(entryId: string, tableId: string): Promise<Mutation> {
    const res = await request<{ message: string }>('POST', `/waitlist/${encodeURIComponent(entryId)}/seat`, { tableId });
    return { message: res.message, changedId: entryId };
  },

  async cancelWalkIn(entryId: string): Promise<Mutation> {
    const res = await request<{ message: string }>('POST', `/waitlist/${encodeURIComponent(entryId)}/cancel`);
    return { message: res.message, changedId: entryId };
  },

  /** Demo mode only: moves the server's simulated service clock. */
  async setServiceTime(localTime: string): Promise<Mutation> {
    const res = await request<{ message: string }>('PUT', '/demo/clock', { now: localTime });
    return { message: res.message };
  },

  /** Demo mode only. */
  async resetDemo(): Promise<Mutation> {
    return request<Mutation>('POST', '/demo/reset');
  },
};
