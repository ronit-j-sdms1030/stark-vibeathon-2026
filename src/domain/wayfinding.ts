import type { Table } from './types';

/*
 * Walking directions from the front door to a table.
 *
 * The floor plan stores table centres as percentages of the room. Here the
 * room is treated as a 16 m x 11.6 m floor, every table (with its chairs), the
 * bar and the host stand become obstacles on a 20 cm grid, and A* finds the
 * shortest walkable route. The route is then straightened (string-pulling) and
 * turned into short spoken-style steps. Both the 2D plan and the 3D room draw
 * the same points, so the picture and the text always agree.
 */

export interface Point {
  x: number;
  z: number;
}

export interface Route {
  /** Polyline in room metres, starting at the entrance. */
  points: Point[];
  /** Walking distance in metres. */
  distance: number;
  steps: string[];
}

interface Rect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export const ROOM_W = 16;
export const ROOM_D = 11.6;
/** Just inside the front door, bottom right of the plan. */
export const ENTRANCE: Point = { x: 5.6, z: 5.25 };
/** Bar counter, stools and back shelf. */
export const BAR: Rect = { x0: 4.95, x1: 8, z0: -ROOM_D / 2, z1: 2.1 };
export const HOST_STAND: Rect = { x0: 6.85, x1: 7.55, z0: 4.38, z1: 4.82 };
/** Potted plants (centres); each blocks a small square. */
export const PLANTS: Point[] = [
  { x: -7.45, z: -5.25 },
  { x: -7.45, z: 5.2 },
  { x: 4.1, z: -5.25 },
];

const CELL = 0.2;
const COLS = Math.round(ROOM_W / CELL);
const ROWS = Math.round(ROOM_D / CELL);
/** Gap kept between the route and any chair or counter. */
const CLEARANCE = 0.12;
const WALL_MARGIN = 0.35;
/** Extra cost of a cell right next to an obstacle, so routes keep to the aisles. */
const NEAR_COST = 1.8;

export const tableWorld = (t: Pick<Table, 'x' | 'y'>): Point => ({
  x: (t.x / 100 - 0.5) * ROOM_W,
  z: (t.y / 100 - 0.5) * ROOM_D,
});

export const worldToPercent = (p: Point) => ({ x: (p.x / ROOM_W + 0.5) * 100, y: (p.z / ROOM_D + 0.5) * 100 });

/** Half-extents of a table including its chairs or benches, in metres. */
export function footprint(t: Pick<Table, 'shape'>): { hx: number; hz: number } {
  if (t.shape === 'round') return { hx: 0.72, hz: 1.28 };
  if (t.shape === 'square') return { hx: 1.31, hz: 1.31 };
  return { hx: 1.8, hz: 1.35 };
}

const grow = (r: Rect, d: number): Rect => ({ x0: r.x0 - d, x1: r.x1 + d, z0: r.z0 - d, z1: r.z1 + d });
const inside = (r: Rect, x: number, z: number) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;

function tableRect(t: Table, pad: number): Rect {
  const p = tableWorld(t);
  const f = footprint(t);
  return { x0: p.x - f.hx - pad, x1: p.x + f.hx + pad, z0: p.z - f.hz - pad, z1: p.z + f.hz + pad };
}

const cellX = (c: number) => -ROOM_W / 2 + (c + 0.5) * CELL;
const cellZ = (r: number) => -ROOM_D / 2 + (r + 0.5) * CELL;
const colOf = (x: number) => Math.min(COLS - 1, Math.max(0, Math.floor((x + ROOM_W / 2) / CELL)));
const rowOf = (z: number) => Math.min(ROWS - 1, Math.max(0, Math.floor((z + ROOM_D / 2) / CELL)));

interface Grid {
  blocked: Uint8Array;
  near: Uint8Array;
}

function buildGrid(tables: Table[]): Grid {
  const obstacles: Rect[] = [
    ...tables.map((t) => tableRect(t, CLEARANCE)),
    grow(BAR, CLEARANCE),
    grow(HOST_STAND, CLEARANCE),
    ...PLANTS.map((p) => grow({ x0: p.x, x1: p.x, z0: p.z, z1: p.z }, 0.35 + CLEARANCE)),
  ];
  const blocked = new Uint8Array(COLS * ROWS);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const x = cellX(c);
      const z = cellZ(r);
      const wall = Math.abs(x) > ROOM_W / 2 - WALL_MARGIN || Math.abs(z) > ROOM_D / 2 - WALL_MARGIN;
      if (wall || obstacles.some((o) => inside(o, x, z))) blocked[r * COLS + c] = 1;
    }
  }
  const near = new Uint8Array(COLS * ROWS);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (!blocked[r * COLS + c]) continue;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr;
          const cc = c + dc;
          if (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) near[rr * COLS + cc] = 1;
        }
      }
    }
  }
  return { blocked, near };
}

