import { useMemo, useState } from 'react';
import { CalendarPlus, Clock, Hourglass, Search, UserPlus, Users, X, Lightbulb, CircleExclamationPoint } from 'lucide-react';
import { isLate, suggestWalkIns } from '../domain/scheduling';
import { datePart, formatDate, formatDuration, formatTime, minutesBetween, toMs } from '../domain/time';
import type { AppState, Reservation, ReservationStatus, WalkIn } from '../domain/types';
import { StatusBadge } from './ui';

export interface Handlers {
  onArrive: (id: string) => void;
  onSeat: (id: string) => void;
  onSeatAt: (id: string, tableId: string) => void;
  onComplete: (id: string) => void;
  onCancel: (id: string) => void;
  onNoShow: (id: string) => void;
  onSeatWalkIn: (walkInId: string, tableId: string) => void;
  onRemoveWalkIn: (walkInId: string) => void;
  onMarkReady: (tableId: string) => void;
  onSelectTable: (tableId: string) => void;
  onAddWalkIn: () => void;
  onNewReservation: () => void;
}

type Filter = 'active' | 'closed' | 'all';
const FILTERS: { id: Filter; label: string; statuses: ReservationStatus[] }[] = [
  { id: 'active', label: 'Active', statuses: ['booked', 'arrived', 'seated'] },
  { id: 'closed', label: 'Closed', statuses: ['completed', 'cancelled', 'no_show'] },
  { id: 'all', label: 'All', statuses: ['booked', 'arrived', 'seated', 'completed', 'cancelled', 'no_show'] },
];

