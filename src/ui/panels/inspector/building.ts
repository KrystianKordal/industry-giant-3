/**
 * Building inspector: status, construction, recipe selector (incl. alternative
 * recipes), production progress, input/output stock with quality, shop
 * (prices, customers, throughput), crew (pay, morale), finance, routes and
 * auto-connect, upgrades, enable/disable, priority, repair, demolish,
 * acquisition of rival buildings.
 *
 * Each block of the window is one section function returning its DOM nodes
 * and an optional per-frame update; renderBuildingInspector() stacks them.
 * Actions and texts without DOM live in buildingActions.ts.
 */
import { catchment } from '../../../core/catchment';
import type { GameContext } from '../../../core/context';
import { formatMoney, formatNumber, formatPercent, formatSignedMoney, formatSignedPercent } from '../../../core/format';
import { clampPay, MORALE_NEUTRAL, moraleEfficiency, moraleLabel, moraleOf, moraleTarget, PAY_MAX, PAY_MIN, PAY_STEP, payLevelOf, STRIKE_MORALE } from '../../../core/morale';
import { SHOP_USE_FULL, shopRadius, shopUseColor } from '../../../core/shop';
import type { Building, TransportMode } from '../../../core/types';
import type { BuildingDef } from '../../../data/defs';
import { lineChart } from '../../charts';
import { badge, button, confirmDialog, goodColor, linkButton, meter, progressBar, section, select, segmented } from '../../components';
import { h, setText } from '../../dom';
import { CATEGORY_LABEL, MODE_ICON, companyLabel, effectsText, ioText, productIcon, productLabel } from '../../fmt';
import { tooltip } from '../../tooltip';
import { focusTarget } from '../../ui';
import type { PanelInstance } from '../../types';
import { connect, connectionCandidates, doUpgrade, setEnabled, startConnect, statusExplanation, statusInfo } from './buildingActions';
import { dyn, kv, stockList } from './common';

/** What every section gets: the building (live via get()), its type, whether it is the player's. */
interface View {
  ctx: GameContext;
  p: PanelInstance;
  id: number;
  /** The building when the window opened (initial values of controls). */
  b0: Building;
  def: BuildingDef | undefined;
  isMine: boolean;
  get(): Building | undefined;
  /** Update the whole window now (after an action changed the building). */
  refresh(): void;
}

/** Nodes of one block of the window + its per-frame update. */
interface Section {
  els: (Node | null)[];
  update?: () => void;
}

export function renderBuildingInspector(p: PanelInstance, ctx: GameContext, id: number): void {
  const st = ctx.state;
  const b0 = st.buildings[id];
  if (!b0) {
    p.body.append(h('div', { class: 'ig-muted' }, 'Budynek nie istnieje.'));
    return;
  }
  const v: View = {
    ctx,
    p,
    id,
    b0,
    def: ctx.data.buildings[b0.typeId],
    isMine: b0.owner === st.playerCompanyId,
    get: () => ctx.state.buildings[id],
    refresh: () => updateAll(),
  };
  const sections = [
    headerSection(v),
    productionSection(v),
    stockSection(v),
    shopSection(v),
    crewSection(v),
    financeSection(v),
    logisticsSection(v),
    v.isMine ? upgradesSection(v) : null,
    v.isMine ? ownerActions(v) : takeoverActions(v),
  ];
  const updates: (() => void)[] = [];
  for (const s of sections) {
    if (!s) continue;
    for (const el of s.els) if (el) p.body.append(el);
    if (s.update) updates.push(s.update);
  }
  const updateAll = (): void => {
    if (!v.get()) {
      p.close();
      return;
    }
    for (const u of updates) u();
  };
  const prev = p.onUpdate;
  p.onUpdate = () => {
    updateAll();
    prev?.();
  };
}

