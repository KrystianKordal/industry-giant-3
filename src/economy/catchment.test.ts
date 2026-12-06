import { describe, expect, it } from 'vitest';
import { catchment } from '../core/catchment';
import { DAYS_PER_MONTH } from '../core/constants';
import { addStock } from '../core/util';
import { createHarness } from './testing';

/** Give the harness city a long row of houses at y = 20, x = x0..x1 (density 1). */
function rowOfHouses(h: ReturnType<typeof createHarness>, x0: number, x1: number): void {
  const W = h.state.map.width;
  h.city.houses = [];
  for (let x = x0; x <= x1; x++) {
    const i = 20 * W + x;
    h.state.map.house[i] = 1;
    h.city.houses.push(i);
  }
}

describe('shop catchment', () => {
  it('counts only residents whose houses lie within the shop radius', () => {
    const h = createHarness({ population: 8000 });
    rowOfHouses(h, 0, 39); // 40 houses, 200 people each
    const r = 8;
    const [c] = catchment(h.state, 35, 20.5, r);
    // houses with tile centre x+0.5 in [27, 43] → x = 27..39 → 13 houses
    expect(c!.city.id).toBe(h.city.id);
    expect(c!.people).toBeCloseTo(13 * 200, 5);
    expect(c!.share).toBeCloseTo(13 / 40, 5);
    expect(catchment(h.state, 60, 20.5, r)).toEqual([]);
  });

  it('a shop out of reach of every house has no customers, even inside the city radius', () => {
    const h = createHarness({ population: 8000 });
    const eco = h.ctx.services.economy;
    const pid = h.state.playerCompanyId;
    const s = eco.build(pid, 'shop_food', 40, 22, 0);
    if (!s.ok) throw new Error('build');
    h.ctx.sim.advanceDays(DAYS_PER_MONTH); // construction
    rowOfHouses(h, 10, 25);
    h.city.radius = 25; // the old rule (city edge within shop radius) would count the whole city
    const b = h.state.buildings[s.id]!;
    addStock(b.input, 'bread', 50, 0.5);
    h.ctx.sim.advanceDays(3);
    expect(b.status).toBe('noCustomers');
    expect(b.stats.soldMonth.bread ?? 0).toBe(0);
  });

  it('sales are limited to the demand of residents in reach', () => {
    const h = createHarness({ population: 40000 });
    const eco = h.ctx.services.economy;
    const pid = h.state.playerCompanyId;
    const s = eco.build(pid, 'shop_food', 36, 22, 0);
    if (!s.ok) throw new Error('build');
    h.ctx.sim.advanceDays(DAYS_PER_MONTH); // construction
    rowOfHouses(h, 0, 39);
    const b = h.state.buildings[s.id]!;
    const share = catchment(h.state, b.x + b.w / 2, b.y + b.h / 2, 8)[0]!.share;
    expect(share).toBeGreaterThan(0.1);
    expect(share).toBeLessThan(0.5);
    const d = h.city.demand.bread!;
    const before = d.suppliedMonth;
    const days = 5;
    for (let k = 0; k < days; k++) {
      addStock(b.input, 'bread', 200, 0.5);
      h.ctx.sim.advanceDays(1);
    }
    const sold = d.suppliedMonth - before;
    expect(sold).toBeGreaterThan(0);
    // at most the reachable share of the daily demand (with the 1.25 catch-up allowance)
    expect(sold).toBeLessThanOrEqual(((d.monthly / DAYS_PER_MONTH) * 1.25 * share * days) + 1e-6);
  });
});
