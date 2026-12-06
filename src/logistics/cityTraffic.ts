/**
 * City traffic: residents' cars crowd the streets of big cities. Road vehicles
 * are slower on busy city streets (up to CITY_TRAFFIC_SLOW in the centre of a
 * big city, half that on a highway with its extra lane) and pathfinding prices
 * that in, so ring roads / bypasses pay off. The render layer
 * (render/layers/cityTraffic.ts) draws residents' cars from the same level.
 *
 * Level of a road tile = closeness to a city centre (1 at the centre, 0 past
 * its radius) × city size. It depends only on the road network and the cities'
 * position / radius / population, so a cache keyed by those is always equal to
 * a fresh computation (save → load stays deterministic).
 */
import type { City, GameState, TileIndex } from '../core/types';
import { CITY_TRAFFIC_POP_REF, CITY_TRAFFIC_SLOW } from './constants';

interface Cache {
  key: number;
  level: Float32Array;
}
const caches = new WeakMap<GameState, Cache>();

/**
 * Inputs of a city's traffic, quantised: the levels are computed from exactly
 * these values, so equal keys always mean equal levels (and a population that
 * drifts by a few people does not flush the caches).
 */
const popQ = (c: City): number => Math.round((c.population.poor + c.population.middle + c.population.rich) / 250);
const radiusQ = (c: City): number => Math.round(c.radius * 8);

/** Changes whenever street traffic levels may change (network edit, city growth). O(cities). */
export function cityTrafficKey(state: GameState): number {
  let sig = 7;
  for (const k in state.cities) {
    const c = state.cities[k]!;
    sig = (sig * 31 + popQ(c) + radiusQ(c) * 131 + c.x * 17 + c.y * 7) % 1_000_000_007;
  }
  return sig * 65537 + (state.network.version % 65537);
}

/** Validate the level cache (call once before many lookups; cheap when nothing changed). */
export function syncCityTraffic(state: GameState): void {
  const key = cityTrafficKey(state);
  let c = caches.get(state);
  if (!c || c.level.length !== state.network.road.length) {
    c = { key: NaN, level: new Float32Array(state.network.road.length) };
    caches.set(state, c);
  }
  if (c.key !== key) {
    c.key = key;
    c.level.fill(-1);
  }
}

function compute(state: GameState, i: TileIndex): number {
  const W = state.map.width;
  const x = i % W;
  const y = (i - x) / W;
  let best = 0;
  for (const k in state.cities) {
    const c = state.cities[k]!;
    const r = radiusQ(c) / 8 + 1;
    const dx = x - c.x;
    const dy = y - c.y;
    if (dx > r || dx < -r || dy > r || dy < -r) continue;
    const near = 1 - Math.hypot(dx, dy) / r;
    if (near <= 0) continue;
    const pop = popQ(c) * 250;
    const lvl = Math.min(1, near * 1.4) * Math.min(1, Math.sqrt(pop / CITY_TRAFFIC_POP_REF));
    if (lvl > best) best = lvl;
  }
  return best;
}

/**
 * 0..1 how busy the road on this tile is (0 = countryside / no road). Uses the
 * cache as validated by the last syncCityTraffic() — call that first when the
 * state may have changed (the vehicle system and every path search do).
 */
export function cityTrafficLevelFast(state: GameState, i: TileIndex): number {
  if (!state.network.road[i]) return 0;
  let c = caches.get(state);
  if (!c) {
    syncCityTraffic(state);
    c = caches.get(state)!;
  }
  const hit = c.level[i]!;
  if (hit >= 0) return hit;
  const v = compute(state, i);
  c.level[i] = v;
  return v;
}

/** Validated lookup (for UI / render; O(cities) per call). */
export function cityTrafficLevel(state: GameState, i: TileIndex): number {
  syncCityTraffic(state);
  return cityTrafficLevelFast(state, i);
}

/** Speed factor of road vehicles on the tile (1 = free, < 1 = city traffic). Needs syncCityTraffic(). */
export function cityTrafficSpeed(state: GameState, i: TileIndex): number {
  const lvl = cityTrafficLevelFast(state, i);
  if (lvl <= 0) return 1;
  const highway = state.network.road[i] === 3;
  return 1 - CITY_TRAFFIC_SLOW * lvl * (highway ? 0.5 : 1);
}
