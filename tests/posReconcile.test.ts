import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { buildUnits, matchTransactions, suggestByTime, type EngineTx, type Fact } from '@/features/pos/engine';
import type { PosRow, ReportType } from '@/features/pos/parse';
import {
  countDuplicates, deleteReport, explainRecord, getDayDetail, importTransactions, linkMany, linkRecord, listPosDays, saveDayNote, saveManualReport, syncDay, undoRecord,
} from '@/features/pos/service';
import { buildDayEnd } from '@/services/dayEnd';
import type { PaymentMethod } from '@/services/domain';
import { getDashboard } from '@/services/reports';
import { cancelSale, createReturn, createSale, getSaleItems } from '@/services/sales';
import { createPurchase } from '@/services/purchases';

import { addProduct, testDb } from './helpers';

/* ---------- Motor ---------- */

const fact = (id: number, group: Fact['group'], amount: number, minutes = 600, patch: Partial<Fact> = {}): Fact => ({
  kind: 'sale', refId: id, saleId: id, group, amount, reference: null, saleNumber: `S20261230-${String(id).padStart(4, '0')}`, minutes, ...patch,
});
const tx = (id: number, amount: number, patch: Partial<EngineTx> = {}): EngineTx => ({ id, amount, number: null, minutes: 600, group: 'card', ...patch });
const match = (txs: EngineTx[], facts: Fact[], fixed: { posId: number | null; unitKey: string | null }[] = []) =>
  matchTransactions({ txs, units: buildUnits(facts), fixed });
const brief = (out: ReturnType<typeof match>) => out.map((o) => `${o.posId ?? '-'}>${o.unitKey ?? '-'}:${o.status}${o.candidates.length ? `[${o.candidates.join(',')}]` : ''}`).sort();

describe('motor: işlem numarası', () => {
  it('slip numarası veya satış numarası, saatten bağımsız', () => {
    expect(brief(match(
      [tx(1, 1000, { number: '000 123', minutes: 900 }), tx(2, 2000, { number: 's20261230 0002', minutes: null })],
      [fact(1, 'card', 1000, 600, { reference: '123' }), fact(2, 'card', 2000), fact(3, 'card', 1000)],
    ))).toEqual(['->sale:3:card:missing_in_pos', '1>sale:1:card:matched', '2>sale:2:card:matched']);
  });
  it('farklı tutar', () => {
    const [out] = match([tx(1, 1250, { number: '77' })], [fact(1, 'card', 1000, 600, { reference: '77' })]);
    expect(out).toMatchObject({ status: 'amount_diff', unitKey: 'sale:1:card', difference: 250 });
  });
  it('farklı ödeme grubu ve birden çok aday kesinleştirilmez', () => {
    expect(brief(match([tx(1, 1000, { number: '77' })], [fact(1, 'cash', 1000, 600, { reference: '77' })]))).toEqual(['1>-:manual_review[sale:1:cash]']);
    const twice = [fact(1, 'card', 1000, 600, { reference: '77' }), fact(2, 'card', 1000, 700, { reference: '77' })];
    expect(brief(match([tx(1, 1000, { number: '77' })], twice))).toEqual(['1>-:manual_review[sale:1:card,sale:2:card]']);
  });
  it('aynı numaralı iki POS satırı aynı satışı otomatik paylaşamaz', () => {
    expect(brief(match([tx(1, 1000, { number: '77' }), tx(2, 1000, { number: '77' })], [fact(1, 'card', 1000, 600, { reference: '77' })])))
      .toEqual(['1>-:manual_review[sale:1:card]', '2>-:manual_review[sale:1:card]']);
  });
  it('satış ile iadesi aynı numarayı taşısa da işarete göre ayrılır', () => {
    expect(brief(match([tx(1, 1000, { number: '77' }), tx(2, -400, { number: 'S20261230-0001', minutes: 720 })],
      [fact(1, 'card', 1000, 600, { reference: '77' }), fact(9, 'card', -400, 720, { kind: 'return', saleId: 1, saleNumber: 'S20261230-0001' })])))
      .toEqual(['1>sale:1:card:matched', '2>return:9:card:matched']);
  });
});

