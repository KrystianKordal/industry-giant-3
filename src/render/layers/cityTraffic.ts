/**
 * City traffic (z=39, world): residents' carriages (industrial era), cars,
 * vans and buses driving around city streets — purely visual (render-side,
 * not saved, not deterministic).
 * How many cars a city has follows its population and the street traffic
 * level (logistics cityTrafficLevel — the same level that slows company
 * vehicles down there), fewer at night. Cars drive on the right, keep their
 * distance, give way at junctions to whoever is already crossing, stop behind
 * company vehicles and pull aside (fade out) when one comes up behind them, so
 * nothing drives through anything. Headlights at night
 * are drawn by a second layer above the night tint (z=56.5).
 * Toggle: userSettings.showCityTraffic.
 */
import { MS_PER_DAY, TILE_SIZE } from '../../core/constants';
import type { GameContext } from '../../core/context';
import type { City, GameState } from '../../core/types';
import { cityTrafficLevelFast as cityTrafficLevel, syncCityTraffic } from '../../logistics/api';
import type { LayerDef, RenderContext } from '../types';

const T = TILE_SIZE;
/** Road connection bits (network.roadConn): N, E, S, W. */
const DIRS = [
  { bit: 1, dx: 0, dy: -1 },
  { bit: 2, dx: 1, dy: 0 },
  { bit: 4, dx: 0, dy: 1 },
  { bit: 8, dx: -1, dy: 0 },
] as const;
const CAR_COLORS = ['#d8d8d4', '#2e3440', '#b8392e', '#3d6fb4', '#e0b030', '#5f8a4a', '#8c8f96', '#f4f1ea', '#7a4a8c', '#1f6f78'];
const MAX_PER_CITY = 90;
/** Cars per inhabitant (before the street-capacity cap). */
const PER_CAPITA = 1 / 300;
/** Distance kept to the car ahead (tiles). */
const GAP = 0.42;
/** …and to a company vehicle ahead. */
const GAP_REAL = 0.6;
/** Residents' cars never drive faster than at ×4 (at ×10 they would jump whole tiles per frame). */
const MAX_GAME_SPEED = 4;
/** Longest a car waits at a junction before going anyway (real seconds). */
const MAX_YIELD_S = 1.5;
const OLD_CAR_COLORS = ['#1c1c1e', '#2a3a2c', '#5a1e1e', '#2a2f45', '#3a3028'];
const CARRIAGE_COLORS = ['#2a1e16', '#4a3020', '#1c1c1e', '#5a2a1e'];

interface Car {
  city: number;
  /** From tile → to tile, progress 0..1. */
  a: number;
  b: number;
  t: number;
  dir: number;
  /** Tiles per game day. */
  spd: number;
  color: string;
  kind: 0 | 1 | 2 | 3; // car · van · bus · horse carriage
  /** Opacity 0..1; leaving cars fade out. */
  fade: number;
  leaving: boolean;
  hd: number;
  x: number;
  y: number;
  /** Seconds spent waiting at a junction. */
  wait: number;
}

interface RealEntry {
  x: number;
  y: number;
  dir: number;
}

interface Streets {
  key: number;
  tiles: number[];
}

const angleLerp = (a: number, b: number, t: number): number => {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};

const popOf = (c: City): number => c.population.poor + c.population.middle + c.population.rich;

