/**
 * Building inspector: status, construction, recipe selector (incl. alternative
 * recipes), production progress, input/output stock with quality, workers,
 * efficiency, pollution, profit chart, shop/hub settings, routes, auto-connect,
 * enable/disable, priority, upgrades, demolish, acquisition of rival buildings.
 */
import { catchment } from '../../../core/catchment';
import { clampPay, MORALE_NEUTRAL, moraleEfficiency, moraleLabel, moraleOf, moraleTarget, PAY_MAX, PAY_MIN, PAY_STEP, payLevelOf, STRIKE_MORALE } from '../../../core/morale';
import type { GameContext } from '../../../core/context';
import { addMoney } from '../../../core/money';
import { formatMoney, formatNumber, formatPercent, formatSignedMoney, formatSignedPercent } from '../../../core/format';
import type { Building, TransportMode } from '../../../core/types';
import type { PickArgs } from '../../../input/tools/pick';
import { lineChart } from '../../charts';
import { badge, button, confirmDialog, goodColor, linkButton, meter, progressBar, section, select, segmented } from '../../components';
import { h, setText } from '../../dom';
import { BUILDING_STATUS, CATEGORY_LABEL, MODE_ICON, companyLabel, effectsText, ioText, productIcon, productLabel } from '../../fmt';
import { tooltip } from '../../tooltip';
import { focusTarget } from '../../ui';
import type { PanelInstance } from '../../types';
import { dyn, kv, stockList } from './common';

/** Shop throughput colour: calm blue while there is room, amber → red when maxed out. */
const shopUseColor = (u: number): string => (u >= 0.97 ? '#d0503a' : u >= 0.85 ? '#e0a030' : '#4a90d0');

/** Buildings of the player that could receive `b`'s outputs / supply its inputs, nearest first. */
export function connectionCandidates(ctx: GameContext, b: Building): { building: Building; dir: 'out' | 'in'; products: string[]; dist: number }[] {
  const st = ctx.state;
  const d = ctx.data;
  const r = b.recipeId ? d.recipes[b.recipeId] : undefined;
  const def = d.buildings[b.typeId];
  const outs = r?.outputs.map((o) => o.product) ?? [];
  const ins = r?.inputs.map((i) => i.product) ?? (def?.category === 'shop' ? (def.sells ?? []) : []);
  const res: { building: Building; dir: 'out' | 'in'; products: string[]; dist: number }[] = [];
  for (const o of Object.values(st.buildings)) {
    if (o.id === b.id || o.owner !== b.owner) continue;
    const od = d.buildings[o.typeId];
    if (!od) continue;
    const or = o.recipeId ? d.recipes[o.recipeId] : undefined;
    const oIns = or?.inputs.map((i) => i.product) ?? (od.category === 'shop' ? (od.sells ?? []) : []);
    const oOuts = or?.outputs.map((x) => x.product) ?? [];
    const dist = Math.round(Math.hypot(o.x - b.x, o.y - b.y));
    const sendP = outs.filter((p) => oIns.includes(p) || (od.category === 'warehouse' && outs.length));
    const recvP = ins.filter((p) => oOuts.includes(p));
    if (sendP.length) res.push({ building: o, dir: 'out', products: sendP, dist });
    else if (recvP.length) res.push({ building: o, dir: 'in', products: recvP, dist });
  }
  return res.sort((a, b2) => a.dist - b2.dist).slice(0, 6);
}

function setEnabled(ctx: GameContext, b: Building, on: boolean): void {
  const svc = ctx.services.economy.setBuildingEnabled;
  if (svc) svc(b.id, on);
  else {
    b.enabled = on;
    if (!on) b.status = 'disabled';
    ctx.bus.emit('building:changed', { buildingId: b.id });
  }
  ctx.bus.emit('sfx', { id: 'click' });
}

