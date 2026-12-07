/**
 * Sales (daily, part of the 'market' system):
 *  - shops sell only to residents who live within def.radius of the shop
 *    (house tiles, see core/catchment). Each day a city wants
 *    demand.monthly / 30 of every product (world owns `monthly` and `price`;
 *    we add to `suppliedMonth` and `shareByCompany`); a group of residents
 *    gets its population share of that, split among the shops it can reach
 *    by attractiveness = quality, price factor, reputation, distance, green
 *    preference and `sales.*` modifiers. Residents out of every shop's reach
 *    stay unserved.
 *  - export centers sell their storage abroad at market.exportPrice.
 *  - digital products (category 'digital') are sold straight from the
 *    producer's output to all cities' demand — no transport.
 */
import type { GameContext } from '../core/context';
import { DAYS_PER_MONTH } from '../core/constants';
import { mayReach, residentPoints } from '../core/catchment';
import { addMoney } from '../core/money';
import { shopRadius } from '../core/shop';
import type { Building, City, CityDemand, CompanyId, GameState, ProductId } from '../core/types';
import { clamp, takeStock } from '../core/util';
import type { BuildingDef } from '../data/defs';
import { EXPORT_PRICE_SHARE, WHOLESALE } from './constants';
import { econExt } from './ext';
import { buildingMod, policyAdditive } from './modifiers';
import { setStatus } from './production';

/** Price multiplier for quality (0.5 → 1.0, 1.0 → 1.3, 0 → 0.7). */
export const qualityPriceFactor = (q: number): number => 0.7 + 0.6 * clamp(q, 0, 1);

/** Local selling price per unit before shop price factor / quality. */
export function localPrice(state: GameState, city: City | null, productId: ProductId, basePrice: number): number {
  const d = city?.demand[productId];
  if (d && d.price > 0 && Number.isFinite(d.price)) return d.price;
  return state.market.products[productId]?.price ?? basePrice;
}


interface ShopRun {
  b: Building;
  def: BuildingDef;
  cx: number;
  cy: number;
  r: number;
  /** Capacity left today (all products together). */
  left: number;
  rep: number;
  salesMod: number;
  pf: number;
  sold: number;
  stocked: boolean;
  /** Residents (all cities) within reach. */
  covered: number;
  /** Cities the shop may reach (core/catchment mayReach). */
  cities: Set<number>;
  /** Fair share of today's capacity per product (by demand in reach), used in round 0. */
  quota: Map<ProductId, number>;
  /** Sold today per product. */
  usedP: Map<ProductId, number>;
  /** Today's capacity (all products together). */
  cap: number;
}

/**
 * Residents of a city that can reach the same set of shops. Each group's
 * share of city demand is split only among the shops that cover it.
 */
interface ReachGroup {
  runs: ShopRun[];
  /** Σ people × distance to each run (same order as runs). */
  distSum: number[];
  people: number;
}

/** Split a city's residents into groups by the set of shops they can reach. */
function reachGroups(state: GameState, city: City, shops: ShopRun[]): ReachGroup[] {
  const pts = residentPoints(state, city);
  const groups = new Map<string, ReachGroup>();
  const hit: number[] = [];
  const dist: number[] = [];
  for (let k = 0; k < pts.w.length; k++) {
    const w = pts.w[k]!;
    if (w <= 0) continue;
    hit.length = 0;
    dist.length = 0;
    for (let s = 0; s < shops.length; s++) {
      const run = shops[s]!;
      const d = Math.hypot(pts.x[k]! - run.cx, pts.y[k]! - run.cy);
      if (d > run.r) continue;
      hit.push(s);
      dist.push(d);
    }
    if (!hit.length) continue;
    const key = hit.join(',');
    let g = groups.get(key);
    if (!g) {
      g = { runs: hit.map((s) => shops[s]!), distSum: hit.map(() => 0), people: 0 };
      groups.set(key, g);
    }
    g.people += w;
    for (let j = 0; j < hit.length; j++) {
      g.distSum[j] = g.distSum[j]! + w * dist[j]!;
      g.runs[j]!.covered += w;
    }
  }
  return [...groups.values()];
}

interface Acc {
  revenue: Map<CompanyId, number>;
  subsidy: Map<CompanyId, number>;
  /** productId → subsidy rate cache for this day. */
  rates: Map<string, number>;
}

