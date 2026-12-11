/**
 * All times are local wall-clock strings ("YYYY-MM-DDTHH:mm") converted to
 * epoch milliseconds with the local-time Date constructor. Comparisons always
 * use full date + time, so bookings on different dates can never collide.
 */

const pad = (n: number) => String(n).padStart(2, '0');

export function toMs(local: string): number {
  const [date, time = '00:00'] = local.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  return new Date(y, m - 1, d, h, min).getTime();
}

export function fromMs(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const combine = (date: string, time: string) => `${date}T${time}`;
export const datePart = (local: string) => local.slice(0, 10);
export const timePart = (local: string) => local.slice(11, 16);

export function addMinutes(local: string, minutes: number): string {
  return fromMs(toMs(local) + minutes * 60_000);
}

export function minutesBetween(from: string, to: string): number {
  return Math.round((toMs(to) - toMs(from)) / 60_000);
}

export function minutesOfDay(local: string): number {
  const [h, m] = timePart(local).split(':').map(Number);
  return h * 60 + m;
}

export function todayLocalDate(): string {
  return datePart(fromMs(Date.now()));
}

/** "7:30 PM" */
export function formatTime(local: string): string {
  const [h, m] = timePart(local).split(':').map(Number);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad(m)} ${suffix}`;
}

/** "Fri, 11 Dec" */
export function formatDate(local: string): string {
  const d = new Date(toMs(local.length === 10 ? `${local}T12:00` : local));
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

/** "12 min", "1 h 05 min" */
export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${Math.max(0, minutes)} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${pad(m)} min`;
}
