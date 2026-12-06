/**
 * Shop catchment: how many residents of each city actually live within a
 * shop's customer radius.
 *
 * Residents live in the city's house tiles (map.house = density level, people
 * per tile = HOUSE_CAPACITY). The housed capacity is scaled so the points sum
 * to the city's real population. A city without houses (tests, freshly
 * founded) is treated as people spread evenly over its urban disk.
 *
 * A resident point is "in reach" when its tile centre lies within `r` tiles of
 * the shop centre — exactly the circle drawn around a shop.
 */
import { cityPopulation } from './entities';
import type { City, GameState } from './types';

/** People housed per house tile by density level 0..5. */
export const HOUSE_CAPACITY = [0, 60, 150, 320, 650, 1300] as const;

export interface ResidentPoints {
  /** Tile-centre coordinates (tile units). */
  x: Float64Array;
  y: Float64Array;
  /** People living at each point. Sums to `total`. */
  w: Float64Array;
  /** City population. */
  total: number;
  /** Largest distance of a point from the city centre tile's centre. */
  extent: number;
}

const cache = new WeakMap<City, { day: number; pop: number; houses: number; pts: ResidentPoints }>();

function buildPoints(state: GameState, city: City): ResidentPoints {
  const map = state.map;
  const W = map.width;
  const H = map.height;
  const pop = cityPopulation(city);
  const xs: number[] = [];
  const ys: number[] = [];
  const ws: number[] = [];
  let cap = 0;
  for (const i of city.houses) {
    const c = HOUSE_CAPACITY[map.house[i] ?? 0] ?? 0;
    if (c <= 0) continue;
    xs.push((i % W) + 0.5);
    ys.push(((i / W) | 0) + 0.5);
    ws.push(c);
    cap += c;
  }
  if (cap <= 0) {
    // No houses yet: spread people evenly over the urban disk.
    const R = Math.max(1, city.radius);
    for (let y = Math.max(0, Math.floor(city.y - R)); y <= Math.min(H - 1, Math.ceil(city.y + R)); y++)
      for (let x = Math.max(0, Math.floor(city.x - R)); x <= Math.min(W - 1, Math.ceil(city.x + R)); x++) {
        if (Math.hypot(x - city.x, y - city.y) > R) continue;
        xs.push(x + 0.5);
        ys.push(y + 0.5);
        ws.push(1);
        cap += 1;
      }
    if (cap <= 0) {
      xs.push(city.x + 0.5);
      ys.push(city.y + 0.5);
      ws.push(1);
      cap = 1;
    }
  }
  const scale = pop > 0 ? pop / cap : 0;
  const w = Float64Array.from(ws, (v) => v * scale);
  let extent = 0;
  for (let k = 0; k < xs.length; k++) extent = Math.max(extent, Math.hypot(xs[k]! - city.x - 0.5, ys[k]! - city.y - 0.5));
  return { x: Float64Array.from(xs), y: Float64Array.from(ys), w, total: pop, extent };
}

/** Resident points of a city (cached per day; rebuilt when population or houses change). */
export function residentPoints(state: GameState, city: City): ResidentPoints {
  const day = state.time.totalDays;
  const pop = cityPopulation(city);
  const hit = cache.get(city);
  if (hit && hit.day === day && hit.pop === pop && hit.houses === city.houses.length) return hit.pts;
  const pts = buildPoints(state, city);
  cache.set(city, { day, pop, houses: city.houses.length, pts });
  return pts;
}

/** Can any resident of `city` possibly be within `r` of (cx, cy)? Cheap pre-filter. */
export function mayReach(state: GameState, city: City, cx: number, cy: number, r: number): boolean {
  return Math.hypot(cx - city.x - 0.5, cy - city.y - 0.5) <= r + residentPoints(state, city).extent + 1e-6;
}

export interface CatchmentCity {
  city: City;
  /** Residents within reach. */
  people: number;
  /** people / city population (0..1). */
  share: number;
}

/** Residents of one city within `r` tiles of (cx, cy). */
export function cityCatchment(state: GameState, city: City, cx: number, cy: number, r: number): number {
  if (!mayReach(state, city, cx, cy, r)) return 0;
  const pts = residentPoints(state, city);
  const r2 = r * r;
  let people = 0;
  for (let k = 0; k < pts.w.length; k++) {
    const dx = pts.x[k]! - cx;
    const dy = pts.y[k]! - cy;
    if (dx * dx + dy * dy <= r2) people += pts.w[k]!;
  }
  return people;
}

/** All cities with residents within `r` tiles of (cx, cy), most people first. */
export function catchment(state: GameState, cx: number, cy: number, r: number): CatchmentCity[] {
  const out: CatchmentCity[] = [];
  for (const city of Object.values(state.cities)) {
    const people = cityCatchment(state, city, cx, cy, r);
    if (people <= 0) continue;
    const pop = cityPopulation(city);
    out.push({ city, people, share: pop > 0 ? Math.min(1, people / pop) : 0 });
  }
  return out.sort((a, z) => z.people - a.people || a.city.id - z.city.id);
}
