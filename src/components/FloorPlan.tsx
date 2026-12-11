import { Component, lazy, Suspense, useState, useEffect, type ReactNode } from 'react';
import { Box, CalendarClock, CircleCheck, DoorOpen, Map as MapIcon, Sparkles, Users, Utensils } from 'lucide-react';
import { DEFAULT_DURATION_MIN } from '../domain/rules';
import { bookingWindow, physicalStatus } from '../domain/scheduling';
import { formatTime } from '../domain/time';
import type { AppState, PhysicalStatus, Table } from '../domain/types';
import { routeTo, worldToPercent } from '../domain/wayfinding';

export const PHYSICAL_LABEL: Record<PhysicalStatus, string> = {
  ready: 'Ready',
  occupied: 'Occupied',
  cleaning: 'Cleaning',
};

export const PHYSICAL_ICON: Record<PhysicalStatus, typeof CircleCheck> = {
  ready: CircleCheck,
  occupied: Utensils,
  cleaning: Sparkles,
};

type Side = 'top' | 'bottom' | 'left' | 'right';

function chairsFor(table: Table): { side: Side; pos: number }[] {
  const count=table.capacity;
  if(table.shape==='rect') {
    const top=Math.ceil(count/2),bottom=Math.floor(count/2);
    return Array.from({length:count},(_,i)=>({side:i<top?'top':'bottom',pos:i<top?(i+1)*100/(top+1):(i-top+1)*100/(bottom+1)}));
  }
  const sides: Side[]=['top','bottom','left','right'];
  return Array.from({length:count},(_,i)=>{const index=i%4;const perSide=Math.floor((count-1-index)/4)+1;return {side:sides[index],pos:(Math.floor(i/4)+1)*100/(perSide+1)};});
}

