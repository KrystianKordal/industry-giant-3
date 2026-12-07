/**
 * Shop throughput (Building.shop.throughput, set daily by economy/sales):
 * one scale shared by the map bar, the inspector and the advisor, so they
 * agree on when a shop counts as busy or maxed out. Plus the customer radius,
 * used alike by sales, the inspector and the build tool.
 */
import type { BuildingDef } from '../data/defs';

/** Customer radius of a shop (tiles from its centre; residents within it can shop there). */
export const shopRadius = (def: BuildingDef): number => def.radius ?? 8;

/** Smoothed use of the daily capacity from which a shop counts as busy (amber). */
export const SHOP_USE_BUSY = 0.85;
/** …and as maxed out (red, inspector warning, advisor tip). */
export const SHOP_USE_FULL = 0.95;

/** Colour of a shop's throughput bar: calm blue while there is room, amber → red when maxed out. */
export const shopUseColor = (use: number): string => (use >= SHOP_USE_FULL ? '#d0503a' : use >= SHOP_USE_BUSY ? '#e0a030' : '#4a90d0');
