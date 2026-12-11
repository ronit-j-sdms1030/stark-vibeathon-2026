import { describe,expect,it } from 'vitest';
import { calendarDay } from './calendar';
import type { AppState,Reservation } from './types';
const date='2027-01-15';
const booking=(over:Partial<Reservation>={}):Reservation=>({id:'a',guestName:'Guest',partySize:2,tableId:'T1',start:date+'T12:00',durationMin:60,status:'booked',source:'reservation',...over});
const state=(reservations:Reservation[]):AppState=>({version:1,restaurantName:'Demo',serviceTime:date+'T12:00',tables:[{id:'T1',capacity:2,zone:'Window',shape:'round',x:20,y:20,floor:'ground',enabled:true}],reservations,walkIns:[],cleaningTableIds:[]});
describe('service calendar load and overlap',()=>{
 it('counts dining and cleanup time against available table time',()=>{const result=calendarDay(state([booking()]),date,'12:00','14:00');expect(result.load).toBe(62.5);expect(result.peakPercent).toBe(100);expect(result.covers).toBe(2);expect(result.conflicts).toHaveLength(0)});
 it('allows exact cleanup boundaries and flags a real overlap',()=>{const a=booking(),b=booking({id:'b',start:date+'T13:15',durationMin:30});expect(calendarDay(state([a,b]),date,'12:00','14:00').conflicts).toHaveLength(0);const conflict=calendarDay(state([a,{...b,start:date+'T13:14'}]),date,'12:00','14:00');expect(conflict.conflicts).toHaveLength(1);expect(conflict.load).toBeLessThanOrEqual(100)});
 it('does not label simultaneous bookings on different floors as a conflict',()=>{const s=state([booking(),booking({id:'b',tableId:'U1'})]);s.tables.push({...s.tables[0],id:'U1',floor:'upper'});const result=calendarDay(s,date,'12:00','14:00');expect(result.conflicts).toHaveLength(0);expect(result.peak).toBe(2);expect(calendarDay(s,date,'12:00','14:00','upper').tables.map(t=>t.id)).toEqual(['U1'])});
 it('excludes cancelled and no-show reservations from load and completed visits from holds',()=>{const s=state([booking({status:'cancelled'}),booking({id:'b',status:'no_show'}),booking({id:'c',status:'completed',completedAt:date+'T12:45'})]);const result=calendarDay(s,date,'12:00','14:00');expect(result.load).toBe(0);expect(result.reservations).toBe(1);expect(result.covers).toBe(2)});
 it('clips holds at opening hours and excludes other dates',()=>{const s=state([booking({start:date+'T11:30'}),booking({id:'next',start:'2027-01-16T12:00'})]);const result=calendarDay(s,date,'12:00','14:00');expect(result.load).toBe(37.5);expect(result.reservations).toBe(1)});
});
