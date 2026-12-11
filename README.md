# SeatFlow

A public restaurant reservation website and private restaurant admin dashboard. Customers choose an available table on the 3D room or 2D floor plan, enter their details, and book without an account. Admins sign in to view bookings and contact details, track arrivals, manage walk-ins, and release tables after cleaning. Both experiences share one Express API, scheduling service, and SQLite database.

All guests and bookings are synthetic demo data.

## Run it

Requires Node.js 22.18 or later (tested on 22.22). It uses the built-in `node:sqlite` module and runs TypeScript directly with Node's type stripping, so there is no build step or native module.

```bash
npm install
npm run db:reset   # optional: fresh demo data (an empty database is seeded automatically on first start)
npm run dev        # API on http://127.0.0.1:3001 and UI on http://127.0.0.1:5173 (Vite proxies /api)
```

Open http://127.0.0.1:5173/. The staff dashboard needs an admin sign-in. In local demo mode the server provisions `admin@seatflow.local` with password `SeatFlowDemo!2026`. Outside demo mode, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (see `.env.example`).

To run the two halves in separate terminals, use `npm run api` and `npm run web`.

| Command | What it does |
| --- | --- |
| `npm run dev` | API (watch mode) and Vite dev server |
| `npm run api` / `npm run start:api` | API only, with or without watch mode |
| `npm run db:reset` | Recreates the schema and loads the 7:00 PM demo service |
| `npm test` | Integration tests against a temporary SQLite file |
| `npm run typecheck` | Type-checks the frontend and the server |
| `npm run build` | Type-checks and builds the frontend |

Configuration is optional. Copy `.env.example` to `.env` to change the port, the database file or demo mode. The database (`data/`) and `.env` are git-ignored.

## Architecture

```
Browser (React) ──/api──▶ Vite dev server :5173 ──proxy──▶ Express API :3001 ──▶ SQLite (data/seatflow.db, WAL)
```

There is one backend process and one database file. The server is the source of truth:

- On load, the UI reads one consistent snapshot (`GET /api/state`). It then reloads after every change and every 15 seconds, so counters, lists and the floor plan always come from the same data.
- The frontend's domain helpers (`src/domain/scheduling.ts`) still drive the instant previews in forms. They are advisory: the server re-checks every booking and seating inside a write transaction.
- `src/api/client.ts` is the typed API client. It maps server responses onto the UI's existing `AppState`, which kept the UI unchanged.

| File | Role |
| --- | --- |
| `server/service.ts` | Scheduling, recommendations, reservation lifecycle, waitlist, validation |
| `server/db.ts` | Schema, constraints, indexes, `BEGIN IMMEDIATE` transaction helper |
| `server/time.ts` | Restaurant time zone conversions; API timestamps with an explicit offset |
| `server/app.ts` | Express routes and structured errors |
| `server/seed.ts`, `server/reset.ts` | Repeatable demo data and the reset command |
| `server/api.test.ts` | Integration tests over HTTP against a temporary database |

## Scheduling rules

- **Blocking window.** A reservation holds its table for `[start, start + duration + cleanup)`. The default is 90 minutes plus 15 minutes of cleanup. Two windows overlap when `candidateStart < existingEnd AND existingStart < candidateEnd`, so a booking that starts exactly when the previous cleanup ends is accepted.
- **Only booked, arrived and seated reservations block.** Cancelled, no-show and completed ones release the table. Windows are absolute instants, so different dates never conflict.
- **Booking versus seating.** Whether a table can take a future booking depends only on the schedule. Seating someone now also requires the table to be physically `ready` (not `occupied` or `cleaning`), and the visit from the actual seating time plus cleanup must not run into the next booking.
- **Seating moves the window.** When a party sits down, the server records `seatedAt` and moves the reservation's blocking window to start then. Late or early seating is therefore checked against the real time.
- **Opening hours** are 12:00 to 23:00 in Asia/Kolkata. The dining period (start to start + duration) must fit inside them. **Cleanup may run past closing.** Parties can only be seated while the restaurant is open.
- **Recommendation.** The server picks the smallest table that fits, breaks ties by table number, and returns the eligible alternatives and a one-sentence reason. When nothing fits, it returns `available: false` with an explanation, never a guess.
- **Lifecycle.** A reservation moves booked → arrived → seated → completed. It can be cancelled while booked or arrived, and marked a no-show while booked. Any other transition is rejected with 409. Completing a visit sets the table to `cleaning`. Someone must press "Mark ready" before the table can be seated again.
- **Waitlist.** Entries are listed oldest first. Each table is suggested to the longest-waiting party that fits. Seating a walk-in is one transaction: validate the table, create a seated reservation, mark the table occupied, and link the entry. An entry cannot be seated twice. No waiting times are promised.

## Data integrity and concurrency

