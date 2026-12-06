/**
 * Product labels (z=68, screen space): a pill under every producing building
 * that says what it makes — "🌾 → 🥖 Chleb" up close (inputs → output and
 * the product's name), "🥖 Chleb" at mid zoom. Player buildings are placed
 * first; pills that would overlap an already placed one are skipped.
 * Toggle: userSettings.showProductLabels (hotkey L). At far zoom the
 * buildings layer shows the product icon instead (see buildings.ts).
 */
import { TILE_SIZE } from '../../core/constants';
import type { GameContext } from '../../core/context';
import type { Building } from '../../core/types';
import { PUBLIC_COLOR } from '../palette';
import type { LayerDef, RenderContext } from '../types';
import { drawEmoji } from '../util/sprites';

const T = TILE_SIZE;
/** Zoom (px per tile) from which inputs and the arrow are shown too. */
const FULL_PPT = 24;

export interface ProductLabel {
  inputs: string[];
  icon: string;
  name: string;
}

const cache = new Map<string, ProductLabel | null>();

/** What a building produces (main output of its recipe), null for non-producers. */
export function productLabelOf(ctx: GameContext, b: Building): ProductLabel | null {
  const def = ctx.data.buildings[b.typeId];
  const rid = b.recipeId ?? def?.recipes[0];
  if (!rid) return null;
  const hit = cache.get(rid);
  if (hit !== undefined) return hit;
  const rec = ctx.data.recipes[rid];
  const out = rec?.outputs[0] ? ctx.data.products[rec.outputs[0].product] : undefined;
  const res = out
    ? { inputs: (rec?.inputs ?? []).slice(0, 3).map((i) => ctx.data.products[i.product]?.icon ?? '').filter(Boolean), icon: out.icon, name: out.name }
    : null;
  cache.set(rid, res);
  return res;
}

export function createProductLabelLayer(ctx: GameContext): LayerDef {
  const placed: number[] = [];
  const overlaps = (x0: number, y0: number, x1: number, y1: number): boolean => {
    for (let k = 0; k < placed.length; k += 4)
      if (x0 < placed[k + 2]! && x1 > placed[k]! && y0 < placed[k + 3]! && y1 > placed[k + 1]!) return true;
    return false;
  };

  return {
    id: 'productLabels',
    z: 68,
    space: 'screen',
    visible: (rc) => rc.ctx.userSettings.showProductLabels !== false && rc.detail !== 'far',
    draw(rc: RenderContext) {
      const { g, state, view } = rc;
      const cam = rc.camera;
      const z = cam.zoom;
      const hw = cam.viewW / 2;
      const hh = cam.viewH / 2;
      const full = rc.ppt >= FULL_PPT;
      const fs = full ? 12.5 : 11;
      const icon = fs + 5;
      const padX = 6;
      const padY = 2.5;
      const pillH = icon + padY * 2;
      placed.length = 0;
      g.textBaseline = 'middle';
      g.textAlign = 'left';
      g.font = `600 ${fs}px system-ui, sans-serif`;
      const pid = state.playerCompanyId;
      const list: Building[] = [];
      for (const key in state.buildings) {
        const b = state.buildings[key]!;
        if (b.x + b.w < view.x0 || b.y + b.h < view.y0 || b.x > view.x1 || b.y > view.y1) continue;
        list.push(b);
      }
      list.sort((a, b) => (a.owner === pid ? 0 : 1) - (b.owner === pid ? 0 : 1) || a.id - b.id);
      for (const b of list) {
        const lab = productLabelOf(ctx, b);
        if (!lab) continue;
        const showInputs = full && lab.inputs.length > 0;
        const nameW = g.measureText(lab.name).width;
        const inW = showInputs ? lab.inputs.length * icon + fs * 1.4 : 0;
        const w = padX * 2 + inW + icon + 3 + nameW;
        const cx = ((b.x + b.w / 2) * T - cam.x) * z + hw;
        const top = ((b.y + b.h) * T - cam.y) * z + hh - pillH * 0.35;
        const x0 = cx - w / 2;
        if (x0 > rc.width || x0 + w < 0 || top > rc.height || top + pillH < 0) continue;
        if (overlaps(x0, top, x0 + w, top + pillH)) continue;
        placed.push(x0, top, x0 + w, top + pillH);
        const oc = state.companies[b.owner]?.color ?? PUBLIC_COLOR;
        const idle = b.constructionProgress < 1 || !b.enabled || b.status !== 'ok';
        g.globalAlpha = idle ? 0.72 : 1;
        // pill
        g.fillStyle = 'rgba(0,0,0,0.28)';
        g.beginPath();
        if (g.roundRect) g.roundRect(x0 + 1, top + 1.5, w, pillH, pillH / 2);
        else g.rect(x0 + 1, top + 1.5, w, pillH);
        g.fill();
        g.fillStyle = 'rgba(251,250,246,0.95)';
        g.beginPath();
        if (g.roundRect) g.roundRect(x0, top, w, pillH, pillH / 2);
        else g.rect(x0, top, w, pillH);
        g.fill();
        g.strokeStyle = oc;
        g.lineWidth = 1.5;
        g.stroke();
        // content
        let x = x0 + padX;
        const cy = top + pillH / 2;
        if (showInputs) {
          for (const ic of lab.inputs) {
            drawEmoji(g, ic, x + icon / 2, cy, icon * 0.85, icon * rc.dpr);
            x += icon;
          }
          g.fillStyle = '#6a6458';
          g.fillText('→', x + fs * 0.15, cy + 0.5);
          x += fs * 1.4;
        }
        drawEmoji(g, lab.icon, x + icon / 2, cy, icon, icon * rc.dpr);
        x += icon + 3;
        g.fillStyle = '#23201a';
        g.fillText(lab.name, x, cy + 0.5);
      }
      g.globalAlpha = 1;
    },
  };
}
