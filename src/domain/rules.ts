import type { ReservationStatus } from './types';

export const RESTAURANT_NAME = 'The Olive Room';
export const DEFAULT_DURATION_MIN = 90;
export const CLEANUP_BUFFER_MIN = 15;
export const DURATION_OPTIONS = [60, 90, 120, 150];

/** Opening hours as minutes after midnight: 12:00 to 23:00. */
export const OPEN_MIN = 12 * 60;
export const CLOSE_MIN = 23 * 60;
export const HOURS_LABEL = '12:00 PM to 11:00 PM';

/** A booked party this many minutes past their start time is flagged late. */
export const LATE_AFTER_MIN = 15;

/** Only these statuses hold a table for allocation. */
export const BLOCKING_STATUSES: ReservationStatus[] = ['booked', 'arrived', 'seated'];

export const ALLOWED_TRANSITIONS: Record<ReservationStatus, ReservationStatus[]> = {
  booked: ['arrived', 'cancelled', 'no_show'],
  arrived: ['seated', 'cancelled'],
  seated: ['completed'],
  completed: [],
  cancelled: [],
  no_show: [],
};

export const STATUS_LABEL: Record<ReservationStatus, string> = {
  booked: 'Booked',
  arrived: 'Arrived',
  seated: 'Seated',
  completed: 'Completed',
  cancelled: 'Cancelled',
  no_show: 'No-show',
};

export function canTransition(from: ReservationStatus, to: ReservationStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}
