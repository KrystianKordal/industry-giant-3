/**
 * UI smoke test: starts the dev server, plays a short game in headless
 * Chromium and walks through the UI — every registered panel, the inspectors
 * (building, city, vehicle, route), tools and their hotkeys, map overlays and
 * zoom levels — failing on any console error / warning or uncaught exception.
 *
 *   npm run smoke            (needs Playwright with Chromium; not part of `npm test`)
 *   npm run smoke -- --shots (also saves screenshots to smoke-shots/)
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('smoke: Playwright is not available (install it with Chromium to run the UI smoke test).');
  process.exit(2);
}

const shots = process.argv.includes('--shots');
if (shots) mkdirSync('smoke-shots', { recursive: true });

const server = await createServer({ server: { port: 5299, strictPort: true }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch();
const problems = [];
let step = 'start';
let opened = 0;
let panelCount = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`[${step}] console.${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`[${step}] uncaught: ${e.message}`));
  const shot = async (name) => {
    if (shots) await page.screenshot({ path: `smoke-shots/${name}.png` });
  };

  step = 'load';
  await page.goto('http://localhost:5299/?autostart&seed=123&size=96');
  await page.waitForFunction(() => window.ig3?.hasGame, null, { timeout: 30_000 });

  step = 'setup';
  const ids = await page.evaluate(() => {
    const ctx = window.ig3;
    const st = ctx.state;
    const pid = st.playerCompanyId;
    st.companies[pid].cash = 1e9;
    const city = Object.values(st.cities).sort((a, b) => b.population.poor - a.population.poor)[0];
    const place = (type, r0, r1) => {
      for (let r = r0; r <= r1; r++)
        for (let dx = -r; dx <= r; dx++)
          for (const dy of [-r, r]) {
            const res = ctx.services.economy.build(pid, type, city.x + dx, city.y + dy, 0);
            if (res.ok) return res.id;
          }
      return null;
    };
    const farm = place('farm_grain', 9, 20);
    const mill = place('mill', 5, 14);
    const shop = place('shop_food', 2, 9);
    for (const id of [farm, mill, shop]) if (id) st.buildings[id].constructionProgress = 1;
    const routes = [];
    for (const [a, b] of [[farm, mill], [mill, shop]]) {
      if (!a || !b) continue;
      const res = ctx.services.logistics.autoConnect(pid, a, b, 'road');
      if (res.ok) routes.push(res.routeId);
    }
    return { farm, mill, shop, city: city.id, routes };
  });
  if (!ids.farm || !ids.mill || !ids.shop) problems.push(`[setup] could not place the test chain: ${JSON.stringify(ids)}`);
  if (!ids.routes.length) problems.push('[setup] auto-connect made no route');

  step = 'simulate';
  await page.keyboard.press('4'); // ×10
  await page.waitForTimeout(4000);
  await page.keyboard.press('Space');
  await shot('game');

  step = 'panels';
  const panelIds = await page.evaluate(() => [...(window.ig3.ui.panels?.keys?.() ?? [])]);
  panelCount = panelIds.length;
  if (panelIds.length < 10) problems.push(`[panels] only ${panelIds.length} panels registered — UiManager.panels changed?`);
  const vehicle = await page.evaluate(() => Number(Object.keys(window.ig3.state.vehicles)[0] ?? 0));
  const args = {
    inspector: [
      { kind: 'building', id: ids.shop },
      { kind: 'building', id: ids.mill },
      { kind: 'building', id: ids.farm },
      { kind: 'city', id: ids.city },
      ...(vehicle ? [{ kind: 'vehicle', id: vehicle }] : []),
    ],
    route: ids.routes.map((routeId) => ({ routeId })),
    takeover: [],
    saveLoad: [{ mode: 'save' }, { mode: 'load' }],
  };
  // panels that only make sense from a game flow (end of scenario, briefing…) are opened with no args too:
  // they must not crash, whatever they show
  for (const id of panelIds) {
    for (const a of args[id] ?? [undefined]) {
      step = `panel ${id}${a ? ' ' + JSON.stringify(a) : ''}`;
      await page.evaluate(([id, a]) => window.ig3.ui.openPanel(id, a), [id, a]);
      await page.waitForTimeout(250);
      opened++;
      await shot(`panel-${id}${a?.kind ? '-' + a.kind + a.id : a?.routeId ? '-r' + a.routeId : a?.mode ? '-' + a.mode : ''}`);
      await page.evaluate(() => window.ig3.ui.closeAll?.());
      await page.keyboard.press('Escape');
    }
  }
  await page.evaluate(() => window.ig3.ui.closeAll?.());

  step = 'tools';
  await page.mouse.click(700, 450);
  const tools = await page.evaluate(() => (window.ig3.input.hotkeyList?.() ?? []).map((h) => h.key));
  for (const key of ['b', 'r', 't', 'l', 'k', 'x', 'o', 'o', 'o', 'shift+o', 'g', 'g', 'v', 'v', 'm', 'm']) {
    step = `hotkey ${key}`;
    if (!tools.includes(key) && !['b', 'm'].includes(key)) problems.push(`[tools] hotkey "${key}" is not registered`);
    await page.keyboard.press(key === 'shift+o' ? 'Shift+O' : key);
    await page.waitForTimeout(150);
    await page.mouse.move(650 + Math.random() * 100, 420 + Math.random() * 60);
    await page.waitForTimeout(100);
    await page.keyboard.press('Escape');
  }
  const routeTool = await page.evaluate(() => {
    const c = window.ig3;
    c.input.setTool(null);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', code: 'KeyL', bubbles: true }));
    return c.input.activeTool?.id ?? null;
  });
  if (routeTool !== 'route') problems.push(`[tools] L opens "${routeTool}" instead of the route tool`);

  step = 'zoom';
  for (const [dir, n] of [[1, 12], [-1, 24], [1, 12]]) {
    for (let i = 0; i < n; i++) {
      await page.mouse.wheel(0, dir * 240);
      await page.waitForTimeout(40);
    }
    await page.waitForTimeout(300);
    await shot(`zoom-${dir}-${n}`);
  }

  step = 'run';
  await page.keyboard.press('Space');
  await page.waitForTimeout(3000);
} catch (err) {
  problems.push(`[${step}] script failed: ${err?.stack ?? err}`);
} finally {
  await browser.close();
  await server.close();
}

if (problems.length) {
  console.error(`smoke: ${problems.length} problem(s)\n` + problems.map((p) => '  - ' + p).join('\n'));
  process.exit(1);
}
console.log(`smoke: OK — ${opened} panel views (${panelCount} panels), inspectors, tools, overlays and zoom without console errors`);
