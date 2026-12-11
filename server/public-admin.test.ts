import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { seedDemo } from './seed.ts';
import { SeatFlowService } from './service.ts';

let db: ReturnType<typeof openDb>;
let server: ReturnType<ReturnType<typeof createApp>['listen']>;
let base: string;
type Json = Record<string, any>;
async function call(path: string, body?: Json, cookie?: string, origin?: string) {
  const headers: Record<string,string> = {};
  if(body) headers['Content-Type']='application/json';
  if(cookie)headers.Cookie=cookie;
  if(origin)headers.Origin=origin;
  const res=await fetch(base+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});
  return {status:res.status,body:await res.json() as Json,cookie:(res.headers.get('set-cookie')??'').split(';')[0],headers:res.headers};
}
const booking = (over: Json = {}) => ({guestName:'Public Guest',guestEmail:'guest@example.com',guestPhone:'+91 98765 43210',specialRequest:'Window if possible',partySize:2,startAt:'2027-01-16T19:00',durationMinutes:90,tableId:'T1',...over});
const signin = () => call('/auth/signin',{email:'admin@seatflow.local',password:'SeatFlowDemo!2026'});
beforeEach(async()=>{db=openDb(':memory:');seedDemo(db,'2027-01-15');server=createApp(new SeatFlowService(db,{demoMode:true})).listen(0,'127.0.0.1');await once(server,'listening');base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;});
afterEach(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();});

describe('public customers and private admins',()=>{
 it('allows guest booking and exposes the saved contact details only to admins',async()=>{
   expect((await call('/public/settings')).status).toBe(200);
   const saved=await call('/public/reservations',booking());
   expect(saved.status).toBe(201);expect(saved.body.reservation.bookingReference).toMatch(/^SF-[A-F0-9]{24}$/);
   expect(saved.body.reservation).not.toHaveProperty('id');
   const login=await signin();expect(login.status).toBe(200);
   const state=await call('/state',undefined,login.cookie);
   expect(state.body.reservations.find((r:Json)=>r.bookingReference===saved.body.reservation.bookingReference)).toMatchObject({guestName:'Public Guest',guestEmail:'guest@example.com',guestPhone:'+91 98765 43210',specialRequest:'Window if possible',status:'booked'});
 });
 it('protects every host data and mutation endpoint without a session',async()=>{
   for(const path of ['/state','/settings','/tables','/reservations','/waitlist','/availability?startAt=2027-01-16T19:00&partySize=2'])expect((await call(path)).status).toBe(401);
   for(const path of ['/reservations','/tables/T2/ready','/waitlist','/reservations/x/transition','/waitlist/x/seat','/demo/reset'])expect((await call(path,{})).status).toBe(401);
 });
 it('never includes other guests or contact fields in public availability, layout, or conflict errors',async()=>{
   for(const path of ['/public/tables','/public/settings','/public/availability?startAt=2027-01-15T19:30&partySize=6']){
    const result=await call(path);expect(result.status).toBe(200);
    const text=JSON.stringify(result.body);expect(text).not.toMatch(/guestName|guestEmail|guestPhone|Sharma|Patil|Nair|Menon|Khan|Joshi/);
   }
   const conflict=await call('/public/reservations',booking({tableId:'T5',partySize:4,startAt:'2027-01-15T19:30'}));
   expect(conflict.status).toBe(409);expect(JSON.stringify(conflict.body)).not.toContain('Sharma');
   expect((await call('/public/reservations')).status).toBe(404);
 });
 it('validates contact details and rejects forged states and impossible booking windows',async()=>{
   expect((await call('/public/reservations',booking({guestEmail:''}))).status).toBe(400);
   expect((await call('/public/reservations',booking({guestPhone:'abc'}))).status).toBe(400);
   expect((await call('/public/reservations',booking({partySize:3,tableId:'T1'}))).status).toBe(400);
   expect((await call('/public/reservations',booking({startAt:'2027-01-16T23:00'}))).status).toBe(400);
   const saved=await call('/public/reservations',booking({status:'seated',role:'admin',cleanupMinutes:0}));
   expect(saved.status).toBe(201);expect(saved.body.reservation.status).toBe('booked');
   const row=db.prepare("SELECT status,cleanup_min FROM reservations WHERE guest_email='guest@example.com'").get();expect(row).toMatchObject({status:'booked',cleanup_min:15});
 });
 it('rejects past and closed-time availability queries and returns a deterministic recommendation',async()=>{
   expect((await call('/public/availability?startAt=2027-01-15T18:00&partySize=2')).status).toBe(400);
   expect((await call('/public/availability?startAt=2027-01-16T23:00&partySize=2')).status).toBe(400);
   const result=await call('/public/availability?startAt=2027-01-16T13:00&partySize=3');
   expect(result.status).toBe(200);expect(result.body.recommendedTableId).toBe('T4');
 });
 it('allows only one competing public booking for a table and time',async()=>{
   const results=await Promise.all([call('/public/reservations',booking()),call('/public/reservations',booking({guestName:'Second Guest'}))]);
   expect(results.map(r=>r.status).sort()).toEqual([201,409]);
 });
 it('uses HttpOnly sessions, rejects bad credentials, and invalidates the session on signout',async()=>{
   expect((await call('/auth/signin',{email:'admin@seatflow.local',password:'incorrect'})).status).toBe(401);
   const login=await signin();expect(login.status).toBe(200);
   expect(login.headers.get('set-cookie')).toMatch(/HttpOnly/);expect(login.headers.get('set-cookie')).toMatch(/SameSite=Strict/i);
   expect((await call('/auth/session',undefined,login.cookie)).body.user.role).toBe('admin');
   expect((await call('/state',undefined,login.cookie)).status).toBe(200);
   expect((await call('/auth/signout',{},login.cookie)).status).toBe(200);
   expect((await call('/state',undefined,login.cookie)).status).toBe(401);
   expect((await call('/auth/session',undefined,login.cookie)).body.user).toBeNull();
 });
 it('disables signup and rejects authenticated non-admins and expired sessions',async()=>{
   expect((await call('/auth/signup',{email:'new@example.com',password:'TestPassword123',name:'Test',role:'admin'})).status).toBe(404);
   const value=randomBytes(32).toString('hex');
   db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('non-admin','Guest','guest@local.test','unused','unused','user');
   db.prepare('INSERT INTO auth_sessions VALUES (?,?,?)').run(createHash('sha256').update(value).digest('hex'),'non-admin',Date.now()+60000);
   expect((await call('/state',undefined,'seatflow_session='+value)).status).toBe(403);
   const login=await signin();db.prepare('UPDATE auth_sessions SET expires_at=0').run();
   expect((await call('/state',undefined,login.cookie)).status).toBe(401);
 });
 it('rejects cross-origin mutations and stores password hashes instead of plaintext',async()=>{
   expect((await call('/auth/signin',{email:'admin@seatflow.local',password:'SeatFlowDemo!2026'},undefined,'https://another-site.example')).status).toBe(403);
   const account=db.prepare("SELECT password_hash,salt FROM accounts WHERE role='admin'").get() as {password_hash:string;salt:string};
   expect(account.password_hash).not.toBe('SeatFlowDemo!2026');expect(account.password_hash.length).toBe(128);expect(account.salt.length).toBe(32);
 });
});