describe('motor: tutar ve saat', () => {
  it('tek aday 10 dakika içindeyse eşleşir; sınırda, uzakta ve saatsiz', () => {
    const run = (minutes: number | null) => match([tx(1, 1000, { minutes })], [fact(1, 'card', 1000, 600)])[0].status;
    expect([610, 611, null].map(run)).toEqual(['matched', 'manual_review', 'manual_review']);
  });
  it('gece yarısı 00:00 geçerli bir saattir', () => {
    expect(match([tx(1, 1000, { minutes: 0 })], [fact(1, 'card', 1000, 5)])[0].status).toBe('matched');
    expect(match([tx(1, 1000, { minutes: 0 })], [fact(1, 'card', 1000, 1439)])[0].status).toBe('manual_review');
  });
  it('belirsizde bütün adaylar yakınlık sırasıyla sunulur ve "POS\'ta yok" yazılmaz', () => {
    expect(brief(match([tx(1, 1000, { minutes: 700 })], [fact(1, 'card', 1000, 600), fact(2, 'card', 1000, 701)]))).toEqual(['1>-:manual_review[sale:2:card,sale:1:card]']);
    expect(brief(match([tx(1, 1000), tx(2, 1000)], [fact(1, 'card', 1000)]))).toEqual(['1>-:manual_review[sale:1:card]', '2>-:manual_review[sale:1:card]']);
  });
  it('farklı grup eşleşmez, yöntemi belirsiz satır her grupla uyumludur', () => {
    expect(brief(match([tx(1, 1000)], [fact(1, 'cash', 1000)]))).toEqual(['->sale:1:cash:missing_in_pos', '1>-:missing_in_app']);
    expect(brief(match([tx(1, 1000, { group: null })], [fact(1, 'cash', 1000)]))).toEqual(['1>sale:1:cash:matched']);
  });
});

describe('motor: bölünmüş ödeme', () => {
  const split = [fact(1, 'cash', 400), fact(1, 'card', 600)];
  it('nakit ve kart ayrı satırlarla eşleşir', () => {
    expect(brief(match([tx(1, 600), tx(2, 400, { group: 'cash' })], split))).toEqual(['1>sale:1:card:matched', '2>sale:1:cash:matched']);
  });
  it('yöntemi belirsiz tek satır satışın tamamına karşılık gelir', () => {
    expect(brief(match([tx(1, 1000, { group: null })], split))).toEqual(['1>sale:1:all:matched']);
    expect(match([tx(1, 900, { group: null, number: 'S20261230-0001' })], split)[0]).toMatchObject({ unitKey: 'sale:1:all', status: 'amount_diff', difference: -100 });
  });
  it('iki kartla ödeme: toplam tek satır da olabilir, iki çekim de', () => {
    const cards = [fact(1, 'card', 600, 600, { reference: 'A1' }), fact(1, 'card', 400, 600, { reference: 'A2' })];
    expect(brief(match([tx(1, 1000)], cards))).toEqual(['1>sale:1:card:matched']);
    expect(brief(match([tx(1, 600), tx(2, 400)], cards))).toEqual(['1>sale:1:card#1:matched', '2>sale:1:card#2:matched']);
    expect(brief(match([tx(1, 600)], cards))).toEqual(['->sale:1:card#2:missing_in_pos', '1>sale:1:card#1:matched']);
    expect(match([tx(1, 650, { number: 'A1' })], cards)[0]).toMatchObject({ unitKey: 'sale:1:card#1', difference: 50 });
  });
});

describe('motor: onaylı kayıtlar ve toplu öneri', () => {
  it('onaylı satır ve birim yeniden kullanılmaz', () => {
    expect(brief(match([tx(1, 1000), tx(2, 1000)], [fact(1, 'card', 1000), fact(2, 'card', 1000)], [{ posId: 1, unitKey: 'sale:1:card' }]))).toEqual(['2>sale:2:card:matched']);
  });
  it('açıklanmış uygulama kaydı otomatik eşleşmez, aday olur', () => {
    expect(brief(match([tx(1, 1000)], [fact(1, 'card', 1000)], [{ posId: null, unitKey: 'sale:1:card' }]))).toEqual(['1>-:manual_review[sale:1:card]']);
  });
  it('saat penceresinde karşılıklı tek olanları önerir', () => {
    const units = buildUnits([fact(1, 'card', 1000, 600), fact(2, 'card', 1000, 800), fact(3, 'card', 1000, 805)]);
    expect(suggestByTime([{ tx: tx(1, 1000, { minutes: 601 }), candidates: units }, { tx: tx(2, 1000, { minutes: 802 }), candidates: units }]))
      .toEqual([{ posId: 1, unitKey: 'sale:1:card' }]);
  });
});

