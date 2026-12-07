/**
 * Fleet management: vehicle prices (incl. train wagons) and resale value,
 * buy (spawn at a depot / stop), sell, assign to a route, and picking the
 * best vehicle type for a route. Movement and stops: vehicles.ts.
 */
import type { ActionResult } from '../core/services';
import type { GameContext } from '../core/context';
import { createVehicleRecord } from '../core/entities';
import { addMoney } from '../core/money';
import type { BuildingId, CompanyId, ProductId, Route, RouteId, TileIndex, Vehicle, VehicleId } from '../core/types';
import { clamp } from '../core/util';
import { accessTiles, stationModeOf, supportsMode } from './access';
import { MODE_NAMES } from './constants';

export interface BuyOptions {
  /** Building where the vehicle appears (depot / station). */
  depotId?: BuildingId;
  /** Train wagons (clamped to def.wagons). */
  wagons?: number;
}

/** Full price of a vehicle incl. wagons (trains pay costPerWagon for every wagon). */
export function vehiclePrice(ctx: GameContext, typeId: string, wagons?: number): number {
  const def = ctx.data.vehicles[typeId];
  if (!def) return Infinity;
  if (!def.wagons) return def.cost;
  const w = clamp(Math.round(wagons ?? defaultWagons(def)), def.wagons.min, def.wagons.max);
  return def.cost + w * def.wagons.costPerWagon;
}

/**
 * Wagons a train gets when the buyer does not choose (auto-connect, AI, route tool):
 * a mid-size consist (steam 4 → 160 units, diesel 6, electric 7). A 1-wagon train
 * (30 units) was no better than two carts — trains must win long hauls.
 */
export function defaultWagons(def: { wagons?: { min: number; max: number } }): number {
  return def.wagons ? Math.max(def.wagons.min, Math.ceil((def.wagons.min + def.wagons.max) / 2)) : 0;
}

/** Current resale value. */
export function sellValue(ctx: GameContext, v: Vehicle): number {
  const def = ctx.data.vehicles[v.typeId];
  if (!def) return 0;
  const price = vehiclePrice(ctx, v.typeId, v.wagons);
  const ageFactor = Math.max(0.15, 1 - v.ageDays / (Math.max(1, def.lifespanYears) * 360));
  return Math.round(price * 0.6 * ageFactor * (0.5 + 0.5 * v.condition));
}

function spawnTile(ctx: GameContext, companyId: CompanyId, mode: Vehicle['mode'], route: Route | null, depotId?: BuildingId): { tile: TileIndex; depot: BuildingId } | null {
  const state = ctx.state;
  const candidates: number[] = [];
  if (depotId) candidates.push(depotId);
  if (route) for (const s of route.stops) candidates.push(s.buildingId);
  for (const b of Object.values(state.buildings)) {
    if (b.owner !== companyId) continue;
    const m = stationModeOf(ctx.data.buildings[b.typeId]);
    if (m === mode) candidates.push(b.id);
  }
  if (mode === 'road') for (const b of Object.values(state.buildings)) if (b.owner === companyId) candidates.push(b.id);
  for (const id of candidates) {
    const b = state.buildings[id];
    if (!b || !supportsMode(ctx.data.buildings[b.typeId], mode)) continue;
    const acc = accessTiles(ctx, b, mode);
    if (acc.length) return { tile: acc[0]!, depot: b.id };
  }
  return null;
}

