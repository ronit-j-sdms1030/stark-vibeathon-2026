/**
 * Time handling. The database stores every instant as UTC epoch milliseconds.
 * Wall-clock values ("YYYY-MM-DDTHH:mm") are always interpreted in the
 * restaurant's IANA time zone (Asia/Kolkata), never the server's.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallParts(ms: number, tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(ms))) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

/** Offset of the zone from UTC at this instant, in minutes (IST: +330). */
export function offsetMinutes(ms: number, tz: string): number {
  const p = wallParts(ms, tz);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "YYYY-MM-DDTHH:mm" wall clock in the zone. */
export function msToLocal(ms: number, tz: string): string {
  const p = wallParts(ms, tz);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

/** Wall clock in the zone to epoch ms. Returns NaN for impossible dates such as Feb 30. */
export function localToMs(local: string, tz: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return NaN;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let ms = guess - offsetMinutes(guess, tz) * 60_000;
  const second = guess - offsetMinutes(ms, tz) * 60_000;
  if (second !== ms) ms = second;
  return msToLocal(ms, tz) === local ? ms : NaN;
}

/** API serialization: ISO 8601 with the restaurant's explicit offset, e.g. 2026-12-11T19:00:00+05:30. */
export function toApiTime(ms: number, tz: string): string;
export function toApiTime(ms: number | null, tz: string): string | null;
export function toApiTime(ms: number | null, tz: string): string | null {
  if (ms === null) return null;
  const off = offsetMinutes(ms, tz);
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${msToLocal(ms, tz)}:${pad(wallParts(ms, tz).s)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * Accepts ISO 8601 with Z or an offset, or a plain wall-clock "YYYY-MM-DDTHH:mm"
 * which is read in the restaurant zone. Returns NaN when invalid.
 */
export function parseTimestamp(value: unknown, tz: string): number {
  if (typeof value !== 'string' || !TIMESTAMP_RE.test(value)) return NaN;
  if (/(Z|[+-]\d{2}:\d{2})$/.test(value)) return Date.parse(value);
  return localToMs(value.slice(0, 16), tz);
}

/** Minutes after local midnight. */
export function minuteOfDay(ms: number, tz: string): number {
  const p = wallParts(ms, tz);
  return p.h * 60 + p.mi;
}

export function localDate(ms: number, tz: string): string {
  return msToLocal(ms, tz).slice(0, 10);
}

/** "7:30 PM" in the zone. */
export function formatTime(ms: number, tz: string): string {
  const p = wallParts(ms, tz);
  const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
  return `${h12}:${pad(p.mi)} ${p.h >= 12 ? 'PM' : 'AM'}`;
}

export function formatMinuteOfDay(min: number): string {
  const h = Math.floor(min / 60) % 24;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad(min % 60)} ${h >= 12 ? 'PM' : 'AM'}`;
}

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