// ---------------------------------------------------------------- header (title, status, why, construction)
function headerSection(v: View): Section {
  const { ctx, p, id, def, b0 } = v;
  const statusEl = h('span');
  const whyEl = h('div', { class: 'ig-status-why' });
  const head = h(
    'div',
    { class: 'ig-insp-head' },
    h('div', { class: 'ig-insp-icon' }, def?.icon ?? '🏢'),
    h('div', { class: 'ig-grow' }, h('div', { class: 'ig-muted ig-small' }, `${def ? CATEGORY_LABEL[def.category] : ''} · ${companyLabel(ctx.state, b0.owner)}`), statusEl),
    button('', () => focusTarget(ctx, { kind: 'building', id }, false), { icon: '📍', small: true, variant: 'ghost', title: 'Pokaż na mapie' }),
  );
  const construction = progressBar(0, { color: 'linear-gradient(90deg,#6fa3d8,#9cc6ef)' });
  const constructionWrap = section('Budowa', construction.el);
  return {
    els: [head, whyEl, constructionWrap],
    update: () => {
      const b = v.get()!;
      p.setTitle(`${def?.icon ?? ''} ${b.name ?? def?.name ?? b.typeId}`);
      const s = statusInfo(ctx, b);
      const why = v.isMine ? statusExplanation(ctx, b) : null;
      whyEl.style.display = why ? '' : 'none';
      if (why && whyEl.textContent !== `💡 ${why}`) whyEl.textContent = `💡 ${why}`;
      statusEl.replaceChildren(badge(`${s.icon} ${s.label}`, s.tone === 'pos' ? 'pos' : s.tone === 'neg' ? 'neg' : s.tone === 'warn' ? 'warn' : 'dim'), b.enabled ? '' : badge('wyłączony', 'dim'));
      constructionWrap.style.display = b.constructionProgress < 1 ? '' : 'none';
      construction.set(b.constructionProgress, `Budowa ${formatPercent(b.constructionProgress)}`);
    },
  };
}

// ---------------------------------------------------------------- production (recipe, cycle, efficiency)
function productionSection(v: View): Section | null {
  const { ctx, id, def } = v;
  const recipes = def?.recipes.map((r) => ctx.data.recipes[r]).filter((r) => !!r) ?? [];
  if (!recipes.length) return null;
  const cycle = progressBar(0);
  const effMeter = h('div');
  const recipeInfo = h('div', { class: 'ig-small ig-recipe-info' });
  const renderRecipe = (): void => {
    const b = v.get();
    const r = b?.recipeId ? ctx.data.recipes[b.recipeId] : recipes[0];
    recipeInfo.replaceChildren();
    if (!r) return;
    recipeInfo.append(
      h('div', { class: 'ig-recipe-flow' }, r.inputs.length ? h('span', null, ioText(ctx, r.inputs)) : h('span', { class: 'ig-muted' }, 'bez surowców'), h('span', { class: 'ig-recipe-arrow' }, '→'), h('span', null, ioText(ctx, r.outputs))),
      h('div', { class: 'ig-muted' }, `Cykl: ${r.days} dni`, r.byproducts?.length ? ` · uboczne: ${ioText(ctx, r.byproducts)}` : '', r.energy ? ` · energia ${r.energy} MWh` : ''),
      r.alternative ? badge('receptura alternatywna', 'info', r.description ?? '') : '',
      r.qualityModifier ? badge(`jakość ${r.qualityModifier > 0 ? '+' : ''}${Math.round(r.qualityModifier * 100)}%`, r.qualityModifier > 0 ? 'pos' : 'warn') : '',
    );
  };
  const recipeSel =
    recipes.length > 1 && v.isMine
      ? select(
          recipes.map((r) => {
            let unlocked = true;
            try {
              unlocked = ctx.services.economy.isUnlocked(ctx.state.playerCompanyId, 'recipe', r.id);
            } catch {
              unlocked = true;
            }
            return {
              value: r.id,
              label: `${r.alternative ? '◇ ' : ''}${r.name}${r.qualityModifier ? ` (jakość ${r.qualityModifier > 0 ? '+' : ''}${Math.round(r.qualityModifier * 100)}%)` : ''}${unlocked ? '' : ' 🔒'}`,
              disabled: !unlocked,
            };
          }),
          v.b0.recipeId ?? recipes[0]!.id,
          (val) => {
            const ok = ctx.services.economy.setRecipe(id, val);
            if (!ok) ctx.ui.toast({ level: 'warning', title: 'Nie można zmienić receptury' });
            else ctx.bus.emit('sfx', { id: 'click' });
            renderRecipe();
          },
          'ig-grow',
        )
      : null;
  renderRecipe();
  const el = section(
    'Produkcja',
    recipeSel ? h('div', { class: 'ig-row' }, h('span', { class: 'ig-muted ig-small' }, 'Receptura'), recipeSel) : null,
    recipeInfo,
    h('div', { class: 'ig-row', style: { marginTop: '6px' } }, h('span', { class: 'ig-muted ig-small', style: { width: '70px' } }, 'Cykl'), h('div', { class: 'ig-grow' }, cycle.el)),
    effMeter,
  );
  return {
    els: [el],
    update: () => {
      const b = v.get()!;
      cycle.set(b.progress, b.status === 'ok' ? formatPercent(b.progress) : statusInfo(ctx, b).label);
      effMeter.replaceChildren(
        h('div', { class: 'ig-row ig-small' }, h('span', { class: 'ig-muted', style: { width: '70px' } }, 'Wydajność'), meter(Math.min(1, b.efficiency), { color: goodColor(b.efficiency), width: 140 }), h('span', null, formatPercent(b.efficiency))),
      );
    },
  };
}

