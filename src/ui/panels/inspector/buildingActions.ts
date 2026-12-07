/**
 * Building inspector — actions and texts without DOM: auto-connect flow and
 * suggestions, enable/disable, upgrades, status labels and explanations.
 */
import { formatMoney, formatNumber, formatPercent } from '../../../core/format';
import type { GameContext } from '../../../core/context';
import { addMoney } from '../../../core/money';
import type { Building, TransportMode } from '../../../core/types';
import type { PickArgs } from '../../../input/tools/pick';
import { BUILDING_STATUS } from '../../fmt';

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

export function setEnabled(ctx: GameContext, b: Building, on: boolean): void {
  const svc = ctx.services.economy.setBuildingEnabled;
  if (svc) svc(b.id, on);
  else {
    b.enabled = on;
    if (!on) b.status = 'disabled';
    ctx.bus.emit('building:changed', { buildingId: b.id });
  }
  ctx.bus.emit('sfx', { id: 'click' });
}

export function doUpgrade(ctx: GameContext, b: Building, upgradeId: string): void {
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