/* ---------- Servis ---------- */

const DAY = '2026-12-30';
let db: Db;
let product: number;
const clock = (time: string, day = DAY) => vi.setSystemTime(new Date(`${day}T${time}:00+03:00`));
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  clock('08:00');
  db = await testDb();
  product = await addProduct(db, { unit: 'kg' });
  await createPurchase(db, { items: [{ productId: product, quantity: 1_000_000, unitPrice: 100 }], paymentMethod: 'cash', paidAmount: 0 } as Parameters<typeof createPurchase>[1]);
});
afterEach(() => vi.useRealTimers());

const sell = (time: string, ...payments: [PaymentMethod, number, string?][]) => {
  clock(time);
  const total = payments.reduce((n, p) => n + p[1], 0);
  return createSale(db, { items: [{ productId: product, quantity: 1000, unitPrice: total }], payments: payments.map(([method, amount, reference]) => ({ method, amount, reference })) });
};
const row = (amount: number, time: string | null, patch: Partial<PosRow> = {}): PosRow => ({
  line: 1, day: DAY, minutes: time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : null, number: null, amount, group: 'card', rawMethod: null, ...patch,
});
const load = (rows: PosRow[], type: ReportType = 'pos', keepDuplicates = false) => importTransactions(db, { rows, type, source: 'csv', file: 'pos.csv', keepDuplicates });
const detail = async (day = DAY) => (await getDayDetail(db, day, 1))!;
const statuses = async () => (await detail()).records.map((r) => r.status);
const dayEndAgrees = async (day = DAY) => expect((await detail(day)).difference).toBe((await buildDayEnd(db, day)).posDifference);

describe('içe aktarma', () => {
  it('çok günlü dosya her gün için bir rapor açar, toplamlar satırlardan hesaplanır', async () => {
    clock('20:00');
    const result = await load([row(10000, '10:00'), row(-2500, '11:00'), row(4000, '09:00', { day: '2026-12-29', group: 'cash' }), row(500, '09:30', { day: '2026-12-29', group: null })], 'register');
    expect(result).toEqual({ days: [{ day: '2026-12-29', added: 2 }, { day: DAY, added: 2 }], added: 4, duplicates: 0 });
    expect((await detail()).reports[0]).toMatchObject({ total_amount: 7500, card_amount: 7500, refund_amount: 2500, transaction_count: 2, has_transactions: 1 });
    const earlier = await detail('2026-12-29');
    expect(earlier.reports[0]).toMatchObject({ total_amount: 4500, cash_amount: 4000, card_amount: 0 });
    expect(earlier.unknownMethod).toBe(500);
    await dayEndAgrees();
    await dayEndAgrees('2026-12-29');
  });
  it('aynı ve örtüşen dosya yalnız yeni satırları ekler; dosyadaki özdeş satırlar korunur', async () => {
    const file = [row(1000, null), row(1000, null), row(2000, '10:00', { number: '5' })];
    expect(await load(file)).toMatchObject({ added: 3, duplicates: 0 });
    expect(await countDuplicates(db, file, 1)).toBe(3);
    expect(await load(file)).toEqual({ days: [], added: 0, duplicates: 3 });
    expect(await load([...file, row(1000, null), row(3000, '11:00')])).toMatchObject({ added: 2, duplicates: 3 });
    expect((await detail()).pos.total).toBe(8000);
    expect((await detail()).reports).toHaveLength(2);
  });
  it('aynı gün iki cihaz: toplamlar birleşir, özdeş satır istenirse eklenir', async () => {
    await sell('10:00', ['credit_card', 1000]);
    await sell('10:01', ['credit_card', 3000]);
    await load([row(1000, '10:00')]);
    expect(await load([row(1000, '10:00'), row(3000, '10:02')])).toMatchObject({ added: 1, duplicates: 1 });
    expect((await detail()).pos.total).toBe(4000);
    expect((await detail()).difference).toBe(0);
    expect(await statuses()).toEqual(['matched', 'matched']);
    expect(await load([row(1000, '10:00')], 'pos', true)).toMatchObject({ added: 1, duplicates: 0 });
    expect((await detail()).difference).toBe(1000);
    await dayEndAgrees();
  });
  it('büyük dosya parçalar halinde yazılır', async () => {
    expect((await load(Array.from({ length: 1234 }, (_, i) => row(100 + i, '10:00')))).added).toBe(1234);
    expect((await detail()).reports[0].transaction_count).toBe(1234);
  });
  it('kart raporuna nakit yazılamaz, hata olursa hiçbir şey kalmaz', async () => {
    await expect(load([row(100, null), row(100, null, { group: 'cash' })])).rejects.toThrow('Kart raporu');
    expect(await getDayDetail(db, DAY, 1)).toBeNull();
  });
});