// ---------------------------------------------------------------- stock
function stockSection(v: View): Section {
  const { ctx, def } = v;
  const stock = dyn((el) => {
    const b = v.get();
    if (!b) return;
    const r = b.recipeId ? ctx.data.recipes[b.recipeId] : undefined;
    // the capacity the simulation uses (upgrades × research), not def × level
    const cap = ctx.services.economy.capacity?.(b.id) ?? def?.capacity ?? 0;
    const expectedIn = r?.inputs.map((i) => i.product) ?? (def?.category === 'shop' ? (def.sells ?? []) : []);
    const expectedOut = r?.outputs.map((o) => o.product) ?? [];
    if (expectedIn.length || Object.keys(b.input).length) el.append(h('div', { class: 'ig-sub' }, def?.category === 'shop' ? 'Towary na sprzedaż' : 'Wejście'), stockList(ctx, b.input, cap, 'brak', expectedIn));
    if (expectedOut.length || Object.keys(b.output).length) el.append(h('div', { class: 'ig-sub' }, 'Wyjście'), stockList(ctx, b.output, cap, 'brak', expectedOut));
    if (Object.keys(b.storage).length || b.hub) el.append(h('div', { class: 'ig-sub' }, 'Magazyn'), stockList(ctx, b.storage, cap, 'pusty'));
  });
  return { els: [section('Magazyny', stock.el)], update: stock.update };
}

// ---------------------------------------------------------------- shop (own shops: prices, customers, throughput, demand)
function shopSection(v: View): Section | null {
  const { ctx, id, def, b0 } = v;
  if (!b0.shop || !v.isMine) return null;
  const demand = dyn((el) => {
    const b = v.get();
    if (!b) return;
    const reach = def ? catchment(ctx.state, b.x + b.w / 2, b.y + b.h / 2, shopRadius(def)) : [];
    const people = reach.reduce((s, c) => s + c.people, 0);
    if (people < 1) {
      el.append(h('div', { class: 'ig-warn ig-small' }, '⚠ W zasięgu sklepu nie mieszka nikt — brak klientów.'));
      return;
    }
    const main = reach[0]!;
    const city = main.city;
    el.append(h('div', { class: 'ig-small ig-muted' }, `Klienci w zasięgu: ${formatNumber(Math.round(people))} mieszk. · ` + reach.map((c) => `🏙️ ${c.city.name} ${formatPercent(c.share)}`).join(', ')));
    // throughput: salesPerDay is shared by all products on the shelves (economy sets shop.throughput daily)
    const tp = b.shop?.throughput;
    if (tp) {
      el.append(
        h(
          'div',
          { class: 'ig-demand-row' },
          h('span', null, '🧾 Obroty'),
          meter(tp.use, { color: shopUseColor(tp.use), width: 70, label: 'Wykorzystanie przepustowości sklepu (średnia z ostatnich dni). Wszystkie produkty dzielą jedną przepustowość.' }),
          h('span', { class: 'ig-small ig-muted' }, `${formatPercent(tp.use)} · dziś ${formatNumber(tp.sold, 1)} / ${formatNumber(tp.cap, 1)} szt. (wszystkie produkty razem)`),
        ),
      );
      if (tp.use >= SHOP_USE_FULL) el.append(h('div', { class: 'ig-warn ig-small' }, '⚠ Sklep sprzedaje na pełnych obrotach — postaw kolejny sklep albo go powiększ (+50% obrotów).'));
    }
    for (const pid of def?.sells ?? []) {
      const dm = city.demand[pid];
      if (!dm) continue;
      const reachable = dm.monthly * main.share;
      el.append(
        h(
          'div',
          { class: 'ig-demand-row' },
          h('span', null, productLabel(ctx, pid)),
          meter(dm.satisfaction, { color: goodColor(dm.satisfaction), width: 70, label: `Zaspokojenie popytu: ${formatPercent(dm.satisfaction)}` }),
          h('span', { class: 'ig-small ig-muted' }, `sprzedano ${formatNumber(b.stats.soldMonth[pid] ?? 0)} / popyt w zasięgu ${formatNumber(reachable)} (miasto ${formatNumber(dm.monthly)}) · ${formatMoney(dm.price)}`),
        ),
      );
    }
  });
  const priceVal = h('span', { class: 'ig-slider-value' }, `${Math.round(b0.shop.priceFactor * 100)}%`);
  const price = h('input', {
    type: 'range',
    min: 0.5,
    max: 2,
    step: 0.05,
    value: String(b0.shop.priceFactor),
    oninput: () => {
      const b = v.get();
      if (!b?.shop) return;
      const f = Number(price.value);
      if (ctx.services.economy.setShopPrice) ctx.services.economy.setShopPrice(id, f);
      else {
        b.shop.priceFactor = f;
        ctx.bus.emit('building:changed', { buildingId: id });
      }
      setText(priceVal, `${Math.round(f * 100)}%`);
    },
  });
  tooltip(price, 'Cena względem rynkowej: niższa = więcej klientów, wyższa = większa marża');
  return { els: [section('Sklep', h('div', { class: 'ig-field' }, h('span', null, 'Poziom cen'), h('div', { class: 'ig-slider' }, price, priceVal)), demand.el)], update: demand.update };
}