- Every check-then-write runs in `BEGIN IMMEDIATE`, which takes SQLite's write lock before availability is read. This covers booking, seating, completing, mark-ready, waitlist changes and reset. Two competing requests therefore produce one success and one `409`. A test checks this across two separate database connections.
- The busy timeout is 5 seconds. If the lock still isn't free, the API answers `503 DATABASE_BUSY` with `Retry-After`, and the server keeps running.
- The schema adds its own safeguards:
  - Foreign keys
  - CHECK constraints on statuses, sizes, durations and the window arithmetic
  - A partial unique index allowing one seated party per table
  - A unique index linking each waitlist entry to at most one reservation
  - A partial index for conflict lookups
- All SQL is parameterized. Errors never expose stack traces.
- **Time.** The database stores instants as UTC epoch milliseconds. The API sends ISO 8601 with the restaurant's offset (`2026-12-11T19:00:00+05:30`). A plain wall-clock input such as `2026-12-11T19:30` is read in the restaurant's zone, whatever zone the server runs in.

## Demo mode and the service clock

The UI lets the host move a "service time" to try out a dinner service. That clock is held on the server (`settings.demo_clock_ms`), and every time-dependent check uses it. It only exists in **demo mode**, which is the default for local development (`DEMO_MODE=1`). The UI labels it "Simulated time." With `DEMO_MODE=0` (or `NODE_ENV=production`), the server uses the real clock and rejects `PUT /api/demo/clock` and `POST /api/demo/reset` with 403.

The seed builds a 7:00 PM service: one occupied table, one table being cleaned, an arrived party, a booking at the exact cleanup boundary, a 6-top with no free table, a cancelled booking, tomorrow's booking on the same table, and three walk-ins.

## API

All staff endpoints return JSON and require an admin session cookie (`POST /api/auth/signin`). Errors look like this:

```json
{ "error": { "code": "TABLE_UNAVAILABLE", "message": "Table T5 is reserved during this visit: Held for Priya Sharma, 7:30 PM–9:15 PM incl. cleanup.", "field": "tableId" } }
```

Status codes: 400 invalid input, 401/403 not signed in or not allowed, 404 missing resource, 409 scheduling or state conflict, 503 database busy.

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Liveness and database check |
| `GET /api/settings` | Name, time zone, hours, defaults, demo mode, current service time |
| `GET /api/state` | Settings, tables, reservations and waitlist, read in one transaction |
| `GET /api/tables` | Tables with physical status (`ready`, `occupied`, `cleaning`) |
| `POST /api/tables/:id/ready` | Cleaning → ready |
| `GET /api/reservations?date=YYYY-MM-DD` | Reservations starting on that restaurant-local date |
| `POST /api/reservations` | `{ guestName, partySize, startAt, durationMinutes?, tableId? }`. Without `tableId` the recommended table is used. |
| `POST /api/reservations/:id/transition` | `{ to: "arrived" \| "seated" \| "completed" \| "cancelled" \| "no_show", tableId? }`. `tableId` seats the party at another table. |
| `GET /api/availability?startAt=&partySize=&durationMinutes=` | Recommendation, alternatives, a reason for every table |
| `GET /api/waitlist` | Waiting parties, oldest first, each with a table suggestion |
| `POST /api/waitlist` | `{ guestName, partySize, arrivedAt? }`. `arrivedAt` is `HH:mm` today or ISO, and cannot be in the future. |
| `POST /api/waitlist/:id/seat` | `{ tableId? }`. Seats the party atomically. |
| `POST /api/waitlist/:id/cancel` | Party left before being seated |
| `PUT /api/demo/clock` | Demo mode only: `{ now }` |
| `POST /api/demo/reset` | Demo mode only: reload the demo service |

Reservation editing (`PATCH`) is left out because the UI has no edit flow. Guest-facing booking endpoints live under `/api/public/*`.

## Tests

`npm test` starts the real Express app on a temporary SQLite file and drives it over HTTP. It covers:

1. Overlapping bookings are rejected.
2. A booking exactly at the end of cleanup is accepted.
3. The smallest suitable table is recommended, with a deterministic tie-break and an explicit "unavailable" result.
4. Different dates don't conflict.
5. Cancelling releases the table.
6. Invalid transitions are rejected.
7. Occupied and cleaning tables cannot be seated.
8. Walk-ins cannot overlap upcoming bookings and cannot be seated twice.
9. Two competing bookings give one success and one conflict, including across two connections.
10. Complete, clean, mark ready, then seat again.
11. Data survives a restart.

They also cover input validation, opening hours, waitlist order, timestamp format, and the 503 response under lock contention.

## Known limitations and production follow-ups