/** Subsidy rate (fraction of revenue) for a product today (regulations + world events). */
function subsidyRate(state: GameState, acc: Acc, p: ProductId): number {
  let r = acc.rates.get(p);
  if (r === undefined) {
    r = Math.max(0, policyAdditive(state, `subsidy.${p}`, 'subsidy', p));
    acc.rates.set(p, r);
  }
  return r;
}

/**
 * Book a sale on the selling building (shop, export centre, digital producer):
 * month stats, cost of the goods at wholesale market price, subsidy. The cash
 * itself is booked by the caller (shops/digital: once a day as 'sales', export: 'export').
 */
function bookSale(state: GameState, acc: Acc, b: Building, p: ProductId, qty: number, revenue: number): void {
  const sub = subsidyRate(state, acc, p);
  if (sub > 0) acc.subsidy.set(b.owner, (acc.subsidy.get(b.owner) ?? 0) + revenue * sub);
  b.stats.soldMonth[p] = (b.stats.soldMonth[p] ?? 0) + qty;
  b.stats.revenueMonth += revenue;
  b.stats.totalRevenue += revenue;
  const mp = state.market.products[p];
  if (mp) b.stats.costMonth += qty * mp.price * WHOLESALE;
}

/** A sale to residents (shops, digital): building stats, market, city demand, company quality, 'sale' event. */
function recordSale(ctx: GameContext, acc: Acc, b: Building, city: City | null, d: CityDemand | undefined, p: ProductId, qty: number, revenue: number, quality: number): void {
  const state = ctx.state;
  acc.revenue.set(b.owner, (acc.revenue.get(b.owner) ?? 0) + revenue);
  bookSale(state, acc, b, p, qty, revenue);
  const mp = state.market.products[p];
  if (mp) mp.current.sold += qty;
  if (d) {
    d.suppliedMonth += qty;
    d.shareByCompany[b.owner] = (d.shareByCompany[b.owner] ?? 0) + qty;
  }
  const sq = (econExt(state).salesQ[b.owner] ??= [0, 0]);
  sq[0] += qty;
  sq[1] += qty * quality;
  ctx.bus.emit('sale', { companyId: b.owner, buildingId: b.id, cityId: city?.id ?? 0, productId: p, qty, revenue });
}

// ---------------------------------------------------------------- shops
/** Does the shop sell p (its type sells it and the owner's assortment allows it)? */
function shopSells(run: ShopRun, p: ProductId): boolean {
  return !!run.def.sells?.includes(p) && !(run.b.shop?.assortment.length && !run.b.shop.assortment.includes(p));
}

/** Operating shops of solvent companies, each listed under every city it may reach. */
function collectShops(ctx: GameContext): { runs: ShopRun[]; byCity: Map<number, ShopRun[]> } {
  const state = ctx.state;
  const runs: ShopRun[] = [];
  const byCity = new Map<number, ShopRun[]>();
  for (const id in state.buildings) {
    const b = state.buildings[id]!;
    const def = ctx.data.buildings[b.typeId];
    if (!def || def.category !== 'shop' || b.constructionProgress < 1) continue;
    if (!b.enabled || b.condition < 0.25) continue;
    if (b.workers.required > 0 && b.workers.employed < b.workers.required * 0.25) {
      setStatus(ctx, b, 'noWorkers');
      continue;
    }
    const company = state.companies[b.owner];
    if (!company || company.bankrupt) continue;
    let stocked = false;
    for (const p in b.input) if (b.input[p]!.qty > 1e-6) stocked = true;
    const salesMod = buildingMod(state, b, def, 'sales');
    const cap = (def.salesPerDay ?? 12) * Math.max(0, b.efficiency) * salesMod;
    const run: ShopRun = {
      b,
      def,
      cx: b.x + b.w / 2,
      cy: b.y + b.h / 2,
      r: shopRadius(def),
      left: cap,
      rep: company.reputation,
      salesMod,
      pf: clamp(b.shop?.priceFactor ?? 1, 0.5, 2),
      sold: 0,
      stocked,
      covered: 0,
      cities: new Set(),
      quota: new Map(),
      usedP: new Map(),
      cap,
    };
    runs.push(run);
    for (const c of Object.values(state.cities)) {
      if (!mayReach(state, c, run.cx, run.cy, run.r)) continue;
      run.cities.add(c.id);
      const list = byCity.get(c.id);
      if (list) list.push(run);
      else byCity.set(c.id, [run]);
    }
  }
  return { runs, byCity };
}