// ---------------------------------------------------------------- crew & state (pay policy for own buildings)
function crewSection(v: View): Section {
  const { ctx, def } = v;
  const workers = dyn((el) => {
    const b = v.get();
    if (!b) return;
    const w = b.workers;
    const src = w.sourceCityId ? ctx.state.cities[w.sourceCityId] : undefined;
    const ratio = w.required > 0 ? w.employed / w.required : 1;
    const morale = moraleOf(b);
    el.append(
      kv('Pracownicy', h('span', null, `${formatNumber(w.employed)} / ${formatNumber(w.required)} `, meter(ratio, { color: goodColor(ratio), width: 60 })), ratio < 0.7 ? 'ig-neg' : ''),
      kv('Płaca', `${formatMoney(w.wage)}/mies.${payLevelOf(b) !== 1 ? ` (${Math.round(payLevelOf(b) * 100)}% rynkowej)` : ''}`),
      w.required > 0
        ? kv('Morale', h('span', null, meter(morale, { color: goodColor(morale), width: 60 }), ` ${moraleLabel(morale)} · wydajność ${formatSignedPercent(moraleEfficiency(morale) - 1)}`), morale < 0.4 ? 'ig-neg' : '')
        : '',
      kv('Umiejętności', formatPercent(w.skill)),
      kv('Dojeżdżają z', src ? `🏙️ ${src.name}` : '—', src ? '' : 'ig-warn'),
      w.automation > 0 ? kv('Automatyzacja', formatPercent(w.automation)) : '',
      kv('Stan techniczny', h('span', null, meter(b.condition, { color: goodColor(b.condition), width: 80 }), ` ${formatPercent(b.condition)}`)),
      def?.pollution ? kv('Emisje', `${formatNumber(def.pollution, 1)} / mies.`, def.pollution >= 3 ? 'ig-warn' : '') : '',
      kv('Poziom', String(b.level)),
    );
  });
  const pay = v.isMine && (def?.workers ?? 0) > 0 ? payControl(v) : null;
  return { els: [section('Załoga i stan', ...(pay ? [pay] : []), workers.el)], update: workers.update };
}

