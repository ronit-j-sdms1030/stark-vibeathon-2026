import { RESTAURANT_NAME } from './rules';
import { addMinutes, combine, todayLocalDate } from './time';
import type { AppState, Reservation, Table, WalkIn } from './types';

export const SEED_SERVICE_TIME = '19:00';

export const TABLES: Table[] = [
  { id: 'T1', capacity: 2, zone: 'Window', shape: 'round', x: 12, y: 18 },
  { id: 'T2', capacity: 2, zone: 'Window', shape: 'round', x: 27, y: 18 },
  { id: 'T3', capacity: 2, zone: 'Window', shape: 'round', x: 42, y: 18 },
  { id: 'T4', capacity: 4, zone: 'Window', shape: 'square', x: 59, y: 19 },
  { id: 'T5', capacity: 4, zone: 'Main floor', shape: 'square', x: 14, y: 51 },
  { id: 'T6', capacity: 4, zone: 'Main floor', shape: 'square', x: 34, y: 51 },
  { id: 'T7', capacity: 4, zone: 'Main floor', shape: 'square', x: 54, y: 51 },
  { id: 'T10', capacity: 2, zone: 'Main floor', shape: 'round', x: 71, y: 51 },
  { id: 'T8', capacity: 6, zone: 'Booths', shape: 'rect', x: 19, y: 83 },
  { id: 'T9', capacity: 6, zone: 'Booths', shape: 'rect', x: 52, y: 83 },
];

/**
 * Synthetic demo service built around 7:00 PM on the given date. Scenarios:
 * - T4 occupied (Mehta seated), T2 being cleaned (Lobo completed)
 * - T6: Nair has arrived and can be seated; Menon booked at exactly 8:45 PM,
 *   the moment Nair's visit plus cleanup ends (boundary booking)
 * - T5: Sharma at 7:30 PM, so a 4-top at 7:15 PM conflicts there
 * - T8 and T9 both held, so a party of 6 around 7:30 PM has no table
 * - T10: Verma cancelled, so the table is free again
 * - Joshi on T5 tomorrow, which must not clash with tonight's bookings
 * - Three walk-ins: a 2 and a 4 can be seated, a 6 has to wait
 */
export function createSeedState(date: string = todayLocalDate()): AppState {
  const at = (time: string) => combine(date, time);
  const tomorrow = addMinutes(at('12:00'), 24 * 60).slice(0, 10);

  const r = (
    id: string,
    guestName: string,
    partySize: number,
    time: string,
    tableId: string,
    status: Reservation['status'],
    extra: Partial<Reservation> = {},
  ): Reservation => ({
    id,
    guestName,
    partySize,
    start: at(time),
    durationMin: 90,
    tableId,
    status,
    source: 'reservation',
    ...extra,
  });

  const reservations: Reservation[] = [
    r('r-bose', 'Ananya Bose', 2, '18:00', 'T1', 'no_show'),
    r('r-lobo', 'Daniel Lobo', 2, '17:15', 'T2', 'completed', { seatedAt: at('17:15'), completedAt: at('18:45') }),
    r('r-mehta', 'Kavya Mehta', 3, '18:30', 'T4', 'seated', { seatedAt: at('18:30') }),
    r('r-nair', 'Arjun Nair', 4, '19:00', 'T6', 'arrived'),
    r('r-iyer', 'Lakshmi Iyer', 6, '19:00', 'T8', 'booked'),
    r('r-verma', 'Rohan Verma', 2, '19:15', 'T10', 'cancelled'),
    r('r-sharma', 'Priya Sharma', 4, '19:30', 'T5', 'booked'),
    r('r-dsouza', "Neil D'Souza", 5, '19:30', 'T9', 'booked', { durationMin: 120 }),
    r('r-gupta', 'Meera Gupta', 2, '19:45', 'T3', 'booked'),
    r('r-rao', 'Vikram Rao', 2, '20:00', 'T1', 'booked'),
    r('r-menon', 'Sara Menon', 4, '20:45', 'T6', 'booked'),
    r('r-khan', 'Imran Khan', 4, '21:00', 'T7', 'booked'),
    r('r-pillai', 'Asha Pillai', 2, '21:15', 'T2', 'booked'),
    {
      id: 'r-joshi',
      guestName: 'Nikhil Joshi',
      partySize: 4,
      start: combine(tomorrow, '19:30'),
      durationMin: 90,
      tableId: 'T5',
      status: 'booked',
      source: 'reservation',
    },
  ];

  const walkIns: WalkIn[] = [
    { id: 'w-kapoor', guestName: 'Ishaan Kapoor', partySize: 2, arrivedAt: at('18:48'), status: 'waiting' },
    { id: 'w-fernandes', guestName: 'Clara Fernandes', partySize: 4, arrivedAt: at('18:52'), status: 'waiting' },
    { id: 'w-thomas', guestName: 'George Thomas', partySize: 6, arrivedAt: at('18:56'), status: 'waiting' },
  ];

  return {
    version: 1,
    restaurantName: RESTAURANT_NAME,
    serviceTime: at(SEED_SERVICE_TIME),
    tables: TABLES,
    reservations,
    walkIns,
    cleaningTableIds: ['T2'],
  };
}