/** Status of every shop: no residents in reach → noCustomers; empty shelves → noInput. Returns the ones that can sell. */
function shopStatuses(ctx: GameContext, runs: readonly ShopRun[]): Set<ShopRun> {
  const active = new Set<ShopRun>();
  for (const run of runs) {
    if (run.covered < 0.5) setStatus(ctx, run.b, 'noCustomers');
    else if (!run.stocked) setStatus(ctx, run.b, 'noInput');
    else {
      setStatus(ctx, run.b, 'ok');
      active.add(run);
    }
  }
  return active;
}

/**
 * A shop's daily capacity (salesPerDay) is shared by everything on its shelves:
 * round 0 gives each product a share by its demand in reach (so bread can't eat
 * the whole capacity just because it is processed first), round 1 hands the
 * unused rest to whatever still sells.
 */
function assignQuotas(state: GameState, active: ReadonlySet<ShopRun>, cityIds: readonly number[]): void {
  for (const run of active) {
    const w = new Map<ProductId, number>();
    let sum = 0;
    for (const cid of cityIds) {
      if (!run.cities.has(cid)) continue;
      const city = state.cities[cid]!;
      for (const p in run.b.input) {
        const d = city.demand[p];
        if (!d || !(d.monthly > 0) || run.b.input[p]!.qty <= 1e-6 || !shopSells(run, p)) continue;
        w.set(p, (w.get(p) ?? 0) + d.monthly);
        sum += d.monthly;
      }
    }
    if (sum > 0) for (const [p, x] of w) run.quota.set(p, (run.left * x) / sum);
  }
}

/**
 * Products some active shop reaching the city has on its shelves, per city
 * (stock only drops while selling, so nothing else can sell there today).
 */
function offeredProducts(byCity: ReadonlyMap<number, ShopRun[]>, active: ReadonlySet<ShopRun>, cityIds: readonly number[]): Map<number, ProductId[]> {
  const offered = new Map<number, ProductId[]>();
  for (const cid of cityIds) {
    const set = new Set<ProductId>();
    for (const run of byCity.get(cid)!) {
      if (!active.has(run)) continue;
      for (const p in run.b.input) if (run.b.input[p]!.qty > 1e-6 && shopSells(run, p)) set.add(p);
    }
    offered.set(cid, [...set].sort());
  }
  return offered;
}

/** Attractiveness of a shop for a group of residents buying p (quality, price, reputation, distance, green, modifiers). */
function attractiveness(run: ShopRun, quality: number, distSum: number, people: number, green: number): number {
  const dist = distSum / Math.max(1e-9, people);
  const distF = 1 - 0.4 * clamp(dist / Math.max(1, run.r), 0, 1);
  const qf = qualityPriceFactor(quality);
  const a = (Math.pow(qf, 1.5) / (run.pf * run.pf)) * (0.6 + (0.8 * clamp(run.rep, 0, 100)) / 100) * run.salesMod * distF * (1 + green);
  return Math.max(1e-6, a);
}

/**
 * Today's sales of product p in one city: each group of residents spends its
 * population share of `want` at the shops it can reach (split by
 * attractiveness, then leftovers), within each shop's stock and capacity
 * (round 0: its fair share for p). Returns units each shop sells.
 */
function splitDemand(groups: readonly ReachGroup[], pop: number, p: ProductId, want: number, green: number, round: number, active: ReadonlySet<ShopRun>): Map<ShopRun, number> {
  /** Capacity a shop can still spend on p (round 0: within its fair share). */
  const room = (run: ShopRun): number => (round === 0 ? Math.min(run.left, (run.quota.get(p) ?? 0) - (run.usedP.get(p) ?? 0)) : run.left);
  /** Units each shop sells in this city today (taken from stock once, by the caller). */
  const pending = new Map<ShopRun, number>();
  const avail = (run: ShopRun): number => (run.b.input[p]?.qty ?? 0) - (pending.get(run) ?? 0);
  for (const g of groups) {
    // Only the residents of this group can shop here: their part of the city's demand.
    let wantG = (want * g.people) / pop;
    // two passes: split by attractiveness, then leftovers
    for (let pass = 0; pass < 2 && wantG > 1e-6; pass++) {
      const cand: { run: ShopRun; a: number }[] = [];
      for (let j = 0; j < g.runs.length; j++) {
        const run = g.runs[j]!;
        if (!active.has(run) || room(run) <= 1e-6) continue;
        const e = run.b.input[p];
        if (!e || avail(run) <= 1e-6) continue;
        if (!shopSells(run, p)) continue;
        cand.push({ run, a: attractiveness(run, e.quality, g.distSum[j]!, g.people, green) });
      }
      if (!cand.length) break;
      const total = cand.reduce((s, c) => s + c.a, 0);
      let sold = 0;
      for (const c of cand) {
        const share = c.a / total;
        const elastic = clamp(Math.pow(c.run.pf, -1.2), 0.2, 1.3);
        const qty = Math.min(wantG * share * (pass === 0 ? elastic : 1), avail(c.run), room(c.run));
        if (qty <= 1e-6) continue;
        pending.set(c.run, (pending.get(c.run) ?? 0) + qty);
        c.run.left -= qty;
        c.run.usedP.set(p, (c.run.usedP.get(p) ?? 0) + qty);
        sold += qty;
      }
      wantG -= sold;
      if (sold <= 1e-6) break;
    }
  }
  return pending;
}

