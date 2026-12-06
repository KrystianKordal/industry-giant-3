import { describe, expect, it } from 'vitest';
import { addStock } from '../core/util';
import type { Vehicle } from '../core/types';
import { LOAD_BAYS, ROAD_GAP } from './constants';
import { loadOrder, unloadOrder } from './routes';
import { createTestWorld } from './testkit';
import { inBay, stepDir, vehicleLength } from './traffic';

/** Farm (4,4) → mill (24,4) on a straight dirt road with `n` carts. */
function convoy(n: number) {
  const w = createTestWorld();
  const { ctx, player } = w;
  const farm = w.place('t_farm', 4, 4);
  const mill = w.place('t_mill', 24, 4);
  ctx.services.logistics.buildNetwork(player, 'road', w.line(6, 4, 23, 4), 1);
  addStock(farm.output, 't_grain', 400, 0.7);
  const r = ctx.services.logistics.createRoute(player, {
    mode: 'road',
    stops: [
      { buildingId: farm.id, orders: [loadOrder('all')], waitFull: false, minLoad: 0 },
      { buildingId: mill.id, orders: [unloadOrder('all')], waitFull: false, minLoad: 0 },
    ],
  });
  if (!r.ok) throw new Error('route');
  const vs: Vehicle[] = [];
  for (let k = 0; k < n; k++) {
    const bv = ctx.services.logistics.buyVehicle(player, 't_cart', r.id);
    if (!bv.ok) throw new Error('vehicle');
    vs.push(w.state.vehicles[bv.id]!);
  }
  return { w, farm, mill, vs };
}

/** Direction of a vehicle driving on the road (null: parked, or still standing in a building's gate). */
const travelDir = (W: number, v: Vehicle): number | null =>
  v.status === 'moving' && v.path.length > 1 && v.pathIndex < v.path.length - 1 && (v.pathIndex > 0 || v.pathProgress > 0)
    ? stepDir(W, v.path[v.pathIndex]!, v.path[v.pathIndex + 1]!)
    : null;

describe('road traffic', () => {
  it('vehicles in one lane keep their distance; opposite directions pass each other', () => {
    const { w, mill, vs } = convoy(6);
    const W = w.state.map.width;
    let minSameLane = Infinity;
    let passed = false;
    for (let t = 0; t < 10 * 25; t++) {
      w.ctx.sim.step(1);
      for (let a = 0; a < vs.length; a++)
        for (let b = a + 1; b < vs.length; b++) {
          const va = vs[a]!;
          const vb = vs[b]!;
          const da = travelDir(W, va);
          const db = travelDir(W, vb);
          if (da === null || db === null || Math.abs(va.y - vb.y) > 1e-6) continue;
          const d = Math.abs(va.x - vb.x);
          if (da === db && (va.jam ?? 0) >= 0 && (vb.jam ?? 0) >= 0) minSameLane = Math.min(minSameLane, d);
          if (da !== db && d < ROAD_GAP * 0.5) passed = true;
        }
    }
    expect(minSameLane).toBeGreaterThanOrEqual(ROAD_GAP - 1e-6);
    expect(passed).toBe(true);
    expect(mill.input['t_grain']?.qty ?? 0).toBeGreaterThan(0); // traffic flows, no gridlock
  });

  it('a building (un)loads only a few vehicles at once; the rest queue at the gate', () => {
    const { w, farm, vs } = convoy(8);
    let maxInBay = 0;
    let queued = false;
    for (let t = 0; t < 10 * 20; t++) {
      w.ctx.sim.step(1);
      const squeezing = vs.some((v) => (v.jam ?? 0) < 0);
      const atFarm = vs.filter((v) => inBay(v) && v.routeId && w.state.routes[v.routeId]!.stops[v.stopIndex]!.buildingId === farm.id).length;
      if (!squeezing) maxInBay = Math.max(maxInBay, atFarm);
      if (vs.some((v) => v.status === 'moving' && (v.jam ?? 0) > 0)) queued = true;
    }
    expect(maxInBay).toBeLessThanOrEqual(LOAD_BAYS);
    expect(queued).toBe(true);
  });

  it('a vehicle stuck behind a broken-down one squeezes past after a while', () => {
    const { w, vs } = convoy(2);
    const [a, b] = vs as [Vehicle, Vehicle];
    // let both leave the farm, then break the leader down for a long time
    for (let t = 0; t < 10 * 3 && !(a.status === 'moving' && b.status === 'moving' && a.x > 9 && b.x > 7); t++) w.ctx.sim.step(1);
    expect(a.status).toBe('moving');
    const lead = a.x > b.x ? a : b;
    const follower = lead === a ? b : a;
    lead.status = 'broken';
    lead.timer = 100;
    let stuck = false;
    for (let t = 0; t < 10 * 6 && follower.x <= lead.x; t++) {
      w.ctx.sim.step(1);
      if ((follower.jam ?? 0) > 1) stuck = true;
    }
    expect(stuck).toBe(true); // it did queue first
    expect(follower.x).toBeGreaterThan(lead.x); // …and then got past
  });
});

describe('rail traffic (variant A: queues, implicit double track)', () => {
  it('trains on one track keep a train length apart; opposite directions never block', () => {
    const w = createTestWorld(64);
    const { ctx, player } = w;
    const stA = w.place('t_station', 10, 10);
    const stB = w.place('t_station', 40, 10);
    ctx.services.logistics.buildNetwork(player, 'rail', w.line(10, 11, 41, 11), 1);
    addStock(stA.storage, 't_grain', 500, 0.5);
    const r = ctx.services.logistics.createRoute(player, {
      mode: 'rail',
      stops: [
        { buildingId: stA.id, orders: [loadOrder('all')], waitFull: false, minLoad: 0 },
        { buildingId: stB.id, orders: [unloadOrder('all')], waitFull: false, minLoad: 0 },
      ],
    });
    if (!r.ok) throw new Error(r.reason);
    const trains: Vehicle[] = [];
    for (let k = 0; k < 4; k++) {
      const bv = ctx.services.logistics.buyVehicle(player, 't_train', r.id, { wagons: 2 });
      if (!bv.ok) throw new Error('train');
      trains.push(w.state.vehicles[bv.id]!);
    }
    const W = w.state.map.width;
    let minGap = Infinity;
    let crossed = false;
    for (let t = 0; t < 10 * 40; t++) {
      ctx.sim.step(1);
      for (const a of trains)
        for (const b of trains) {
          if (a === b) continue;
          const da = travelDir(W, a);
          const db = travelDir(W, b);
          if (da === null || db === null || (a.jam ?? 0) < 0 || (b.jam ?? 0) < 0) continue;
          const d = Math.abs(a.x - b.x);
          if (da === db && a.x > b.x === (da === 2)) minGap = Math.min(minGap, d / vehicleLength(a)); // a leads b
          if (da !== db && d < 0.3) crossed = true;
        }
    }
    expect(minGap).toBeGreaterThanOrEqual(1 - 1e-6);
    expect(minGap).toBeLessThan(2); // trains did queue behind each other
    expect(crossed).toBe(true);
    expect(stB.storage['t_grain']?.qty ?? 0).toBeGreaterThan(0);
  });
});
