# Public website and admin verification

Verified locally on 11 December 2026 with Node 22.22 and headless Google Chrome.

- `npm run build`: passed, including frontend and server type checks.
- `npm test`: 24 integration tests passed across two test files.
- Public root opened the landing page; its Reserve action reached `/reserve`.
- Customer reservation page required no login and exposed no admin dashboard.
- Public 3D room rendered; switching to the 2D plan displayed all 10 tables,
  with unavailable choices disabled.
- A synthetic guest completed a booking through the browser form and received
  an opaque confirmation reference.
- Admin sign-in rejected an incorrect password and accepted the development
  admin credentials.
- The admin dashboard displayed the public booking, its email, and its reference.
- Admin login survived browser refresh.
- Sign-out returned to the landing page; reopening `/admin` required login.
- Admin all-dates filtering showed bookings without changing the service date.
- Customer and admin pages fit a 390px mobile viewport without page overflow.
- A clean browser run through customer and admin pages reported no runtime
  exceptions.
- Tests cover public data privacy, disabled signup, non-admin and expired
  sessions, HttpOnly cookies, server-side sign-out, contact validation,
  opening hours, and competing public bookings.

Browser checks used synthetic `SeatFlow Demo Guest` records. They remain in the
local demo database so their details can be inspected in the admin dashboard.
No email or SMS was sent.

The build reports the existing large lazy-loaded Three.js chunk. It does not
prevent the build from succeeding.

Landing-page ownership: after the user's instruction that Claude was working
on it, no further landing-page file edits were made. Customer and admin routes
remain `/reserve`, `/admin/login`, and `/admin`.
