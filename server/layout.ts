/** Bookable tables matching the upper room's former decorative furnishings. */
export const UPPER_TABLES = [
  { id: 'U1', capacity: 8, zone: 'Upper dining', shape: 'rect', x: 29, y: 27, floor: 'upper' },
  { id: 'U2', capacity: 2, zone: 'Upper windows', shape: 'round', x: 64, y: 20, floor: 'upper' },
  { id: 'U3', capacity: 2, zone: 'Upper windows', shape: 'round', x: 81, y: 20, floor: 'upper' },
  { id: 'U4', capacity: 4, zone: 'Upper dining', shape: 'square', x: 73, y: 58, floor: 'upper' },
  { id: 'U5', capacity: 4, zone: 'Upper dining', shape: 'square', x: 29, y: 64, floor: 'upper' },
] as const;