/** Pay level slider (+ "apply to all"): wages vs the market, which set the crew's morale. */
function payControl(v: View): HTMLElement {
  const { ctx, id, b0 } = v;
  const payVal = h('span', { class: 'ig-slider-value' }, `${Math.round(payLevelOf(b0) * 100)}%`);
  const payHint = h('div', { class: 'ig-small ig-muted' });
  const hint = (lvl: number): string => {
    const m = moraleTarget(lvl);
    const eff = moraleEfficiency(m) - 1;
    return `Docelowe morale: ${moraleLabel(m)} · wydajność ${formatSignedPercent(eff)} · ${m >= STRIKE_MORALE ? 'bez strajków' : m < MORALE_NEUTRAL ? 'większe ryzyko strajku' : 'zwykłe ryzyko strajku'}. Morale zmienia się stopniowo (kilka tygodni).`;
  };
  setText(payHint, hint(payLevelOf(b0)));
  const pay = h('input', {
    type: 'range',
    min: PAY_MIN,
    max: PAY_MAX,
    step: PAY_STEP,
    value: String(payLevelOf(b0)),
    oninput: () => {
      const lvl = clampPay(Number(pay.value));
      ctx.services.economy.setPayLevel?.(id, lvl);
      setText(payVal, `${Math.round(lvl * 100)}%`);
      setText(payHint, hint(lvl));
    },
  });
  tooltip(pay, 'Płace względem rynkowych: wyższe = lepsze morale (wydajność, jakość, mniej strajków, pierwszeństwo przy zatrudnianiu), ale większe koszty');
  const applyAll = button(
    'Zastosuj do wszystkich zakładów',
    () => {
      const lvl = clampPay(Number(pay.value));
      let n = 0;
      for (const ob of Object.values(ctx.state.buildings)) {
        if (ob.owner !== ctx.state.playerCompanyId || (ctx.data.buildings[ob.typeId]?.workers ?? 0) <= 0) continue;
        if (ctx.services.economy.setPayLevel?.(ob.id, lvl)) n++;
      }
      ctx.ui.toast({ level: 'info', icon: '💼', title: 'Płace ustawione', text: `${Math.round(lvl * 100)}% stawki rynkowej w ${n} budynkach.`, durationMs: 2500 });
    },
    { small: true, variant: 'ghost' },
  );
  return h('div', null, h('div', { class: 'ig-field' }, h('span', null, 'Poziom płac'), h('div', { class: 'ig-slider' }, pay, payVal)), payHint, applyAll);
}

// ---------------------------------------------------------------- finance
function financeSection(v: View): Section {
  const { def } = v;
  const chartCanvas = h('canvas', { class: 'ig-chart' });
  const finance = dyn((el) => {
    const b = v.get();
    if (!b) return;
    const s = b.stats;
    const last = s.profitHistory[s.profitHistory.length - 1];
    el.append(
      kv('Przychód (ten mies.)', formatMoney(s.revenueMonth), 'ig-pos'),
      kv('Koszty (ten mies.)', formatMoney(s.costMonth), 'ig-neg'),
      kv('Zysk (poprz. mies.)', last === undefined ? '—' : formatSignedMoney(last), last !== undefined && last < 0 ? 'ig-neg' : 'ig-pos'),
      def?.category === 'shop' || def?.category === 'export' ? kv('Łączny utarg', formatMoney(s.totalRevenue)) : kv('Łącznie wyprodukowano', formatNumber(s.totalProduced)),
    );
  });
  let chartAt = 0;
  const drawChart = (): void => {
    const b = v.get();
    if (!b || performance.now() - chartAt < 2000) return;
    chartAt = performance.now();
    const hist = b.stats.profitHistory;
    if (hist.length < 2) {
      chartCanvas.style.display = 'none';
      return;
    }
    chartCanvas.style.display = '';
    lineChart(chartCanvas, [{ name: 'Zysk / mies.', values: hist, color: 'var(--accent)' }], { width: 320, height: 110 });
  };
  return {
    els: [section('Finanse', finance.el, chartCanvas)],
    update: () => {
      finance.update();
      drawChart();
    },
  };
}

