/**
 * Refactor guard: a fingerprint of the whole simulation (companies' cash,
 * every vehicle's position, city populations… — see qa.digest) sampled every
 * half year of two scripted games. A pure refactor must leave it bit-identical.
 *
 * Off by default (any balance change alters it on purpose). Usage:
 *
 *   IG3_FP=1 npx vitest run fingerprint -u   # before the refactor: record
 *   IG3_FP=1 npx vitest run fingerprint      # after: must pass unchanged
 *
 * The recorded file (src/core/__fingerprint__/) is git-ignored.
 */
import { describe, expect, it } from 'vitest';
import { createScriptedPlayer, scriptedPlayerDay, type ScriptedPlayer } from '../ai/scripted';
import type { GameContext } from './context';
import { startLoadedGame, startNewGame } from './lifecycle';
import { createSimContext, digest } from './qa';
import { deserializeState, serializeState } from './save';

const ON = !!(globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.IG3_FP;

function play(ctx: GameContext, player: ScriptedPlayer, days: number, out: string[]): void {
  for (let d = 0; d < days; d++) {
    ctx.sim.advanceDays(1);
    scriptedPlayerDay(ctx, player);
    if (ctx.state.time.totalDays % 180 === 0) out.push(digest(ctx.state));
  }
}

describe.skipIf(!ON)('simulation fingerprint (IG3_FP=1)', () => {
  it('1850 start: 128×128, 3 rivals, 4 years, then save → load → 1 year', async () => {
    const ctx = createSimContext({ throwOnError: true });
    startNewGame(ctx, { seed: 4242, mapWidth: 128, mapHeight: 128, rivals: 3, difficulty: 'normal' });
    const player = createScriptedPlayer(ctx, { maxChains: 6 });
    const out: string[] = [];
    play(ctx, player, 4 * 360, out);
    ctx.bus.emit('game:beforeSave', { state: ctx.state });
    startLoadedGame(ctx, deserializeState(serializeState(ctx.state)));
    play(ctx, player, 360, out);
    await expect(out.join('\n') + '\n').toMatchFileSnapshot('./__fingerprint__/start1850.txt');
  }, 300_000);

  it('all eras: 96×96, calendar jumps to 1899 / 1949 / 1989 / 2019', async () => {
    const ctx = createSimContext({ throwOnError: true });
    const state = startNewGame(ctx, { seed: 77, mapWidth: 96, mapHeight: 96, rivals: 3, difficulty: 'hard' });
    const player = createScriptedPlayer(ctx, { maxChains: 12, chainEveryMonths: 6 });
    const out: string[] = [];
    play(ctx, player, 2 * 360, out);
    for (const year of [1899, 1949, 1989, 2019]) {
      state.time.year = year;
      play(ctx, player, 2 * 360, out);
    }
    await expect(out.join('\n') + '\n').toMatchFileSnapshot('./__fingerprint__/eras.txt');
  }, 300_000);
});
