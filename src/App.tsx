import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CalendarPlus, UserPlus } from 'lucide-react';
import { ApiError, api, type Mutation, type ServerMeta } from './api/client';
import { datePart, formatDate, formatTime } from './domain/time';
import type { AppState } from './domain/types';
import { Sidebar, SummaryRow, Toolbar, type View } from './components/Chrome';
import { ConfirmDialog, ReservationDrawer, SeatDialog, WalkInDialog, type Prefill } from './components/Dialogs';
import { ServiceCalendar } from './components/ServiceCalendar';
import { LayoutEditor } from './components/LayoutEditor';
import { FloorPlan } from './components/FloorPlan';
import { ReservationList, Waitlist, type Handlers } from './components/ServiceLists';
import { TableDetails } from './components/TableDetails';
import { ToastRegion, useToasts } from './components/ui';

type Overlay =
  | { kind: 'reservation'; prefill?: Prefill }
  | { kind: 'walkin'; prefill?: Prefill }
  | { kind: 'seat'; reservationId: string; reason: string }
  | { kind: 'confirm'; title: string; body: string; confirmLabel: string; onConfirm: () => void };

type RunResult = { ok: true } | { ok: false; error: ApiError };

const asApiError = (e: unknown) =>
  e instanceof ApiError ? e : new ApiError(0, 'UNKNOWN', 'Something went wrong. Please try again.');