// ---------------------------------------------------------------- logistics (routes, suggested connections, connect…)
function logisticsSection(v: View): Section {
  const { ctx, id } = v;
  let connectMode: TransportMode = 'road';
  const routesOf = () => Object.values(ctx.state.routes).filter((r) => r.stops.some((s) => s.buildingId === id));
  const routes = dyn(
    (el) => {
      const b = v.get();
      if (!b) return;
      const list = routesOf();
      if (!list.length) el.append(h('div', { class: 'ig-warn ig-small' }, '⚠ Brak tras — towary nie są transportowane.'));
      for (const r of list) {
        el.append(
          h(
            'div',
            { class: 'ig-route-row' },
            h('span', { class: 'ig-route-dot', style: { background: r.color } }),
            linkButton(`${MODE_ICON[r.mode]} ${r.name}`, () => ctx.ui.openPanel('route', { routeId: r.id })),
            h('span', { class: 'ig-muted ig-small' }, `${r.vehicleIds.length} poj. · ${r.stops.length} przyst.`),
          ),
        );
      }
      if (!v.isMine) return;
      const connected = new Set(list.flatMap((r) => r.stops.map((s) => s.buildingId)));
      const fresh = connectionCandidates(ctx, b)
        .filter((c) => !connected.has(c.building.id))
        .slice(0, 4);
      if (!fresh.length) return;
      el.append(h('div', { class: 'ig-sub' }, 'Sugerowane połączenia'));
      for (const c of fresh) {
        const cd = ctx.data.buildings[c.building.typeId];
        el.append(
          h(
            'div',
            { class: 'ig-route-row' },
            h('span', null, c.dir === 'out' ? '→' : '←'),
            linkButton(`${cd?.icon ?? ''} ${c.building.name ?? cd?.name ?? ''}`, () => focusTarget(ctx, { kind: 'building', id: c.building.id }, false)),
            h('span', { class: 'ig-muted ig-small' }, `${c.products.map((pp) => productIcon(ctx, pp)).join('')} · ${c.dist} kafli`),
            h('span', { class: 'ig-grow' }),
            button('Połącz', () => (c.dir === 'out' ? connect(ctx, id, c.building.id, connectMode) : connect(ctx, c.building.id, id, connectMode)), { small: true }),
          ),
        );
      }
    },
    '',
    () => {
      const b = v.get();
      if (!b) return '';
      return `${routesOf()
        .map((r) => `${r.id}:${r.name}:${r.vehicleIds.length}:${r.stops.length}`)
        .join(',')}|${v.isMine ? connectionCandidates(ctx, b).map((c) => c.building.id).join(',') : ''}`;
    },
  );
  const modeSeg = segmented<TransportMode>(
    [
      { value: 'road', label: '🚚 Droga', title: 'Połączenie drogowe (ciężarówki)' },
      { value: 'rail', label: '🚂 Kolej', title: 'Połączenie kolejowe' },
      { value: 'water', label: '🚢 Woda', title: 'Połączenie wodne (wymaga portów)' },
    ],
    'road',
    (m) => (connectMode = m),
  );
  const connectRow = v.isMine
    ? h(
        'div',
        { class: 'ig-row', style: { marginTop: '6px', flexWrap: 'wrap' } },
        modeSeg.el,
        button(
          'Połącz z…',
          () => {
            const b = v.get();
            if (b) startConnect(ctx, b, connectMode);
          },
          { icon: '🔗', small: true, variant: 'primary', title: 'Automatycznie zbuduj drogę, trasę i pojazd do wskazanego budynku' },
        ),
      )
    : null;
  return { els: [section('Logistyka', routes.el, connectRow)], update: routes.update };
}

// ---------------------------------------------------------------- upgrades (own buildings)
function upgradesSection(v: View): Section | null {
  const { ctx, def, b0 } = v;
  const ups = def?.upgrades ?? [];
  if (!ups.length) return null;
  const upgrades = dyn(
    (el) => {
      const b = v.get();
      if (!b) return;
      for (const u of ups) {
        const has = b.upgrades.includes(u.id);
        const locked = !has && !!u.requiresTech && ctx.state.companies[b.owner]?.research.unlocked[u.requiresTech] === undefined;
        const techName = u.requiresTech ? (ctx.data.techs[u.requiresTech]?.name ?? u.requiresTech) : '';
        el.append(
          h(
            'div',
            { class: 'ig-route-row' },
            h('span', { class: 'ig-grow' }, has ? '✅ ' : locked ? '🔒 ' : '⬆️ ', u.name, h('span', { class: 'ig-muted ig-small' }, ` ${effectsText(u.effects)}`), locked ? h('div', { class: 'ig-muted ig-small' }, `Wymaga badania: ${techName}`) : null),
            has
              ? badge('zainstalowane', 'pos')
              : locked
                ? button('Badania', () => ctx.ui.openPanel('research'), { small: true, variant: 'ghost', title: `Najpierw zbadaj: ${techName}` })
                : button(formatMoney(u.cost, true), () => doUpgrade(ctx, b, u.id), { small: true, title: `Kup ulepszenie: ${u.name}` }),
          ),
        );
      }
    },
    '',
    () => `${v.get()?.upgrades.join(',') ?? ''}|${Object.keys(ctx.state.companies[b0.owner]?.research.unlocked ?? {}).length}`,
  );
  return { els: [section('Ulepszenia', upgrades.el)], update: upgrades.update };
}