function doUpgrade(ctx: GameContext, b: Building, upgradeId: string): void {
  const def = ctx.data.buildings[b.typeId];
  const up = def?.upgrades?.find((u) => u.id === upgradeId);
  if (!up) return;
  const svc = ctx.services.economy.upgradeBuilding;
  if (svc) {
    const res = svc(b.id, upgradeId);
    if (!res.ok) ctx.ui.toast({ level: 'warning', title: 'Ulepszenie nieudane', text: res.reason });
    else ctx.ui.toast({ level: 'success', icon: '⬆️', title: `Ulepszono: ${up.name}` });
    return;
  }
  const c = ctx.state.companies[b.owner];
  if (!c || c.cash < up.cost) {
    ctx.ui.toast({ level: 'warning', title: 'Brak środków', text: `Potrzeba ${formatMoney(up.cost)}` });
    return;
  }
  addMoney(ctx, b.owner, -up.cost, 'construction');
  b.upgrades.push(up.id);
  ctx.bus.emit('building:changed', { buildingId: b.id });
  ctx.bus.emit('sfx', { id: 'build' });
  ctx.ui.toast({ level: 'success', icon: '⬆️', title: `Ulepszono: ${up.name}` });
}

/** Start the "connect to…" flow: pick a target building, then autoConnect. */
export function startConnect(ctx: GameContext, from: Building, mode: TransportMode): void {
  const args: PickArgs = {
    prompt: `Wskaż budynek do połączenia z: ${ctx.data.buildings[from.typeId]?.name ?? ''}`,
    icon: '🔗',
    kinds: ['building'],
    accept: (sel) => {
      if (sel.kind !== 'building') return 'Wskaż budynek';
      if (sel.id === from.id) return 'Wskaż inny budynek';
      const t = ctx.state.buildings[sel.id];
      if (t && t.owner !== from.owner && ctx.data.buildings[t.typeId]?.category !== 'export') return 'To nie Twój budynek';
      return true;
    },
    onPick: (sel) => {
      if (sel.kind !== 'building') return;
      connect(ctx, from.id, sel.id, mode);
    },
  };
  ctx.input.setTool('pick', args);
}

export function connect(ctx: GameContext, fromId: number, toId: number, mode: TransportMode): void {
  const st = ctx.state;
  let res;
  try {
    res = ctx.services.logistics.autoConnect(st.playerCompanyId, fromId, toId, mode);
  } catch (err) {
    res = { ok: false as const, reason: String(err) };
  }
  const a = st.buildings[fromId];
  const b = st.buildings[toId];
  const name = (x?: Building): string => (x ? (x.name ?? ctx.data.buildings[x.typeId]?.name ?? '') : '?');
  if (res.ok) {
    ctx.ui.toast({
      level: 'success',
      icon: '🔗',
      title: `Połączono: ${name(a)} → ${name(b)}`,
      text: `Koszt: ${formatMoney(res.cost)}`,
      onClick: () => ctx.ui.openPanel('route', { routeId: res.routeId }),
    });
    ctx.bus.emit('sfx', { id: 'success' });
  } else {
    ctx.ui.toast({ level: 'warning', icon: '🔗', title: 'Nie udało się połączyć', text: res.reason });
    ctx.bus.emit('sfx', { id: 'error' });
  }
}

/** Status label; shops say "no goods" instead of "no raw materials". */
export function statusInfo(ctx: GameContext, b: Building): { label: string; tone: 'pos' | 'warn' | 'neg' | 'dim'; icon: string } {
  const s = BUILDING_STATUS[b.status] ?? { label: b.status, tone: 'dim' as const, icon: '•' };
  const cat = ctx.data.buildings[b.typeId]?.category;
  if (b.status === 'noInput' && (cat === 'shop' || cat === 'export')) return { ...s, label: 'Brak towaru', tone: 'warn' };
  return s;
}

