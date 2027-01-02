import type { CustomerEntryKind, SaleMethodGroup } from '@/services/domain';

import { normalizeNumber } from './parse';

/*
 * Eşleştirme motoru: veritabanından bağımsız, saf fonksiyon.
 *
 * Uygulama tarafındaki en küçük parça tek bir ödemedir ("atom"). Bir birim bir
 * ya da daha çok atomu kapsar:
 *   sale:12:card      satışın kart ödemelerinin toplamı (asıl birim)
 *   sale:12:card#2    iki kartla ödenen satışta tek çekim
 *   collection:5:card kartla alınan veresiye tahsilatı
 *   sale:12:credit    satışın veresiye kısmı; yalnızca veresiyeyi listeleyen kasa raporunda aranır
 *   sale:12:all       bölünmüş ödemeli satışın tamamı (yöntemi belirsiz POS satırı için)
 * Ortak atomu olan iki birim aynı anda kullanılamaz.
 */
type MoneyEntryKind = Extract<CustomerEntryKind, 'collection' | 'payback'>;
export interface Fact {
  kind: 'sale' | 'cancel' | 'return' | MoneyEntryKind | `${MoneyEntryKind}_cancel`;
  /** Satış, iade ya da veresiye kaydı */
  refId: number;
  /** Tahsilat ve para iadesinde null; onların yerine müşterisi vardır */
  saleId: number | null;
  customerId?: number | null;
  customerName?: string | null;
  group: SaleMethodGroup;
  amount: number;
  reference: string | null;
  saleNumber: string | null;
  minutes: number;
}
export interface Unit {
  key: string;
  shape: 'group' | 'part' | 'whole';
  kind: Fact['kind'];
  refId: number;
  saleId: number | null;
  saleNumber: string | null;
  customerId: number | null;
  customerName: string | null;
  group: SaleMethodGroup | null;
  amount: number;
  minutes: number;
  references: string[];
  atoms: string[];
}
export interface EngineTx {
  id: number;
  number: string | null;
  minutes: number | null;
  amount: number;
  group: SaleMethodGroup | null;
}
export type MatchStatus = 'matched' | 'amount_diff' | 'missing_in_app' | 'missing_in_pos' | 'manual_review';
export interface Outcome {
  posId: number | null;
  unitKey: string | null;
  saleId: number | null;
  status: MatchStatus;
  difference: number;
  candidates: string[];
}
/** Kullanıcının onayladığı kayıt; motor bunlara dokunmaz. */
export interface Fixed { posId: number | null; unitKey: string | null }

export const TIME_WINDOW = 10;

export function buildUnits(facts: Fact[]): Unit[] {
  const units: Unit[] = [];
  const byRef = new Map<string, Fact[]>();
  for (const fact of facts) {
    const ref = `${fact.kind}:${fact.refId}`;
    byRef.set(ref, [...(byRef.get(ref) ?? []), fact]);
  }
  for (const [ref, all] of byRef) {
    const make = (key: string, shape: Unit['shape'], group: SaleMethodGroup | null, parts: Fact[], atoms: string[]): Unit => ({
      key, shape, group, atoms, kind: parts[0].kind, refId: parts[0].refId, saleId: parts[0].saleId, saleNumber: parts[0].saleNumber,
      customerId: parts[0].customerId ?? null, customerName: parts[0].customerName ?? null, minutes: parts[0].minutes,
      amount: parts.reduce((sum, f) => sum + f.amount, 0),
      references: parts.map((f) => f.reference).filter((r): r is string => !!r),
    });
    const groups = (['cash', 'card', 'other', 'credit'] as const).map((group) => ({ group, facts: all.filter((f) => f.group === group) })).filter((g) => g.facts.length);
    const everyAtom: string[] = [];
    for (const g of groups) {
      const atoms = g.facts.map((_, i) => `${ref}:${g.group}#${i + 1}`);
      everyAtom.push(...atoms);
      units.push(make(`${ref}:${g.group}`, 'group', g.group, g.facts, atoms));
      if (atoms.length > 1) g.facts.forEach((fact, i) => units.push(make(atoms[i], 'part', g.group, [fact], [atoms[i]])));
    }
    if (groups.length > 1) units.push(make(`${ref}:all`, 'whole', null, all, everyAtom));
  }
  return units;
}

