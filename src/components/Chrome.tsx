import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Hourglass,
  LayoutDashboard,
  Plus,
  RotateCcw,
  Sparkles,
  UserPlus,
  Users,
  Utensils,
  CalendarCheck,
} from 'lucide-react';
import { summarize } from '../domain/scheduling';
import { addMinutes, combine, datePart, formatDuration, formatTime, timePart } from '../domain/time';
import type { AppState } from '../domain/types';
import { SeatFlowLogo } from './ui';

export type View = 'overview' | 'reservations' | 'waitlist' | 'layout' | 'calendar';

export function Sidebar({
  view,
  onView,
  reservationCount,
  waitingCount,
  onReset,
}: {
  view: View;
  onView: (v: View) => void;
  reservationCount: number;
  waitingCount: number;
  onReset: () => void;
}) {
  const items: { id: View; label: string; mobileLabel: string; Icon: typeof CalendarDays; count?: number }[] = [
    { id: 'overview', label: 'Overview', mobileLabel: 'Floor plan', Icon: LayoutDashboard },
    { id: 'reservations', label: 'Reservations', mobileLabel: 'Reservations', Icon: CalendarDays, count: reservationCount },
    { id: 'waitlist', label: 'Waitlist', mobileLabel: 'Waitlist', Icon: Hourglass, count: waitingCount },
    { id: 'calendar', label: 'Calendar & load', mobileLabel: 'Calendar', Icon: CalendarCheck },
    { id: 'layout', label: 'Layout & seats', mobileLabel: 'Layout', Icon: Utensils },
  ];
  return (
    <nav className="sidebar" aria-label="Main">
      <div className="brand">
        <SeatFlowLogo />
        <span className="brand-name">SeatFlow</span>
      </div>
      <ul className="nav-list">
        {items.map(({ id, label, mobileLabel, Icon, count }) => (
          <li key={id}>
            <button
              type="button"
              className={`nav-item ${view === id ? 'is-active' : ''}`}
              aria-current={view === id ? 'page' : undefined}
              onClick={() => onView(id)}
              title={label}
            >
              <Icon size={19} aria-hidden="true" />
              <span className="nav-label nav-label-desktop">{label}</span>
              <span className="nav-label nav-label-mobile">{mobileLabel}</span>
              {count !== undefined && count > 0 && <span className="nav-count">{count}</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="sidebar-foot">
        <button type="button" className="nav-item nav-reset" onClick={onReset} title="Reset demo data">
          <RotateCcw size={17} aria-hidden="true" />
          <span className="nav-label nav-label-desktop">Reset demo</span>
        </button>
      </div>
    </nav>
  );
}

export function Toolbar({
  state,
  onServiceTime,
  onNewReservation,
  onAddWalkIn,
  onReset,
}: {
  state: AppState;
  onServiceTime: (local: string) => void;
  onNewReservation: () => void;
  onAddWalkIn: () => void;
  onReset: () => void;
}) {
  const date = datePart(state.serviceTime);
  const time = timePart(state.serviceTime);
  return (
    <header className="toolbar">
      <div className="toolbar-title">
        <div className="mobile-brand">
          <SeatFlowLogo size={26} />
        </div>
        <div>
          <h1>{state.restaurantName}</h1>
          <div className="toolbar-sub">
            <span>Dinner service</span>
            <span className="demo-badge" title="All guests and bookings are synthetic demo data">
              <Sparkles size={12} aria-hidden="true" /> Demo data
            </span>
            <button type="button" className="link-btn mobile-only" onClick={onReset}>
              Reset demo
            </button>
          </div>
        </div>
      </div>
      <div className="toolbar-controls">
        <div className="control">
          <label htmlFor="service-date">Date</label>
          <input
            id="service-date"
            type="date"
            value={date}
            onChange={(e) => e.target.value && onServiceTime(combine(e.target.value, time))}
          />
        </div>
        <div className="control">
          <label htmlFor="service-time" title="Demo mode: a simulated clock kept on the server">Simulated time</label>
          <div className="time-stepper">
            <button
              type="button"
              className="stepper-btn"
              aria-label="Move service time back 15 minutes"
              onClick={() => onServiceTime(addMinutes(state.serviceTime, -15))}
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <input
              id="service-time"
              type="time"
              step={300}
              value={time}
              onChange={(e) => e.target.value && onServiceTime(combine(date, e.target.value))}
            />
            <button
              type="button"
              className="stepper-btn"
              aria-label="Move service time forward 15 minutes"
              onClick={() => onServiceTime(addMinutes(state.serviceTime, 15))}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="toolbar-actions">
          <button type="button" className="btn btn-secondary" onClick={onAddWalkIn}>
            <UserPlus size={17} aria-hidden="true" />
            <span>Add walk-in</span>
          </button>
          <button type="button" className="btn btn-primary" onClick={onNewReservation}>
            <Plus size={17} aria-hidden="true" />
            <span>New reservation</span>
          </button>
        </div>
      </div>
    </header>
  );
}

export function SummaryRow({ state }: { state: AppState }) {
  const s = summarize(state);
  const cards: { label: string; value: number; sub: string; next?: string; late?: boolean; Icon: typeof CalendarCheck }[] = [
    {
      label: 'Reservations',
      value: s.reservations,
      sub: s.toArrive === 0 ? 'Everyone has arrived' : `${s.toArrive} still to arrive`,
      next: s.nextArrival
        ? `Next: ${s.nextArrival.guestName}, ${formatTime(s.nextArrival.start)}${s.nextArrivalLate ? ' (late)' : ''}`
        : undefined,
      late: s.nextArrivalLate,
      Icon: CalendarCheck,
    },
    {
      label: 'Guests seated',
      value: s.guestsSeated,
      sub: `at ${s.tablesSeated} ${s.tablesSeated === 1 ? 'table' : 'tables'}`,
      Icon: Utensils,
    },
    {
      label: 'Ready tables',
      value: s.readyTables,
      sub: s.cleaningTables > 0 ? `of ${s.totalTables} · ${s.cleaningTables} cleaning` : `of ${s.totalTables}`,
      Icon: Users,
    },
    {
      label: 'Waiting parties',
      value: s.waitingParties,
      sub: s.waitingParties > 0 ? `longest wait ${formatDuration(s.longestWait)}` : 'No one waiting',
      next: s.waitingParties > 0 ? `${s.seatableNow} can be seated now` : undefined,
      Icon: Hourglass,
    },
  ];
  return (
    <section className="summary-row" aria-label="Service summary">
      {cards.map(({ label, value, sub, next, late, Icon }) => (
        <div className="summary-card" key={label}>
          <div className="summary-icon">
            <Icon size={18} aria-hidden="true" />
          </div>
          <div>
            <p className="summary-label">{label}</p>
            <p className="summary-value">{value}</p>
            <p className="summary-sub">{sub}</p>
            {next && <p className={`summary-next ${late ? 'is-late' : ''}`}>{next}</p>}
          </div>
        </div>
      ))}
    </section>
  );
}