describe('günün mutabakatı', () => {
  it('yalnız POS raporu varsa sadece kart kapsamdadır', async () => {
    await sell('10:00', ['cash', 5000]);
    await sell('11:00', ['cash', 400], ['credit_card', 600]);
    await load([row(600, '11:03')]);
    const d = await detail();
    expect(d.app).toEqual({ cash: 0, card: 600, other: 0, credit: 0, total: 600 });
    expect(d.difference).toBe(0);
    expect(d.counts).toMatchObject({ matched: 1, missing_in_pos: 0, unresolved: 0 });
    await dayEndAgrees();
  });
  it('kasa raporu bütün yöntemleri kapsar', async () => {
    await sell('10:00', ['cash', 5000]);
    await sell('11:00', ['transfer', 700]);
    await load([row(5000, '10:00', { group: 'cash' })], 'register');
    expect((await detail()).counts).toMatchObject({ matched: 1, missing_in_pos: 1, unresolved: 1 });
    expect((await detail()).difference).toBe(-700);
    await dayEndAgrees();
  });
  it('aynı gün iptal birim üretmez; ertesi gün iptal o güne eksi yazılır', async () => {
    const same = await sell('10:00', ['credit_card', 1000]);
    const later = await sell('10:30', ['credit_card', 2000]);
    clock('12:00');
    await cancelSale(db, same);
    await load([row(2000, '10:30')]);
    expect(await statuses()).toEqual(['matched']);
    expect((await detail()).app.total).toBe(2000);
    clock('09:00', '2026-12-31');
    await cancelSale(db, later);
    await load([row(-2000, '09:02', { day: '2026-12-31' })]);
    const next = await detail('2026-12-31');
    expect(next.records.map((r) => [r.status, r.unit?.key])).toEqual([['matched', `cancel:${later}:card`]]);
    expect((await detail()).counts.matched).toBe(1);
    await dayEndAgrees();
    await dayEndAgrees('2026-12-31');
  });
  it('kart iadesi eksi POS satırıyla eşleşir, nakit iade kart kapsamına girmez', async () => {
    const sale = await sell('10:00', ['credit_card', 1000]);
    const [item] = await getSaleItems(db, sale);
    clock('11:00');
    await createReturn(db, { saleId: sale, items: [{ saleItemId: item.id, quantity: 500, restockable: true }], refundMethod: 'credit_card' });
    await createReturn(db, { saleId: sale, items: [{ saleItemId: item.id, quantity: 500, restockable: true }], refundMethod: 'cash' });
    await load([row(1000, '10:01'), row(-500, '11:04')]);
    expect(await statuses()).toEqual(['matched', 'matched']);
    expect((await detail()).difference).toBe(0);
    await dayEndAgrees();
  });
  it('rapordan sonra yapılan satış ve iptal sonucu bayat bırakmaz; değişiklik yoksa yazma olmaz', async () => {
    const sale = await sell('10:00', ['credit_card', 1000]);
    await load([row(1000, '10:00')]);
    await sell('15:00', ['debit_card', 700]);
    expect(await syncDay(db, DAY, 1)).toBe(true);
    expect(await syncDay(db, DAY, 1)).toBe(false);
    expect(await statuses()).toEqual(['matched', 'missing_in_pos']);
    expect((await getDashboard(db)).unresolvedPos).toBe(1);
    const ids = (await detail()).records.map((r) => r.id);
    await sell('16:00', ['credit_card', 800]);
    expect((await detail()).records.slice(0, 2).map((r) => r.id)).toEqual(ids);
    await cancelSale(db, sale);
    expect(await statuses()).toEqual(['missing_in_app', 'missing_in_pos', 'missing_in_pos']);
  });
});

