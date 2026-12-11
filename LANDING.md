# SeatFlow website entry

Open http://127.0.0.1:5173/ to enter through the animated landing page.

- `/landing.html`: standalone animated landing.
- `/reserve`: public customer floor plan and guest reservation form; no login.
- `/admin/login`: private restaurant admin login.
- `/admin`: authenticated host dashboard.
- `/%20a`: legacy redirect to the guarded admin route.

`src/entry.ts` handles the home/legacy redirects. `src/main.tsx` selects the
customer or admin screen. `public/landing.html` contains the landing CSS, markup,
and JavaScript and is copied into the production build.

Landing preview actions use explicitly labeled sample data. Actual customer
bookings go through the shared SQLite backend. Motion can be paused and
reduced-motion preferences are respected. Google Fonts are optional; system
font fallbacks are included.

See README.md for startup commands, local admin credentials, and API details.
See docs/PUBLIC-ADMIN-PROMPT.md for the approved implementation prompt.

## Restaurant landing (current design)

`public/landing.html` is one self-contained page (inline CSS and JS, no build step) with three sections, numbered 1 2 3 on the right:

1. **Hero.** Warm linen on the left with top-down plates (Unsplash photos, slowly turning), dark stone on the right. The headline reads "Yes! we're open!" or "Sorry, we're closed." from `/api/public/settings`, with the real hours. "Reserve a table" goes to `/reserve` (guests, no account). The ADMIN box and "Admin sign in" go to `/admin/login`.
2. **The room.** A revolving CSS 3D model of the restaurant: glass storefront facing the road, cars driving past, crosswalk, sidewalk trees, entrance and kitchen. Tables come from `/api/public/tables`. Drag or use the arrow keys to turn it. "Check my table" calls `/api/public/availability` and books nothing; the recommended table lights up with a "Your seat" pin, then the guest confirms on `/reserve`.
3. **How to book.** Three steps, plus a reserve button and an admin sign-in button.

With reduced motion the room doesn't auto-turn, the cars stand still, and everything is visible.
