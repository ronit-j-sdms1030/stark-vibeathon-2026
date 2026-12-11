# Approved implementation prompt — public website and private admin

Tool: OpenAI Codex. User instruction: “forgte claude you log this prompt and implement it”

The following is the implementation prompt approved by the user:

```text
Update the existing SeatFlow project to separate the public customer
experience from the private restaurant admin dashboard.

Implement the changes directly. Preserve the animated landing page,
existing 3D seating plan, reservation rules, and working backend.
Inspect the latest files first because another coding tool has been
working on authentication and landing-page integration.

Do not rebuild the application from scratch.
Do not delegate to sub-agents.

REQUIRED USER FLOW

CUSTOMER:
Open website → Landing page → Reserve a table → Select date,
time and party size → View available tables on the floor plan →
Choose a table → Enter booking details → Confirm reservation.

Customers do NOT need an account, password, or sign-in.
They must never see the restaurant management dashboard.

ADMIN:
Admin login → Private dashboard → View and manage all reservations,
guest details, tables, arrivals, cancellations, and walk-ins →
Sign out.

ROUTES
- / : Public animated landing page.
- /reserve : Public reservation experience and seating plan.
- /admin/login : Admin sign-in.
- /admin : Protected restaurant management dashboard.

Preserve the existing /landing.html URL if needed.
Redirect the old /%20a dashboard URL to /admin, with authentication.
Unknown URLs should show a useful page with a Home link.

LANDING PAGE
- Preserve its design and motion.
- Make “Reserve a table” the primary CTA.
- Every reservation CTA opens /reserve.
- Remove customer sign-in, create-account, and account greetings.
- Add a discreet “Admin login” link in the footer.
- The public home page must remain accessible after admin sign-out.

PUBLIC RESERVATION EXPERIENCE
Build a customer-focused layout around the existing floor plan.

Header:
- SeatFlow branding linking to Home.
- Restaurant name.
- “Back to home” link.

Booking controls:
- Date.
- Start time.
- Party size.
- Dining duration if supported; otherwise show the default clearly.
- Restaurant opening hours.

Floor plan:
- Reuse the existing 3D seating component where practical.
- Keep the existing 2D fallback.
- Show table numbers, capacities, and availability for the selected
  booking window.
- Clearly distinguish Available, Unavailable, and Selected.
- Disable unavailable tables.
- Recommend the smallest suitable available table.
- Explain the recommendation briefly.
- Update availability when booking controls change.

Customer booking form:
- Full name.
- Email.
- Phone number.
- Optional special request, only if straightforward to support.
- Selected table, date, time, party size, and duration summary.
- “Confirm reservation” action.

Validate on the frontend and backend.
Preserve entered details when a request fails.
Prevent duplicate submissions while a request is pending.

Confirmation:
- Show the booking reference.
- Guest name.
- Restaurant.
- Table.
- Date and time.
- Party size.
- A “Back to home” action.
- A “Make another reservation” action.
- Do not claim an email or SMS was sent unless delivery exists.

Do not expose:
- Other guests’ names or contact details.
- Reservation lists.
- Staff notes.
- Arrive, seat, complete, clean, reset, or administrative actions.
- Internal dashboard counters or waitlist details.

ADMIN AUTHENTICATION
Inspect the authentication code already present.

The admin must use server-verified credentials.
Do not use a localStorage flag or hardcoded frontend password.

- Use hashed passwords.
- Use server-side sessions with HttpOnly cookies.
- Restore a valid session after refresh.
- Reject invalid credentials with a useful generic error.
- Rate-limit login attempts.
- End the server session on sign-out.
- Redirect signed-out admins to the public landing page.
- Require authentication on every private backend endpoint.
- Enforce the admin role on the server.

Disable public account creation.
Existing customer or test accounts must not automatically gain
admin privileges.

Provide one explicit development admin account:
Email: admin@seatflow.local
Password: SeatFlowDemo!2026

These are local demo credentials only:
- Seed them only in development/demo mode.
- Hash the password before storage.
- Make seeding idempotent.
- Do not reset the password on every startup.
- Allow environment variables to override the credentials.
- Require explicit credentials outside development/demo mode.
- Document the local credentials in the README.

Keep authentication in the actual backend rather than relying
exclusively on a Vite plugin. Ensure the frontend uses the same
backend session through the existing API proxy.

ADMIN DASHBOARD
Reuse the existing host dashboard at /admin.

The admin should see:
- All reservations.
- Guest name, email, and phone.
- Booking reference.
- Table number.
- Date, time, party size, and status.
- Special requests if implemented.
- Search by guest name or booking reference.
- Filter by service date and reservation status.
- Existing table management, reservation lifecycle, and walk-in tools.

Keep a visible admin header:
- “Admin dashboard”.
- Admin name or email.
- “View website”.
- “Sign out”.

Publicly created bookings must appear in the admin dashboard.
Refresh data on entry, after mutations, and through a Refresh action.
WebSockets are unnecessary.

BACKEND SEPARATION
Adapt endpoint names to the current backend.

Public endpoints should support:
- Reading safe restaurant settings.
- Reading sanitized table layout and capacity.
- Checking availability for a booking window.
- Creating a reservation.

Admin endpoints should support:
- Listing reservations with guest information.
- Managing reservation statuses.
- Managing table readiness and walk-ins.
- Existing administrative operations.

Public responses must never include other guests’ personal details.
Do not fetch private records and merely hide fields in the UI.

Return:
- 400 for invalid input.
- 401 for missing or expired admin sessions.
- 403 for authenticated accounts without admin permission.
- 409 for reservation conflicts.

BOOKING CONSISTENCY
Public and admin reservations must use:
- The same database.
- The same scheduling service.
- The same capacity checks.
- The same dining-duration and cleanup-buffer rules.

Keep transactional conflict prevention:
Recheck availability and create the reservation atomically.
If two customers select the same table and overlapping time,
only one booking may succeed.

Do not trust availability, prices, capacities, statuses, or table
eligibility submitted by the browser.

Use an opaque, unpredictable public booking reference.
Do not add an unrestricted reservation lookup that exposes guest data.

FRONTEND STRUCTURE
Separate customer pages and admin pages into distinct components.

Remove any global AccountGate that forces customers to sign in.
Apply the admin authentication guard only to private admin routes.

Preserve the existing visual quality:
- Warm hospitality palette.
- Clear typography.
- Responsive mobile layouts.
- Accessible forms and keyboard controls.
- Restrained motion with reduced-motion support.
- Useful loading, error, empty, and success states.

VERIFICATION
Run the build and relevant tests.

Verify:
1. The root URL opens the landing page.
2. Reserve opens the public floor plan without login.
3. A guest can complete a reservation.
4. Unavailable tables cannot be booked.
5. The new reservation appears in the admin dashboard.
6. Logged-out visitors cannot access private admin APIs.
7. Public responses contain no other guests’ personal information.
8. Incorrect admin credentials are rejected.
9. Admin login persists after refresh.
10. Sign-out invalidates the session.
11. Public signup cannot create an admin.
12. Competing requests cannot double-book a table.
13. The public flow works on mobile.
14. Existing 3D seating and 2D fallback continue working.

Use temporary test data where possible.
Report only checks actually performed.

DELIVERY
- Implement and connect the complete flow.
- Update README with run commands and local admin credentials.
- Update .env.example and keep secrets/databases excluded from Git.
- Record this prompt in PROMPTS.md.
- Share the public website URL and admin login URL.
- State any remaining limitations clearly.

Begin by inspecting the existing frontend, backend, authentication,
and routing. Give a short plan, then implement immediately.
Prioritize the complete guest-booking and private-admin workflows.
```