describe('yalnız toplam içeren rapor', () => {
  it('işlem karşılaştırması yapmaz, toplam ve yöntem farkını verir', async () => {
    await sell('10:00', ['cash', 4000]);
    await sell('11:00', ['credit_card', 6000]);
    await saveManualReport(db, { day: DAY, type: 'register', total: 10500, cash: 4000, card: 6500, other: null, refund: 200, count: 3 });
    const d = await detail();
    expect(d).toMatchObject({ hasTransactions: false, hasTotalsOnly: true, difference: 500, records: [], app: { cash: 4000, card: 6000 } });
    expect(d.reports[0]).toMatchObject({ refund_amount: 200, transaction_count: 3 });
    await dayEndAgrees();
    expect((await listPosDays(db, 10)).days[0]).toMatchObject({ hasTransactions: false, unresolved: 0, difference: 500 });
  });
  it('dağılım toplamı tutmalı; dağılım bilinmiyorsa yöntemi belirsiz kalır', async () => {
    await expect(saveManualReport(db, { day: DAY, type: 'register', total: 100, cash: 50 })).rejects.toThrow('eşit olmalıdır');
    await expect(saveManualReport(db, { day: '2027-01-01', type: 'pos', total: 100 })).rejects.toThrow('gelecekte');
    await saveManualReport(db, { day: DAY, type: 'register', total: 100 });
    expect((await detail()).unknownMethod).toBe(100);
  });
  it('işlemli raporla birlikteyse karşılıksız satışa "POS\'ta yok" demez', async () => {
    await sell('10:00', ['credit_card', 1000]);
    await sell('11:00', ['credit_card', 2000]);
    await load([row(1000, '10:00')]);
    await saveManualReport(db, { day: DAY, type: 'pos', total: 2000 });
    const d = await detail();
    expect(d.records.map((r) => r.status)).toEqual(['matched']);
    expect(d.unlinked).toEqual({ count: 1, total: 2000 });
    expect(d.difference).toBe(0);
    await dayEndAgrees();
  });
  it('kasa ve POS raporu birlikteyse uyarı bayrağı', async () => {
    await saveManualReport(db, { day: DAY, type: 'pos', total: 100 });
    await saveManualReport(db, { day: DAY, type: 'register', total: 100 });
    expect((await detail()).mixedTypes).toBe(true);
    await dayEndAgrees();
  });
});