async function saveLayout(tables: Json[], cookie?: string) {
 const res=await fetch(base+'/layout',{method:'PUT',headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify({tables})});
 return {status:res.status,body:await res.json() as Json};
}
async function currentLayout(cookie: string) {return (await call('/tables',undefined,cookie)).body.tables as Json[];}

describe('editable layout and bookable upper floor',()=>{
 it('books an upstairs table through the public API with the same conflict checks',async()=>{
  const tables=(await call('/public/tables')).body.tables as Json[];
  expect(tables.filter(t=>t.floor==='upper')).toHaveLength(5);
  const available=await call('/public/availability?startAt=2027-01-16T19:00&partySize=8');expect(available.body.recommendedTableId).toBe('U1');
  const first=await call('/public/reservations',booking({tableId:'U1',partySize:8}));expect(first.status).toBe(201);
  expect((await call('/public/reservations',booking({tableId:'U1',partySize:8}))).status).toBe(409);
 });
 it('allows only admins to publish a layout',async()=>{
  expect((await saveLayout([])).status).toBe(401);
  const login=await signin();const tables=await currentLayout(login.cookie);
  expect((await saveLayout(tables,login.cookie)).status).toBe(200);
 });
 it('persists edited seats, shape, position, and zone and books the updated capacity',async()=>{
  const login=await signin();const tables=await currentLayout(login.cookie);
  const changed=tables.map(t=>t.id==='U5'?{...t,capacity:6,shape:'rect',x:33,y:64,zone:'Upstairs family dining'}:t);
  expect((await saveLayout(changed,login.cookie)).status).toBe(200);
  const publicTable=((await call('/public/tables')).body.tables as Json[]).find(t=>t.id==='U5');
  expect(publicTable).toMatchObject({capacity:6,shape:'rect',x:33,y:64,zone:'Upstairs family dining',floor:'upper'});
  expect((await call('/public/reservations',booking({tableId:'U5',partySize:6}))).status).toBe(201);
 });
 it('protects reserved capacity and floor and rolls back the entire layout on failure',async()=>{
  expect((await call('/public/reservations',booking({tableId:'U5',partySize:4}))).status).toBe(201);
  const login=await signin();const tables=await currentLayout(login.cookie);
  const reduced=tables.map(t=>t.id==='U5'?{...t,capacity:2}:t.id==='U2'?{...t,x:65}:t);
  const rejected=await saveLayout(reduced,login.cookie);expect(rejected.status).toBe(409);expect(rejected.body.error.code).toBe('CAPACITY_COMMITMENT');
  expect((await currentLayout(login.cookie)).find(t=>t.id==='U2')?.x).toBe(64);
  expect((await saveLayout(tables.map(t=>t.id==='U5'?{...t,floor:'ground'}:t),login.cookie)).status).toBe(409);
  expect((await saveLayout(tables.map(t=>t.id==='U5'?{...t,enabled:false}:t),login.cookie)).status).toBe(409);
 });
 it('takes an unused table out of booking and can re-enable it',async()=>{
  const login=await signin();const tables=await currentLayout(login.cookie);
  expect((await saveLayout(tables.map(t=>t.id==='U3'?{...t,enabled:false}:t),login.cookie)).status).toBe(200);
  expect(((await call('/public/tables')).body.tables as Json[]).some(t=>t.id==='U3')).toBe(false);
  expect((await call('/public/reservations',booking({tableId:'U3'}))).status).toBe(409);
  expect((await saveLayout(tables,login.cookie)).status).toBe(200);
  expect(((await call('/public/tables')).body.tables as Json[]).some(t=>t.id==='U3')).toBe(true);
 });
 it('adds a table and moves an unused table between floors',async()=>{
  const login=await signin();const tables=await currentLayout(login.cookie);
  const changed=tables.map(t=>t.id==='U2'?{...t,floor:'ground',x:81,y:82}:t);
  changed.push({id:'U6',capacity:2,shape:'round',floor:'upper',zone:'Upper dining',x:48,y:82,enabled:true});
  expect((await saveLayout(changed,login.cookie)).status).toBe(200);
  expect(((await call('/public/tables')).body.tables as Json[]).find(t=>t.id==='U2')?.floor).toBe('ground');
  expect((await call('/public/reservations',booking({tableId:'U6'}))).status).toBe(201);
 });
 it('rejects overlapping tables, invalid capacities, missing tables, and service-area collisions',async()=>{
  const login=await signin();const tables=await currentLayout(login.cookie);
  const overlap=await saveLayout(tables.map(t=>t.id==='U2'?{...t,x:81,y:20}:t),login.cookie);expect(overlap.status).toBe(409);expect(overlap.body.error.code).toBe('LAYOUT_OVERLAP');
  expect((await saveLayout(tables.map(t=>t.id==='U2'?{...t,capacity:0}:t),login.cookie)).status).toBe(400);
  expect((await saveLayout(tables.filter(t=>t.id!=='U2'),login.cookie)).status).toBe(400);
  expect((await saveLayout(tables.map(t=>t.id==='U2'?{...t,floor:'ground',x:87,y:24}:t),login.cookie)).body.error.code).toBe('SERVICE_AREA');
 });
});


it('keeps upper-floor layout edits when the database reopens and migrates an older ground-only layout once',()=>{
 const directory=mkdtempSync(join(tmpdir(),'seatflow-layout-'));const file=join(directory,'layout.db');
 try {
  let saved=openDb(file);seedDemo(saved,'2027-01-15');
  saved.exec("DELETE FROM tables WHERE floor='upper';DELETE FROM layout_migrations WHERE id='bookable-upper-v1'");saved.close();
  saved=openDb(file);expect(saved.prepare("SELECT COUNT(*) AS count FROM tables WHERE floor='upper'").get()).toMatchObject({count:5});
  saved.prepare("UPDATE tables SET capacity=6,x=33,enabled=0 WHERE id='U5'").run();saved.close();
  saved=openDb(file);expect(saved.prepare("SELECT capacity,x,enabled FROM tables WHERE id='U5'").get()).toMatchObject({capacity:6,x:33,enabled:0});
  expect(saved.prepare("SELECT COUNT(*) AS count FROM tables WHERE floor='upper'").get()).toMatchObject({count:5});saved.close();
 } finally {rmSync(directory,{recursive:true,force:true});}
});