/** Plain-language reason why a building is not working (null = nothing to explain). */
export function statusExplanation(ctx: GameContext, b: Building): string | null {
  const st = ctx.state;
  const def = ctx.data.buildings[b.typeId];
  if (!def) return null;
  const routes = Object.values(st.routes).filter((r) => r.owner === b.owner && r.stops.some((s) => s.buildingId === b.id));
  const delivering = routes.filter((r) => r.stops.some((s, i) => s.buildingId === b.id && i > 0 && s.orders.some((o) => o.action === 'unload')));
  const pname = (p: string): string => ctx.data.products[p]?.name ?? p;
  if (!b.enabled || b.status === 'disabled') return 'Budynek wyłączony — kliknij „▶ Włącz”, aby wznowić pracę.';
  switch (b.status) {
    case 'construction':
      return null;
    case 'noInput': {
      if (def.category === 'shop' || def.category === 'export') {
        if (!routes.length) return 'Półki są puste. Połącz sklep z producentem towarów (przycisk „Połącz z…” poniżej albo narzędzie 🔗 Auto-połącz).';
        return 'Towar wyprzedany — klienci kupują szybciej, niż dowozisz. Dodaj pojazdy do trasy lub zwiększ produkcję.';
      }
      const r = b.recipeId ? ctx.data.recipes[b.recipeId] : undefined;
      const missing = (r?.inputs ?? []).filter((i) => (b.input[i.product]?.qty ?? 0) < i.qty).map((i) => pname(i.product));
      const what = missing.length ? missing.join(', ') : 'surowców';
      if (!delivering.length) return `Brak dostaw: ${what}. Zbuduj producenta i połącz go z tym budynkiem („Połącz z…” / 🔗 Auto-połącz).`;
      return `Czeka na dostawę: ${what}. Trasa istnieje — jeśli przestoje się powtarzają, dodaj pojazdy albo zwiększ produkcję dostawcy.`;
    }
    case 'outputFull': {
      const outs = Object.keys(b.output).filter((k) => (b.output[k]?.qty ?? 0) > 0).map(pname);
      const what = outs.length ? outs.join(', ') : 'towary';
      if (!routes.length) return `Magazyn pełny — nikt nie odbiera: ${what}. Połącz budynek z odbiorcą (fabryką, sklepem lub magazynem).`;
      return `Magazyn pełny — pojazdy nie nadążają z odbiorem: ${what}. Dodaj pojazdy do trasy albo drugiego odbiorcę.`;
    }
    case 'noWorkers':
      return `Za mało pracowników (${formatNumber(b.workers.employed)}/${formatNumber(b.workers.required)}). Budynek stoi za daleko od miasta albo miasto nie ma wolnych rąk — buduj bliżej większych miast.`;
    case 'noDeposit':
      return 'Brak złoża pod budynkiem albo złoże się wyczerpało. Stawiaj kopalnie na złożach (nakładka 🗺️ Złoża).';
    case 'noCustomers':
      return 'Brak klientów — w promieniu sklepu nie ma domów mieszkańców. Postaw go bliżej zabudowy miasta.';
    case 'noPower':
      return 'Brak energii elektrycznej — zbuduj elektrownię albo zapewnij gotówkę na zakup prądu z sieci.';
    case 'damaged':
      return 'Budynek jest uszkodzony i nie pracuje. Napraw go przyciskiem 🔧 Napraw.';
    case 'noPermit':
      return 'Miasto cofnęło pozwolenie (zła opinia o firmie). Ogranicz zanieczyszczenia i zaopatruj miasto, by poprawić opinię.';
    case 'ok':
      if (b.efficiency < 0.6 && def.category !== 'shop')
        return `Pracuje tylko na ${formatPercent(b.efficiency)} mocy — sprawdź załogę, stan techniczny${def.tags?.includes('farm') ? ', żyzność gleby i porę roku' : ''}.`;
      return null;
    default:
      return null;
  }
}