export default function App() {
  // The server (SQLite) is the source of truth. This is only the latest snapshot of it.
  const [state, setState] = useState<AppState | null>(null);
  const [meta, setMeta] = useState<ServerMeta | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  const refresh = useCallback(async () => {
    try {
      const snap = await api.loadState();
      setState(snap.state);
      setMeta(snap.meta);
      setSyncError(null);
    } catch (e) {
      setSyncError(asApiError(e).message);
    }
  }, []);

  // Initial load, then a light refresh so a second host screen catches up (no WebSockets needed).
  useEffect(() => {
    void refresh();
    const onRefresh = () => { if (!busy.current) void refresh(); };
    window.addEventListener('seatflow:refresh', onRefresh);
    window.addEventListener('focus', onRefresh);
    const timer = window.setInterval(() => {
      if (!busy.current && document.visibilityState === 'visible') void refresh();
    }, 15_000);
    return () => { window.clearInterval(timer); window.removeEventListener('seatflow:refresh', onRefresh); window.removeEventListener('focus', onRefresh); };
  }, [refresh]);

  const [view, setView] = useState<View>(() => {const value=new URLSearchParams(location.search).get('view');return ['calendar','layout','reservations','waitlist'].includes(value??'')?value as View:'overview';});
  const [panelTab, setPanelTab] = useState<'reservations' | 'waitlist'>('reservations');
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  const { toasts, push, dismiss } = useToasts();
  const detailsRef = useRef<HTMLDivElement>(null);

  const closeOverlay = () => setOverlay(null);

  /**
   * Runs one server mutation at a time (repeat clicks are ignored while one is
   * in flight), then reloads the authoritative state so every list, counter
   * and table reflects what was saved.
   */
  async function run(action: () => Promise<Mutation>, opts: { quiet?: boolean } = {}): Promise<RunResult> {
    if (busy.current) return { ok: false, error: new ApiError(0, 'BUSY', 'Still saving the previous change.') };
    busy.current = true;
    setPending(true);
    try {
      const res = await action();
      await refresh();
      if (!opts.quiet) push('success', res.message);
      if (res.changedId) {
        setFlashId(res.changedId);
        window.clearTimeout(flashTimer.current);
        flashTimer.current = window.setTimeout(() => setFlashId(null), 1600);
      }
      return { ok: true };
    } catch (e) {
      const error = asApiError(e);
      // A conflict or missing record means our snapshot was stale: catch up.
      if (error.status === 409 || error.status === 404) void refresh();
      return { ok: false, error };
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  /** For list and table actions: errors appear as a toast. */
  async function act(action: () => Promise<Mutation>, opts: { quiet?: boolean } = {}): Promise<boolean> {
    const res = await run(action, opts);
    if (!res.ok && res.error.code !== 'BUSY') push('error', res.error.message);
    return res.ok;
  }

  function confirm(title: string, body: string, confirmLabel: string, action: () => void) {
    setOverlay({
      kind: 'confirm',
      title,
      body,
      confirmLabel,
      onConfirm: () => {
        setOverlay(null);
        action();
      },
    });
  }

  const findRes = (id: string) => stateRef.current?.reservations.find((r) => r.id === id);

  const handlers: Handlers = {
    onArrive: (id) => void act(() => api.transition(id, 'arrived')),
    onSeat: (id) => {
      void (async () => {
        const res = await run(() => api.transition(id, 'seated'));
        if (res.ok || res.error.code === 'BUSY') return;
        // The booked table can't take them now: offer the other tables, with the server's reason.
        const r = findRes(id);
        if (r?.status === 'arrived' && res.error.status === 409) {
          setOverlay({ kind: 'seat', reservationId: id, reason: res.error.message });
        } else push('error', res.error.message);
      })();
    },
    onSeatAt: (id, tableId) => void act(() => api.transition(id, 'seated', tableId)),
    onComplete: (id) => void act(() => api.transition(id, 'completed')),
    onCancel: (id) => {
      const r = findRes(id);
      if (!r) return;
      confirm(
        `Cancel ${r.guestName}'s booking?`,
        `${r.tableId} will be released for ${formatTime(r.start)}. This can't be undone.`,
        'Cancel booking',
        () => void act(() => api.transition(id, 'cancelled')),
      );
    },
    onNoShow: (id) => {
      const r = findRes(id);
      if (!r) return;
      confirm(
        `Mark ${r.guestName} as a no-show?`,
        `They were due at ${formatTime(r.start)}. ${r.tableId} will be released. This can't be undone.`,
        'Mark no-show',
        () => void act(() => api.transition(id, 'no_show')),
      );
    },
    onSeatWalkIn: (walkInId, tableId) => void act(() => api.seatWalkIn(walkInId, tableId)),
    onRemoveWalkIn: (walkInId) => {
      const w = stateRef.current?.walkIns.find((x) => x.id === walkInId);
      if (!w) return;
      confirm(
        `Remove ${w.guestName} from the waitlist?`,
        `Use this when a party leaves before being seated.`,
        'Remove party',
        () => void act(() => api.cancelWalkIn(walkInId)),
      );
    },
    onMarkReady: (tableId) => void act(() => api.markReady(tableId)),
    onSelectTable: (tableId) => {
      setView('overview');
      setSelectedTableId(tableId);
    },
    onAddWalkIn: () => setOverlay({ kind: 'walkin' }),
    onNewReservation: () => setOverlay({ kind: 'reservation' }),
  };

  function resetDemo() {
    confirm(
      'Reset demo data?',
      'This replaces all reservations, walk-ins and table states with the original 7:00 PM demo service.',
      'Reset demo',
      () => {
        setSelectedTableId(null);
        void act(() => api.resetDemo());
      },
    );
  }

  // On small screens the table details sit below the floor plan; bring them into view.
  useEffect(() => {
    if (selectedTableId && window.matchMedia('(max-width: 900px)').matches) {
      detailsRef.current?.scrollIntoView({ block: 'start' });
    }
  }, [selectedTableId]);

  if (!state) {
    return (
      <div className="app-loading" role={syncError ? 'alert' : 'status'} style={{ padding: '4rem 2rem', textAlign: 'center' }}>
        {syncError ? (
          <>
            <p>{syncError}</p>
            <button type="button" className="btn btn-primary" onClick={() => void refresh()}>
              Retry
            </button>
          </>
        ) : (
          <p>Loading the service from the server…</p>
        )}
      </div>
    );
  }

  const day = datePart(state.serviceTime);
  const activeCount = state.reservations.filter(
    (r) => datePart(r.start) === day && (r.status === 'booked' || r.status === 'arrived' || r.status === 'seated'),
  ).length;
  const waitingCount = state.walkIns.filter((w) => w.status === 'waiting').length;

  function onTabKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const next = panelTab === 'reservations' ? 'waitlist' : 'reservations';
      setPanelTab(next);
      document.getElementById(`tab-${next}`)?.focus();
    }
  }

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <Sidebar view={view} onView={setView} reservationCount={activeCount} waitingCount={waitingCount} onReset={resetDemo} />
      <div className="shell">
        <Toolbar
          state={state}
          onServiceTime={(t) => {
            if (meta?.demoMode) void act(() => api.setServiceTime(t), { quiet: true });
            else push('error', 'The service time follows the real clock. Start the server with DEMO_MODE=1 to simulate it.');
          }}
          onNewReservation={handlers.onNewReservation}
          onAddWalkIn={handlers.onAddWalkIn}
          onReset={resetDemo}
        />
        <main id="main" className={`main view-${view}`} aria-busy={pending || undefined}>
          {syncError && (
            <div className="alert alert-warn" role="alert">
              {syncError}{' '}
              <button type="button" className="link-btn" onClick={() => void refresh()}>
                Retry
              </button>
            </div>
          )}
          {view === 'calendar' && <ServiceCalendar state={state} opening={meta?.openingTime} closing={meta?.closingTime} />}
          {view === 'layout' && <LayoutEditor state={state} onSave={(tables) => act(() => api.saveLayout(tables))} />}
          {view === 'overview' && (
            <>
              <SummaryRow state={state} />
              <div className="workspace">
                <FloorPlan
                  state={state}
                  selectedId={selectedTableId}
                  onSelect={(id) => setSelectedTableId((cur) => (cur === id ? null : id))}
                />
                <aside className="service-col" aria-label="Service panel" ref={detailsRef}>
                  {selectedTableId ? (
                    <TableDetails
                      state={state}
                      tableId={selectedTableId}
                      handlers={handlers}
                      onClose={() => setSelectedTableId(null)}
                    />
                  ) : (
                    <section className="panel service-panel">
                      <div className="tabs" role="tablist" aria-label="Service lists" onKeyDown={onTabKey}>
                        <button
                          type="button"
                          role="tab"
                          id="tab-reservations"
                          aria-selected={panelTab === 'reservations'}
                          aria-controls="tabpanel"
                          tabIndex={panelTab === 'reservations' ? 0 : -1}
                          className={panelTab === 'reservations' ? 'is-on' : ''}
                          onClick={() => setPanelTab('reservations')}
                        >
                          Reservations <span className="tab-count">{activeCount}</span>
                        </button>
                        <button
                          type="button"
                          role="tab"
                          id="tab-waitlist"
                          aria-selected={panelTab === 'waitlist'}
                          aria-controls="tabpanel"
                          tabIndex={panelTab === 'waitlist' ? 0 : -1}
                          className={panelTab === 'waitlist' ? 'is-on' : ''}
                          onClick={() => setPanelTab('waitlist')}
                        >
                          Waitlist <span className="tab-count">{waitingCount}</span>
                        </button>
                      </div>
                      <div role="tabpanel" id="tabpanel" aria-labelledby={`tab-${panelTab}`}>
                        {panelTab === 'reservations' ? (
                          <ReservationList state={state} handlers={handlers} flashId={flashId} idPrefix="panel" />
                        ) : (
                          <Waitlist state={state} handlers={handlers} flashId={flashId} idPrefix="panel" />
                        )}
                      </div>
                    </section>
                  )}
                </aside>
              </div>
            </>
          )}

          {view === 'reservations' && (
            <section className="panel page-panel" aria-labelledby="page-res-title">
              <div className="page-head">
                <div>
                  <h2 id="page-res-title">Reservations</h2>
                  <p className="panel-sub">
                    {formatDate(state.serviceTime)} · dinner service · showing bookings for the selected date
                  </p>
                </div>
                <button type="button" className="btn btn-primary" onClick={handlers.onNewReservation}>
                  <CalendarPlus size={17} aria-hidden="true" /> New reservation
                </button>
              </div>
              <ReservationList state={state} handlers={handlers} flashId={flashId} idPrefix="page" />
            </section>
          )}

          {view === 'waitlist' && (
            <section className="panel page-panel" aria-labelledby="page-wait-title">
              <div className="page-head">
                <div>
                  <h2 id="page-wait-title">Waitlist</h2>
                  <p className="panel-sub">Walk-in parties, oldest first. No wait times are promised.</p>
                </div>
                <button type="button" className="btn btn-primary" onClick={handlers.onAddWalkIn}>
                  <UserPlus size={17} aria-hidden="true" /> Add walk-in
                </button>
              </div>
              <Waitlist state={state} handlers={handlers} flashId={flashId} idPrefix="page" />
            </section>
          )}
        </main>
      </div>

      <ToastRegion toasts={toasts} dismiss={dismiss} />

      {overlay?.kind === 'reservation' && (
        <ReservationDrawer
          state={state}
          prefill={overlay.prefill}
          onClose={closeOverlay}
          onSubmit={async (input) => {
            const res = await run(() => api.createReservation(input));
            if (!res.ok) return res.error.message; // shown inline; the form keeps its values
            setOverlay(null);
            return null;
          }}
          onWaitlist={(prefill) => setOverlay({ kind: 'walkin', prefill })}
        />
      )}
      {overlay?.kind === 'walkin' && (
        <WalkInDialog
          state={state}
          prefill={overlay.prefill}
          onClose={closeOverlay}
          onSubmit={async (input) => {
            const res = await run(() => api.addWalkIn(input));
            if (!res.ok) return res.error.message;
            setOverlay(null);
            if (view === 'overview') setPanelTab('waitlist');
            return null;
          }}
        />
      )}
      {overlay?.kind === 'seat' && (
        <SeatDialog
          state={state}
          reservationId={overlay.reservationId}
          reason={overlay.reason}
          onClose={closeOverlay}
          onSeat={(tableId) => {
            const id = overlay.reservationId;
            void act(() => api.transition(id, 'seated', tableId)).then((ok) => ok && setOverlay(null));
          }}
        />
      )}
      {overlay?.kind === 'confirm' && (
        <ConfirmDialog
          title={overlay.title}
          body={overlay.body}
          confirmLabel={overlay.confirmLabel}
          onConfirm={overlay.onConfirm}
          onClose={closeOverlay}
        />
      )}
    </div>
  );
}