describe('kullanıcı kararları', () => {
  it('adayı onaylar, diğer satır yeniden değerlendirilir, geri alınır', async () => {
    const a = await sell('10:00', ['credit_card', 1000]);
    const b = await sell('10:05', ['credit_card', 1000]);
    await load([row(1000, '10:02')]);
    const [r] = (await detail()).records;
    expect(r.candidates.map((c) => c.saleId)).toEqual([a, b]);
    await linkRecord(db, r.id, `sale:${b}:card`);
    let d = await detail();
    expect(d.records.map((x) => [x.status, x.confirmed, x.unit?.saleId])).toEqual([['missing_in_pos', false, a], ['matched', true, b]]);
    expect(await syncDay(db, DAY, 1)).toBe(false);
    await undoRecord(db, r.id);
    d = await detail();
    expect(d.records.map((x) => x.status)).toEqual(['manual_review']);
  });
  it('kapsam dışı ya da farklı tutarlı satış elle bağlanabilir', async () => {
    const cash = await sell('10:00', ['cash', 900]);
    await load([row(1000, '10:00')]);
    await linkRecord(db, (await detail()).records[0].id, `sale:${cash}:cash`, 'wrong_method', ' kartla çekilmiş ');
    const d = await detail();
    expect(d.records[0]).toMatchObject({ status: 'amount_diff', confirmed: true, difference: 100, reason: 'wrong_method', notes: 'kartla çekilmiş' });
    expect(d.counts.unresolved).toBe(0);
    expect(d.difference).toBe(1000);
  });
  it('otomatik eşleşmeyi başka satıra taşır; onaylı satış ikinci kez bağlanamaz', async () => {
    const sale = await sell('10:00', ['credit_card', 1000]);
    await load([row(1000, '10:00'), row(1100, '10:00')]);
    const d = await detail();
    const other = d.records.find((r) => r.status === 'missing_in_app')!;
    await linkRecord(db, other.id, `sale:${sale}:card`);
    const after = (await detail()).records;
    expect(after.map((r) => [r.tx?.amount, r.status])).toEqual([[1100, 'amount_diff'], [1000, 'missing_in_app']]);
    await expect(linkRecord(db, after[1].id, `sale:${sale}:card`)).rejects.toThrow('başka bir POS satırıyla');
  });
  it('açıklanan kayıt çözülmüş sayılır, yeniden eşleştirmede korunur', async () => {
    await sell('10:00', ['credit_card', 1000]);
    await load([row(3000, '12:00')]);
    const d = await detail();
    expect(d.counts.unresolved).toBe(2);
    for (const r of d.records) await explainRecord(db, r.id, 'other', 'not');
    await sell('18:00', ['credit_card', 50]);
    expect((await detail()).counts).toMatchObject({ missing_in_app: 1, missing_in_pos: 2, unresolved: 1 });
    // Açıklanan satışın satırı sonradan gelirse otomatik kapanmaz ama bağlanabilir
    await load([row(1000, '10:00')]);
    const late = (await detail()).records.find((r) => r.status === 'manual_review')!;
    await linkRecord(db, late.id, late.candidates[0].key);
    expect((await detail()).counts).toMatchObject({ matched: 1, missing_in_pos: 1, unresolved: 1 });
  });
  it('yanlış otomatik eşleşme "karşılığı yok" yapılınca satış açıkta kalır', async () => {
    await sell('10:00', ['credit_card', 1000]);
    await load([row(1000, '10:00')]);
    await explainRecord(db, (await detail()).records[0].id, 'missing_sale');
    expect((await detail()).records.map((r) => [r.status, r.confirmed]).sort()).toEqual([['missing_in_app', true], ['missing_in_pos', false]]);
  });
  it('dayanağı iptal edilen onaylı eşleşme düşer', async () => {
    const sale = await sell('10:00', ['credit_card', 1000]);
    await load([row(1000, null)]);
    await linkRecord(db, (await detail()).records[0].id, `sale:${sale}:card`);
    await cancelSale(db, sale);
    expect((await detail()).records.map((r) => [r.status, r.confirmed])).toEqual([['missing_in_app', false]]);
  });
  it('saati uyan adaylar topluca onaylanır', async () => {
    await sell('10:00', ['credit_card', 1000]);
    await sell('15:00', ['credit_card', 1000]);
    await load([row(1000, '10:01'), row(1000, '15:02')]);
    const d = await detail();
    expect(d.counts.manual_review).toBe(2);
    expect(await linkMany(db, d.suggestions)).toBe(2);
    expect((await detail()).counts).toMatchObject({ matched: 2, unresolved: 0 });
  });
  it('günün fark açıklaması ve rapor silme', async () => {
    await sell('10:00', ['credit_card', 1000]);
    await load([row(1200, '14:00')]);
    await saveDayNote(db, DAY, 1, 'manual', 'Elden çekim');
    expect(await detail()).toMatchObject({ differenceReason: 'manual', differenceNotes: 'Elden çekim', difference: 200 });
    await deleteReport(db, (await detail()).reports[0].id);
    expect(await getDayDetail(db, DAY, 1)).toBeNull();
    expect((await getDashboard(db)).unresolvedPos).toBe(0);
    expect(await load([row(1200, '14:00')])).toMatchObject({ added: 1, duplicates: 0 });
    expect((await detail()).differenceReason).toBeNull();
  });
});
