import type { AppState, Reservation } from './types';
import { CLEANUP_BUFFER_MIN } from './rules';
import { toMs } from './time';
export type CalendarFloor = 'all' | 'ground' | 'upper';
export function calendarDay(state: AppState, date: string, opening='12:00', closing='23:00', floor: CalendarFloor='all') {
 const start=toMs(date+'T'+opening),end=toMs(date+'T'+closing),span=end-start;
 const tables=state.tables.filter(t=>floor==='all'||(t.floor??'ground')===floor);
 const bookable=tables.filter(t=>t.enabled!==false);
 const events=state.reservations.filter(r=>tables.some(t=>t.id===r.tableId)&&!['cancelled','no_show'].includes(r.status)).map(r=>{
  const from=toMs(r.seatedAt??r.start);
  const diningEnd=r.status==='completed'&&r.completedAt?toMs(r.completedAt):from+r.durationMin*60000;
  return {reservation:r,from,to:diningEnd+CLEANUP_BUFFER_MIN*60000,diningEnd,active:r.status!=='completed'};
 }).filter(e=>e.from<end&&e.to>start);
 const active=events.filter(e=>e.active);
 const conflicts:{tableId:string;a:Reservation;b:Reservation}[]=[];
 for(let i=0;i<active.length;i++)for(let j=i+1;j<active.length;j++){const a=active[i],b=active[j];if(a.reservation.tableId===b.reservation.tableId&&a.from<b.to&&b.from<a.to)conflicts.push({tableId:a.reservation.tableId,a:a.reservation,b:b.reservation});}
 function occupied(from:number,to:number){let total=0;for(const t of bookable){const ranges=active.filter(e=>e.reservation.tableId===t.id).map(e=>[Math.max(from,e.from),Math.min(to,e.to)]).filter(([a,b])=>b>a).sort((a,b)=>a[0]-b[0]);let last=-Infinity;for(const [a,b]of ranges){total+=Math.max(0,b-Math.max(a,last));last=Math.max(last,b);}}return total;}
 const load=span>0&&bookable.length?occupied(start,end)/(span*bookable.length)*100:0;
 let peak=0;for(const at of [start,...active.map(e=>Math.max(start,e.from))]){if(at>=end)continue;peak=Math.max(peak,new Set(active.filter(e=>e.from<=at&&at<e.to).map(e=>e.reservation.tableId)).size);}
 const hours=[];for(let at=start;at<end;at+=3600000){const until=Math.min(end,at+3600000);hours.push({at,load:bookable.length?occupied(at,until)/((until-at)*bookable.length)*100:0});}
 return {start,end,span,tables,events,active,conflicts,hours,load,peak,peakPercent:bookable.length?peak/bookable.length*100:0,covers:events.reduce((n,e)=>n+e.reservation.partySize,0),reservations:events.length,bookableTables:bookable.length};
}
