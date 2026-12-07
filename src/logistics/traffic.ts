/**
 * Road & rail traffic: vehicles queue behind each other instead of driving
 * through, and buildings (un)load only a few vehicles at once.
 *
 *  - Lanes: every tile has one lane group per travel direction (8 directions).
 *    Opposite / crossing directions never block each other (so junctions and
 *    single rail lines cannot gridlock); ROAD_LANES per direction on a road
 *    level (highway: 2 — the follower may pass the nearest vehicle).
 *  - Following: a vehicle never gets closer than ROAD_GAP (road) or the
 *    leader's train length (rail) to the vehicle ahead in its lane. Positions
 *    come from a snapshot taken at the start of the tick (leaders only move
 *    forward, so this is safe and independent of processing order).
 *  - Loading bays: LOAD_BAYS vehicles per building (LOAD_BAYS_HUB for
 *    warehouses/stations/export); a vehicle arriving at a full building waits
 *    half a tile before the gate and the queue grows behind it.
 *  - Anti-gridlock: a vehicle blocked for JAM_GIVEUP_DAYS squeezes through
 *    (ignores blocking) for JAM_SQUEEZE_DAYS. Vehicle.jam is saved, so a
 *    loaded game continues identically.
 *  - Water & air: unchanged (ships slow down in crowded water, drones fly).
 */
import type { GameContext } from '../core/context';
import type { GameState, TileIndex, Vehicle } from '../core/types';
import {
  LOAD_BAYS,
  LOAD_BAYS_HUB,
  ROAD_GAP,
  ROAD_LANES,
  TRAIN_LOCO_LEN,
  TRAIN_MARGIN,
  TRAIN_WAGON_LEN,
} from './constants';

interface LaneEntry {
  v: Vehicle;
  /** Position along the lane direction (dot product with its unit vector). */
  s: number;
  /** Space this vehicle needs behind it (follower distance). */
  len: number;
}

export interface TrafficSnapshot {
  /** key = ((tile * 8 + dir) * 2 + railBit) → vehicles in that lane group. */
  lanes: Map<number, LaneEntry[]>;
  /** Vehicles (un)loading / waiting at each building (road & rail). */
  bays: Map<number, number>;
  /** …of which wait for a full load (they may hold a bay for weeks). */
  bayWaiting: Map<number, number>;
}

const DX = [0, 1, 1, 1, 0, -1, -1, -1];
const DY = [-1, -1, 0, 1, 1, 1, 0, -1];
const INV_SQRT2 = Math.SQRT1_2;

/** Direction index 0..7 (N, NE, E, SE, S, SW, W, NW) of a step a → b. */
export function stepDir(W: number, a: TileIndex, b: TileIndex): number {
  const ax = a % W;
  const bx = b % W;
  const dx = Math.sign(bx - ax);
  const dy = Math.sign((b - bx) / W - (a - ax) / W);
  for (let d = 0; d < 8; d++) if (DX[d] === dx && DY[d] === dy) return d;
  return 2;
}

/** Unit vector of each direction (precomputed: the lane checks run for every vehicle every tick). */
const UX = DX.map((x, d) => (d % 2 ? x * INV_SQRT2 : x));
const UY = DY.map((y, d) => (d % 2 ? y * INV_SQRT2 : y));

const laneKey = (tile: TileIndex, dir: number, rail: boolean): number => ((tile * 8 + dir) * 2 + (rail ? 1 : 0));

/** Space a vehicle occupies behind its centre (what a follower must keep). */
export function vehicleLength(v: Vehicle): number {
  if (v.mode === 'rail') return TRAIN_LOCO_LEN + Math.max(0, v.wagons) * TRAIN_WAGON_LEN + TRAIN_MARGIN;
  return ROAD_GAP;
}

/** Lanes per direction on a tile for a mode. */
export function lanesAt(state: GameState, mode: Vehicle['mode'], tile: TileIndex): number {
  if (mode === 'road') return ROAD_LANES[state.network.road[tile]!] ?? 1;
  return 1;
}

/** Vehicles a building (un)loads at once. */
export function loadBays(ctx: GameContext, buildingId: number): number {
  const b = ctx.state.buildings[buildingId];
  const def = b ? ctx.data.buildings[b.typeId] : undefined;
  if (!def) return LOAD_BAYS;
  const hub = def.category === 'warehouse' || def.category === 'station' || def.category === 'export';
  return hub ? LOAD_BAYS_HUB : LOAD_BAYS;
}

/**
 * Is the vehicle standing in a queue (behind other vehicles or at a full loading bay)
 * for at least `minDays`? Vehicle.jam is the jam clock kept by the vehicle system.
 */
export function inJam(v: Vehicle, minDays = 0.1): boolean {
  return v.status === 'moving' && (v.jam ?? 0) > minDays;
}

/** Is the vehicle squeezing through a gridlock right now (anti-gridlock, see top of file)? */
export function squeezing(v: Vehicle): boolean {
  return v.status === 'moving' && (v.jam ?? 0) < 0;
}

/** Is the vehicle parked at its stop (occupying a loading bay)? */
export function inBay(v: Vehicle): boolean {
  const atStop = v.status === 'unloading' || v.status === 'loading' || (v.status === 'waiting' && !(v.path.length > 1 && v.pathIndex < v.path.length - 1));
  return atStop && (v.mode === 'road' || v.mode === 'rail');
}