// ---------------------------------------------------------------- actions: own building (enable, priority, repair, demolish)
function ownerActions(v: View): Section {
  const { ctx, p, id, def, b0 } = v;
  const repairBtn = button(
    'Napraw',
    () => {
      const res = ctx.services.economy.repairBuilding?.(id);
      if (!res) return;
      if (res.ok) ctx.ui.toast({ level: 'success', icon: '🔧', title: 'Naprawiono budynek', text: formatMoney(res.cost) });
      else ctx.ui.toast({ level: 'warning', icon: '🔧', title: 'Nie można naprawić', text: res.reason });
    },
    { small: true, icon: '🔧', title: 'Przywróć stan techniczny (koszt zależy od zużycia)' },
  );
  const enableBtn = button(
    '',
    () => {
      const b = v.get();
      if (b) setEnabled(ctx, b, !b.enabled);
      v.refresh();
    },
    { small: true },
  );
  const prio = select(
    [1, 2, 3, 4, 5].map((n) => ({ value: n, label: `Priorytet ${n}${n === 5 ? ' (najwyższy)' : n === 1 ? ' (najniższy)' : ''}` })),
    b0.priority,
    (n) => {
      const b = v.get();
      if (!b) return;
      b.priority = n;
      ctx.bus.emit('building:changed', { buildingId: id });
    },
  );
  tooltip(prio, 'Priorytet dostaw przy niedoborze towarów');
  const demolishBtn = button(
    'Wyburz',
    async () => {
      const b = v.get();
      if (!b || !ctx.ui.root) return;
      const refund = Math.round((def?.cost ?? 0) * 0.25);
      const ans = await confirmDialog(ctx.ui.root, 'Wyburzyć budynek?', `${def?.name ?? ''} zostanie rozebrany. Odzyskasz ok. ${formatMoney(refund)}.`, [
        { id: 'no', label: 'Anuluj', variant: 'ghost' },
        { id: 'yes', label: 'Wyburz', variant: 'danger' },
      ]);
      if (ans !== 'yes') return;
      const res = ctx.services.economy.demolish(id);
      if (!res.ok) ctx.ui.toast({ level: 'warning', title: 'Nie można wyburzyć', text: res.reason });
      else p.close();
    },
    { small: true, variant: 'danger', icon: '💥' },
  );
  return {
    els: [h('div', { class: 'ig-insp-actions' }, enableBtn, prio, repairBtn, h('span', { class: 'ig-grow' }), demolishBtn)],
    update: () => {
      const b = v.get()!;
      enableBtn.replaceChildren(b.enabled ? '⏸ Wyłącz' : '▶ Włącz');
      repairBtn.style.display = ctx.services.economy.repairBuilding && (b.condition < 0.8 || b.status === 'damaged') ? '' : 'none';
    },
  };
}

// ---------------------------------------------------------------- actions: rival building (takeover)
function takeoverActions(v: View): Section | null {
  const { ctx, id, b0 } = v;
  if (b0.owner === 0) return null;
  let price: number | null = null;
  try {
    price = ctx.services.ai.buildingPrice(ctx.state.playerCompanyId, id);
  } catch {
    price = null;
  }
  return {
    els: [
      h(
        'div',
        { class: 'ig-insp-actions' },
        h('span', { class: 'ig-muted ig-small ig-grow' }, price !== null ? `Cena przejęcia: ~${formatMoney(price)}` : 'Właściciel nie chce sprzedać.'),
        button('Przejmij', () => ctx.ui.openPanel('takeover', { buildingId: id }), { icon: '🤝', small: true, variant: 'primary', title: 'Odkup budynek od konkurenta', disabled: price === null }),
      ),
    ],
  };
}
