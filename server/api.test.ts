/**
 * Integration tests: real Express app + real SQLite file in a temp directory,
 * driven over HTTP. The demo seed runs on a fixed date with the server clock at
 * 7:00 PM IST, so every scenario is deterministic.
 */
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { seedDemo } from './seed.ts';
import { SeatFlowService } from './service.ts';
import { localToMs } from './time.ts';

const DATE = '2027-01-15';
const TOMORROW = '2027-01-16';
const DAY_AFTER = '2027-01-17';
const at = (time: string, date = DATE) => `${date}T${time}`;

type Json = Record<string, any>;

async function boot(file: string, opts: { seed?: boolean; busyTimeoutMs?: number } = {}) {
  const db = openDb(file, { busyTimeoutMs: opts.busyTimeoutMs });
  if (opts.seed) {
    seedDemo(db, DATE);
    // These scenarios are written against the 10-table ground floor. Extra demo
    // tables (the bookable upper floor) would change which table "fits".
    db.exec(`DELETE FROM tables WHERE floor = 'upper'`);
  }
  const server = createApp(new SeatFlowService(db, { demoMode: true })).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  // Staff routes require an admin session; demo mode provisions a local demo admin.
  const signin = await fetch(`${base}/auth/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@seatflow.local', password: 'SeatFlowDemo!2026' }),
  });
  const cookie = (signin.headers.get('set-cookie') ?? '').split(';')[0];
  const call = async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { Cookie: cookie };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Json };
  };
  const close = () => new Promise<void>((resolve) => server.close(() => (db.close(), resolve())));
  return { db, call, close };
}

let dir: string;
let file: string;
let app: Awaited<ReturnType<typeof boot>>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'seatflow-test-'));
  file = join(dir, 'test.db');
  app = await boot(file, { seed: true });
});

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const book = (over: Json) =>
  app.call('POST', '/reservations', { guestName: 'Test Guest', partySize: 2, startAt: at('20:00'), durationMinutes: 90, ...over });
const transition = (id: string, to: string, tableId?: string) =>
  app.call('POST', `/reservations/${id}/transition`, { to, tableId });

describe('scheduling', () => {
  it('1. rejects an overlapping booking on the same table', async () => {
    expect((await book({ tableId: 'T10', startAt: at('20:00') })).status).toBe(201);
    // 20:00 + 90 min + 15 min cleanup holds T10 until 21:45.
    const clash = await book({ tableId: 'T10', startAt: at('21:30') });
    expect(clash.status).toBe(409);
    expect(clash.body.error).toMatchObject({ code: 'TABLE_UNAVAILABLE', field: 'tableId' });
    expect(clash.body.error.message).toContain('T10');
    // Seeded: Khan holds T7 from 21:00, so a 19:30 visit (held to 21:15) overlaps.
    expect((await book({ tableId: 'T7', partySize: 4, startAt: at('19:30') })).status).toBe(409);
  });

  it('2. accepts a booking that starts exactly when cleanup ends', async () => {
    // 20:00 + 60 min + 15 min cleanup holds T10 until 21:15.
    expect((await book({ tableId: 'T10', startAt: at('20:00'), durationMinutes: 60 })).status).toBe(201);
    expect((await book({ tableId: 'T10', startAt: at('21:14') })).status).toBe(409);
    const boundary = await book({ tableId: 'T10', startAt: at('21:15') });
    expect(boundary.status).toBe(201);
    expect(boundary.body.reservation.blockedUntil).toBe('2027-01-15T23:00:00+05:30');
    // A 19:15 visit on T7 is held until exactly 21:00, when Khan's booking starts.
    expect((await book({ tableId: 'T7', partySize: 4, startAt: at('19:15') })).status).toBe(201);
  });

  it('3. recommends the smallest suitable table, ties broken by table number', async () => {
    const two = (await app.call('GET', `/availability?startAt=${at('13:00')}&partySize=2`)).body;
    expect(two.recommendedTableId).toBe('T1');
    expect(two.alternatives.slice(0, 3)).toEqual(['T2', 'T3', 'T10']);
    const three = (await app.call('GET', `/availability?startAt=${at('13:00')}&partySize=3`)).body;
    expect(three.recommendedTableId).toBe('T4');
    // At 8 PM every 2-top but T10 is held, so T10 is chosen over any 4-top.
    const busy = (await app.call('GET', `/availability?startAt=${at('20:00')}&partySize=2`)).body;
    expect(busy.recommendedTableId).toBe('T10');
    expect(busy.explanation).toContain('T10 seats 2');
    // Auto-assignment at save time uses the same rule.
    expect((await book({ startAt: at('20:00') })).body.reservation.tableId).toBe('T10');
    // Nothing fits: explicit unavailable result.
    const none = (await app.call('GET', `/availability?startAt=${at('19:30')}&partySize=6`)).body;
    expect(none).toMatchObject({ available: false, recommendedTableId: null });
    expect((await book({ partySize: 6, startAt: at('19:30') })).body.error.code).toBe('NO_TABLE_AVAILABLE');
  });

  it('4. does not create conflicts across different dates', async () => {
    expect((await book({ tableId: 'T10', startAt: at('20:00') })).status).toBe(201);
    expect((await book({ tableId: 'T10', startAt: at('20:00', TOMORROW) })).status).toBe(201);
    // Seeded Joshi holds T5 tomorrow at 19:30, but not the day after.
    expect((await book({ tableId: 'T5', partySize: 4, startAt: at('19:30', TOMORROW) })).status).toBe(409);
    expect((await book({ tableId: 'T5', partySize: 4, startAt: at('19:30', DAY_AFTER) })).status).toBe(201);
  });

  it('5. cancellation releases the table for that time', async () => {
    const first = await book({ tableId: 'T10' });
    expect((await book({ tableId: 'T10' })).status).toBe(409);
    expect((await transition(first.body.reservation.id, 'cancelled')).status).toBe(200);
    expect((await book({ tableId: 'T10' })).status).toBe(201);
  });

  it('validates input and opening hours', async () => {
    expect((await book({ guestName: '   ' })).body.error).toMatchObject({ code: 'INVALID_GUEST_NAME', field: 'guestName' });
    expect((await book({ partySize: 0 })).status).toBe(400);
    expect((await book({ partySize: 2.5 })).status).toBe(400);
    expect((await book({ startAt: 'tomorrow' })).body.error.field).toBe('startAt');
    expect((await book({ startAt: at('18:00') })).body.error.code).toBe('START_IN_PAST');
    expect((await book({ startAt: at('22:00') })).body.error.code).toBe('OUTSIDE_OPENING_HOURS');
    expect((await book({ tableId: 'T99' })).body.error.code).toBe('UNKNOWN_TABLE');
    expect((await book({ tableId: 'T10', partySize: 4 })).body.error.code).toBe('TABLE_TOO_SMALL');
    // The dining period ends at closing (23:00); only cleanup runs past it.
    expect((await book({ tableId: 'T10', startAt: at('21:30', TOMORROW) })).status).toBe(201);
  });
});

describe('lifecycle', () => {
  it('6. rejects invalid state transitions', async () => {
    const skip = await transition('r-sharma', 'completed');
    expect(skip.status).toBe(409);
    expect(skip.body.error.code).toBe('INVALID_TRANSITION');
    expect((await transition('r-sharma', 'seated')).body.error.message).toContain('arrived');
    expect((await transition('r-lobo', 'cancelled')).status).toBe(409);
    expect((await transition('r-mehta', 'no_show')).status).toBe(409);
    expect((await transition('r-sharma', 'teleported')).status).toBe(400);
    expect((await transition('r-nobody', 'arrived')).status).toBe(404);
  });

  it('7. never seats a party at an occupied or cleaning table', async () => {
    const occupied = await transition('r-nair', 'seated', 'T4');
    expect(occupied.status).toBe(409);
    expect(occupied.body.error.code).toBe('TABLE_OCCUPIED');
    expect((await app.call('POST', '/waitlist/w-kapoor/seat', { tableId: 'T4' })).body.error.code).toBe('TABLE_OCCUPIED');
    expect((await app.call('POST', '/waitlist/w-kapoor/seat', { tableId: 'T2' })).body.error.code).toBe('TABLE_CLEANING');
    // Nair's own table is fine; the actual seating time becomes the blocking window.
    const seated = await transition('r-nair', 'seated');
    expect(seated.status).toBe(200);
    expect(seated.body.reservation).toMatchObject({ status: 'seated', seatedAt: '2027-01-15T19:00:00+05:30' });
    expect((await transition('r-menon', 'arrived')).status).toBe(200);
    expect((await transition('r-menon', 'seated', 'T6')).body.error.code).toBe('TABLE_OCCUPIED');
  });

  it('8. walk-ins cannot overlap upcoming reservations, and are seated once', async () => {
    // Rao is booked on T1 at 20:00; a 90-minute walk-in from 19:00 would run into it.
    const t1 = await app.call('POST', '/waitlist/w-kapoor/seat', { tableId: 'T1' });
    expect(t1.status).toBe(409);
    expect(t1.body.error.code).toBe('TABLE_RESERVED');
    expect(t1.body.error.message).toContain('Vikram Rao');
    const ok = await app.call('POST', '/waitlist/w-kapoor/seat', { tableId: 'T10' });
    expect(ok.status).toBe(201);
    expect(ok.body.reservation).toMatchObject({ source: 'walk-in', status: 'seated', tableId: 'T10' });
    expect((await app.call('POST', '/waitlist/w-kapoor/seat', { tableId: 'T3' })).body.error.code).toBe('WAITLIST_NOT_WAITING');
    const tables = (await app.call('GET', '/tables')).body.tables as Json[];
    expect(tables.find((t) => t.id === 'T10')?.status).toBe('occupied');
    // The seated walk-in now blocks T10 for new bookings too.
    expect((await book({ tableId: 'T10', startAt: at('20:00') })).status).toBe(409);
  });

  it('lists the waitlist oldest first with suggestions for the oldest party that fits', async () => {
    await app.call('POST', '/waitlist', { guestName: 'Late Pair', partySize: 2, arrivedAt: '18:59' });
    const entries = (await app.call('GET', '/waitlist')).body.entries as Json[];
    expect(entries.map((e) => e.guestName)).toEqual(['Ishaan Kapoor', 'Clara Fernandes', 'George Thomas', 'Late Pair']);
    expect(entries[0].suggestion.tableId).toBe('T10');
    // T10 is the only free 2-top, and Kapoor waited longer.
    expect(entries[3].suggestion.tableId).toBeNull();
    expect((await app.call('POST', '/waitlist', { guestName: 'Future', partySize: 2, arrivedAt: '19:30' })).status).toBe(400);
  });

  it('10. completing a visit leaves the table cleaning until it is marked ready', async () => {
    const done = await transition('r-mehta', 'completed');
    expect(done.status).toBe(200);
    let t4 = ((await app.call('GET', '/tables')).body.tables as Json[]).find((t) => t.id === 'T4');
    expect(t4?.status).toBe('cleaning');
    expect((await transition('r-nair', 'seated', 'T4')).body.error.code).toBe('TABLE_CLEANING');
    expect((await app.call('POST', '/tables/T4/ready')).status).toBe(200);
    expect((await app.call('POST', '/tables/T4/ready')).status).toBe(409);
    const seated = await transition('r-nair', 'seated', 'T4');
    expect(seated.status).toBe(200);
    t4 = ((await app.call('GET', '/tables')).body.tables as Json[]).find((t) => t.id === 'T4');
    expect(t4?.status).toBe('occupied');
  });
});

describe('concurrency and persistence', () => {
  it('9. two competing bookings for the same slot: one succeeds, one conflicts', async () => {
    const results = await Promise.all([book({ tableId: 'T10', guestName: 'A' }), book({ tableId: 'T10', guestName: 'B' })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);

    // Same race across two separate connections/processes sharing the database file.
    const other = await boot(file);
    try {
      const race = await Promise.all([
        book({ tableId: 'T1', startAt: at('13:00', TOMORROW) }),
        other.call('POST', '/reservations', { guestName: 'C', partySize: 2, startAt: at('13:00', TOMORROW), tableId: 'T1' }),
      ]);
      expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
    } finally {
      await other.close();
    }
  });

  it('answers 503 (and keeps running) when another writer holds the lock', async () => {
    const contender = await boot(file, { busyTimeoutMs: 50 });
    app.db.exec('BEGIN IMMEDIATE');
    try {
      const res = await contender.call('POST', '/reservations', { guestName: 'D', partySize: 2, startAt: at('13:00', TOMORROW) });
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('DATABASE_BUSY');
    } finally {
      app.db.exec('ROLLBACK');
    }
    expect((await contender.call('GET', '/health')).status).toBe(200);
    expect((await contender.call('POST', '/reservations', { guestName: 'D', partySize: 2, startAt: at('13:00', TOMORROW) })).status).toBe(201);
    await contender.close();
  });

  it('11. data survives an application restart', async () => {
    const created = await book({ tableId: 'T10', guestName: 'Persistent Guest' });
    await transition('r-mehta', 'completed');
    await app.close();
    app = await boot(file); // same file, no seeding
    const list = (await app.call('GET', `/reservations?date=${DATE}`)).body.reservations as Json[];
    expect(list.find((r) => r.id === created.body.reservation.id)?.guestName).toBe('Persistent Guest');
    expect(list.find((r) => r.id === 'r-mehta')?.status).toBe('completed');
    const t4 = ((await app.call('GET', '/tables')).body.tables as Json[]).find((t) => t.id === 'T4');
    expect(t4?.status).toBe('cleaning');
  });
});

describe('api contract', () => {
  it('serializes timestamps with the restaurant offset and returns structured errors', async () => {
    const state = (await app.call('GET', '/state')).body;
    expect(state.settings).toMatchObject({ timezone: 'Asia/Kolkata', now: '2027-01-15T19:00:00+05:30', demoMode: true });
    expect(localToMs('2027-01-15T19:00', 'Asia/Kolkata')).toBe(Date.parse('2027-01-15T19:00:00+05:30'));
    expect((await app.call('GET', '/nope')).body.error.code).toBe('NOT_FOUND');
    expect((await app.call('GET', '/reservations?date=2027-02-30')).status).toBe(400);
    const clock = await app.call('PUT', '/demo/clock', { now: at('20:00') });
    expect(clock.body.now).toBe('2027-01-15T20:00:00+05:30');
  });
});