- **Security.** This is a local prototype. Before it is exposed publicly it needs HTTPS with secure cookies, proper staff account management, and authorization beyond a single admin role. It also needs rate limiting and abuse protection on the public booking endpoints, CSRF tokens (today only the Origin header is checked), and an audit log.
- One restaurant and one server process. SQLite in WAL mode is plenty for a single host stand. Several locations or many concurrent staff would call for Postgres, using an exclusion constraint on the reservation window.
- `node:sqlite` is still marked experimental in Node 22. Its warning is silenced in the npm scripts.
- Startup uses additive migrations for guest contact fields and booking references. `db:reset` replaces restaurant reservations and demo data; admin accounts are retained.
- Combining tables for large parties, editing reservations, and per-day opening hours are not supported.
- The UI's instant previews duplicate the server rules in `src/domain/scheduling.ts`. The server is authoritative, but the two copies could drift; a shared module would remove that risk.
- Updates reach other screens by 15-second polling, not push.
- The UI does wall-clock arithmetic in the browser's local time. That is exact for Asia/Kolkata, which has no daylight saving. A browser in a zone with daylight saving could show previews an hour off around the change, though the server's checks stay correct.


## Public website and admin access

| URL | Experience |
| --- | --- |
| `/` | Animated landing page (redirects to `/landing.html`) |
| `/reserve` | Public 3D/2D table selection and guest booking |
| `/admin/login` | Admin login |
| `/admin` | Private host dashboard |

Local demo admin: **admin@seatflow.local** / **SeatFlowDemo!2026**.
Only local development demo mode provides these defaults. Set `ADMIN_EMAIL`
and `ADMIN_PASSWORD` for other environments. Passwords use salted scrypt hashes.
Session tokens are random, hashed in SQLite, and sent in HttpOnly, SameSite=Strict
cookies. Production cookies require HTTPS. Successful login survives refresh;
sign-out invalidates the server session. Public signup is disabled.

Guest details include name, email, phone, and an optional request. Public API
responses never include other guests’ personal details. Booking references are
opaque random values. Confirmation is on screen; no email or SMS is sent.

Public endpoints (no login):
- `GET /api/public/settings`
- `GET /api/public/tables` (layout/capacity only)
- `GET /api/public/availability?startAt=&partySize=&durationMinutes=`
- `POST /api/public/reservations` with `guestName`, `guestEmail`, `guestPhone`,
  `specialRequest?`, `partySize`, `startAt`, `durationMinutes?`, and `tableId`.

Account endpoints:
- `POST /api/auth/signin` with `email` and `password`.
- `GET /api/auth/session`.
- `POST /api/auth/signout`.

All other restaurant API routes require an admin session, except `/api/health`.
The admin can search by name, contact information, or booking reference and
filter reservations by date (or all dates) and active/closed/all statuses.
The Refresh action reloads current bookings without changing the service clock.

For a production-build preview, run `npm run start:api` in one terminal and
`npm run build && npm run preview` in another. Vite preview proxies the same API.

The approved implementation prompt is recorded in
[docs/PUBLIC-ADMIN-PROMPT.md](docs/PUBLIC-ADMIN-PROMPT.md) and linked from PROMPTS.md.
The additional `server/public-admin.test.ts` suite checks guest booking, data
privacy, unauthorized access, admin sessions, invalid credentials, disabled
signup, expiry, role checks, and competing public requests.


## Layout, upper-floor bookings, and service calendar

Admin navigation now includes **Layout & seats** and **Calendar & load**.

- Drag tables or use arrow keys in the layout editor; edit seats (1–12), shape,
  zone, floor, and booking availability. Add tables and save to publish. The 3D
  preview uses the same room component and table coordinates as customer booking.
- Existing reservations are protected: capacity cannot drop below a booked
  party size, and a reserved table cannot be moved between floors or disabled.
  Overlapping furniture, room boundaries, and service-area collisions are rejected.
- The upper floor now has five real, bookable tables: U1 (8 seats), U2 and U3
  (2 seats each), U4 and U5 (4 seats each). Both floors use the same transactional
  booking checks. Existing databases migrate once without resetting reservations.
- `PUT /api/layout` is admin-only. Customer table data refreshes on focus and
  every 15 seconds, keeping published seat counts and layout positions current.
- The calendar shows a seven-day load overview, per-table booking timeline,
  cleanup buffers, peak occupancy, covers, and same-table conflict warnings.
  Click a booking for guest details; filter by day and floor.
- Scheduled load = union of active booked table-minutes (including cleanup)
  divided by bookable table-minutes during opening hours. Completed visits are
  shown but do not hold capacity. Simultaneous bookings at separate tables
  count toward load and are not flagged as conflicts.
- Landing preview: `/reserve?embed=room` renders the actual public room.
  Check my table forwards date, time, party size, and duration to `/reserve`,
  scrolling directly to the seating layout.

The public, admin, and landing room views share the saved layout; the admin also
shows physical service status, while customers see availability for their visit.

Direct admin links: `/admin?view=layout` and `/admin?view=calendar`.
See [docs/LAYOUT-AND-CALENDAR.md](docs/LAYOUT-AND-CALENDAR.md) for verification.
