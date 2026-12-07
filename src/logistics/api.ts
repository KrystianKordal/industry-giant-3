/**
 * Read-only logistics API for render / UI / AI (fast, allocation-light).
 * Import from 'src/logistics/api'. All functions are safe to call every frame.
 *
 * See docs/CONTRACTS.md → "Logistyka — API".
 */
import type { GameContext } from '../core/context';
import type { Building, BuildingId, GameState, ProductId, RouteId, TileIndex, TransportMode, Vehicle } from '../core/types';
import type { BuildingDef } from '../data/defs';
import { accessTiles as accessTilesOf, stationModeOf } from './access';
import { TRAFFIC_REF } from './constants';
import { findBuildingPath } from './pathfinding';
import { tryRt } from './runtime';
import { inJam } from './traffic';
import { stopBuilding } from './vehicles';

export { cityTrafficLevel, cityTrafficLevelFast, syncCityTraffic } from './cityTraffic';
export { inJam, squeezing } from './traffic';

/** Product with the most units on board (null = empty). */
export function vehicleMainCargo(v: Vehicle): ProductId | null {
  let best: ProductId | null = null;
  let q = 0;
  for (const k in v.cargo) {
    const e = v.cargo[k]!;
    if (e.qty > q) {
      q = e.qty;
      best = k;
    }
  }
  return best;
}

/** Id of the building the vehicle heads to / is at (0 = none). */
export const vehicleTarget = (state: GameState, v: Vehicle): BuildingId => stopBuilding(state, v);

/** Recent traffic 0..1 (network.traffic normalized) — for heatmap overlays. */
export const trafficLevel = (state: GameState, i: TileIndex): number => Math.min(1, state.network.traffic[i]! / TRAFFIC_REF);

export interface RouteUtilisation {
  vehicles: number;
  /** EMA of the load fraction on departure (0..1). */
  avgLoad: number;
  /** Share of its vehicles standing in a traffic queue right now (0..1, see traffic.ts). */
  congestion: number;
  /** Units delivered last closed month. */
  throughput: number;
  /** Vehicles currently without a path. */
  noPath: number;
}

export function routeUtilisation(ctx: GameContext, routeId: RouteId): RouteUtilisation {
  const st = ctx.state;
  const r = st.routes[routeId];
  const res: RouteUtilisation = { vehicles: 0, avgLoad: 0, congestion: 0, throughput: 0, noPath: 0 };
  if (!r) return res;
  const rtm = tryRt(ctx);
  res.vehicles = r.vehicleIds.length;
  res.avgLoad = rtm?.routeLoad.get(routeId) ?? 0;
  res.throughput = r.stats.throughputHistory[r.stats.throughputHistory.length - 1] ?? 0;
  let jammed = 0;
  for (const id of r.vehicleIds) {
    const v = st.vehicles[id];
    if (!v) continue;
    if (v.status === 'noPath') res.noPath++;
    if (inJam(v)) jammed++;
  }
  res.congestion = res.vehicles ? jammed / res.vehicles : 0;
  return res;
}

/**
 * Tile paths of each leg of a route (stop k → stop k+1), cached. For drawing
 * route lines. null legs = not connected. Air legs = [from, to].
 */
export function routeLegs(ctx: GameContext, routeId: RouteId): (TileIndex[] | null)[] {
  const st = ctx.state;
  const r = st.routes[routeId];
  if (!r) return [];
  const legs: (TileIndex[] | null)[] = [];
  const n = r.stops.length;
  for (let k = 0; k < n; k++) {
    if (n === 2 && k === 1) {
      const back = legs[0];
      legs.push(back ? [...back].reverse() : null);
      break;
    }
    const a = st.buildings[r.stops[k]!.buildingId];
    const b = st.buildings[r.stops[(k + 1) % n]!.buildingId];
    legs.push(a && b ? findBuildingPath(ctx, r.mode, a, b) : null);
  }
  return legs;
}

/** Station mode of a building type (null = not a rail/water/air station). */
export const stationMode = (def: BuildingDef | undefined): TransportMode | null => stationModeOf(def);
/** Tiles where vehicles of `mode` stop at a building (road tiles next to it, rail next to station…). */
export const accessTiles = (ctx: GameContext, b: Building, mode: TransportMode): TileIndex[] => accessTilesOf(ctx, b, mode);