export function buyVehicle(ctx: GameContext, companyId: CompanyId, typeId: string, routeId: RouteId | null, opts: BuyOptions = {}): ActionResult<{ id: VehicleId }> {
  const state = ctx.state;
  const def = ctx.data.vehicles[typeId];
  if (!def) return { ok: false, reason: 'Nieznany pojazd' };
  const company = state.companies[companyId];
  if (!company) return { ok: false, reason: 'Nieznana firma' };
  if (company.bankrupt) return { ok: false, reason: 'Firma jest bankrutem' };
  if (!ctx.services.economy.isUnlocked(companyId, 'vehicle', typeId)) return { ok: false, reason: `${def.name}: niedostępny (epoka lub badania)` };
  const route = routeId ? (state.routes[routeId] ?? null) : null;
  if (routeId && !route) return { ok: false, reason: 'Nieznana trasa' };
  if (route && route.owner !== companyId) return { ok: false, reason: 'To trasa innej firmy' };
  if (route && route.mode !== def.mode) return { ok: false, reason: `Pojazd nie pasuje do trasy (transport ${MODE_NAMES[route.mode]})` };
  let wagons = def.wagons ? clamp(Math.round(opts.wagons ?? defaultWagons(def)), def.wagons.min, def.wagons.max) : 0;
  // default consist: drop wagons (down to the minimum) until it is affordable
  if (def.wagons && opts.wagons === undefined) while (wagons > def.wagons.min && vehiclePrice(ctx, typeId, wagons) > company.cash) wagons--;
  const cost = vehiclePrice(ctx, typeId, wagons);
  const spawn = spawnTile(ctx, companyId, def.mode, route, opts.depotId);
  if (!spawn) {
    const need = def.mode === 'road' ? 'budynek przy drodze' : def.mode === 'rail' ? 'stacja kolejowa przy torach' : def.mode === 'water' ? 'port nad wodą' : 'port dronów';
    return { ok: false, reason: `Brak miejsca startu (potrzebny ${need})` };
  }
  if (company.cash < cost) return { ok: false, reason: 'Brak środków' };
  addMoney(ctx, companyId, -cost, 'vehiclePurchase');
  const W = state.map.width;
  const v = createVehicleRecord(state, ctx.data, typeId, companyId, spawn.tile % W, Math.floor(spawn.tile / W));
  v.wagons = wagons;
  v.capacity = def.wagons ? def.capacity * wagons : def.capacity;
  v.depotId = spawn.depot;
  state.vehicles[v.id] = v;
  if (route) {
    v.routeId = route.id;
    v.status = 'moving';
    // start at the stop nearest to the spawn point
    const idx = route.stops.findIndex((s) => s.buildingId === spawn.depot);
    v.stopIndex = idx >= 0 ? idx : 0;
    route.vehicleIds.push(v.id);
    ctx.bus.emit('route:changed', { routeId: route.id });
  }
  ctx.bus.emit('vehicle:bought', { vehicleId: v.id });
  if (companyId === state.playerCompanyId) ctx.bus.emit('sfx', { id: 'cash' });
  return { ok: true, cost, id: v.id };
}

export function sellVehicle(ctx: GameContext, vehicleId: VehicleId): ActionResult {
  const state = ctx.state;
  const v = state.vehicles[vehicleId];
  if (!v) return { ok: false, reason: 'Nieznany pojazd' };
  const value = sellValue(ctx, v);
  detachFromRoute(ctx, v);
  delete state.vehicles[vehicleId];
  if (value > 0) addMoney(ctx, v.owner, value, 'assetSale');
  ctx.bus.emit('vehicle:sold', { vehicleId, owner: v.owner });
  return { ok: true, cost: -value };
}

function detachFromRoute(ctx: GameContext, v: Vehicle): void {
  if (!v.routeId) return;
  const r = ctx.state.routes[v.routeId];
  if (r) {
    r.vehicleIds = r.vehicleIds.filter((id) => id !== v.id);
    ctx.bus.emit('route:changed', { routeId: r.id });
  }
  v.routeId = null;
}

export function assignVehicle(ctx: GameContext, vehicleId: VehicleId, routeId: RouteId | null): boolean {
  const state = ctx.state;
  const v = state.vehicles[vehicleId];
  if (!v) return false;
  if (routeId === null) {
    detachFromRoute(ctx, v);
    v.status = 'idle';
    v.path = [];
    v.pathIndex = 0;
    v.pathProgress = 0;
    return true;
  }
  const route = state.routes[routeId];
  if (!route || route.owner !== v.owner || route.mode !== v.mode) return false;
  if (v.routeId === routeId) return true;
  detachFromRoute(ctx, v);
  v.routeId = routeId;
  route.vehicleIds.push(v.id);
  v.stopIndex = 0;
  v.status = 'moving';
  v.path = [];
  v.pathIndex = 0;
  v.pathProgress = 0;
  ctx.bus.emit('route:changed', { routeId });
  return true;
}

/**
 * Best unlocked vehicle type for a mode that the company can afford (by capacity×speed).
 * With `products`, vehicles whose cargo classes cannot carry them are skipped (or, when
 * nothing carries all of them, scored by the share they can carry) — a steam wagon never
 * gets a milk route and a tanker never gets a bread route.
 */
export function pickVehicleType(ctx: GameContext, companyId: CompanyId, mode: Vehicle['mode'], budget?: number, products?: readonly ProductId[]): string | null {
  const company = ctx.state.companies[companyId];
  if (!company) return null;
  const cash = budget ?? company.cash;
  let best: string | null = null;
  let bestScore = -1;
  for (const def of ctx.data.vehicleList()) {
    if (def.mode !== mode) continue;
    if (!ctx.services.economy.isUnlocked(companyId, 'vehicle', def.id)) continue;
    if (vehiclePrice(ctx, def.id, def.wagons?.min) > cash) continue;
    let share = 1;
    if (products && products.length && def.cargo) {
      let ok = 0;
      for (const p of products) {
        const w = ctx.data.products[p]?.weightClass;
        if (w && def.cargo.includes(w)) ok++;
      }
      if (ok === 0) continue;
      share = ok / products.length;
    }
    const cap = def.wagons ? def.capacity * defaultWagons(def) : def.capacity;
    const score = cap * def.speed * (share < 1 ? share * 0.25 : 1);
    if (score > bestScore) {
      bestScore = score;
      best = def.id;
    }
  }
  return best;
}