/** Throughput indicator (inspector / map) and utilisation sample of every shop. */
function recordShopUse(state: GameState, runs: readonly ShopRun[], active: ReadonlySet<ShopRun>): void {
  // today's capacity, sales, smoothed use
  for (const run of runs) {
    const sh = run.b.shop;
    if (!sh) continue;
    const u = run.cap > 1e-9 ? clamp(run.sold / run.cap, 0, 1) : 0;
    const prev = sh.throughput?.use ?? u;
    sh.throughput = { cap: Math.round(run.cap * 100) / 100, sold: Math.round(run.sold * 100) / 100, use: Math.round((prev + (u - prev) * 0.25) * 1000) / 1000 };
  }
  // utilization sample (vs. full-staff capacity)
  const ext = econExt(state);
  for (const run of active) {
    const cap = (run.def.salesPerDay ?? 12) * run.salesMod;
    const u = (ext.util[run.b.id] ??= [0, 0]);
    u[0] += cap > 0 ? clamp(run.sold / cap, 0, 1) : 0;
  }
}

function runShops(ctx: GameContext, acc: Acc): void {
  const state = ctx.state;
  const { runs, byCity } = collectShops(ctx);
  // Residents per city grouped by the set of shops they can actually reach.
  const cityIds = [...byCity.keys()].sort((a, z) => a - z);
  const groupsByCity = new Map<number, ReachGroup[]>();
  for (const cid of cityIds) groupsByCity.set(cid, reachGroups(state, state.cities[cid]!, byCity.get(cid)!));
  const active = shopStatuses(ctx, runs);
  assignQuotas(state, active, cityIds);
  const offered = offeredProducts(byCity, active, cityIds);
  const soldToday = new Map<string, number>();
  for (let round = 0; round < 2; round++) {
    if (round === 1 && ![...active].some((run) => run.left > 1e-6)) break;
    for (const cid of cityIds) {
      const city = state.cities[cid]!;
      const groups = groupsByCity.get(cid)!;
      const pop = residentPoints(state, city).total;
      if (!groups.length || pop <= 0) continue;
      for (const p of offered.get(cid)!) {
        const d = city.demand[p];
        if (!d || !(d.monthly > 0)) continue;
        const pd = ctx.data.products[p];
        if (!pd) continue;
        const remaining = Math.max(0, d.monthly - d.suppliedMonth);
        const todayKey = `${cid}:${p}`;
        const want = Math.min(remaining, (d.monthly / DAYS_PER_MONTH) * 1.25 - (soldToday.get(todayKey) ?? 0));
        if (want <= 1e-6) continue;
        const green = pd.green ? city.greenPreference : 0;
        for (const [run, qty] of splitDemand(groups, pop, p, want, green, round, active)) {
          const taken = takeStock(run.b.input, p, qty);
          if (taken.qty <= 1e-9) continue;
          const unit = localPrice(state, city, p, pd.basePrice) * run.pf * qualityPriceFactor(taken.quality) * (1 + 0.3 * green);
          const revenue = Math.round(taken.qty * unit * 100) / 100;
          run.sold += taken.qty;
          soldToday.set(todayKey, (soldToday.get(todayKey) ?? 0) + taken.qty);
          recordSale(ctx, acc, run.b, city, d, p, taken.qty, revenue, taken.quality);
        }
      }
    }
  }
  recordShopUse(state, runs, active);
}