function FloorTable({
  state,
  table,
  selected,
  onSelect,
}: {
  state: AppState;
  table: Table;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const status = physicalStatus(state, table.id);
  const window = bookingWindow(state, table.id);
  const Icon = PHYSICAL_ICON[status];
  return (
    <button
      type="button"
      className={`ftable shape-${table.shape} status-${status} ${selected ? 'is-selected' : ''}`}
      style={{ left: `${table.x}%`, top: `${table.y}%` }}
      aria-pressed={selected}
      aria-label={`Table ${table.id}, seats ${table.capacity}, ${PHYSICAL_LABEL[status]}. Bookings: ${window.label}.`}
      onClick={() => onSelect(table.id)}
    >
      {chairsFor(table).map((c, i) => (
        <span
          key={i}
          className={`chair chair-${c.side}`}
          style={c.side === 'top' || c.side === 'bottom' ? { left: `${c.pos}%` } : { top: `${c.pos}%` }}
          aria-hidden="true"
        />
      ))}
      <span className="ftable-surface" aria-hidden="true">
        <span className="ftable-id">{table.id}</span>
        <span className="ftable-cap">
          <Users size={11} /> {table.capacity}
        </span>
        <span className="ftable-status">
          <Icon size={11} /> {table.enabled===false?'Not bookable':PHYSICAL_LABEL[status]}
        </span>
      </span>
      <span className={`ftable-booking ${window.free ? '' : 'is-held'}`} aria-hidden="true">
        <CalendarClock size={11} /> {window.label}
      </span>
    </button>
  );
}

/** Walking route from the door to the selected table, drawn under the tables. */
function RouteOverlay({ tables, tableId }: { tables: Table[]; tableId: string }) {
  const route = routeTo(tables, tableId);
  if (!route) return null;
  const pts = route.points.map(worldToPercent);
  const line = pts.map((p) => `${p.x},${p.y}`).join(' ');
  const start = pts[0];
  const end = pts[pts.length - 1];
  return (
    <>
      <svg className="route-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polyline className="route-halo" points={line} />
        <polyline className="route-line" points={line} />
      </svg>
      <span className="route-dot" style={{ left: `${start.x}%`, top: `${start.y}%` }} aria-hidden="true" />
      <span className="route-dot route-end" style={{ left: `${end.x}%`, top: `${end.y}%` }} aria-hidden="true" />
    </>
  );
}

const FloorPlan3D = lazy(() => import('./FloorPlan3D'));

/** If the 3D scene throws (e.g. no WebGL), fall back instead of breaking the page. */
class SceneBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

let webglCache: boolean | null = null;
function hasWebGL(): boolean {
  if (webglCache === null) {
    try {
      const c = document.createElement('canvas');
      webglCache = !!(c.getContext('webgl2') || c.getContext('webgl'));
    } catch {
      webglCache = false;
    }
  }
  return webglCache;
}

type FloorMode = '3d' | 'plan';
const VIEW_KEY = 'seatflow.floorView';

function initialMode(): FloorMode {
  try {
    const saved = localStorage.getItem(VIEW_KEY);
    if (saved === 'plan') return 'plan';
  } catch {
    /* storage unavailable: use the default */
  }
  return hasWebGL() ? '3d' : 'plan';
}

export function FloorPlan({
  state,
  selectedId,
  onSelect,
  activeFloor,
  onFloorChange,
}: {
  state: AppState;
  selectedId: string | null;
  onSelect: (id: string) => void;
  activeFloor?: 'ground'|'upper';
  onFloorChange?: (floor:'ground'|'upper')=>void;
}) {
  const [mode, setMode] = useState<FloorMode>(initialMode);
  const [internalFloor,setInternalFloor] = useState<'ground'|'upper'>('ground');
  const floor=activeFloor??internalFloor;
  const setFloor=(value:'ground'|'upper')=>{setInternalFloor(value);onFloorChange?.(value);};
  useEffect(()=>{const selected=state.tables.find(t=>t.id===selectedId);if(selected)setFloor(selected.floor??'ground');},[selectedId]);
  const floorTables=state.tables.filter(t=>(t.floor??'ground')===floor);
  const can3d = hasWebGL();
  const choose = (m: FloorMode) => {
    setMode(m);
    try {
      localStorage.setItem(VIEW_KEY, m);
    } catch {
      /* not persisted */
    }
  };
  const windowNote = `bookings for a ${DEFAULT_DURATION_MIN}-min visit from ${formatTime(state.serviceTime)}`;

  return (
    <section className="panel floor-panel" aria-labelledby="floor-title">
      <div className="panel-head">
        <div>
          <h2 id="floor-title">Dining room</h2>
          <p className="panel-sub">
            {mode === '3d'
              ? `Live service map. Label = table right now; tag under it = ${windowNote}. Pick a table for directions.`
              : `Table colour = right now. Tag below = ${windowNote}. Pick a table for directions.`}
          </p>
        </div>
        <div className="floor-head-right">
          <div className="segmented view-toggle" role="group" aria-label="Floor view">
            <button
              type="button"
              className={mode === '3d' ? 'is-on' : ''}
              aria-pressed={mode === '3d'}
              onClick={() => choose('3d')}
              disabled={!can3d}
              title={can3d ? 'Walk-through 3D view' : 'The 3D view needs WebGL'}
            >
              <Box size={14} aria-hidden="true" /> 3D room
            </button>
            <button
              type="button"
              className={mode === 'plan' ? 'is-on' : ''}
              aria-pressed={mode === 'plan'}
              onClick={() => choose('plan')}
            >
              <MapIcon size={14} aria-hidden="true" /> Floor plan
            </button>
          </div>
          <ul className="legend" aria-label="Legend">
          <li>
            <span className="swatch swatch-ready" /> Ready
          </li>
          <li>
            <span className="swatch swatch-occupied" /> Occupied
          </li>
          <li>
            <span className="swatch swatch-cleaning" /> Cleaning
          </li>
          <li>
            <span className="swatch swatch-held" /> Booked in window
          </li>
          </ul>
        </div>
      </div>
      <div className="sf-host-floor-switch segmented" role="group" aria-label="Dining floor">
        <button type="button" aria-pressed={floor==='ground'} className={floor==='ground'?'is-on':''} onClick={()=>setFloor('ground')}>Ground floor</button>
        <button type="button" aria-pressed={floor==='upper'} className={floor==='upper'?'is-on':''} onClick={()=>setFloor('upper')}>Upper floor</button>
      </div>
      {mode === '3d' ? (
        <SceneBoundary
          fallback={
            <div className="t3-fallback" role="status">
              <p>
                The 3D view couldn't start on this device.{' '}
                <button type="button" className="link-btn" onClick={() => choose('plan')}>
                  Show the floor plan
                </button>
              </p>
            </div>
          }
        >
          <Suspense
            fallback={
              <div className="t3-loading" role="status">
                Loading the 3D dining room…
              </div>
            }
          >
            <FloorPlan3D state={state} selectedId={selectedId} onSelect={onSelect} activeFloor={floor} onFloorChange={setFloor} />
          </Suspense>
        </SceneBoundary>
      ) : (
      <div className="room-scroll">
        <div className="room">
          <div className="room-windows" aria-hidden="true">
            <span>Windows</span>
          </div>
          <span className="zone-label" style={{ left: '3%', top: '36%' }} aria-hidden="true">
            Main floor
          </span>
          <span className="zone-label" style={{ left: '3%', top: '69%' }} aria-hidden="true">
            Booths
          </span>
          <div className="counter" aria-hidden="true">
            <span>Bar &amp; service counter</span>
          </div>
          <div className="entrance" aria-hidden="true">
            <DoorOpen size={15} /> {floor==='upper'?'Upper floor · staircase':'Entrance · Host stand'}
          </div>
          {selectedId && floor==='ground' && <RouteOverlay tables={floorTables} tableId={selectedId} />}
          {floorTables.map((t) => (
            <FloorTable key={t.id} state={state} table={t} selected={selectedId === t.id} onSelect={onSelect} />
          ))}
        </div>
      </div>
      )}
    </section>
  );
}
