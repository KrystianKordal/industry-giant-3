import { describe, expect, it } from 'vitest';
import { DAYS_PER_MONTH } from '../core/constants';
import { addStock } from '../core/util';
import { createHarness } from './testing';

/** Meat sold in a month by a food shop in the city centre, with or without bread on the shelf too. */
function meatSold(withBread: boolean): { meat: number; bread: number; meatDemand: number; use: number } {
  const h = createHarness({ population: 20000 });
  const eco = h.ctx.services.economy;
  const pid = h.state.playerCompanyId;
  const s = eco.build(pid, 'shop_food', h.city.x + 1, h.city.y + 1, 0);
  if (!s.ok) throw new Error('build');
  h.ctx.sim.advanceDays(DAYS_PER_MONTH);
  const S = h.state.buildings[s.id]!;
  let meat = 0;
  let bread = 0;
  h.ctx.bus.on('sale', (e) => {
    if (e.buildingId !== S.id) return;
    if (e.productId === 'meat') meat += e.qty;
    if (e.productId === 'bread') bread += e.qty;
  });
  for (let d = 0; d < DAYS_PER_MONTH; d++) {
    addStock(S.input, 'meat', Math.max(0, 60 - (S.input['meat']?.qty ?? 0)), 0.7);
    if (withBread) addStock(S.input, 'bread', Math.max(0, 60 - (S.input['bread']?.qty ?? 0)), 0.7);
    h.ctx.sim.advanceDays(1);
  }
  return { meat, bread, meatDemand: h.city.demand['meat']?.monthly ?? 0, use: S.shop?.throughput?.use ?? -1 };
}

describe('shop capacity is shared fairly between products', () => {
  it('a full shelf of meat sells even when bread is on sale too', () => {
    const alone = meatSold(false);
    const mixed = meatSold(true);
    expect(alone.meat).toBeGreaterThan(0);
    // bread must not eat the whole daily capacity just because it comes first alphabetically
    expect(mixed.meat).toBeGreaterThan(alone.meat * 0.2); // share of the capacity by demand (bread is wanted more)
    expect(mixed.bread).toBeGreaterThan(0);
    // the throughput indicator shows the shop is maxed out (a big city wants more than one small shop sells)
    expect(mixed.use).toBeGreaterThan(0.9);
  });
});
