/**
 * Pay policy & worker morale (shared by economy, world events, AI and UI).
 *
 *  - Building.workers.payLevel: wage multiplier vs the local market wage
 *    (PAY_MIN..PAY_MAX, default 1). Set by the owner.
 *  - Building.workers.morale 0..1 drifts daily toward moraleTarget(payLevel)
 *    (MORALE_DRIFT per day, i.e. a few weeks to settle) so a pay rise right
 *    before a delivery does not pay off at once.
 *  - At market pay morale settles at MORALE_NEUTRAL, where every effect is
 *    neutral: the economy is unchanged for players who never touch wages.
 *  - Effects: efficiency (−20 % … +15 %, diminishing above market pay),
 *    quality (−6 … +4 points), strike risk (none above STRIKE_MORALE) and
 *    hiring order when a city runs short of workers (better pay hires first).
 */
import type { Building } from './types';

export const PAY_MIN = 0.8;
export const PAY_MAX = 1.5;
export const PAY_STEP = 0.05;
/** Morale at market pay: all effects neutral. */
export const MORALE_NEUTRAL = 0.6;
/** Daily fraction of the gap to the target closed (≈ 3 weeks half-life ≈ 15 days). */
export const MORALE_DRIFT = 0.045;
/** Workers with morale at or above this level never strike. */
export const STRIKE_MORALE = 0.75;

export const clampPay = (v: number): number =>
  Math.round(Math.min(PAY_MAX, Math.max(PAY_MIN, Number.isFinite(v) ? v : 1)) / PAY_STEP) * PAY_STEP;

export const payLevelOf = (b: Building): number => b.workers.payLevel ?? 1;
export const moraleOf = (b: Building): number => b.workers.morale ?? MORALE_NEUTRAL;

/** Morale the crew settles at for a pay level (0.8 → 0.25, 1 → 0.6, 1.25 → 0.88, 1.5 → 1). */
export function moraleTarget(payLevel: number): number {
  const p = Math.min(PAY_MAX, Math.max(PAY_MIN, payLevel));
  if (p <= 1) return MORALE_NEUTRAL - ((1 - p) / (1 - PAY_MIN)) * (MORALE_NEUTRAL - 0.25);
  return MORALE_NEUTRAL + (1 - MORALE_NEUTRAL) * Math.sqrt((p - 1) / (PAY_MAX - 1));
}

/** Efficiency multiplier from morale (0 → 0.8, neutral → 1, 1 → 1.15). */
export function moraleEfficiency(morale: number): number {
  const m = Math.min(1, Math.max(0, morale));
  if (m <= MORALE_NEUTRAL) return 0.8 + 0.2 * (m / MORALE_NEUTRAL);
  return 1 + 0.15 * ((m - MORALE_NEUTRAL) / (1 - MORALE_NEUTRAL));
}

/** Additive quality bonus from morale (0 → −0.06, neutral → 0, 1 → +0.04). */
export const moraleQuality = (morale: number): number => (Math.min(1, Math.max(0, morale)) - MORALE_NEUTRAL) * 0.1;

/** Polish label for a morale level. */
export function moraleLabel(morale: number): string {
  return morale >= 0.85 ? 'świetne' : morale >= 0.7 ? 'dobre' : morale >= 0.5 ? 'przeciętne' : morale >= 0.35 ? 'słabe' : 'fatalne';
}