/** Small binary min-heap of grid indices keyed by priority. */
class MinHeap {
  private items: number[] = [];
  private prio: number[] = [];

  get size() {
    return this.items.length;
  }

  push(item: number, p: number) {
    const a = this.items;
    const q = this.prio;
    a.push(item);
    q.push(p);
    let i = a.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (q[parent] <= q[i]) break;
      [a[parent], a[i]] = [a[i], a[parent]];
      [q[parent], q[i]] = [q[i], q[parent]];
      i = parent;
    }
  }

  pop(): number {
    const a = this.items;
    const q = this.prio;
    const top = a[0];
    const lastItem = a.pop() as number;
    const lastPrio = q.pop() as number;
    if (a.length > 0) {
      a[0] = lastItem;
      q[0] = lastPrio;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && q[l] < q[m]) m = l;
        if (r < a.length && q[r] < q[m]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        [q[m], q[i]] = [q[i], q[m]];
        i = m;
      }
    }
    return top;
  }
}

const DIRS: [number, number, number][] = [
  [-1, 0, 1],
  [1, 0, 1],
  [0, -1, 1],
  [0, 1, 1],
  [-1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [1, 1, Math.SQRT2],
];

/** A* over the grid; the goal is any free cell hugging the target table. */
function findPath(grid: Grid, start: Point, goal: Rect): Point[] | null {
  const n = COLS * ROWS;
  const startIdx = rowOf(start.z) * COLS + colOf(start.x);
  if (grid.blocked[startIdx]) return null;
  const isGoal = (i: number) => inside(goal, cellX(i % COLS), cellZ(Math.floor(i / COLS)));
  const h = (i: number) => {
    const x = cellX(i % COLS);
    const z = cellZ(Math.floor(i / COLS));
    const dx = Math.max(goal.x0 - x, 0, x - goal.x1);
    const dz = Math.max(goal.z0 - z, 0, z - goal.z1);
    return Math.hypot(dx, dz) / CELL;
  };
  const g = new Float64Array(n).fill(Infinity);
  const came = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const open = new MinHeap();
  g[startIdx] = 0;
  open.push(startIdx, h(startIdx));
  while (open.size > 0) {
    const cur = open.pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (isGoal(cur)) {
      const cells: number[] = [];
      for (let i = cur; i !== -1; i = came[i]) cells.push(i);
      cells.reverse();
      const pts = cells.map((i) => ({ x: cellX(i % COLS), z: cellZ(Math.floor(i / COLS)) }));
      pts[0] = { ...start };
      return pts;
    }
    const r = Math.floor(cur / COLS);
    const c = cur % COLS;
    for (const [dr, dc, len] of DIRS) {
      const rr = r + dr;
      const cc = c + dc;
      if (rr < 0 || rr >= ROWS || cc < 0 || cc >= COLS) continue;
      const next = rr * COLS + cc;
      if (grid.blocked[next] || closed[next]) continue;
      // No cutting across the corner of an obstacle.
      if (dr !== 0 && dc !== 0 && (grid.blocked[r * COLS + cc] || grid.blocked[rr * COLS + c])) continue;
      const cost = g[cur] + len * (grid.near[next] ? NEAR_COST : 1);
      if (cost < g[next]) {
        g[next] = cost;
        came[next] = cur;
        open.push(next, cost + h(next));
      }
    }
  }
  return null;
}

function lineOfSight(grid: Grid, a: Point, b: Point): boolean {
  const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (CELL * 0.35));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (grid.blocked[rowOf(a.z + (b.z - a.z) * t) * COLS + colOf(a.x + (b.x - a.x) * t)]) return false;
  }
  return true;
}

/** Keep only the corners a person would actually turn at. */
function straighten(grid: Grid, pts: Point[]): Point[] {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  let anchor = 0;
  while (anchor < pts.length - 1) {
    let next = anchor + 1;
    for (let j = pts.length - 1; j > anchor + 1; j--) {
      if (lineOfSight(grid, pts[anchor], pts[j])) {
        next = j;
        break;
      }
    }
    out.push(pts[next]);
    anchor = next;
  }
  return out;
}