/** Lane-relevant position of a vehicle on its path: tile, direction and along-lane coordinate. */
function lanePos(W: number, v: Vehicle): { tile: TileIndex; dir: number; s: number } | null {
  const p = v.path;
  if (p.length < 2 || v.pathIndex >= p.length - 1) return null;
  const a = p[v.pathIndex]!;
  const b = p[v.pathIndex + 1]!;
  const dir = stepDir(W, a, b);
  return { tile: v.pathProgress < 0.5 ? a : b, dir, s: v.x * UX[dir]! + v.y * UY[dir]! };
}

/** Build the per-tick snapshot from current positions (call before moving anybody). */
export function buildTraffic(state: GameState, vehicles: readonly Vehicle[], bayTarget: (v: Vehicle) => number): TrafficSnapshot {
  const W = state.map.width;
  const lanes = new Map<number, LaneEntry[]>();
  const bays = new Map<number, number>();
  const bayWaiting = new Map<number, number>();
  const snap: TrafficSnapshot = { lanes, bays, bayWaiting };
  for (const v of vehicles) {
    if (v.mode !== 'road' && v.mode !== 'rail') continue;
    if (inBay(v)) {
      const b = bayTarget(v);
      if (b) bays.set(b, (bays.get(b) ?? 0) + 1);
      if (b && v.status === 'waiting') bayWaiting.set(b, (bayWaiting.get(b) ?? 0) + 1);
      continue;
    }
    // moving, broken or storm-waiting en route: all of them block their lane
    addToLanes(W, snap, v);
  }
  return snap;
}

/** Put a vehicle into its lane (snapshot build, or a vehicle that started a leg this tick). */
export function addToLanes(W: number, snap: TrafficSnapshot, v: Vehicle): void {
  const lp = lanePos(W, v);
  if (!lp) return;
  const key = laneKey(lp.tile, lp.dir, v.mode === 'rail');
  const e: LaneEntry = { v, s: lp.s, len: vehicleLength(v) };
  const list = snap.lanes.get(key);
  if (list) list.push(e);
  else snap.lanes.set(key, [e]);
}

/**
 * How far (tiles along the path) the vehicle may advance before it would get
 * too close to the vehicle ahead in its lane. Infinity = free road.
 * Looks ahead `look` tiles.
 */
export function freeDistance(state: GameState, snap: TrafficSnapshot, v: Vehicle, look: number): number {
  if (!snap.lanes.size) return Infinity;
  const W = state.map.width;
  const p = v.path;
  const rail = v.mode === 'rail';
  let best = Infinity;
  // arc length from the vehicle to the start of segment j
  let startArc = 0;
  let prevDir = -1;
  let dir = p.length > v.pathIndex + 1 ? stepDir(W, p[v.pathIndex]!, p[v.pathIndex + 1]!) : 0;
  for (let j = v.pathIndex; j < p.length - 1; j++) {
    const a = p[j]!;
    const b = p[j + 1]!;
    const nextDir = j + 2 < p.length ? stepDir(W, b, p[j + 2]!) : -1;
    const seg = dir % 2 ? Math.SQRT2 : 1;
    if (j === v.pathIndex) startArc = -v.pathProgress * seg;
    if (startArc > look) break;
    const turnsAfter = nextDir >= 0 && nextDir !== dir;
    // tile a of this segment was tile b of the previous one (same lane if the direction did not change)
    for (let k = prevDir === dir ? 1 : 0; k < 2; k++) {
      const tile = k ? b : a;
      const list = snap.lanes.get(laneKey(tile, dir, rail));
      if (!list) continue;
      const ax = (a % W) + 0.5;
      const ay = (a - (a % W)) / W + 0.5;
      const sA = ax * UX[dir]! + ay * UY[dir]!;
      const lanes = lanesAt(state, v.mode, tile);
      // the `lanes` smallest gaps to vehicles ahead (lanes is 1 or 2)
      let g1 = Infinity;
      let g2 = Infinity;
      let n = 0;
      for (const e of list) {
        if (e.v === v) continue;
        const off = e.s - sA;
        // vehicles past the centre of b keep going straight; we turn there → not in our way
        if (turnsAfter && off > seg + 1e-6) continue;
        const d = startArc + off;
        // behind us (vehicles at exactly the same spot: the lower id goes first)
        if (d < -1e-6 || (d <= 1e-6 && e.v.id > v.id)) continue;
        const g = d - e.len;
        n++;
        if (g < g1) {
          g2 = g1;
          g1 = g;
        } else if (g < g2) g2 = g;
      }
      if (n >= lanes) best = Math.min(best, lanes >= 2 ? g2 : g1);
    }
    startArc += seg;
    prevDir = dir;
    dir = nextDir;
  }
  return best;
}

/**
 * Arc length (tiles) from the vehicle to the end of its path; stops counting
 * once past `cap` (returns something > cap then).
 */
export function distanceToEnd(W: number, v: Vehicle, cap = Infinity): number {
  const p = v.path;
  let d = 0;
  for (let j = v.pathIndex; j < p.length - 1 && d <= cap; j++) {
    const seg = stepDir(W, p[j]!, p[j + 1]!) % 2 ? Math.SQRT2 : 1;
    d += j === v.pathIndex ? (1 - v.pathProgress) * seg : seg;
  }
  return d;
}
