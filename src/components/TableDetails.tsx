import { CalendarClock, CircleCheck, CircleX, Footprints, Navigation, Users, X } from 'lucide-react';
import { CLEANUP_BUFFER_MIN, DEFAULT_DURATION_MIN } from '../domain/rules';
import {
  bookingWindow,
  checkSeating,
  heldUntil,
  physicalStatus,
  seatedPartyAt,
  upcomingForTable,
} from '../domain/scheduling';
import { formatTime, toMs } from '../domain/time';
import type { AppState } from '../domain/types';
import { formatMetres, routeTo } from '../domain/wayfinding';
import { PHYSICAL_ICON, PHYSICAL_LABEL } from './FloorPlan';
import type { Handlers } from './ServiceLists';
import { StatusBadge } from './ui';

export function TableDetails({
  state,
  tableId,
  handlers,
  onClose,
}: {
  state: AppState;
  tableId: string;
  handlers: Handlers;
  onClose: () => void;
}) {
  const table = state.tables.find((t) => t.id === tableId);
  if (!table) return null;
  const status = physicalStatus(state, tableId);
  const StatusIcon = PHYSICAL_ICON[status];
  const party = seatedPartyAt(state, tableId);
  const window = bookingWindow(state, tableId);
  const upcoming = upcomingForTable(state, tableId);
  const route = table.floor === 'upper' ? null : routeTo(state.tables.filter(t=>t.floor!=='upper'), tableId);

  const arrivedHere = state.reservations
    .filter((r) => r.status === 'arrived' && checkSeating(state, tableId, r.partySize, r.durationMin, r.id).ok)
    .sort((a, b) => toMs(a.start) - toMs(b.start));
  const walkInsHere = state.walkIns
    .filter((w) => w.status === 'waiting' && checkSeating(state, tableId, w.partySize).ok)
    .sort((a, b) => toMs(a.arrivedAt) - toMs(b.arrivedAt));

  return (
    <section className="panel details-panel" aria-labelledby="details-title">
      <div className="details-head">
        <div>
          <p className="eyebrow">{table.floor==='upper'?'Upper floor':'Ground floor'} · {table.zone}</p>
          <h2 id="details-title">Table {table.id}</h2>
          <p className="details-cap">
            <Users size={14} aria-hidden="true" /> Seats {table.capacity}
          </p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close table details">
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className={`details-block phys-${status}`}>
        <p className="block-label">Right now</p>
        <p className="phys-line">
          <StatusIcon size={16} aria-hidden="true" /> <strong>{PHYSICAL_LABEL[status]}</strong>
        </p>
        {status === 'occupied' && party && (
          <div className="current-party">
            <p>
              <strong>{party.guestName}</strong> · party of {party.partySize}
            </p>
            <p className="muted">
              Seated {formatTime(party.seatedAt ?? party.start)} · held until {formatTime(heldUntil(party))} incl.{' '}
              {CLEANUP_BUFFER_MIN}-min cleanup
            </p>
            <button type="button" className="btn btn-soft" onClick={() => handlers.onComplete(party.id)}>
              Complete visit
            </button>
          </div>
        )}
        {status === 'cleaning' && (
          <div className="current-party">
            <p className="muted">The last party has left. Mark the table ready once it's reset.</p>
            <button type="button" className="btn btn-primary" onClick={() => handlers.onMarkReady(tableId)}>
              <CircleCheck size={16} aria-hidden="true" /> Mark ready
            </button>
          </div>
        )}
        {status === 'ready' && (
          <div className="current-party">
            {arrivedHere.length + walkInsHere.length === 0 ? (
              <p className="muted">No arrived or waiting party can sit here right now without clashing with a booking.</p>
            ) : (
              <>
                <p className="muted">Can be seated here now:</p>
                <ul className="seat-here">
                  {arrivedHere.map((r) => (
                    <li key={r.id}>
                      <button type="button" className="btn btn-small btn-primary" onClick={() => handlers.onSeatAt(r.id, tableId)}>
                        Seat {r.guestName} ({r.partySize})
                      </button>
                      <span className="muted">arrived booking</span>
                    </li>
                  ))}
                  {walkInsHere.map((w) => (
                    <li key={w.id}>
                      <button type="button" className="btn btn-small btn-primary" onClick={() => handlers.onSeatWalkIn(w.id, tableId)}>
                        Seat {w.guestName} ({w.partySize})
                      </button>
                      <span className="muted">walk-in</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>

      <div className="details-block">
        <p className="block-label">
          <Navigation size={13} aria-hidden="true" /> Directions from the entrance
        </p>
        {route ? (
          <>
            <p className="phys-line">
              <Footprints size={16} aria-hidden="true" /> <strong>About {formatMetres(route.distance)} on foot</strong>
              <span className="muted"> · route shown on the map</span>
            </p>
            <ol className="directions">
              {route.steps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </>
        ) : table.floor === 'upper' ? (
          <p className="muted">Upper floor: take the outside staircase on the left of the building, then find {table.id} upstairs.</p>
        ) : (
          <p className="muted">No clear walking route from the entrance to this table.</p>
        )}
      </div>

      <div className={`details-block ${window.free ? 'window-free' : 'window-held'}`}>
        <p className="block-label">
          Booking window · {DEFAULT_DURATION_MIN} min from {formatTime(state.serviceTime)}
        </p>
        <p className="phys-line">
          {window.free ? <CircleCheck size={16} aria-hidden="true" /> : <CircleX size={16} aria-hidden="true" />}
          <strong>{window.free ? 'Fits the window' : 'Doesn’t fit the window'}</strong>
        </p>
        <p className="muted">{window.detail}</p>
      </div>

      <div className="details-block">
        <p className="block-label">
          <CalendarClock size={13} aria-hidden="true" /> Upcoming this service
        </p>
        {upcoming.length === 0 ? (
          <p className="muted">No more bookings on this table.</p>
        ) : (
          <ul className="upcoming">
            {upcoming.map((r) => (
              <li key={r.id}>
                <span className="up-time">{formatTime(r.start)}</span>
                <span className="up-name">
                  {r.guestName} <span className="muted">({r.partySize})</span>
                </span>
                <StatusBadge status={r.status} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