const pathLength = (pts: Point[]) =>
  pts.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - pts[i].x, p.z - pts[i].z), 0);

/** "about 4 m", "about 2.5 m"; never below 1 m. */
export function formatMetres(m: number): string {
  const r = Math.max(1, Math.round(m * 2) / 2);
  return `${Number.isInteger(r) ? r : r.toFixed(1)} m`;
}

/** Signed angle in degrees from heading a to direction b; positive = to the right. */
function turnAngle(a: Point, b: Point): number {
  const cross = a.x * b.z - a.z * b.x;
  const dot = a.x * b.x + a.z * b.z;
  // x grows to the right and z towards the viewer, so a positive cross product is a right turn.
  return (Math.atan2(cross, dot) * 180) / Math.PI;
}

function turnPhrase(deg: number): string | null {
  const side = deg > 0 ? 'right' : 'left';
  const a = Math.abs(deg);
  if (a < 18) return null;
  if (a < 60) return `bear ${side}`;
  if (a < 140) return `turn ${side}`;
  return 'turn around';
}

function sidePhrase(deg: number): string {
  const a = Math.abs(deg);
  if (a < 35) return 'straight ahead';
  if (a > 145) return 'behind you';
  return `on your ${deg > 0 ? 'right' : 'left'}`;
}

function describe(points: Point[], table: Table): string[] {
  const target = tableWorld(table);
  const name = `${table.id} (seats ${table.capacity}, ${table.zone.toLowerCase()})`;
  const end = points[points.length - 1];
  // Merge legs shorter than 60 cm into the next one; they read as noise.
  const corners: Point[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const last = corners[corners.length - 1];
    if (Math.hypot(points[i].x - last.x, points[i].z - last.z) >= 0.6) corners.push(points[i]);
  }
  corners.push(end);

  let heading: Point = { x: 0, z: -1 }; // walking in from the front door
  const steps: string[] = [];
  for (let i = 1; i < corners.length; i++) {
    const dx = corners[i].x - corners[i - 1].x;
    const dz = corners[i].z - corners[i - 1].z;
    const len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    const dir = { x: dx / len, z: dz / len };
    const turn = turnPhrase(turnAngle(heading, dir));
    const dist = formatMetres(len);
    if (steps.length === 0) {
      steps.push(
        turn ? `From the entrance, ${turn} and walk about ${dist}.` : `From the entrance, walk straight ahead about ${dist}.`,
      );
    } else {
      steps.push(turn ? `${turn[0].toUpperCase()}${turn.slice(1)} and walk about ${dist}.` : `Keep going about ${dist}.`);
    }
    heading = dir;
  }

  const toTable = { x: target.x - end.x, z: target.z - end.z };
  const len = Math.hypot(toTable.x, toTable.z) || 1;
  const side = sidePhrase(turnAngle(heading, { x: toTable.x / len, z: toTable.z / len }));
  steps.push(steps.length === 0 ? `${name} is right by the entrance, ${side}.` : `${name} is ${side}.`);
  return steps;
}

let cache: { key: string; grid: Grid; routes: Map<string, Route | null> } | null = null;

/** Route from the entrance to a table, or null if it is walled in. Cached per layout. */
export function routeTo(allTables: Table[], targetId: string): Route | null {
  // Routes are walked on the ground floor; upper-floor tables are reached by the stairs.
  const tables = allTables.filter((t) => t.floor !== 'upper');
  const key = tables.map((t) => `${t.id}:${t.x}:${t.y}:${t.shape}`).join('|');
  if (!cache || cache.key !== key) cache = { key, grid: buildGrid(tables), routes: new Map() };
  const hit = cache.routes.get(targetId);
  if (hit !== undefined) return hit;
  const table = tables.find((t) => t.id === targetId);
  let route: Route | null = null;
  if (table) {
    const raw = findPath(cache.grid, ENTRANCE, tableRect(table, CLEARANCE + 0.3));
    if (raw) {
      const points = straighten(cache.grid, raw);
      route = { points, distance: pathLength(points), steps: describe(points, table) };
    }
  }
  cache.routes.set(targetId, route);
  return route;
}

/** Exposed for tests: is a point on the walkable floor (not inside any obstacle)? */
export function isWalkable(tables: Table[], p: Point): boolean {
  const grid = buildGrid(tables);
  return !grid.blocked[rowOf(p.z) * COLS + colOf(p.x)];
}
