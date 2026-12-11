import { writeTx, type DB } from './db.ts';
import { UPPER_TABLES } from './layout.ts';
import { DAY, MINUTE, localDate, localToMs } from './time.ts';

export const TIMEZONE = 'Asia/Kolkata';
const CLEANUP = 15;

const TABLES = [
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
 * Replaces all data with a synthetic 7:00 PM dinner service on `date`
 * (default: today in the restaurant's zone). Repeatable and internally
 * consistent: T4 is occupied by the one seated party, T2 is being cleaned
 * after a completed visit, everything else is ready.
 *
 * - T6: Nair arrived for 7:00 PM; Menon booked at exactly 8:45 PM, the moment
 *   Nair's 90-minute visit plus 15-minute cleanup ends (boundary booking).
 * - T5: Sharma at 7:30 PM, so a 4-top at 7:15 PM conflicts there.
 * - T8 and T9 both held, so a party of 6 around 7:30 PM has no table.
 * - T10: Verma cancelled, so the table is free again.
 * - Joshi on T5 tomorrow, which must not clash with tonight's bookings.
 * - Three walk-ins waiting: a 2 and a 4 can be seated, a 6 has to wait.
 */
export function seedDemo(db: DB, date: string = localDate(Date.now(), TIMEZONE)): void {
  const at = (time: string, day = date) => localToMs(`${day}T${time}`, TIMEZONE);
  const tomorrow = localDate(at('12:00') + DAY, TIMEZONE);
  const created = at('11:00');

  writeTx(db, () => {
    db.exec('DELETE FROM waitlist; DELETE FROM reservations; DELETE FROM tables; DELETE FROM settings;');
    db.prepare(
      `INSERT INTO settings (id, name, timezone, open_minute, close_minute, default_duration_min, default_cleanup_min, demo_clock_ms)
       VALUES (1, 'The Olive Room', ?, ?, ?, 90, ?, ?)`,
    ).run(TIMEZONE, 12 * 60, 23 * 60, CLEANUP, at('19:00'));

    const physical: Record<string, string> = { T4: 'occupied', T2: 'cleaning' };
    const insertTable = db.prepare(
      'INSERT INTO tables (id, capacity, zone, shape, x, y, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const t of TABLES) insertTable.run(t.id, t.capacity, t.zone, t.shape, t.x, t.y, physical[t.id] ?? 'ready', created);
    const insertUpper = db.prepare("INSERT INTO tables (id,capacity,zone,shape,x,y,floor,enabled,status,updated_at) VALUES (?,?,?,?,?,?,?,1,'ready',?)");
    for (const t of UPPER_TABLES) insertUpper.run(t.id,t.capacity,t.zone,t.shape,t.x,t.y,t.floor,created);
    db.prepare('INSERT OR IGNORE INTO layout_migrations VALUES (?)').run('bookable-upper-v1');

    const insertRes = db.prepare(
      `INSERT INTO reservations
        (id, guest_name, party_size, table_id, source, start_at, duration_min, cleanup_min,
         block_start, block_end, status, arrived_at, seated_at, completed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'reservation', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const r = (
      id: string,
      name: string,
      party: number,
      start: number,
      tableId: string,
      status: string,
      extra: { duration?: number; arrived?: number; seated?: number; completed?: number } = {},
    ) => {
      const duration = extra.duration ?? 90;
      const blockStart = extra.seated ?? start;
      insertRes.run(
        id, name, party, tableId, start, duration, CLEANUP,
        blockStart, blockStart + (duration + CLEANUP) * MINUTE, status,
        extra.arrived ?? extra.seated ?? null, extra.seated ?? null, extra.completed ?? null,
        created, extra.completed ?? extra.seated ?? extra.arrived ?? created,
      );
    };

    r('r-bose', 'Ananya Bose', 2, at('18:00'), 'T1', 'no_show');
    r('r-lobo', 'Daniel Lobo', 2, at('17:15'), 'T2', 'completed', { seated: at('17:15'), completed: at('18:45') });
    r('r-mehta', 'Kavya Mehta', 3, at('18:30'), 'T4', 'seated', { seated: at('18:30') });
    r('r-nair', 'Arjun Nair', 4, at('19:00'), 'T6', 'arrived', { arrived: at('18:57') });
    r('r-iyer', 'Lakshmi Iyer', 6, at('19:00'), 'T8', 'booked');
    r('r-verma', 'Rohan Verma', 2, at('19:15'), 'T10', 'cancelled');
    r('r-sharma', 'Priya Sharma', 4, at('19:30'), 'T5', 'booked');
    r('r-dsouza', "Neil D'Souza", 5, at('19:30'), 'T9', 'booked', { duration: 120 });
    r('r-gupta', 'Meera Gupta', 2, at('19:45'), 'T3', 'booked');
    r('r-rao', 'Vikram Rao', 2, at('20:00'), 'T1', 'booked');
    r('r-menon', 'Sara Menon', 4, at('20:45'), 'T6', 'booked');
    r('r-khan', 'Imran Khan', 4, at('21:00'), 'T7', 'booked');
    r('r-pillai', 'Asha Pillai', 2, at('21:15'), 'T2', 'booked');
    r('r-joshi', 'Nikhil Joshi', 4, at('19:30', tomorrow), 'T5', 'booked');

    const insertWait = db.prepare(
      `INSERT INTO waitlist (id, guest_name, party_size, arrived_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'waiting', ?, ?)`,
    );
    for (const [id, name, party, time] of [
      ['w-kapoor', 'Ishaan Kapoor', 2, '18:48'],
      ['w-fernandes', 'Clara Fernandes', 4, '18:52'],
      ['w-thomas', 'George Thomas', 6, '18:56'],
    ] as const) {
      insertWait.run(id, name, party, at(time), at(time), at(time));
    }
  });
}