const compatible = (tx: EngineTx, unit: Unit) => (unit.shape === 'whole' ? tx.group === null : tx.group === null || tx.group === unit.group);
const overlaps = (a: Unit, b: Unit) => a.atoms.some((atom) => b.atoms.includes(atom));
const timeGap = (tx: EngineTx, unit: Unit) => (tx.minutes === null ? Infinity : Math.abs(tx.minutes - unit.minutes));
const byTime = (tx: EngineTx) => (a: Unit, b: Unit) => (tx.minutes === null ? a.minutes - b.minutes : timeGap(tx, a) - timeGap(tx, b)) || (a.key < b.key ? -1 : 1);

/** Aynı satışın hem grubu hem tek çekimi listelenmişse kullanıcıya yalnızca ana birimi göster. */
const primary = (tx: EngineTx, units: Unit[]) => {
  const whole = tx.group === null ? units.filter((u) => u.shape === 'whole') : [];
  return units.filter((u) => u.shape === 'whole' ? whole.includes(u) : u.shape === 'group' && !whole.some((w) => overlaps(w, u)));
};

export interface EngineInput {
  txs: EngineTx[];
  /** Kapsamdaki birimler (yalnız POS raporu varsa sadece kart) */
  units: Unit[];
  fixed: Fixed[];
  /** Kapsam dışındakiler dahil bütün birimler; onaylı kayıtların neyi tuttuğunu bulmak için */
  allUnits?: Unit[];
}

