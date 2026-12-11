import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowUpRight, Check, CheckCircle2, MapPin, Users, CalendarDays, Clock, Box, Map as MapIcon } from 'lucide-react';
import type { AppState, Table } from '../domain/types';
import './customer.css';

const Room3D = lazy(() => import('../components/FloorPlan3D'));
type Settings = { name: string; timezone: string; openingTime: string; closingTime: string; defaultDurationMinutes: number; defaultCleanupMinutes: number; maxBookingDaysAhead: number; now: string; demoMode: boolean };
type Option = { tableId: string; capacity: number; eligible: boolean; reason: string };
type Availability = { available: boolean; recommendedTableId: string | null; explanation: string; options: Option[] };
type Receipt = { floor?: 'ground'|'upper'; bookingReference: string; guestName: string; tableId: string; startAt: string; partySize: number; durationMinutes: number; restaurantName: string; status: string };
async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try { res = await fetch('/api/public/' + path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal }); }
  catch (error) { if ((error as Error).name === 'AbortError') throw error; throw new Error('Unable to reach the restaurant. Please try again shortly.'); }
  let data;
  try { data = await res.json(); }
  catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new Error('The restaurant returned an unexpected response. Please try again.');
  }
  if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
  if (!res.ok) throw new Error(data?.error?.message || 'Unable to complete your request. Please try again.');
  return data as T;
}
function hasWebGL() { try { const canvas = document.createElement('canvas'); return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl')); } catch { return false; } }
function displayTime(time: string) { const [hour, minute] = time.split(':').map(Number); return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour >= 12 ? 'PM' : 'AM'}`; }
function displayDate(date: string) { return new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(date + 'T12:00:00')); }
function nextDate(date: string, days = 1) { return new Date(new Date(date + 'T12:00:00Z').getTime() + days * 86400000).toISOString().slice(0,10); }
function initialWindow(s: Settings) {
  let date = s.now.slice(0,10); const now = s.now.slice(11,16);
  const asMinutes = (v: string) => Number(v.slice(0,2)) * 60 + Number(v.slice(3,5));
  let minutes = Math.max(asMinutes(s.openingTime), Math.ceil(asMinutes(now) / 15) * 15);
  if (minutes + s.defaultDurationMinutes > asMinutes(s.closingTime)) { date = nextDate(date); minutes = asMinutes(s.openingTime); }
  return { date, time: `${String(Math.floor(minutes / 60)).padStart(2,'0')}:${String(minutes % 60).padStart(2,'0')}` };
}
class RoomBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
export default function PublicBooking() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tables, setTables] = useState<Table[]>([]);
  const [floor,setFloor] = useState<'ground'|'upper'>('ground');
  const [date, setDate] = useState(''); const [time, setTime] = useState(''); const [party, setParty] = useState(2); const [duration, setDuration] = useState(90);
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(true); const [checking, setChecking] = useState(false); const [error, setError] = useState(''); const [availabilityError, setAvailabilityError] = useState('');
  const [pending, setPending] = useState(false); const busy = useRef(false);
  const [refreshKey, setRefreshKey] = useState(0); const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [can3D] = useState(hasWebGL); const [mode, setMode] = useState<'3d' | 'plan'>(() => can3D ? '3d' : 'plan');
  async function load() { setLoading(true); setError(''); try { const [s,t] = await Promise.all([request<Settings>('settings'),request<{tables: Table[]}>('tables')]); const initial = initialWindow(s); const query=new URLSearchParams(location.search);const qDate=query.get('date'),qTime=query.get('time'),qParty=Number(query.get('partySize')),qDuration=Number(query.get('durationMinutes')); setSettings(s);setTables(t.tables);setDate(qDate&&/^\d{4}-\d{2}-\d{2}$/.test(qDate)?qDate:initial.date);setTime(qTime&&/^\d{2}:\d{2}$/.test(qTime)?qTime:initial.time);if(Number.isInteger(qParty)&&qParty>=1&&qParty<=Math.max(...t.tables.map(table=>table.capacity)))setParty(qParty);setDuration([60,90,120].includes(qDuration)?qDuration:s.defaultDurationMinutes); } catch(e) { setError((e as Error).message); } finally { setLoading(false); } }
  useEffect(() => { void load(); }, []);
  useEffect(() => {
    if (!settings || !date || !time) { setAvailability(null);setSelected(null);setChecking(false);return; }
    const controller = new AbortController(); setChecking(true);setAvailability(null);setAvailabilityError('');
    const params = new URLSearchParams({startAt:date+'T'+time,partySize:String(party),durationMinutes:String(duration)});
    request<Availability>('availability?'+params, undefined, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setAvailability(data); setSelected(old => data.options.some(o => o.tableId === old && o.eligible) ? old : data.recommendedTableId);
    }).catch(e => { if(e.name !== 'AbortError'){setAvailabilityError(e.message);setSelected(null);} }).finally(() => {if(!controller.signal.aborted)setChecking(false)});
    return () => controller.abort();
  }, [settings,tables,date,time,party,duration,refreshKey]);
  useEffect(() => {
    const refreshLayout = () => {
      if (document.visibilityState !== 'visible' || busy.current) return;
      void request<{ tables: Table[] }>('tables').then(data => setTables(old => JSON.stringify(old) === JSON.stringify(data.tables) ? old : data.tables)).catch(() => {});
    };
    window.addEventListener('focus', refreshLayout);
    const timer = window.setInterval(refreshLayout, 15000);
    return () => { window.removeEventListener('focus', refreshLayout);window.clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (settings && !loading && location.hash === '#public-room-title') {
      const frame=window.requestAnimationFrame(()=>document.getElementById('public-room-title')?.scrollIntoView({block:'start',behavior:'smooth'}));
      return ()=>window.cancelAnimationFrame(frame);
    }
  }, [settings,loading]);
  const optionMap = useMemo(() => Object.fromEntries(tables.map(t => { const option=availability?.options.find(o=>o.tableId===t.id);return [t.id,{eligible:option?.eligible ?? false,reason:option?.reason ?? 'Choose a valid booking time'}]})),[tables,availability]);
  const roomState: AppState = { version:1,restaurantName:settings?.name ?? 'The Olive Room',serviceTime:date+'T'+time,tables,reservations:[],walkIns:[],cleaningTableIds:[] };
  const selectedTable = tables.find(t=>t.id===selected);
  const floorTables=tables.filter(t=>(t.floor??'ground')===floor);
  useEffect(()=>{if(selectedTable)setFloor(selectedTable.floor??'ground');},[selected, tables]);
  function choose(id: string) { if(!pending && !checking && optionMap[id]?.eligible){setSelected(id);setFloor(tables.find(t=>t.id===id)?.floor??'ground');setError('');} }
  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if(busy.current || !selected || !optionMap[selected]?.eligible || checking)return;
    busy.current=true;setPending(true);setError('');const form=new FormData(event.currentTarget);
    try { const result=await request<{reservation:Receipt}>('reservations',{guestName:form.get('guestName'),guestEmail:form.get('guestEmail'),guestPhone:form.get('guestPhone'),specialRequest:form.get('specialRequest'),partySize:party,startAt:date+'T'+time,durationMinutes:duration,tableId:selected});setReceipt(result.reservation);window.scrollTo({top:0,behavior:'smooth'}); }
    catch(e){setError((e as Error).message);setRefreshKey(v=>v+1);}
    finally{busy.current=false;setPending(false);}
  }
  const plan = <div className="sf-public-map-scroll"><div className="sf-public-map"><span className="sf-map-window">WINDOW SEATING</span><span className="sf-map-counter">BAR & SERVICE</span><span className="sf-map-entry">{floor==='upper'?'STAIRS · UPPER FLOOR':'ENTRANCE ↑'}</span>{floorTables.map(t=><button type="button" key={t.id} className={`sf-map-table sf-map-${t.shape} ${selected===t.id?'is-selected':''}`} style={{left:`${t.x}%`,top:`${t.y}%`}} disabled={pending||checking||!optionMap[t.id]?.eligible} aria-pressed={selected===t.id} aria-label={`${t.id}, ${t.capacity} seats, ${selected===t.id?'selected':optionMap[t.id]?.eligible?'available':'unavailable'}`} onClick={()=>choose(t.id)}><strong>{t.id}</strong><span>{t.capacity} seats</span><small>{selected===t.id?'Selected':optionMap[t.id]?.eligible?'Available':'Unavailable'}</small></button>)}</div></div>;
  if(new URLSearchParams(location.search).get('embed')==='room') return <div className="sf-customer sf-room-embed">{loading?<p className="sf-customer-loading" role="status">Opening the live dining room…</p>:!settings?<p className="sf-public-error">{error}</p>:<><div className="sf-public-floor-tabs" role="group" aria-label="Preview floor"><button type="button" aria-pressed={floor==='ground'} onClick={()=>setFloor('ground')}>Ground floor</button><button type="button" aria-pressed={floor==='upper'} onClick={()=>setFloor('upper')}>Upper floor</button><a href="/reserve" target="_top">Choose your table ↗</a></div>{mode==='3d'?<RoomBoundary fallback={plan}><Suspense fallback={<p role="status">Loading the dining room…</p>}><Room3D state={roomState} selectedId={selected} onSelect={choose} guestAvailability={optionMap} activeFloor={floor} onFloorChange={setFloor}/></Suspense></RoomBoundary>:plan}<p className="sf-room-embed-note">Live saved layout · availability for {date} at {time} · checking does not hold a table.</p></>}</div>;
  return <div className="sf-customer"><header className="sf-customer-nav"><a className="sf-customer-brand" href="/">seatflow<span>.</span></a><a className="sf-customer-home" href="/"><ArrowLeft size={14} aria-hidden="true"/> Back to home</a></header>{loading?<main className="sf-customer-loading" role="status">Opening the dining room…</main>:!settings?<main className="sf-customer-loading"><p role="alert">{error}</p><button className="sf-reserve-button" type="button" onClick={()=>void load()}>Try again</button></main>:receipt?<main className="sf-receipt"><span className="sf-receipt-check"><CheckCircle2 size={36} aria-hidden="true"/></span><span className="sf-customer-kicker">WE’LL SAVE YOU A SEAT</span><h1>Your table is reserved.</h1><p>We look forward to welcoming you, {receipt.guestName}.</p><div className="sf-receipt-details"><h2>{receipt.restaurantName}</h2><div><CalendarDays size={17}/><span>{displayDate(receipt.startAt.slice(0,10))}</span></div><div><Clock size={17}/><span>{displayTime(receipt.startAt.slice(11,16))} · {receipt.durationMinutes} minutes</span></div><div><Users size={17}/><span>{receipt.partySize} guests · Table {receipt.tableId} · {receipt.floor==='upper'?'Upper floor':'Ground floor'}</span></div><div className="sf-receipt-ref"><span>Booking reference</span><strong>{receipt.bookingReference}</strong></div></div><p className="sf-receipt-note">Keep this reference for your arrival. Your booking is saved with the restaurant; no email or SMS is sent in this demo.</p><div className="sf-receipt-actions"><a className="sf-reserve-button" href="/">Back to home <ArrowUpRight size={17}/></a><button type="button" className="sf-customer-link" onClick={()=>{setReceipt(null);setRefreshKey(v=>v+1);setError('');}}>Make another reservation</button></div></main>:<main className="sf-customer-main"><div className="sf-customer-intro"><div><span className="sf-customer-kicker">A PLACE FOR YOUR NEXT GREAT EVENING</span><h1>Find your <em>perfect seat.</em></h1><p>Pick a moment. Choose a table. We’ll take care of the welcome.</p></div><div className="sf-restaurant-info"><strong>{settings.name}</strong><span><MapPin size={13}/> Pune · {displayTime(settings.openingTime)}–{displayTime(settings.closingTime)}</span>{settings.demoMode&&<small>Demo service · {displayDate(settings.now.slice(0,10))}</small>}</div></div><section className="sf-booking-controls" aria-label="Reservation preferences"><div><label htmlFor="visit-date">Your date</label><input id="visit-date" type="date" value={date} min={settings.now.slice(0,10)} max={nextDate(settings.now.slice(0,10),settings.maxBookingDaysAhead)} disabled={pending} onChange={e=>setDate(e.target.value)}/></div><div><label htmlFor="visit-time">Arrival time</label><input id="visit-time" type="time" step="900" value={time} disabled={pending} onChange={e=>setTime(e.target.value)}/></div><div><label htmlFor="visit-party">Your party</label><select id="visit-party" value={party} disabled={pending} onChange={e=>setParty(Number(e.target.value))}>{Array.from({length:Math.max(...tables.map(t=>t.capacity),1)},(_,i)=>i+1).map(n=><option key={n} value={n}>{n} {n===1?'guest':'guests'}</option>)}</select></div><div><label htmlFor="visit-duration">Time together</label><select id="visit-duration" value={duration} disabled={pending} onChange={e=>setDuration(Number(e.target.value))}>{[60,90,120].map(n=><option key={n} value={n}>{n} minutes</option>)}</select></div><div className="sf-booking-controls-note"><Check size={16}/><span>No account needed.<br/>Just a warm welcome.</span></div></section><div className="sf-customer-workspace"><section className="sf-customer-room" aria-labelledby="public-room-title"><div className="sf-customer-room-head"><div><span className="sf-customer-kicker">01 / CHOOSE YOUR TABLE</span><h2 id="public-room-title">The dining room</h2></div><div className="sf-customer-view" role="group" aria-label="Floor view"><button type="button" disabled={!can3D} aria-pressed={mode==='3d'} onClick={()=>setMode('3d')}><Box size={14}/> 3D room</button><button type="button" aria-pressed={mode==='plan'} onClick={()=>setMode('plan')}><MapIcon size={14}/> Floor plan</button></div></div><div className="sf-customer-legend"><span><i/> Available</span><span><i className="unavailable"/> Unavailable</span><span><i className="selected"/> Selected</span><span className="sf-availability-count" role="status">{checking?'Checking tables…':`${availability?.options.filter(o=>o.eligible).length ?? 0} tables available`}</span></div><div className="sf-public-floor-tabs" role="group" aria-label="Booking floor"><button type="button" aria-pressed={floor==='ground'} onClick={()=>setFloor('ground')}>Ground floor</button><button type="button" aria-pressed={floor==='upper'} onClick={()=>setFloor('upper')}>Upper floor</button><span>{floor==='upper'?'Choose an upstairs table for your visit.':'Choose a floor to explore its tables.'}</span></div>{availabilityError&&<p className="sf-public-error" role="alert">{availabilityError}</p>}{mode==='3d'?<RoomBoundary fallback={plan}><Suspense fallback={<div className="sf-customer-loading" role="status">Preparing your 3D dining room…</div>}><Room3D state={roomState} selectedId={selected} onSelect={choose} guestAvailability={optionMap} activeFloor={floor} onFloorChange={setFloor}/></Suspense></RoomBoundary>:plan}<div className="sf-table-shortcuts" aria-label="Choose an available table">{tables.map(t=><button type="button" key={t.id} disabled={pending||checking||!optionMap[t.id]?.eligible} aria-pressed={selected===t.id} onClick={()=>choose(t.id)}>{t.id}<small>{t.capacity} seats · {t.floor==='upper'?'Upper':'Ground'}</small>{selected===t.id&&<Check size={12}/>}</button>)}</div><div className="sf-public-recommendation"><CheckCircle2 size={18}/><p>{checking?'Finding a good fit for your visit…':availability?.explanation ?? 'Choose a valid date, time, and party size to see availability.'}</p></div></section><aside className="sf-guest-panel"><span className="sf-customer-kicker">02 / MAKE IT YOURS</span><h2>Your reservation</h2><div className="sf-selection-summary"><strong>{selectedTable?`Table ${selectedTable.id}`:'Choose your table'}</strong><span>{selectedTable?`${selectedTable.capacity} seats · ${selectedTable.floor==='upper'?'Upper floor':'Ground floor'} · ${selectedTable.zone}`:'Available tables are highlighted on the plan.'}</span><div>{date&&displayDate(date)}<br/>{time&&displayTime(time)} · {party} {party===1?'guest':'guests'} · {duration} min</div></div><form onSubmit={confirm}><div className="sf-guest-field"><label htmlFor="guest-name">Full name</label><input id="guest-name" name="guestName" autoComplete="name" placeholder="Your name" maxLength={80} required disabled={pending}/></div><div className="sf-guest-field"><label htmlFor="guest-email">Email address</label><input id="guest-email" name="guestEmail" type="email" autoComplete="email" placeholder="you@example.com" maxLength={254} required disabled={pending}/></div><div className="sf-guest-field"><label htmlFor="guest-phone">Phone number</label><input id="guest-phone" name="guestPhone" type="tel" autoComplete="tel" placeholder="+91 98765 43210" minLength={7} maxLength={25} required disabled={pending}/></div><div className="sf-guest-field"><label htmlFor="guest-request">Special request <span>(optional)</span></label><textarea id="guest-request" name="specialRequest" placeholder="A special occasion? Let us know." maxLength={500} rows={2} disabled={pending}/></div>{error&&<p className="sf-public-error" role="alert">{error}</p>}<button className="sf-reserve-button" type="submit" disabled={pending||checking||!selected||!optionMap[selected]?.eligible}>{pending?'Saving your table…':'Confirm reservation'}<ArrowUpRight size={18}/></button><p className="sf-guest-note">Availability includes a {settings.defaultCleanupMinutes}-minute cleanup buffer. Your booking is checked again when you confirm.</p></form></aside></div></main>}<footer className="sf-customer-footer"><span>SeatFlow · A calmer kind of dinner rush.</span><a href="/admin/login">Admin login ↗</a></footer></div>;
}
