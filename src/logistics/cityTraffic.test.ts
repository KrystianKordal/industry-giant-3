import { describe, expect, it } from 'vitest';
import type { City } from '../core/types';
import { cityTrafficLevel, cityTrafficSpeed, syncCityTraffic } from './cityTraffic';
import { CITY_TRAFFIC_SLOW } from './constants';
import { searchNetwork } from './pathfinding';
import { createTestWorld } from './testkit';

const fakeCity = (id: number, x: number, y: number, radius: number, pop: number): City =>
  ({ id, x, y, radius, population: { poor: pop, middle: 0, rich: 0 } }) as unknown as City;

describe('city traffic', () => {
  it('slows road vehicles in a big city centre, less on a highway, not in the countryside', () => {
    const w = createTestWorld(48);
    const { ctx, player, state } = w;
    ctx.services.logistics.buildNetwork(player, 'road', w.line(2, 10, 40, 10), 1);
    ctx.services.logistics.buildNetwork(player, 'road', w.line(2, 20, 40, 20), 1);
    for (const i of w.line(2, 20, 40, 20)) state.network.road[i] = 3; // highway (may be locked in the test era)
    state.network.version++;
    state.cities[90] = fakeCity(90, 20, 10, 6, 40000);
    state.cities[91] = fakeCity(91, 20, 20, 6, 40000);
    syncCityTraffic(state);
    expect(cityTrafficLevel(state, w.idx(20, 10))).toBeCloseTo(1, 6);
    expect(cityTrafficSpeed(state, w.idx(20, 10))).toBeCloseTo(1 - CITY_TRAFFIC_SLOW, 6);
    expect(cityTrafficSpeed(state, w.idx(20, 20))).toBeCloseTo(1 - CITY_TRAFFIC_SLOW / 2, 6); // highway
    expect(cityTrafficSpeed(state, w.idx(3, 10))).toBe(1);
    // a small town barely slows anyone down
    state.cities[90] = fakeCity(90, 20, 10, 6, 2000);
    syncCityTraffic(state);
    expect(cityTrafficSpeed(state, w.idx(20, 10))).toBeGreaterThan(0.9);
  });

  it('cache generation changes exactly when the inputs do (exact comparison, no hash)', () => {
    const w = createTestWorld(48);
    const { ctx, player, state } = w;
    ctx.services.logistics.buildNetwork(player, 'road', w.line(2, 10, 40, 10), 1);
    state.cities[90] = fakeCity(90, 20, 10, 6, 40000);
    const g0 = syncCityTraffic(state);
    const lvl = cityTrafficLevel(state, w.idx(20, 10));
    expect(syncCityTraffic(state)).toBe(g0); // nothing changed
    state.cities[90]!.population.poor += 50; // below the 250-people quantum
    expect(syncCityTraffic(state)).toBe(g0);
    state.cities[90]!.population.poor += 5000;
    const g1 = syncCityTraffic(state);
    expect(g1).not.toBe(g0);
    state.network.version++;
    expect(syncCityTraffic(state)).not.toBe(g1);
    // swapping two cities' sizes keeps any sum-like hash equal — the cache must still notice
    state.cities[91] = fakeCity(91, 30, 10, 4, 1000);
    state.cities[90] = fakeCity(90, 20, 10, 6, 40000);
    const g2 = syncCityTraffic(state);
    const before = cityTrafficLevel(state, w.idx(20, 10));
    state.cities[90] = fakeCity(90, 20, 10, 6, 1000);
    state.cities[91] = fakeCity(91, 30, 10, 4, 40000);
    expect(syncCityTraffic(state)).not.toBe(g2);
    expect(cityTrafficLevel(state, w.idx(20, 10))).toBeLessThan(before);
    expect(lvl).toBeGreaterThan(0);
  });

  it('pathfinding drives around a busy city centre when a bypass is as long', () => {
    const w = createTestWorld(48);
    const { ctx, player, state } = w;
    const L = ctx.services.logistics;
    // two equally long ways from (10,10) to (30,10): north via y=5 and south via y=15
    for (const [x0, y0, x1, y1] of [
      [10, 10, 10, 5], [10, 5, 30, 5], [30, 5, 30, 10],
      [10, 10, 10, 15], [10, 15, 30, 15], [30, 15, 30, 10],
    ] as const)
      L.buildNetwork(player, 'road', w.line(x0, y0, x1, y1), 1);
    for (const north of [true, false]) {
      delete state.cities[90];
      state.cities[90] = fakeCity(90, 20, north ? 5 : 15, 5, 40000);
      const path = searchNetwork(ctx, 'road', [w.idx(10, 10)], [w.idx(30, 10)]);
      expect(path).not.toBeNull();
      const ys = new Set(path!.map((i) => Math.floor(i / state.map.width)));
      expect(ys.has(north ? 15 : 5)).toBe(true); // took the way without the city
    }
  });
});
