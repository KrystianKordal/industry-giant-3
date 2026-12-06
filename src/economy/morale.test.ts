import { describe, expect, it } from 'vitest';
import { DAYS_PER_MONTH } from '../core/constants';
import { MORALE_NEUTRAL, moraleEfficiency, moraleOf, moraleQuality, moraleTarget } from '../core/morale';
import { createHarness } from './testing';

describe('pay policy & morale', () => {
  it('market pay is neutral; more pay buys morale with diminishing returns', () => {
    expect(moraleTarget(1)).toBeCloseTo(MORALE_NEUTRAL, 9);
    expect(moraleEfficiency(MORALE_NEUTRAL)).toBeCloseTo(1, 9);
    expect(moraleQuality(MORALE_NEUTRAL)).toBeCloseTo(0, 9);
    expect(moraleEfficiency(moraleTarget(0.8))).toBeCloseTo(0.8 + 0.2 * (0.25 / 0.6), 6);
    expect(moraleEfficiency(moraleTarget(1.5))).toBeCloseTo(1.15, 6);
    // diminishing: the first +25 % of pay buys more efficiency than the next +25 %
    const g1 = moraleEfficiency(moraleTarget(1.25)) - 1;
    const g2 = moraleEfficiency(moraleTarget(1.5)) - moraleEfficiency(moraleTarget(1.25));
    expect(g1).toBeGreaterThan(g2);
  });

  it('higher pay raises wage, then morale and efficiency over a few weeks', () => {
    const h = createHarness({ population: 20000 });
    const eco = h.ctx.services.economy;
    const pid = h.state.playerCompanyId;
    const a = eco.build(pid, 'mill', 24, 20, 0);
    const b = eco.build(pid, 'mill', 24, 24, 0);
    if (!a.ok || !b.ok) throw new Error('build');
    h.ctx.sim.advanceDays(DAYS_PER_MONTH);
    const A = h.state.buildings[a.id]!;
    const B = h.state.buildings[b.id]!;
    expect(eco.setPayLevel!(B.id, 3)).toBe(true); // clamped
    expect(B.workers.payLevel).toBe(1.5);
    expect(eco.setPayLevel!(B.id, 1.3)).toBe(true);
    h.ctx.sim.advanceDays(1);
    expect(B.workers.wage).toBeCloseTo(A.workers.wage * 1.3, 1);
    expect(moraleOf(B)).toBeLessThan(0.65); // morale moves gradually
    h.ctx.sim.advanceDays(60);
    expect(moraleOf(A)).toBeCloseTo(MORALE_NEUTRAL, 3);
    expect(moraleOf(B)).toBeGreaterThan(0.85);
    expect(B.efficiency).toBeGreaterThan(A.efficiency * 1.08);
  });

  it('when a city is short of workers, the better-paying building hires first', () => {
    const h = createHarness({ population: 30 });
    const eco = h.ctx.services.economy;
    const pid = h.state.playerCompanyId;
    const a = eco.build(pid, 'mill', 24, 20, 0);
    const b = eco.build(pid, 'mill', 24, 24, 0);
    if (!a.ok || !b.ok) throw new Error('build');
    h.ctx.sim.advanceDays(DAYS_PER_MONTH);
    h.city.labour.workforce = 8; // two mills need 6 + 6
    const A = h.state.buildings[a.id]!;
    const B = h.state.buildings[b.id]!;
    eco.setPayLevel!(B.id, 1.2);
    h.ctx.sim.advanceDays(1);
    expect(B.workers.employed).toBe(B.workers.required);
    expect(A.workers.employed).toBeLessThan(A.workers.required);
  });
});
