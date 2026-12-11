export type TableShape = 'round' | 'square' | 'rect';

export interface Table {
  id: string;
  capacity: number;
  zone: string;
  shape: TableShape;
  floor?: 'ground' | 'upper';
  enabled?: boolean;
  /** Centre of the table on the floor plan, as a percentage of the room. */
  x: number;
  y: number;
}

export type ReservationStatus =
  | 'booked'
  | 'arrived'
  | 'seated'
  | 'completed'
  | 'cancelled'
  | 'no_show';

export interface Reservation {
  id: string;
  guestName: string;
  guestEmail?: string;
  guestPhone?: string;
  specialRequest?: string;
  bookingReference?: string;
  partySize: number;
  /** Local wall-clock time, "YYYY-MM-DDTHH:mm". */
  start: string;
  durationMin: number;
  tableId: string;
  status: ReservationStatus;
  source: 'reservation' | 'walk-in';
  /** Local time the party actually sat down (set when seated). */
  seatedAt?: string;
  completedAt?: string;
}

export type WalkInStatus = 'waiting' | 'seated' | 'left';

export interface WalkIn {
  id: string;
  guestName: string;
  partySize: number;
  /** Local wall-clock time, "YYYY-MM-DDTHH:mm". */
  arrivedAt: string;
  status: WalkInStatus;
  reservationId?: string;
}

export interface AppState {
  version: 1;
  restaurantName: string;
  /** The single "now" used for every calculation in the demo. */
  serviceTime: string;
  tables: Table[];
  reservations: Reservation[];
  walkIns: WalkIn[];
  /** Tables physically being cleaned after a completed visit. */
  cleaningTableIds: string[];
}

export type PhysicalStatus = 'ready' | 'occupied' | 'cleaning';

export type Result =
  | { ok: true; state: AppState; message: string; changedId?: string }
  | { ok: false; error: string };