export function renderBuildingInspector(p: PanelInstance, ctx: GameContext, id: number): void {
  const st = ctx.state;
  const b0 = st.buildings[id];
  if (!b0) {
    p.body.append(h('div', { class: 'ig-muted' }, 'Budynek nie istnieje.'));
    return;
  }
  const def = ctx.data.buildings[b0.typeId];
  const isMine = b0.owner === st.playerCompanyId;
  const get = (): Building | undefined => ctx.state.buildings[id];

  // ---------------------------------------------------------------- header
  const statusEl = h('span');
  const whyEl = h('div', { class: 'ig-status-why' });
  const head = h(
    'div',
    { class: 'ig-insp-head' },
    h('div', { class: 'ig-insp-icon' }, def?.icon ?? '🏢'),
    h(
      'div',
      { class: 'ig-grow' },
      h('div', { class: 'ig-muted ig-small' }, `${def ? CATEGORY_LABEL[def.category] : ''} · ${companyLabel(st, b0.owner)}`),
      statusEl,
    ),
    button('', () => focusTarget(ctx, { kind: 'building', id }, false), { icon: '📍', small: true, variant: 'ghost', title: 'Pokaż na mapie' }),
  );
  p.body.append(head, whyEl);

  const construction = progressBar(0, { color: 'linear-gradient(90deg,#6fa3d8,#9cc6ef)' });
  const constructionWrap = section('Budowa', construction.el);
  p.body.append(constructionWrap);

  // ---------------------------------------------------------------- production
  const recipes = def?.recipes.map((r) => ctx.data.recipes[r]).filter((r) => !!r) ?? [];
  const cycle = progressBar(0);
  const effMeter = h('div');
  const recipeInfo = h('div', { class: 'ig-small ig-recipe-info' });
  if (recipes.length) {
    const recipeSel =
      recipes.length > 1 && isMine
        ? select(
            recipes.map((r) => {
              let unlocked = true;
              try {
                unlocked = ctx.services.economy.isUnlocked(st.playerCompanyId, 'recipe', r.id);
              } catch {
                unlocked = true;
              }
              return {
                value: r.id,
                label: `${r.alternative ? '◇ ' : ''}${r.name}${r.qualityModifier ? ` (jakość ${r.qualityModifier > 0 ? '+' : ''}${Math.round(r.qualityModifier * 100)}%)` : ''}${unlocked ? '' : ' 🔒'}`,
                disabled: !unlocked,
              };
            }),
            b0.recipeId ?? recipes[0]!.id,
            (v) => {
              const ok = ctx.services.economy.setRecipe(id, v);
              if (!ok) ctx.ui.toast({ level: 'warning', title: 'Nie można zmienić receptury' });
              else ctx.bus.emit('sfx', { id: 'click' });
              renderRecipe();
            },
            'ig-grow',
          )
        : null;
    const renderRecipe = (): void => {
      const b = get();
      const r = b?.recipeId ? ctx.data.recipes[b.recipeId] : recipes[0];
      recipeInfo.replaceChildren();
      if (!r) return;
      recipeInfo.append(
        h('div', { class: 'ig-recipe-flow' }, r.inputs.length ? h('span', null, ioText(ctx, r.inputs)) : h('span', { class: 'ig-muted' }, 'bez surowców'), h('span', { class: 'ig-recipe-arrow' }, '→'), h('span', null, ioText(ctx, r.outputs))),
        h(
          'div',
          { class: 'ig-muted' },
          `Cykl: ${r.days} dni`,
          r.byproducts?.length ? ` · uboczne: ${ioText(ctx, r.byproducts)}` : '',
          r.energy ? ` · energia ${r.energy} MWh` : '',
        ),
        r.alternative ? badge('receptura alternatywna', 'info', r.description ?? '') : '',
        r.qualityModifier ? badge(`jakość ${r.qualityModifier > 0 ? '+' : ''}${Math.round(r.qualityModifier * 100)}%`, r.qualityModifier > 0 ? 'pos' : 'warn') : '',
      );
    };
    renderRecipe();
    p.body.append(
      section(
        'Produkcja',
        recipeSel ? h('div', { class: 'ig-row' }, h('span', { class: 'ig-muted ig-small' }, 'Receptura'), recipeSel) : null,
        recipeInfo,
        h('div', { class: 'ig-row', style: { marginTop: '6px' } }, h('span', { class: 'ig-muted ig-small', style: { width: '70px' } }, 'Cykl'), h('div', { class: 'ig-grow' }, cycle.el)),
        effMeter,
      ),
    );
  }

  // ---------------------------------------------------------------- stock
  const stock = dyn((el) => {
    const b = get();
    if (!b) return;
    const r = b.recipeId ? ctx.data.recipes[b.recipeId] : undefined;
    const cap = (def?.capacity ?? 0) * Math.max(1, b.level);
    const expectedIn = r?.inputs.map((i) => i.product) ?? (def?.category === 'shop' ? (def.sells ?? []) : []);
    const expectedOut = r?.outputs.map((o) => o.product) ?? [];
    if (expectedIn.length || Object.keys(b.input).length) el.append(h('div', { class: 'ig-sub' }, def?.category === 'shop' ? 'Towary na sprzedaż' : 'Wejście'), stockList(ctx, b.input, cap, 'brak', expectedIn));
    if (expectedOut.length || Object.keys(b.output).length) el.append(h('div', { class: 'ig-sub' }, 'Wyjście'), stockList(ctx, b.output, cap, 'brak', expectedOut));
    if (Object.keys(b.storage).length || b.hub) el.append(h('div', { class: 'ig-sub' }, 'Magazyn'), stockList(ctx, b.storage, cap, 'pusty'));
  });
  p.body.append(section('Magazyny', stock.el));

  // ---------------------------------------------------------------- shop
  if (b0.shop && isMine) {
    const demand = dyn((el) => {
      const b = get();
      if (!b) return;
      const reach = def?.radius ? catchment(ctx.state, b.x + b.w / 2, b.y + b.h / 2, def.radius) : [];
      const people = reach.reduce((s, c) => s + c.people, 0);
      if (people < 1) {
        el.append(h('div', { class: 'ig-warn ig-small' }, '⚠ W zasięgu sklepu nie mieszka nikt — brak klientów.'));
        return;
      }
      const main = reach[0]!;
      const city = main.city;
      el.append(
        h(
          'div',
          { class: 'ig-small ig-muted' },
          `Klienci w zasięgu: ${formatNumber(Math.round(people))} mieszk. · ` + reach.map((c) => `🏙️ ${c.city.name} ${formatPercent(c.share)}`).join(', '),
        ),
      );
      // throughput: salesPerDay is shared by all products on the shelves (economy sets shop.throughput daily)
      const tp = b.shop?.throughput;
      if (tp) {
        const full = tp.use >= 0.9;
        el.append(
          h(
            'div',
            { class: 'ig-demand-row' },
            h('span', null, '🧾 Obroty'),
            meter(tp.use, { color: shopUseColor(tp.use), width: 70, label: 'Wykorzystanie przepustowości sklepu (średnia z ostatnich dni). Wszystkie produkty dzielą jedną przepustowość.' }),
            h('span', { class: 'ig-small ig-muted' }, `${formatPercent(tp.use)} · dziś ${formatNumber(tp.sold, 1)} / ${formatNumber(tp.cap, 1)} szt. (wszystkie produkty razem)`),
          ),
        );
        if (full) el.append(h('div', { class: 'ig-warn ig-small' }, '⚠ Sklep sprzedaje na pełnych obrotach — postaw kolejny sklep albo go powiększ (+50% obrotów).'));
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
        const b = get();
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
    p.body.append(section('Sklep', h('div', { class: 'ig-field' }, h('span', null, 'Poziom cen'), h('div', { class: 'ig-slider' }, price, priceVal)), demand.el));
    p.onUpdate = chain(p.onUpdate, demand.update);
  }

  // ---------------------------------------------------------------- workers & state
  const workers = dyn((el) => {
    const b = get();
    if (!b) return;
    const w = b.workers;
    const src = w.sourceCityId ? ctx.state.cities[w.sourceCityId] : undefined;
    const ratio = w.required > 0 ? w.employed / w.required : 1;
    el.append(
      kv('Pracownicy', h('span', null, `${formatNumber(w.employed)} / ${formatNumber(w.required)} `, meter(ratio, { color: goodColor(ratio), width: 60 })), ratio < 0.7 ? 'ig-neg' : ''),
      kv('Płaca', `${formatMoney(w.wage)}/mies.${payLevelOf(b) !== 1 ? ` (${Math.round(payLevelOf(b) * 100)}% rynkowej)` : ''}`),
      w.required > 0
        ? kv(
            'Morale',
            h('span', null, meter(moraleOf(b), { color: goodColor(moraleOf(b)), width: 60 }), ` ${moraleLabel(moraleOf(b))} · wydajność ${formatSignedPercent(moraleEfficiency(moraleOf(b)) - 1)}`),
            moraleOf(b) < 0.4 ? 'ig-neg' : '',
          )
        : '',
      kv('Umiejętności', formatPercent(w.skill)),
      kv('Dojeżdżają z', src ? `🏙️ ${src.name}` : '—', src ? '' : 'ig-warn'),
      w.automation > 0 ? kv('Automatyzacja', formatPercent(w.automation)) : '',
      kv('Stan techniczny', h('span', null, meter(b.condition, { color: goodColor(b.condition), width: 80 }), ` ${formatPercent(b.condition)}`)),
      def?.pollution ? kv('Emisje', `${formatNumber(def.pollution, 1)} / mies.`, def.pollution >= 3 ? 'ig-warn' : '') : '',
      kv('Poziom', String(b.level)),
    );
  });
  // pay policy (own buildings with a crew)
  let payEl: HTMLElement | null = null;
  if (isMine && (def?.workers ?? 0) > 0) {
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
          if (ob.owner !== st.playerCompanyId || (ctx.data.buildings[ob.typeId]?.workers ?? 0) <= 0) continue;
          if (ctx.services.economy.setPayLevel?.(ob.id, lvl)) n++;
        }
        ctx.ui.toast({ level: 'info', icon: '💼', title: 'Płace ustawione', text: `${Math.round(lvl * 100)}% stawki rynkowej w ${n} budynkach.`, durationMs: 2500 });
      },
      { small: true, variant: 'ghost' },
    );
    payEl = h('div', null, h('div', { class: 'ig-field' }, h('span', null, 'Poziom płac'), h('div', { class: 'ig-slider' }, pay, payVal)), payHint, applyAll);
  }
  p.body.append(section('Załoga i stan', ...(payEl ? [payEl] : []), workers.el));

  // ---------------------------------------------------------------- finance
  const chartCanvas = h('canvas', { class: 'ig-chart' });
  const finance = dyn((el) => {
    const b = get();
    if (!b) return;
    const s = b.stats;
    const last = s.profitHistory[s.profitHistory.length - 1];
    el.append(
      kv('Przychód (ten mies.)', formatMoney(s.revenueMonth), 'ig-pos'),
      kv('Koszty (ten mies.)', formatMoney(s.costMonth), 'ig-neg'),
      kv('Zysk (poprz. mies.)', last === undefined ? '—' : formatSignedMoney(last), last !== undefined && last < 0 ? 'ig-neg' : 'ig-pos'),
      def?.category === 'shop' || def?.category === 'export'
        ? kv('Łączny utarg', formatMoney(s.totalRevenue))
        : kv('Łącznie wyprodukowano', formatNumber(s.totalProduced)),
    );
  });
  let chartAt = 0;
  const drawChart = (): void => {
    const b = get();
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
  p.body.append(section('Finanse', finance.el, chartCanvas));

  // ---------------------------------------------------------------- routes & connect
  const routes = dyn((el) => {
    const b = get();
    if (!b) return;
    const list = Object.values(ctx.state.routes).filter((r) => r.stops.some((s) => s.buildingId === id));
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
    if (isMine) {
      const cands = connectionCandidates(ctx, b);
      const connected = new Set(list.flatMap((r) => r.stops.map((s) => s.buildingId)));
      const fresh = cands.filter((c) => !connected.has(c.building.id)).slice(0, 4);
      if (fresh.length) {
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
      }
    }
  }, '', () => {
    const b = get();
    if (!b) return '';
    const rs = Object.values(ctx.state.routes).filter((r) => r.stops.some((s) => s.buildingId === id));
    return `${rs.map((r) => `${r.id}:${r.name}:${r.vehicleIds.length}:${r.stops.length}`).join(',')}|${isMine ? connectionCandidates(ctx, b).map((c) => c.building.id).join(',') : ''}`;
  });
  let connectMode: TransportMode = 'road';
  const modeSeg = segmented<TransportMode>(
    [
      { value: 'road', label: '🚚 Droga', title: 'Połączenie drogowe (ciężarówki)' },
      { value: 'rail', label: '🚂 Kolej', title: 'Połączenie kolejowe' },
      { value: 'water', label: '🚢 Woda', title: 'Połączenie wodne (wymaga portów)' },
    ],
    'road',
    (v) => (connectMode = v),
  );
  p.body.append(
    section(
      'Logistyka',
      routes.el,
      isMine
        ? h(
            'div',
            { class: 'ig-row', style: { marginTop: '6px', flexWrap: 'wrap' } },
            modeSeg.el,
            button('Połącz z…', () => {
              const b = get();
              if (b) startConnect(ctx, b, connectMode);
            }, { icon: '🔗', small: true, variant: 'primary', title: 'Automatycznie zbuduj drogę, trasę i pojazd do wskazanego budynku' }),
          )
        : null,
    ),
  );

  // ---------------------------------------------------------------- upgrades & actions
  if (isMine) {
    const ups = def?.upgrades ?? [];
    const upgrades = dyn((el) => {
      const b = get();
      if (!b) return;
      for (const u of ups) {
        const has = b.upgrades.includes(u.id);
        const effects = effectsText(u.effects);
        const locked = !has && !!u.requiresTech && ctx.state.companies[b.owner]?.research.unlocked[u.requiresTech] === undefined;
        const techName = u.requiresTech ? (ctx.data.techs[u.requiresTech]?.name ?? u.requiresTech) : '';
        el.append(
          h(
            'div',
            { class: 'ig-route-row' },
            h('span', { class: 'ig-grow' }, has ? '✅ ' : locked ? '🔒 ' : '⬆️ ', u.name, h('span', { class: 'ig-muted ig-small' }, ` ${effects}`), locked ? h('div', { class: 'ig-muted ig-small' }, `Wymaga badania: ${techName}`) : null),
            has
              ? badge('zainstalowane', 'pos')
              : locked
                ? button('Badania', () => ctx.ui.openPanel('research'), { small: true, variant: 'ghost', title: `Najpierw zbadaj: ${techName}` })
                : button(formatMoney(u.cost, true), () => doUpgrade(ctx, b, u.id), { small: true, title: `Kup ulepszenie: ${u.name}` }),
          ),
        );
      }
    }, '', () => `${get()?.upgrades.join(',') ?? ''}|${Object.keys(ctx.state.companies[b0.owner]?.research.unlocked ?? {}).length}`);
    if (ups.length) p.body.append(section('Ulepszenia', upgrades.el));
    p.onUpdate = chain(p.onUpdate, upgrades.update);

    const repairBtn = button('Napraw', () => {
      const res = ctx.services.economy.repairBuilding?.(id);
      if (!res) return;
      if (res.ok) ctx.ui.toast({ level: 'success', icon: '🔧', title: 'Naprawiono budynek', text: formatMoney(res.cost) });
      else ctx.ui.toast({ level: 'warning', icon: '🔧', title: 'Nie można naprawić', text: res.reason });
    }, { small: true, icon: '🔧', title: 'Przywróć stan techniczny (koszt zależy od zużycia)' });
    const enableBtn = button('', () => {
      const b = get();
      if (b) setEnabled(ctx, b, !b.enabled);
      updateAll();
    }, { small: true });
    const prio = select(
      [1, 2, 3, 4, 5].map((v) => ({ value: v, label: `Priorytet ${v}${v === 5 ? ' (najwyższy)' : v === 1 ? ' (najniższy)' : ''}` })),
      b0.priority,
      (v) => {
        const b = get();
        if (!b) return;
        b.priority = v;
        ctx.bus.emit('building:changed', { buildingId: id });
      },
    );
    tooltip(prio, 'Priorytet dostaw przy niedoborze towarów');
    p.body.append(
      h(
        'div',
        { class: 'ig-insp-actions' },
        enableBtn,
        prio,
        repairBtn,
        h('span', { class: 'ig-grow' }),
        button('Wyburz', async () => {
          const b = get();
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
        }, { small: true, variant: 'danger', icon: '💥' }),
      ),
    );
    const upd = (): void => {
      const b = get();
      if (!b) return;
      enableBtn.replaceChildren(b.enabled ? '⏸ Wyłącz' : '▶ Włącz');
      repairBtn.style.display = ctx.services.economy.repairBuilding && (b.condition < 0.8 || b.status === 'damaged') ? '' : 'none';
    };
    p.onUpdate = chain(p.onUpdate, upd);
  } else if (b0.owner !== 0) {
    let price: number | null = null;
    try {
      price = ctx.services.ai.buildingPrice(st.playerCompanyId, id);
    } catch {
      price = null;
    }
    p.body.append(
      h(
        'div',
        { class: 'ig-insp-actions' },
        h('span', { class: 'ig-muted ig-small ig-grow' }, price !== null ? `Cena przejęcia: ~${formatMoney(price)}` : 'Właściciel nie chce sprzedać.'),
        button('Przejmij', () => ctx.ui.openPanel('takeover', { buildingId: id }), {
          icon: '🤝',
          small: true,
          variant: 'primary',
          title: 'Odkup budynek od konkurenta',
          disabled: price === null,
        }),
      ),
    );
  }

  // ---------------------------------------------------------------- update loop
  const updateAll = (): void => {
    const b = get();
    if (!b) {
      p.close();
      return;
    }
    p.setTitle(`${def?.icon ?? ''} ${b.name ?? def?.name ?? b.typeId}`);
    const s = statusInfo(ctx, b);
    const why = isMine ? statusExplanation(ctx, b) : null;
    whyEl.style.display = why ? '' : 'none';
    if (why && whyEl.textContent !== `💡 ${why}`) whyEl.textContent = `💡 ${why}`;
    statusEl.replaceChildren(badge(`${s.icon} ${s.label}`, s.tone === 'pos' ? 'pos' : s.tone === 'neg' ? 'neg' : s.tone === 'warn' ? 'warn' : 'dim'), b.enabled ? '' : badge('wyłączony', 'dim'));
    constructionWrap.style.display = b.constructionProgress < 1 ? '' : 'none';
    construction.set(b.constructionProgress, `Budowa ${formatPercent(b.constructionProgress)}`);
    cycle.set(b.progress, b.status === 'ok' ? formatPercent(b.progress) : s.label);
    effMeter.replaceChildren(
      h('div', { class: 'ig-row ig-small' }, h('span', { class: 'ig-muted', style: { width: '70px' } }, 'Wydajność'), meter(Math.min(1, b.efficiency), { color: goodColor(b.efficiency), width: 140 }), h('span', null, formatPercent(b.efficiency))),
    );
    stock.update();
    workers.update();
    finance.update();
    routes.update();
    drawChart();
  };
  p.onUpdate = chain(updateAll, p.onUpdate);
}

function chain(a: (() => void) | null, b: (() => void) | null): () => void {
  return () => {
    a?.();
    b?.();
  };
}