// ---------------------------------------------------------------- export
function runExports(ctx: GameContext, acc: Acc): void {
  const state = ctx.state;
  const ext = econExt(state);
  for (const id in state.buildings) {
    const b = state.buildings[id]!;
    const def = ctx.data.buildings[b.typeId];
    if (!def || def.category !== 'export' || b.constructionProgress < 1 || !b.enabled) continue;
    if (b.status !== 'ok') continue;
    const company = state.companies[b.owner];
    if (b.owner && (!company || company.bankrupt)) continue;
    let left = (def.salesPerDay ?? 40) * Math.max(0, b.efficiency) * buildingMod(state, b, def, 'sales');
    let sold = 0;
    for (const p of Object.keys(b.storage).sort()) {
      if (left <= 1e-6) break;
      const e = b.storage[p]!;
      const keep = b.hub?.reserve[p] ?? 0;
      const qty = Math.min(left, e.qty - keep);
      if (qty <= 1e-6) continue;
      const mp = state.market.products[p];
      const pd = ctx.data.products[p];
      const unit = (mp?.exportPrice ?? (pd?.basePrice ?? 0) * EXPORT_PRICE_SHARE) * qualityPriceFactor(e.quality);
      const taken = takeStock(b.storage, p, qty);
      left -= taken.qty;
      sold += taken.qty;
      const revenue = Math.round(taken.qty * unit * 100) / 100;
      ext.exportMonth[p] = (ext.exportMonth[p] ?? 0) + taken.qty;
      if (b.owner) {
        addMoney(ctx, b.owner, revenue, 'export');
        bookSale(state, acc, b, p, taken.qty, revenue);
      }
      if (mp) mp.current.sold += taken.qty;
    }
    const u = (ext.util[b.id] ??= [0, 0]);
    const cap = (def.salesPerDay ?? 40) * buildingMod(state, b, def, 'sales');
    u[0] += cap > 0 ? clamp(sold / cap, 0, 1) : 0;
  }
}

// ---------------------------------------------------------------- digital
function runDigital(ctx: GameContext, acc: Acc): void {
  const state = ctx.state;
  const digital = ctx.data.productList().filter((p) => p.category === 'digital');
  if (!digital.length) return;
  const cities = Object.values(state.cities).sort((a, z) => a.id - z.id);
  for (const pd of digital) {
    const sellers: Building[] = [];
    let stock = 0;
    for (const id in state.buildings) {
      const b = state.buildings[id]!;
      const e = b.output[pd.id];
      if (!e || e.qty <= 1e-6) continue;
      const c = state.companies[b.owner];
      if (!c || c.bankrupt) continue;
      sellers.push(b);
      stock += e.qty;
    }
    if (!sellers.length) continue;
    const demands: { city: City; d: CityDemand; want: number }[] = [];
    let want = 0;
    for (const city of cities) {
      const d = city.demand[pd.id];
      if (!d || !(d.monthly > 0)) continue;
      const w = Math.min(Math.max(0, d.monthly - d.suppliedMonth), (d.monthly / DAYS_PER_MONTH) * 1.25);
      if (w <= 0) continue;
      demands.push({ city, d, want: w });
      want += w;
    }
    if (want <= 1e-6) continue;
    const ratio = Math.min(1, stock / want);
    for (const b of sellers) {
      const e = b.output[pd.id]!;
      const share = e.qty / stock;
      for (const dm of demands) {
        const qty = Math.min(dm.want * ratio * share, b.output[pd.id]?.qty ?? 0);
        if (qty <= 1e-6) continue;
        const taken = takeStock(b.output, pd.id, qty);
        const unit = localPrice(state, dm.city, pd.id, pd.basePrice) * qualityPriceFactor(taken.quality);
        recordSale(ctx, acc, b, dm.city, dm.d, pd.id, taken.qty, Math.round(taken.qty * unit * 100) / 100, taken.quality);
      }
    }
  }
}

/** Daily sales system. */
export function salesSystem(state: GameState, _dt: number, ctx: GameContext): void {
  const acc: Acc = { revenue: new Map(), subsidy: new Map(), rates: new Map() };
  runShops(ctx, acc);
  runExports(ctx, acc);
  runDigital(ctx, acc);
  for (const [owner, rev] of [...acc.revenue.entries()].sort((a, z) => a[0] - z[0]))
    if (rev > 0) addMoney(ctx, owner, Math.round(rev * 100) / 100, 'sales');
  for (const [owner, sub] of [...acc.subsidy.entries()].sort((a, z) => a[0] - z[0]))
    if (sub > 0) addMoney(ctx, owner, Math.round(sub * 100) / 100, 'subsidy');
}
