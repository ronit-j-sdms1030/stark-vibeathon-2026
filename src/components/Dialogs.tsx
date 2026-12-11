import { useMemo, useState, type FormEvent } from 'react';
import { CircleCheck, CircleExclamationPoint, Hourglass, Lightbulb, Sparkles, Users } from 'lucide-react';
import { validateBooking, validateWalkIn, type BookingErrors, type BookingInput, type WalkInErrors, type WalkInInput } from '../domain/actions';
import { CLEANUP_BUFFER_MIN, DEFAULT_DURATION_MIN, DURATION_OPTIONS, HOURS_LABEL } from '../domain/rules';
import { physicalStatus, recommendTable, seatOptions } from '../domain/scheduling';
import { addMinutes, combine, datePart, formatDate, formatDuration, formatTime, fromMs, timePart, toMs } from '../domain/time';
import type { AppState } from '../domain/types';
import { PHYSICAL_LABEL } from './FloorPlan';
import { Field, Modal, ModalHeader, PartyStepper, describedBy } from './ui';

export interface Prefill {
  guestName?: string;
  partySize?: number;
}

function nextQuarterHour(local: string): string {
  const q = 15 * 60_000;
  return timePart(fromMs(Math.ceil((toMs(local) + 1) / q) * q));
}

function focusFirstInvalid(prefix: string, errors: Record<string, string | undefined>) {
  const first = Object.keys(errors).find((k) => errors[k]);
  if (first) document.getElementById(`${prefix}-${first}`)?.focus();
}

/* ------------------------------ New reservation ------------------------------ */