export function SearchBox({ id, value, onChange, label }: { id: string; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="search">
      <Search size={16} aria-hidden="true" />
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input id={id} type="search" placeholder="Search name or booking reference" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function ReservationRow({
  r,
  serviceTime,
  flash,
  handlers,
}: {
  r: Reservation;
  serviceTime: string;
  flash: boolean;
  handlers: Handlers;
}) {
  const late = isLate(r, serviceTime);
  const due = r.status === 'booked' && toMs(r.start) <= toMs(serviceTime);
  const closed = r.status === 'completed' || r.status === 'cancelled' || r.status === 'no_show';
  return (
    <li className={`row ${flash ? 'row-flash' : ''} ${closed ? 'row-closed' : ''}`}>
      <div className="row-time">
        <span className="sf-admin-date">{formatDate(r.start)}</span>
        <span className="row-time-main">{formatTime(r.source === 'walk-in' && r.seatedAt ? r.seatedAt : r.start)}</span>
        {late && (
          <span className="late-tag">
            <CircleExclamationPoint size={11} aria-hidden="true" /> Late {formatDuration(minutesBetween(r.start, serviceTime))}
          </span>
        )}
      </div>
      <div className="row-main">
        <p className="row-name">{r.guestName}</p>
        <p className="row-meta">
          <span>
            <Users size={12} aria-hidden="true" /> {r.partySize}
          </span>
          <button type="button" className="table-chip" onClick={() => handlers.onSelectTable(r.tableId)} aria-label={`Show table ${r.tableId} on the floor plan`}>
            {r.tableId}
          </button>
          {r.source === 'walk-in' && <span className="source-tag">Walk-in</span>}
        </p>
        <div className="sf-admin-contact">
          {r.guestEmail && <a href={`mailto:${r.guestEmail}`}>{r.guestEmail}</a>}
          {r.guestPhone && <span>{r.guestPhone}</span>}
          {r.bookingReference && <span className="sf-admin-reference">Ref: {r.bookingReference}</span>}
        </div>
        {r.specialRequest && <p className="sf-admin-request">Request: {r.specialRequest}</p>}
      </div>
      <div className="row-side">
        <StatusBadge status={r.status} />
        <div className="row-actions">
          {r.status === 'booked' && (
            <>
              <button type="button" className="btn btn-small btn-soft" onClick={() => handlers.onArrive(r.id)}>
                Arrive
              </button>
              {due && (
                <button type="button" className="btn btn-small btn-ghost" onClick={() => handlers.onNoShow(r.id)}>
                  No-show
                </button>
              )}
              <button type="button" className="btn btn-small btn-ghost" onClick={() => handlers.onCancel(r.id)}>
                Cancel
              </button>
            </>
          )}
          {r.status === 'arrived' && (
            <>
              <button type="button" className="btn btn-small btn-primary" onClick={() => handlers.onSeat(r.id)}>
                Seat at {r.tableId}
              </button>
              <button type="button" className="btn btn-small btn-ghost" onClick={() => handlers.onCancel(r.id)}>
                Cancel
              </button>
            </>
          )}
          {r.status === 'seated' && (
            <button type="button" className="btn btn-small btn-soft" onClick={() => handlers.onComplete(r.id)}>
              Complete
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

export function ReservationList({
  state,
  handlers,
  flashId,
  idPrefix,
}: {
  state: AppState;
  handlers: Handlers;
  flashId: string | null;
  idPrefix: string;
}) {
  const [filter, setFilter] = useState<Filter>('active');
  const [query, setQuery] = useState('');
  const [day, setDay] = useState(datePart(state.serviceTime));
  const forDay = useMemo(
    () =>
      state.reservations
        .filter((r) => !day || datePart(r.start) === day)
        .sort((a, b) => toMs(a.start) - toMs(b.start) || a.guestName.localeCompare(b.guestName)),
    [state.reservations, day],
  );
  const statuses = FILTERS.find((f) => f.id === filter)!.statuses;
  const q = query.trim().toLowerCase();
  const rows = forDay.filter((r) => statuses.includes(r.status) && (!q || [r.guestName, r.bookingReference, r.guestEmail, r.guestPhone].some(value => value?.toLowerCase().includes(q))));

  return (
    <div className="list-block">
      <div className="list-tools">
        <div className="sf-admin-date-filter">
          <label htmlFor={`${idPrefix}-date`}>Booking date</label>
          <input id={`${idPrefix}-date`} type="date" value={day} onChange={e => setDay(e.target.value)} />
          <button type="button" className="btn btn-secondary" aria-pressed={!day} onClick={() => setDay('')}>All dates</button>
          {!day && <span role="status">Showing every service date</span>}
        </div>
        <SearchBox id={`${idPrefix}-search`} value={query} onChange={setQuery} label="Search reservations by guest name" />
        <div className="segmented" role="group" aria-label="Filter reservations">
          {FILTERS.map((f) => {
            const n = forDay.filter((r) => f.statuses.includes(r.status)).length;
            return (
              <button
                key={f.id}
                type="button"
                className={filter === f.id ? 'is-on' : ''}
                aria-pressed={filter === f.id}
                onClick={() => setFilter(f.id)}
              >
                {f.label} <span className="seg-count">{n}</span>
              </button>
            );
          })}
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="empty">
          <CalendarPlus size={26} aria-hidden="true" />
          <p className="empty-title">{q ? `No reservations match "${query.trim()}"` : 'Nothing here for this service'}</p>
          <p className="empty-text">
            {q ? 'Check the spelling or switch the filter.' : 'New bookings for this date will appear here.'}
          </p>
          {!q && (
            <button type="button" className="btn btn-small btn-primary" onClick={handlers.onNewReservation}>
              New reservation
            </button>
          )}
        </div>
      ) : (
        <ul className="rows" aria-label="Reservations">
          {rows.map((r) => (
            <ReservationRow key={r.id} r={r} serviceTime={state.serviceTime} flash={flashId === r.id} handlers={handlers} />
          ))}
        </ul>
      )}
    </div>
  );
}

function WalkInRow({
  w,
  state,
  suggestion,
  flash,
  handlers,
}: {
  w: WalkIn;
  state: AppState;
  suggestion?: { tableId?: string; reason: string };
  flash: boolean;
  handlers: Handlers;
}) {
  const waited = minutesBetween(w.arrivedAt, state.serviceTime);
  return (
    <li className={`row row-walkin ${flash ? 'row-flash' : ''}`}>
      <div className="row-time">
        <span className="row-time-main">
          <Hourglass size={13} aria-hidden="true" /> {formatDuration(waited)}
        </span>
        <span className="row-time-sub">since {formatTime(w.arrivedAt)}</span>
      </div>
      <div className="row-main">
        <p className="row-name">{w.guestName}</p>
        <p className="row-meta">
          <span>
            <Users size={12} aria-hidden="true" /> Party of {w.partySize}
          </span>
        </p>
        {suggestion && (
          <p className={`suggestion ${suggestion.tableId ? 'is-ok' : 'is-blocked'}`}>
            {suggestion.tableId ? <Lightbulb size={13} aria-hidden="true" /> : <Clock size={13} aria-hidden="true" />}
            <span>{suggestion.reason}</span>
          </p>
        )}
      </div>
      <div className="row-side">
        <div className="row-actions">
          {suggestion?.tableId && (
            <button type="button" className="btn btn-small btn-primary" onClick={() => handlers.onSeatWalkIn(w.id, suggestion.tableId!)}>
              Seat at {suggestion.tableId}
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => handlers.onRemoveWalkIn(w.id)}
            aria-label={`Remove ${w.guestName} from the waitlist`}
            title="Remove from waitlist"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </li>
  );
}

export function Waitlist({
  state,
  handlers,
  flashId,
  idPrefix,
}: {
  state: AppState;
  handlers: Handlers;
  flashId: string | null;
  idPrefix: string;
}) {
  const [query, setQuery] = useState('');
  const suggestions = useMemo(() => suggestWalkIns(state), [state]);
  const waiting = state.walkIns
    .filter((w) => w.status === 'waiting')
    .sort((a, b) => toMs(a.arrivedAt) - toMs(b.arrivedAt));
  const q = query.trim().toLowerCase();
  const rows = waiting.filter((w) => !q || w.guestName.toLowerCase().includes(q));

  return (
    <div className="list-block">
      <div className="list-tools">
        <SearchBox id={`${idPrefix}-wsearch`} value={query} onChange={setQuery} label="Search waitlist by guest name" />
        <p className="list-note">Oldest party first. Suggestions only use tables that are ready and clear of bookings.</p>
      </div>
      {rows.length === 0 ? (
        <div className="empty">
          <Hourglass size={26} aria-hidden="true" />
          <p className="empty-title">{q ? `No one called "${query.trim()}" is waiting` : 'No one is waiting'}</p>
          <p className="empty-text">{q ? 'Check the spelling.' : 'Add guests who arrive without a booking.'}</p>
          {!q && (
            <button type="button" className="btn btn-small btn-primary" onClick={handlers.onAddWalkIn}>
              <UserPlus size={15} aria-hidden="true" /> Add walk-in
            </button>
          )}
        </div>
      ) : (
        <ul className="rows" aria-label="Waitlist">
          {rows.map((w) => (
            <WalkInRow
              key={w.id}
              w={w}
              state={state}
              suggestion={suggestions[w.id] && { tableId: suggestions[w.id].table?.id, reason: suggestions[w.id].reason }}
              flash={flashId === w.id}
              handlers={handlers}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