export function createCityTrafficLayers(ctx: GameContext): LayerDef[] {
  const cars: Car[] = [];
  const streets = new Map<number, Streets>();
  let lastState: GameState | null = null;
  // lane occupancy per frame: key (tile*4+dir) → along-lane positions
  const lanes = new Map<number, number[]>();
  const realLanes = new Map<number, number[]>();
  // who is on a tile (junction yielding): tile → entries
  const onTile = new Map<number, (Car | RealEntry)[]>();
  const putOnTile = (tile: number, e: Car | RealEntry): void => {
    const l = onTile.get(tile);
    if (l) l.push(e);
    else onTile.set(tile, [e]);
  };

  const enabled = (rc: RenderContext): boolean => rc.ctx.userSettings.showCityTraffic !== false && rc.detail !== 'far';

  /** Busy street tiles of a city; rebuilt when the traffic levels change (`generation` of syncCityTraffic). */
  const streetsOf = (state: GameState, c: City, generation: number): number[] => {
    const key = generation;
    const hit = streets.get(c.id);
    if (hit && hit.key === key) return hit.tiles;
    const W = state.map.width;
    const H = state.map.height;
    const R = Math.ceil(c.radius) + 1;
    const tiles: number[] = [];
    for (let y = Math.max(0, c.y - R); y <= Math.min(H - 1, c.y + R); y++)
      for (let x = Math.max(0, c.x - R); x <= Math.min(W - 1, c.x + R); x++) {
        const i = y * W + x;
        if (state.network.road[i] && state.network.roadConn[i] && cityTrafficLevel(state, i) > 0.03) tiles.push(i);
      }
    streets.set(c.id, { key, tiles });
    return tiles;
  };

  const laneKey = (tile: number, dir: number): number => tile * 4 + dir;
  const along = (x: number, y: number, dir: number): number => x * DIRS[dir]!.dx + y * DIRS[dir]!.dy;

  /** Pick the next tile from `at` (arrived from direction `dir`); -1 = dead end. */
  const nextFrom = (state: GameState, at: number, dir: number): number => {
    const W = state.map.width;
    const conn = state.network.roadConn[at]!;
    const opts: number[] = [];
    const ws: number[] = [];
    let wsum = 0;
    for (let d = 0; d < 4; d++) {
      if (!(conn & DIRS[d]!.bit) || d === (dir + 2) % 4) continue;
      const x = (at % W) + DIRS[d]!.dx;
      const y = Math.floor(at / W) + DIRS[d]!.dy;
      if (x < 0 || y < 0 || x >= W || y >= state.map.height) continue;
      const j = y * W + x;
      if (!state.network.road[j]) continue;
      // stay in town: prefer busy streets, keep driving straight more often
      const w = (d === dir ? 2.2 : 1) * (0.15 + cityTrafficLevel(state, j));
      opts.push(d);
      ws.push(w);
      wsum += w;
    }
    if (!opts.length) return -1;
    let r = Math.random() * wsum;
    for (let k = 0; k < opts.length; k++) {
      r -= ws[k]!;
      if (r <= 0) return opts[k]!;
    }
    return opts[opts.length - 1]!;
  };

  const spawn = (state: GameState, c: City, tiles: number[]): void => {
    const W = state.map.width;
    for (let tries = 0; tries < 6; tries++) {
      const a = tiles[(Math.random() * tiles.length) | 0]!;
      if (Math.random() > 0.2 + cityTrafficLevel(state, a)) continue;
      const conn = state.network.roadConn[a]!;
      const ds = [0, 1, 2, 3].filter((d) => conn & DIRS[d]!.bit);
      if (!ds.length) continue;
      const dir = ds[(Math.random() * ds.length) | 0]!;
      const b = a + DIRS[dir]!.dx + DIRS[dir]!.dy * W;
      if (!state.network.road[b]) continue;
      if (lanes.has(laneKey(a, dir)) || realLanes.has(laneKey(a, dir))) continue;
      const roll = Math.random();
      const era = Math.max(0, ctx.data.eraIndex(state.time.eraId));
      const kind: Car['kind'] =
        era === 0 ? 3 : era === 1 ? (roll < 0.35 ? 3 : roll < 0.42 && popOf(c) > 8000 ? 2 : 0) : roll < 0.05 && popOf(c) > 8000 ? 2 : roll < 0.18 ? 1 : 0;
      const old = era <= 1;
      const ax = (a % W) + 0.5;
      const ay = Math.floor(a / W) + 0.5;
      cars.push({
        city: c.id,
        a,
        b,
        t: Math.random() * 0.4,
        dir,
        spd: kind === 3 ? 2.6 + Math.random() : kind === 2 ? 4 : (old ? 4 : 5) + Math.random() * 2.5,
        color:
          kind === 3
            ? CARRIAGE_COLORS[(Math.random() * CARRIAGE_COLORS.length) | 0]!
            : kind === 2
              ? Math.random() < 0.5 ? '#d8402e' : '#e8b830'
              : kind === 1
                ? Math.random() < 0.6 ? '#ecebe6' : '#8c8f96'
                : old
                  ? OLD_CAR_COLORS[(Math.random() * OLD_CAR_COLORS.length) | 0]!
                  : CAR_COLORS[(Math.random() * CAR_COLORS.length) | 0]!,
        kind,
        fade: 0,
        leaving: false,
        hd: Math.atan2(DIRS[dir]!.dy, DIRS[dir]!.dx),
        x: ax,
        y: ay,
        wait: 0,
      });
      lanes.set(laneKey(a, dir), [along(ax, ay, dir)]);
      return;
    }
  };

  /** Company road vehicles into realLanes (interpolated positions). */
  const indexReal = (rc: RenderContext): void => {
    realLanes.clear();
    onTile.clear();
    const { state, view } = rc;
    const W = state.map.width;
    for (const key in state.vehicles) {
      const v = state.vehicles[key]!;
      if (v.mode !== 'road' || v.path.length < 2 || v.pathIndex >= v.path.length - 1) continue;
      const x = v.prevX + (v.x - v.prevX) * rc.alpha;
      const y = v.prevY + (v.y - v.prevY) * rc.alpha;
      if (x < view.x0 - 3 || y < view.y0 - 3 || x > view.x1 + 3 || y > view.y1 + 3) continue;
      const a = v.path[v.pathIndex]!;
      const b = v.path[v.pathIndex + 1]!;
      const dx = Math.sign((b % W) - (a % W));
      const dy = Math.sign(Math.floor(b / W) - Math.floor(a / W));
      const dir = DIRS.findIndex((d) => d.dx === dx && d.dy === dy);
      if (dir < 0) continue;
      const tile = Math.floor(y) * W + Math.floor(x);
      putOnTile(tile, { x, y, dir });
      const k = laneKey(tile, dir);
      const list = realLanes.get(k);
      const s = along(x, y, dir);
      if (list) list.push(s);
      else realLanes.set(k, [s]);
    }
  };

  const update = (rc: RenderContext): void => {
    const { state, view } = rc;
    const W = state.map.width;
    if (lastState !== state) {
      cars.length = 0;
      streets.clear();
      lastState = state;
    }
    const generation = syncCityTraffic(state); // then the fast lookups below are valid for this frame
    const time = state.time;
    const gameDays = time.paused ? 0 : (Math.min(rc.dtMs, 100) / MS_PER_DAY) * Math.min(time.speed, MAX_GAME_SPEED);
    const fadeStep = Math.min(1, rc.dtMs / 400);
    indexReal(rc);
    // lanes from current car positions
    lanes.clear();
    for (const c of cars) {
      putOnTile(c.t < 0.5 ? c.a : c.b, c);
      const k = laneKey(c.t < 0.5 ? c.a : c.b, c.dir);
      const s = along(c.x, c.y, c.dir);
      const list = lanes.get(k);
      if (list) list.push(s);
      else lanes.set(k, [s]);
    }
    // per-city targets (visible cities only)
    const activity = 1 - 0.6 * rc.night;
    const count = new Map<number, number>();
    for (const c of cars) if (!c.leaving) count.set(c.city, (count.get(c.city) ?? 0) + 1);
    const visible = new Set<number>();
    for (const k in state.cities) {
      const c = state.cities[k]!;
      const R = c.radius + 2;
      if (c.x + R < view.x0 || c.y + R < view.y0 || c.x - R > view.x1 || c.y - R > view.y1) continue;
      visible.add(c.id);
      const tiles = streetsOf(state, c, generation);
      if (!tiles.length) continue;
      const want = Math.round(Math.min(MAX_PER_CITY, popOf(c) * PER_CAPITA, tiles.length * 0.7) * activity);
      let have = count.get(c.id) ?? 0;
      if (have < want) {
        for (let n = 0; n < 2 && have < want; n++, have++) spawn(state, c, tiles);
      } else if (have > want + 2) {
        const extra = cars.find((x) => x.city === c.id && !x.leaving);
        if (extra) extra.leaving = true;
      }
    }
    // move
    for (let k = cars.length - 1; k >= 0; k--) {
      const c = cars[k]!;
      if (!visible.has(c.city)) {
        cars.splice(k, 1);
        continue;
      }
      if (!state.network.road[c.a] || !state.network.road[c.b]) c.leaving = true;
      c.fade = c.leaving ? c.fade - fadeStep : Math.min(1, c.fade + fadeStep);
      if (c.leaving && c.fade <= 0) {
        cars.splice(k, 1);
        continue;
      }
      const s = along(c.x, c.y, c.dir);
      // a company vehicle right behind us in our lane → pull aside
      const here = c.t < 0.5 ? c.a : c.b;
      for (const tile of [here, here - DIRS[c.dir]!.dx - DIRS[c.dir]!.dy * W]) {
        const rl = realLanes.get(laneKey(tile, c.dir));
        if (rl?.some((r) => r <= s && s - r < GAP_REAL)) c.leaving = true;
      }
      let want = c.spd * gameDays * (1 - 0.3 * cityTrafficLevel(state, here));
      // keep distance to whatever is ahead in our lane (this tile and the next one)
      let limit = Infinity;
      for (const tile of [c.a, c.b, c.b + DIRS[c.dir]!.dx + DIRS[c.dir]!.dy * W]) {
        const kk = laneKey(tile, c.dir);
        const own = lanes.get(kk);
        if (own) for (const o of own) if (o > s + 1e-4) limit = Math.min(limit, o - s - GAP);
        const rl = realLanes.get(kk);
        if (rl) for (const o of rl) if (o > s + 1e-4) limit = Math.min(limit, o - s - GAP_REAL);
      }
      if (!c.leaving) want = Math.max(0, Math.min(want, limit));
      // junction: give way to anyone crossing the next tile's centre in another (non-opposite) direction
      if (!c.leaving && c.t < 0.5 && c.t + want >= 0.38 && want > 0) {
        const bx = (c.b % W) + 0.5;
        const by = Math.floor(c.b / W) + 0.5;
        const busy = onTile.get(c.b)?.some((o) => o !== c && o.dir !== c.dir && o.dir !== (c.dir + 2) % 4 && Math.abs(o.x - bx) + Math.abs(o.y - by) < 0.5);
        if (busy && c.wait < MAX_YIELD_S) {
          c.wait += rc.dtMs / 1000;
          want = Math.max(0, 0.38 - c.t);
        } else c.wait = 0;
      }
      c.t += want;
      while (c.t >= 1) {
        c.t -= 1;
        const nd = nextFrom(state, c.b, c.dir);
        if (nd < 0) {
          // dead end: turn around
          const back = (c.dir + 2) % 4;
          c.a = c.b;
          c.b = c.b + DIRS[back]!.dx + DIRS[back]!.dy * W;
          c.dir = back;
          continue;
        }
        c.a = c.b;
        c.b = c.a + DIRS[nd]!.dx + DIRS[nd]!.dy * W;
        c.dir = nd;
        if (cityTrafficLevel(state, c.b) < 0.02) c.leaving = true; // left town
      }
      const ax = (c.a % W) + 0.5;
      const ay = Math.floor(c.a / W) + 0.5;
      c.x = ax + DIRS[c.dir]!.dx * c.t;
      c.y = ay + DIRS[c.dir]!.dy * c.t;
      c.hd = angleLerp(c.hd, Math.atan2(DIRS[c.dir]!.dy, DIRS[c.dir]!.dx), Math.min(1, rc.dtMs / 90));
    }
  };

  const drawCarriage = (g: CanvasRenderingContext2D, c: Car, detail: boolean, t: number): void => {
    const L = T * 0.24;
    const Wd = T * 0.17;
    g.fillStyle = 'rgba(20,24,30,0.26)';
    g.fillRect(-L / 2 + 0.6, -Wd / 2 + 1.2, L + T * 0.2, Wd);
    // wheels
    g.fillStyle = '#2a2018';
    g.fillRect(-L / 2 + 1, -Wd / 2 - 0.8, 2.4, 1.2);
    g.fillRect(-L / 2 + 1, Wd / 2 - 0.4, 2.4, 1.2);
    // cab
    g.fillStyle = c.color;
    g.beginPath();
    if (g.roundRect) g.roundRect(-L / 2, -Wd / 2, L, Wd, 1.5);
    else g.rect(-L / 2, -Wd / 2, L, Wd);
    g.fill();
    if (detail) {
      g.fillStyle = 'rgba(255,255,255,0.18)';
      g.fillRect(-L / 2 + 1, -Wd / 2 + 1, L - 2, 1.1);
    }
    // horse
    const bob = Math.sin(t * 9 + c.a) * 0.35;
    g.fillStyle = '#7a5434';
    g.beginPath();
    g.ellipse(L / 2 + 3.2, bob, 3.4, 1.5, 0, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.ellipse(L / 2 + 6.6, bob, 1.4, 1, 0, 0, Math.PI * 2);
    g.fill();
  };

  const drawCar = (g: CanvasRenderingContext2D, c: Car, detail: boolean): void => {
    const L = c.kind === 2 ? T * 0.56 : c.kind === 1 ? T * 0.34 : T * 0.27;
    const Wd = c.kind === 2 ? T * 0.2 : T * 0.16;
    g.fillStyle = 'rgba(20,24,30,0.28)';
    g.fillRect(-L / 2 + 0.6, -Wd / 2 + 1.2, L, Wd);
    g.fillStyle = c.color;
    g.beginPath();
    if (g.roundRect) g.roundRect(-L / 2, -Wd / 2, L, Wd, Math.min(2, Wd / 3));
    else g.rect(-L / 2, -Wd / 2, L, Wd);
    g.fill();
    if (!detail) return;
    if (c.kind === 2) {
      // bus: window band
      g.fillStyle = 'rgba(30,40,55,0.55)';
      g.fillRect(-L / 2 + 1.5, -Wd / 2 + 0.8, L - 3, 1.1);
      g.fillRect(-L / 2 + 1.5, Wd / 2 - 1.9, L - 3, 1.1);
      g.fillStyle = 'rgba(255,255,255,0.35)';
      g.fillRect(-L / 2 + 2, -Wd / 2 + Wd * 0.38, L - 4, Wd * 0.24);
    } else {
      // roof + windscreen
      g.fillStyle = 'rgba(0,0,0,0.18)';
      g.fillRect(-L * 0.22, -Wd / 2 + 1, L * 0.42, Wd - 2);
      g.fillStyle = 'rgba(190,225,240,0.85)';
      g.fillRect(L * 0.18, -Wd / 2 + 1, L * 0.1, Wd - 2);
    }
  };

  const body: LayerDef = {
    id: 'cityTraffic',
    z: 39,
    visible: enabled,
    draw(rc) {
      update(rc);
      const { g } = rc;
      const detail = rc.ppt >= 20;
      const off = T * 0.14;
      for (const c of cars) {
        if (c.fade <= 0.01) continue;
        const wx = c.x * T - Math.sin(c.hd) * off;
        const wy = c.y * T + Math.cos(c.hd) * off;
        g.globalAlpha = c.fade;
        g.translate(wx, wy);
        g.rotate(c.hd);
        if (c.kind === 3) drawCarriage(g, c, detail, rc.motion && !rc.state.time.paused ? rc.timeMs / 1000 : 0);
        else drawCar(g, c, detail);
        g.rotate(-c.hd);
        g.translate(-wx, -wy);
      }
      g.globalAlpha = 1;
    },
  };

  const lights: LayerDef = {
    id: 'cityTrafficLights',
    z: 56.5,
    visible: (rc) => enabled(rc) && rc.night > 0.05,
    draw(rc) {
      const { g } = rc;
      const off = T * 0.14;
      const n = rc.night;
      for (const c of cars) {
        if (c.fade <= 0.01) continue;
        const L = c.kind === 2 ? T * 0.56 : c.kind === 1 ? T * 0.34 : T * 0.27;
        const wx = c.x * T - Math.sin(c.hd) * off;
        const wy = c.y * T + Math.cos(c.hd) * off;
        g.translate(wx, wy);
        g.rotate(c.hd);
        g.globalAlpha = c.fade * n;
        if (c.kind === 3) {
          // oil lantern
          g.fillStyle = 'rgba(255,200,110,0.35)';
          g.beginPath();
          g.arc(L / 2, 0, T * 0.07, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = '#ffd890';
          g.fillRect(L / 2 - 0.6, -0.6, 1.2, 1.2);
          g.rotate(-c.hd);
          g.translate(-wx, -wy);
          continue;
        }
        // headlight cone
        g.fillStyle = 'rgba(255,236,170,0.22)';
        g.beginPath();
        g.moveTo(L / 2, -T * 0.06);
        g.lineTo(L / 2 + T * 0.32, -T * 0.12);
        g.lineTo(L / 2 + T * 0.32, T * 0.12);
        g.lineTo(L / 2, T * 0.06);
        g.fill();
        g.fillStyle = '#fff3c8';
        g.fillRect(L / 2 - 1, -T * 0.06, 1.2, 1.2);
        g.fillRect(L / 2 - 1, T * 0.06 - 1.2, 1.2, 1.2);
        g.fillStyle = '#ff3a2a';
        g.fillRect(-L / 2, -T * 0.06, 1, 1);
        g.fillRect(-L / 2, T * 0.06 - 1, 1, 1);
        g.rotate(-c.hd);
        g.translate(-wx, -wy);
      }
      g.globalAlpha = 1;
    },
  };

  return [body, lights];
}