export function ReservationDrawer({
  state,
  prefill,
  onClose,
  onSubmit,
  onWaitlist,
}: {
  state: AppState;
  prefill?: Prefill;
  onClose: () => void;
  /** Returns an error message, or null when the booking was saved. */
  onSubmit: (input: BookingInput) => Promise<string | null>;
  onWaitlist: (prefill: Prefill) => void;
}) {
  const serviceDate = datePart(state.serviceTime);
  const [guestName, setGuestName] = useState(prefill?.guestName ?? '');
  const [partySize, setPartySize] = useState(prefill?.partySize ?? 2);
  const [date, setDate] = useState(serviceDate);
  const [time, setTime] = useState(nextQuarterHour(state.serviceTime));
  const [durationMin, setDurationMin] = useState(DEFAULT_DURATION_MIN);
  const [chosen, setChosen] = useState<string | null>(null);
  const [errors, setErrors] = useState<BookingErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const touch = () => setSubmitError(null);
  const inputsUsable = Number.isInteger(partySize) && partySize >= 1 && !!date && !!time;
  const start = inputsUsable ? combine(date, time) : '';
  const rec = useMemo(
    () => (inputsUsable ? recommendTable({ partySize, start, durationMin }, state.tables, state.reservations) : null),
    [inputsUsable, partySize, start, durationMin, state.tables, state.reservations],
  );
  const chosenOption = chosen ? rec?.options.find((o) => o.table.id === chosen) : undefined;
  const effectiveId = chosenOption ? chosenOption.table.id : rec?.table?.id;
  const conflict = chosenOption && !chosenOption.eligible ? chosenOption : null;
  const alternatives = rec ? rec.eligible.slice(0, 3) : [];
  const recTable = rec?.table;
  const recIsNowBusy =
    recTable && date === serviceDate && physicalStatus(state, recTable.id) !== 'ready' && toMs(start) - toMs(state.serviceTime) <= 60 * 60_000;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const input: BookingInput = { guestName, partySize, date, time, durationMin, tableId: effectiveId };
    const errs = validateBooking(input, state);
    setErrors(errs);
    if (Object.values(errs).some(Boolean)) {
      focusFirstInvalid('res', errs);
      return;
    }
    setSaving(true);
    setSubmitError(null);
    const err = await onSubmit(input); // the server re-checks the table; its message appears inline
    setSaving(false);
    if (err) setSubmitError(err);
  }

  const offerWaitlist = date === serviceDate;

  return (
    <Modal labelledBy="res-title" className="drawer" onClose={onClose}>
      <form className="drawer-body" onSubmit={submit} noValidate>
        <ModalHeader id="res-title" title="New reservation" subtitle={`${state.restaurantName} · open ${HOURS_LABEL}`} onClose={onClose} />
        <div className="drawer-scroll">
          <Field id="res-guestName" label="Guest name" error={errors.guestName}>
            <input
              id="res-guestName"
              type="text"
              autoComplete="off"
              autoFocus
              value={guestName}
              onChange={(e) => {
                setGuestName(e.target.value);
                touch();
              }}
              aria-invalid={!!errors.guestName || undefined}
              aria-describedby={describedBy('res-guestName', errors.guestName)}
              placeholder="e.g. Riya Desai"
            />
          </Field>
          <Field id="res-partySize" label="Party size" error={errors.partySize}>
            <PartyStepper
              id="res-partySize"
              value={partySize}
              onChange={(n) => {
                setPartySize(n);
                touch();
              }}
              invalid={!!errors.partySize}
              ariaDescribedBy={describedBy('res-partySize', errors.partySize)}
            />
          </Field>
          <div className="field-row">
            <Field id="res-date" label="Date" error={errors.date}>
              <input
                id="res-date"
                type="date"
                min={serviceDate}
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  touch();
                }}
                aria-invalid={!!errors.date || undefined}
                aria-describedby={describedBy('res-date', errors.date)}
              />
            </Field>
            <Field id="res-time" label="Start time" error={errors.time}>
              <input
                id="res-time"
                type="time"
                step={300}
                value={time}
                onChange={(e) => {
                  setTime(e.target.value);
                  touch();
                }}
                aria-invalid={!!errors.time || undefined}
                aria-describedby={describedBy('res-time', errors.time)}
              />
            </Field>
          </div>
          <Field
            id="res-durationMin"
            label="Duration"
            error={errors.durationMin}
            hint={`A ${CLEANUP_BUFFER_MIN}-minute cleanup is added after every visit.`}
          >
            <select
              id="res-durationMin"
              value={durationMin}
              onChange={(e) => {
                setDurationMin(Number(e.target.value));
                touch();
              }}
              aria-describedby={describedBy('res-durationMin', errors.durationMin, 'hint')}
            >
              {DURATION_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  {formatDuration(d)}
                  {d === DEFAULT_DURATION_MIN ? ' (standard)' : ''}
                </option>
              ))}
            </select>
          </Field>

          {rec && (
            <div className="rec-zone" aria-live="polite">
              {recTable ? (
                <div className="rec-card">
                  <p className="rec-eyebrow">
                    <Lightbulb size={14} aria-hidden="true" /> Recommended
                  </p>
                  <p className="rec-title">Table {recTable.id}</p>
                  <p className="rec-facts">
                    Seats {recTable.capacity} · Fits your party of {partySize} · Available for the full visit
                  </p>
                  <p className="rec-why">
                    Smallest free table that fits, so larger tables stay open for larger parties. Held{' '}
                    {formatTime(start)}–{formatTime(addMinutes(start, durationMin + CLEANUP_BUFFER_MIN))}, including{' '}
                    {CLEANUP_BUFFER_MIN} min cleanup.
                  </p>
                  {recIsNowBusy && (
                    <p className="rec-note">
                      <Sparkles size={13} aria-hidden="true" /> {recTable.id} is {PHYSICAL_LABEL[physicalStatus(state, recTable.id)].toLowerCase()}{' '}
                      right now. That doesn't affect the booking; readiness is checked again at seating.
                    </p>
                  )}
                </div>
              ) : (
                <div className="alert alert-warn" role="alert">
                  <CircleExclamationPoint size={18} aria-hidden="true" />
                  <div>
                    <p className="alert-title">No table available</p>
                    <p>{rec.explanation}</p>
                    {offerWaitlist && (
                      <button type="button" className="btn btn-small btn-secondary" onClick={() => onWaitlist({ guestName, partySize })}>
                        <Hourglass size={14} aria-hidden="true" /> Add to waitlist instead
                      </button>
                    )}
                  </div>
                </div>
              )}

              <fieldset className="table-picker">
                <legend>Table</legend>
                <div className="picker-grid">
                  {rec.options.map((o) => {
                    const isSelected = effectiveId === o.table.id;
                    return (
                      <label key={o.table.id} className={`pick ${o.eligible ? '' : 'is-unavailable'} ${isSelected ? 'is-selected' : ''}`}>
                        <input
                          type="radio"
                          name="table"
                          value={o.table.id}
                          checked={isSelected}
                          onChange={() => {
                            setChosen(o.table.id);
                            touch();
                          }}
                        />
                        <span className="pick-id">
                          {o.table.id}
                          {recTable?.id === o.table.id && <span className="pick-tag">Best fit</span>}
                        </span>
                        <span className="pick-cap">
                          <Users size={11} aria-hidden="true" /> {o.table.capacity}
                        </span>
                        <span className="pick-reason">{o.eligible ? 'Available' : o.reason}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              {conflict && (
                <div className="alert alert-danger" role="alert">
                  <CircleExclamationPoint size={18} aria-hidden="true" />
                  <div>
                    <p className="alert-title">{conflict.table.id} can't take this booking</p>
                    <p>
                      {conflict.reason}. That overlaps your visit of {formatTime(start)}–
                      {formatTime(addMinutes(start, durationMin + CLEANUP_BUFFER_MIN))} including cleanup.
                    </p>
                    {alternatives.length > 0 ? (
                      <div className="alt-row">
                        <span>Available instead:</span>
                        {alternatives.map((t) => (
                          <button key={t.id} type="button" className="btn btn-small btn-soft" onClick={() => setChosen(t.id)}>
                            Use {t.id} ({t.capacity})
                          </button>
                        ))}
                      </div>
                    ) : (
                      offerWaitlist && (
                        <button type="button" className="btn btn-small btn-secondary" onClick={() => onWaitlist({ guestName, partySize })}>
                          <Hourglass size={14} aria-hidden="true" /> Add to waitlist instead
                        </button>
                      )
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {submitError && (
            <div className="alert alert-danger" role="alert">
              <CircleExclamationPoint size={18} aria-hidden="true" />
              <div>
                <p className="alert-title">Not saved</p>
                <p>{submitError}</p>
              </div>
            </div>
          )}
        </div>
        <div className="drawer-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving || undefined}>
            <CircleCheck size={17} aria-hidden="true" /> {saving ? 'Saving…' : 'Confirm reservation'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------- Walk-in ---------------------------------- */

export function WalkInDialog({
  state,
  prefill,
  onClose,
  onSubmit,
}: {
  state: AppState;
  prefill?: Prefill;
  onClose: () => void;
  onSubmit: (input: WalkInInput) => Promise<string | null>;
}) {
  const [guestName, setGuestName] = useState(prefill?.guestName ?? '');
  const [partySize, setPartySize] = useState(prefill?.partySize ?? 2);
  const [arrivedTime, setArrivedTime] = useState(timePart(state.serviceTime));
  const [errors, setErrors] = useState<WalkInErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const input = { guestName, partySize, arrivedTime };
    const errs = validateWalkIn(input, state);
    setErrors(errs);
    if (Object.values(errs).some(Boolean)) {
      focusFirstInvalid('walk', errs);
      return;
    }
    setSaving(true);
    setSubmitError(null);
    const err = await onSubmit(input);
    setSaving(false);
    if (err) setSubmitError(err);
  }

  return (
    <Modal labelledBy="walk-title" className="compact" onClose={onClose}>
      <form className="dialog-body" onSubmit={submit} noValidate>
        <ModalHeader id="walk-title" title="Add walk-in" subtitle="Waitlist parties are seated oldest first." onClose={onClose} />
        <Field id="walk-guestName" label="Guest name" error={errors.guestName}>
          <input
            id="walk-guestName"
            type="text"
            autoComplete="off"
            autoFocus
            value={guestName}
            onChange={(e) => setGuestName(e.target.value)}
            aria-invalid={!!errors.guestName || undefined}
            aria-describedby={describedBy('walk-guestName', errors.guestName)}
            placeholder="e.g. Kabir Shah"
          />
        </Field>
        <div className="field-row">
          <Field id="walk-partySize" label="Party size" error={errors.partySize}>
            <PartyStepper
              id="walk-partySize"
              value={partySize}
              onChange={setPartySize}
              invalid={!!errors.partySize}
              ariaDescribedBy={describedBy('walk-partySize', errors.partySize)}
            />
          </Field>
          <Field id="walk-arrivedTime" label="Arrival time" error={errors.arrivedTime}>
            <input
              id="walk-arrivedTime"
              type="time"
              step={60}
              value={arrivedTime}
              onChange={(e) => setArrivedTime(e.target.value)}
              aria-invalid={!!errors.arrivedTime || undefined}
              aria-describedby={describedBy('walk-arrivedTime', errors.arrivedTime)}
            />
          </Field>
        </div>
        {submitError && (
          <div className="alert alert-danger" role="alert">
            <CircleExclamationPoint size={18} aria-hidden="true" />
            <p>{submitError}</p>
          </div>
        )}
        <div className="dialog-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving || undefined}>
            {saving ? 'Saving…' : 'Add to waitlist'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* --------------------------- Choose a table to seat --------------------------- */

export function SeatDialog({
  state,
  reservationId,
  reason,
  onClose,
  onSeat,
}: {
  state: AppState;
  reservationId: string;
  reason: string;
  onClose: () => void;
  onSeat: (tableId: string) => void;
}) {
  const r = state.reservations.find((x) => x.id === reservationId);
  if (!r) return null;
  const options = seatOptions(state, r.partySize, r.durationMin, r.id);
  const anyOk = options.some((o) => o.check.ok);
  return (
    <Modal labelledBy="seat-title" className="compact" onClose={onClose}>
      <div className="dialog-body">
        <ModalHeader
          id="seat-title"
          title={`Seat ${r.guestName}`}
          subtitle={`Party of ${r.partySize} · booked ${formatTime(r.start)}, ${formatDate(r.start)}`}
          onClose={onClose}
        />
        <div className="alert alert-warn" role="alert">
          <CircleExclamationPoint size={18} aria-hidden="true" />
          <p>{reason}</p>
        </div>
        <p className="muted">{anyOk ? 'These tables are ready and stay clear of upcoming bookings:' : 'No other table can take this party right now.'}</p>
        <ul className="seat-options">
          {options.map(({ table, check }) => (
            <li key={table.id} className={check.ok ? '' : 'is-unavailable'}>
              <span className="pick-id">{table.id}</span>
              <span className="pick-cap">
                <Users size={11} aria-hidden="true" /> {table.capacity}
              </span>
              <span className="seat-reason">{check.ok ? 'Ready and free' : check.reason}</span>
              {check.ok && (
                <button type="button" className="btn btn-small btn-primary" onClick={() => onSeat(table.id)}>
                  Seat here
                </button>
              )}
            </li>
          ))}
        </ul>
        <div className="dialog-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose} autoFocus>
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* --------------------------------- Confirm --------------------------------- */

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal labelledBy="confirm-title" className="compact confirm" onClose={onClose}>
      <div className="dialog-body">
        <ModalHeader id="confirm-title" title={title} onClose={onClose} />
        <p className="confirm-body">{body}</p>
        <div className="dialog-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose} autoFocus>
            Keep it
          </button>
          <button type="button" className="btn btn-danger" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
