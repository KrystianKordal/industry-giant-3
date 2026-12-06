import { describe, expect, it } from 'vitest';
import { addStock } from '../core/util';
import { PERISH_RATE, SPOIL_FLOOR } from './constants';
import { createHarness } from './testing';

describe('perishable goods', () => {
  it('spoil gently: one quality level per perishableDays, half as fast in shops, never below the floor', () => {
    const h = createHarness({ population: 20000 });
    const eco = h.ctx.services.economy;
    const pid = h.state.playerCompanyId;
    const mill = eco.build(pid, 'mill', 24, 20, 0);
    const shop = eco.build(pid, 'shop_food', 60, 60, 0); // far from the city: keeps its stock
    if (!mill.ok || !shop.ok) throw new Error('build');
    h.ctx.sim.advanceDays(40);
    const M = h.state.buildings[mill.id]!;
    const S = h.state.buildings[shop.id]!;
    const days = h.ctx.data.products['meat']!.perishableDays!;
    addStock(M.output, 'meat', 50, 0.7);
    addStock(S.input, 'meat', 50, 0.7);
    h.ctx.sim.advanceDays(3);
    // good meat is still good after a few days on the counter
    expect(S.input['meat']!.quality).toBeGreaterThan(0.679); // −0.02 in 3 days
    expect(S.input['meat']!.quality).toBeLessThan(0.7);
    h.ctx.sim.advanceDays(days - 3);
    expect(M.output['meat']!.quality).toBeCloseTo(0.7 - PERISH_RATE, 2);
    expect(S.input['meat']!.quality).toBeCloseTo(0.7 - PERISH_RATE / 2, 2);
    h.ctx.sim.advanceDays(days * 4);
    expect(M.output['meat']!.quality).toBeCloseTo(SPOIL_FLOOR, 6);
  });
});