export function matchTransactions({ txs, units, fixed, allUnits = units }: EngineInput): Outcome[] {
  const out: Outcome[] = [];
  const unitByKey = new Map(allUnits.map((u) => [u.key, u]));
  const claimed = new Set<string>();
  /** POS karşılığı olmadan açıklanmış birimler: otomatik eşleşmez ama aday olarak önerilir. */
  const reserved = new Set<string>();
  const fixedTx = new Set<number>();
  for (const f of fixed) {
    if (f.posId !== null) fixedTx.add(f.posId);
    const unit = f.unitKey === null ? undefined : unitByKey.get(f.unitKey);
    unit?.atoms.forEach((a) => (f.posId === null ? reserved : claimed).add(a));
  }

  const free = (u: Unit) => !u.atoms.some((a) => claimed.has(a));
  const isReserved = (u: Unit) => u.atoms.some((a) => reserved.has(a));
  const link = (tx: EngineTx, unit: Unit) => {
    unit.atoms.forEach((a) => claimed.add(a));
    out.push({ posId: tx.id, unitKey: unit.key, saleId: unit.saleId, status: tx.amount === unit.amount ? 'matched' : 'amount_diff', difference: tx.amount - unit.amount, candidates: [] });
  };
  const reviews: { tx: EngineTx; candidates: Unit[] }[] = [];
  const review = (tx: EngineTx, candidates: Unit[]) => reviews.push({ tx, candidates });
  /** Adayı tek olan ve adayını başka satırla paylaşmayanlar */
  const uncontested = (rows: { tx: EngineTx; units: Unit[] }[], others: Unit[][] = []) => {
    const uses = new Map<string, number>();
    for (const list of [...rows.map((r) => r.units), ...others]) {
      for (const atom of new Set(list.flatMap((u) => u.atoms))) uses.set(atom, (uses.get(atom) ?? 0) + 1);
    }
    return new Set(rows.filter((r) => r.units.length === 1 && !isReserved(r.units[0]) && r.units[0].atoms.every((a) => uses.get(a) === 1)).map((r) => r.tx.id));
  };

  // 1) İşlem numarası
  const byReference = new Map<string, Unit[]>();
  const byNumber = new Map<string, Unit[]>();
  const index = (map: Map<string, Unit[]>, text: string, unit: Unit) => {
    const key = normalizeNumber(text);
    if (key) map.set(key, [...(map.get(key) ?? []).filter((u) => u !== unit), unit]);
  };
  for (const unit of units) {
    unit.references.forEach((r) => index(byReference, r, unit));
    if (unit.saleNumber) index(byNumber, unit.saleNumber, unit);
  }
  const lookup = (tx: EngineTx) => {
    const key = normalizeNumber(tx.number);
    const usable = (list?: Unit[]) => (list ?? []).filter((u) => free(u) && Math.sign(u.amount) === Math.sign(tx.amount));
    return { refs: key ? usable(byReference.get(key)) : [], sales: key ? usable(byNumber.get(key)) : [] };
  };

  let rest = txs.filter((tx) => !fixedTx.has(tx.id));
  const exact = rest.map((tx) => {
    const { refs, sales } = lookup(tx);
    return { tx, units: [...new Set([...refs, ...sales])].filter((u) => compatible(tx, u) && u.amount === tx.amount) };
  }).filter((r) => r.units.length);
  const sure = uncontested(exact);
  for (const r of exact) if (sure.has(r.tx.id)) link(r.tx, r.units[0]); else review(r.tx, r.units);

  const seen = new Set(exact.map((r) => r.tx.id));
  const different = rest.filter((tx) => !seen.has(tx.id)).flatMap((tx) => {
    const { refs, sales } = lookup(tx);
    if (!refs.length && !sales.length) return [];
    const fitting = refs.filter((u) => compatible(tx, u));
    // Slip numarası tek çekimi gösteriyorsa farkı o çekimle hesapla
    const narrow = fitting.filter((u) => !fitting.some((v) => v !== u && v.atoms.length < u.atoms.length && v.atoms.every((a) => u.atoms.includes(a))));
    const targets = narrow.length ? narrow : primary(tx, sales.filter((u) => compatible(tx, u)));
    return [targets.length ? { tx, units: targets, group: true } : { tx, units: [...refs, ...sales].filter((u, i, all) => u.shape === 'group' && all.indexOf(u) === i), group: false }];
  });
  const comparable = uncontested(different, reviews.map((r) => r.candidates));
  for (const r of different) {
    seen.add(r.tx.id);
    if (r.group && comparable.has(r.tx.id)) link(r.tx, r.units[0]); else review(r.tx, r.units);
  }
  rest = rest.filter((tx) => !seen.has(tx.id));

  // 2) Tutar + ödeme grubu
  const byAmount = new Map<number, Unit[]>();
  for (const unit of units) if (free(unit)) byAmount.set(unit.amount, [...(byAmount.get(unit.amount) ?? []), unit]);
  const similar = rest.map((tx) => ({ tx, units: (byAmount.get(tx.amount) ?? []).filter((u) => compatible(tx, u)) }));
  const single = uncontested(similar.filter((r) => r.units.length), reviews.map((r) => r.candidates));
  for (const r of similar) {
    if (!r.units.length) {
      out.push({ posId: r.tx.id, unitKey: null, saleId: null, status: 'missing_in_app', difference: r.tx.amount, candidates: [] });
    } else if (single.has(r.tx.id) && timeGap(r.tx, r.units[0]) <= TIME_WINDOW) link(r.tx, r.units[0]);
    else review(r.tx, r.units);
  }

  const pending = new Set<string>();
  for (const { tx, candidates } of reviews) {
    candidates.forEach((u) => u.atoms.forEach((a) => pending.add(a)));
    out.push({
      posId: tx.id, unitKey: null, saleId: candidates.length === 1 ? candidates[0].saleId : null, status: 'manual_review',
      difference: candidates.length === 1 ? tx.amount - candidates[0].amount : 0, candidates: [...candidates].sort(byTime(tx)).map((u) => u.key),
    });
  }

  // 3) Karşılığı olmayan uygulama kayıtları. Bir satırın adayı olanlar o satır çözülene kadar "yok" sayılmaz.
  const open = (atom: string) => !claimed.has(atom) && !reserved.has(atom) && !pending.has(atom);
  const covered = new Set<string>();
  for (const unit of units.filter((u) => u.shape === 'group').concat(units.filter((u) => u.shape === 'part'))) {
    if (!unit.atoms.every(open) || unit.atoms.some((a) => covered.has(a))) continue;
    unit.atoms.forEach((a) => covered.add(a));
    out.push({ posId: null, unitKey: unit.key, saleId: unit.saleId, status: 'missing_in_pos', difference: -unit.amount, candidates: [] });
  }
  return out;
}

/**
 * Birden çok adayı olan satırlarda, saat penceresinde karşılıklı tek kalan çiftler.
 * Kendiliğinden uygulanmaz; kullanıcı topluca onaylar.
 */
export function suggestByTime(reviews: { tx: EngineTx; candidates: Unit[] }[]): { posId: number; unitKey: string }[] {
  const near = reviews.map((r) => ({ tx: r.tx, units: r.candidates.filter((u) => u.amount === r.tx.amount && timeGap(r.tx, u) <= TIME_WINDOW) }));
  return near.filter((r) => r.units.length === 1 && !near.some((o) => o !== r && o.units.some((u) => overlaps(u, r.units[0]))))
    .map((r) => ({ posId: r.tx.id, unitKey: r.units[0].key }));
}
