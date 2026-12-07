/**
 * Building buffers: the effective per-product capacity (authoritative — used by
 * production, logistics and, via services.economy.capacity, the UI). Which
 * products a building takes in / hands out is decided by logistics/access.ts.
 */
import type { GameContext } from '../core/context';
import type { Building } from '../core/types';
import type { BuildingDef } from '../data/defs';
import { buildingMod } from './modifiers';

/** Effective per-product capacity (def × upgrades × tech `capacity.<target>`). */
export function buildingCapacity(ctx: GameContext, b: Building, def: BuildingDef = ctx.data.building(b.typeId)): number {
  return Math.round(def.capacity * buildingMod(ctx.state, b, def, 'capacity'));
}

