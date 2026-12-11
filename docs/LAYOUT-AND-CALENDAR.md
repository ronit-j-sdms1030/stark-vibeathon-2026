# Editable layout, upper-floor bookings, and calendar

The customer, admin, and landing preview share the same table IDs, capacity,
shape, floor, and x/y positions from SQLite. The landing embeds the actual
booking room, rather than maintaining an independent illustrated layout.

Admin → Layout & seats:
1. Pick Ground or Upper.
2. Drag a table or use arrow keys (Shift moves further).
3. Change seats, shape, floor, zone, and booking availability.
4. Save layout to publish. Discard abandons local edits.
5. Use 3D preview to inspect the same scene used by customers.

Admin → Calendar & load:
- Navigate days, select a date, or select a day from the week overview.
- Filter by floor.
- Inspect scheduled table load, peak occupancy, reservations, covers, conflicts.
- Click timeline blocks for guest and booking details.
- Hatched tails represent cleanup. Red indicates overlapping active holds on
  the same table; simultaneous bookings at separate tables are normal.

The upper room's old decorative furnishings are now five persistent bookable
records. Existing reservations survive migration. Layout writes are validated
and transactional. Active reservations prevent capacity reductions below party
size, floor reassignment, or disabling their table. Invalid layouts leave the
entire saved layout unchanged.

Verification:
- 37 automated tests pass, including layout validation, role protection,
  upstairs bookings/conflicts, migration/persistence, calendar load arithmetic,
  overlap boundaries, completed/cancelled cases, and floor filtering.
- Browser: changed U5 seats and position, saved, refreshed, and verified the
  values persisted; restored the original U5 configuration afterward.
- Browser: selected U2 upstairs, verified upper-floor 3D and 2D tables, and
  completed a synthetic booking with an upper-floor confirmation.
- Browser: calendar rendered 15 table rows, load statistics, booking details,
  and a 390px mobile layout without page overflow.
- Browser: public/admin table geometry matched exactly via their respective APIs.
- Browser: landing used the live room iframe and Check my table opened /reserve
  with booking preferences; guest count and visit length were preserved.
- A clean calendar/shared-preview browser run reported no runtime exceptions.

Synthetic upstairs demo booking: Upper Floor Demo (upper.demo@example.com).
No email or SMS was sent. The demo record remains available in admin.
