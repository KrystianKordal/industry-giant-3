/**
 * Building buffers: effective capacity and which products a building takes in
 * or hands out. Logistics/UI/AI may use these (logistics has its own
 * equivalents in logistics/access.ts — keep semantics in sync):
 *  - producers (raw/factory/recycling/energy): unload into `input` (current recipe inputs),
 *    load from `output` (main outputs + byproducts)
 *  - shops: unload into `input` (def.sells ∩ shop.assortment)
 *  - warehouse/station/export: unload into / load from `storage`
 */
import type { GameContext } from '../core/context';
import type { Building } from '../core/types';
import type { BuildingDef } from '../data/defs';
import { buildingMod } from './modifiers';

/** Effective per-product capacity (def × upgrades × tech `capacity.<target>`). */
export function buildingCapacity(ctx: GameContext, b: Building, def: BuildingDef = ctx.data.building(b.typeId)): number {
  return Math.round(def.capacity * buildingMod(ctx.state, b, def, 'capacity'));
}

export const isHubDef = (def: BuildingDef): boolean => def.category === 'warehouse' || def.category === 'station' || def.category === 'export';
