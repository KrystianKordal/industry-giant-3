/**
 * Logistics balance constants (costs, capacities, speeds). Tweak here.
 */
import type { TransportMode } from '../core/types';

/** Construction cost per tile by RoadKind (index = level). */
export const ROAD_COST = [0, 60, 150, 420] as const;
/** Construction cost per tile by RailKind. */
export const RAIL_COST = [0, 320, 520, 950] as const;
/** Cost multiplier for bridges (tile over water / river). */
export const BRIDGE_MULT = { road: 6, rail: 8 } as const;
/** Max consecutive tiles of a bridge. */
export const MAX_BRIDGE_SPAN = 12;
/** Extra cost factor when clearing forest (tree density > 0). */
export const FOREST_CLEAR_MULT = 1.15;
/** Extra cost factor when building over a city house (the house is removed by the world module). */
export const HOUSE_CLEAR_MULT = 4;
/** Fraction of construction cost refunded on bulldoze. */
export const REFUND_RATE = 0.25;

/** Monthly upkeep per tile by level. Bridges cost ×BRIDGE_UPKEEP_MULT. */
export const ROAD_UPKEEP = [0, 0.4, 1.2, 3.5] as const;
export const RAIL_UPKEEP = [0, 2.5, 4, 7] as const;
export const BRIDGE_UPKEEP_MULT = 3;

/** Era index from which a network level is available (index = level). */
export const ROAD_LEVEL_ERA = [0, 0, 1, 3] as const;
export const RAIL_LEVEL_ERA = [0, 0, 2, 3] as const;
export const ROAD_LEVEL_NAMES = ['', 'Droga gruntowa', 'Droga utwardzona', 'Autostrada'] as const;
export const RAIL_LEVEL_NAMES = ['', 'Tor zwykły', 'Tor zelektryfikowany', 'Kolej dużych prędkości'] as const;

/** Speed multipliers of vehicles on a tile by road/rail level. */
export const ROAD_SPEED_MULT = [1, 0.8, 1, 1.35] as const;
export const RAIL_SPEED_MULT = [1, 1, 1.25, 1.7] as const;

/** Vehicles per tile before congestion slows traffic down. */
export const ROAD_CAPACITY = [2, 2, 4, 8] as const;
export const RAIL_CAPACITY = 1;
export const WATER_CAPACITY = 4;
/** Minimum speed factor under heavy congestion (ships only; road & rail queue for real). */
export const MIN_CONGESTION_FACTOR = 0.25;

// ---------------------------------------------------------------- traffic (road & rail)
/** Lanes per direction by road level (dirt, paved, highway). Opposite directions never block each other. */
export const ROAD_LANES = [1, 1, 1, 2] as const;
/** City traffic (cityTraffic.ts): max slowdown of road vehicles in the dense core of a big city. */
export const CITY_TRAFFIC_SLOW = 0.3;
/** City population at which its streets reach full traffic. */
export const CITY_TRAFFIC_POP_REF = 40000;
/** Min distance (tiles) between the centres of two road vehicles in one lane. */
export const ROAD_GAP = 0.5;
/** Train length (tiles) = locomotive + wagons; the follower keeps this much distance (+ margin). */
export const TRAIN_LOCO_LEN = 0.5;
export const TRAIN_WAGON_LEN = 0.78;
export const TRAIN_MARGIN = 0.3;
/** Vehicles a building can (un)load at once; the rest queue on the access road. */
export const LOAD_BAYS = 2;
/** …warehouses, stations, export centres (platforms / docks). */
export const LOAD_BAYS_HUB = 4;
/** A vehicle stuck this many days squeezes through (anti-gridlock), for JAM_SQUEEZE_DAYS. */
export const JAM_GIVEUP_DAYS = 2;
export const JAM_SQUEEZE_DAYS = 0.5;
/** A queue at loading bays held by vehicles that are just (un)loading is not a gridlock: give up much later. */
export const JAM_BAY_GIVEUP_DAYS = 8;

/** Default catchment radius (tiles around the footprint) of rail/water/air stations. */
export const DEFAULT_CATCHMENT = 4;
/** Max straight-line range between drone ports (tiles). */
export const DRONE_RANGE = 40;

/**
 * Max vehicle leg plannings per sim tick (the rest retry next tick). Charged per call,
 * cache hit or not (determinism after load), so it must comfortably exceed the number
 * of vehicles starting a leg in one tick — at 24 vehicles late in the id order starved
 * for years in 300-vehicle games.
 */
export const PATH_BUDGET_PER_TICK = 150;
/** Max nodes expanded by one vehicle path search. */
export const MAX_SEARCH_NODES = 200_000;
/** Margin (tiles) of the search box when planning a new road/rail. */
export const PLAN_MARGIN = 40;

/** Loading/unloading time (days) = BASE + moved/capacity × PER_CAPACITY. */
export const LOAD_DAYS_BASE = 0.3;
export const LOAD_DAYS_PER_CAPACITY = 0.7;
/** Max days a vehicle waits for a full load before leaving anyway. */
export const MAX_WAIT_DAYS = 30;
/** Retry interval (days) for vehicles without a path. */
export const NO_PATH_RETRY_DAYS = 2;

/** Breakdowns: base daily chance + chance scaled by wear. */
export const BREAKDOWN_BASE = 0.0008;
export const BREAKDOWN_WEAR = 0.025;
/** Repair cost as a fraction of vehicle price. */
export const REPAIR_COST_FRACTION = 0.015;
/** Traffic counter daily decay factor. */
export const TRAFFIC_DECAY = 0.93;
/** Traffic counter increment per vehicle entering a tile. */
export const TRAFFIC_UNIT = 10;
/** Traffic counter value treated as "max" for overlays (0..1 normalization, ≈7 passes/day). */
export const TRAFFIC_REF = 1000;

/** Route display palette (cycled by route id). */
export const ROUTE_COLORS = ['#e8b04a', '#4ac0e8', '#e85a4a', '#7be04a', '#c07be0', '#e87bb8', '#4ae0b0', '#e0e04a', '#8a9bff', '#ff9b5a'];

export const MODE_NAMES: Record<TransportMode, string> = {
  road: 'drogowy',
  rail: 'kolejowy',
  water: 'wodny',
  air: 'lotniczy',
};

export const MODE_ICONS: Record<TransportMode, string> = { road: '🚚', rail: '🚂', water: '🚢', air: '🛸' };
