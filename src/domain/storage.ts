import type { AppState } from './types';

export const STORAGE_KEY = 'seatflow.state.v1';

type ReadStore = Pick<Storage, 'getItem'>;
type WriteStore = Pick<Storage, 'setItem'>;

function looksValid(value: unknown): value is AppState {
  const s = value as AppState;
  return (
    !!s &&
    s.version === 1 &&
    typeof s.serviceTime === 'string' &&
    Array.isArray(s.tables) &&
    Array.isArray(s.reservations) &&
    Array.isArray(s.walkIns) &&
    Array.isArray(s.cleaningTableIds)
  );
}

/** Returns null when nothing usable is stored, so the caller can seed demo data. */
export function loadState(store: ReadStore | undefined): AppState | null {
  if (!store) return null;
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return looksValid(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveState(store: WriteStore | undefined, state: AppState): boolean {
  if (!store) return false;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
