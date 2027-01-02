import * as fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { at, phone, resetPhone } from './expoPhone';
import { addProduct, testDb } from './helpers';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system', async () => (await import('./expoPhone')).fileSystem());
vi.mock('expo-crypto', async () => (await import('./expoPhone')).crypto());

const { draftSession, listDrafts, readDraft, removeDraft } = await import('@/lib/drafts');
const { listOpenDrafts, resumeCount, resumePurchase, resumeSale } = await import('@/features/drafts/resume');
const { COUNT_DRAFT, describeDraft, PURCHASE_DRAFT, SALE_DRAFT } = await import('@/features/drafts/types');
const { addToCart, EMPTY_CART, patchLine, readBatchLine } = await import('@/features/batches/purchaseLines');
const { readCart } = await import('@/features/transactions/cart');
const { initialPayment } = await import('@/features/transactions/payment');
const { saveOnce } = await import('@/services/drafts');
const { archiveCustomer, saveCustomer } = await import('@/services/customers');
const { saveBranch, setBranchActive } = await import('@/services/branches');
const { getProduct, getProductStats } = await import('@/services/products');
const { createPurchase, listPurchases } = await import('@/services/purchases');
const { createSale, listSales } = await import('@/services/sales');
const { updateSettings } = await import('@/services/settings');
const { saveStockCount } = await import('@/services/stock');
const { archiveSupplier, saveSupplier } = await import('@/services/suppliers');
type SaleDraft = import('@/features/drafts/types').SaleDraft;
type Db = Awaited<ReturnType<typeof testDb>>;

const files = () => (fs.existsSync(at('document/taslaklar')) ? fs.readdirSync(at('document/taslaklar')).sort() : []);
const NOON = new Date('2026-05-10T12:00:00').getTime();
const DAY = 864e5;

beforeEach(() => { resetPhone(); vi.useFakeTimers({ now: NOON }); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const type = { kind: 'deneme', version: 2, valid: (v: unknown): v is { n: number } => typeof (v as { n?: unknown } | null)?.n === 'number' };
const keep = <T>(t: Parameters<typeof draftSession<T>>[0], content: T, scope = '') => {
  const s = draftSession(t, scope);
  s.open(); s.update(content); s.close();
  return s.id;
};

describe('taslak dosyası', () => {
  it('yazma geciktirilir, sürekli yazarken de en geç yarım saniyede diske iner', () => {
    const s = draftSession(type, '');
    s.open();
    for (let n = 1; n <= 9; n++) { s.update({ n }); vi.advanceTimersByTime(100); }
    expect(readDraft(type, s.id)?.content).toEqual({ n: 5 });
    vi.advanceTimersByTime(500);
    expect(readDraft(type, s.id)?.content).toEqual({ n: 9 });
    s.update({ n: 10 });
    expect(s.flush()).toBe(true);
    expect(readDraft(type, s.id)?.content).toEqual({ n: 10 });
    expect(files()).toHaveLength(2);
  });

  it('yazma yarıda kalırsa önceki içerik durur', () => {
    const s = draftSession(type, '');
    s.update({ n: 1 }); s.flush();
    phone.failWrite = /deneme/;
    s.update({ n: 2 });
    expect(s.flush()).toBe(false);
    expect(readDraft(type, s.id)?.content).toEqual({ n: 1 });
    phone.failWrite = null;
    s.flush();
    expect(readDraft(type, s.id)?.content).toEqual({ n: 2 });
    // Elektrik kesilince son dosya boş kalabilir; yarım yazış, sağlam önceki kopyanın yerini almamıştır.
    fs.writeFileSync(at('document/taslaklar', files().at(-1)!), '');
    expect(readDraft(type, s.id)?.content).toEqual({ n: 1 });
  });

  it('son dosya boş kalsa da bir önceki yazım okunur', () => {
    const s = draftSession(type, '');
    s.update({ n: 1 }); s.flush();
    s.update({ n: 2 }); s.flush();
    fs.writeFileSync(at('document/taslaklar', `deneme.${s.id}.2.json`), '');
    expect(readDraft(type, s.id)?.content).toEqual({ n: 1 });
    expect(listDrafts([type], '')).toHaveLength(1);
  });

  it('son dosya bozulduktan sonraki yazış, sağlam önceki kopyayı silmez', () => {
    const s = draftSession(type, '');
    s.update({ n: 1 }); s.flush();
    s.update({ n: 2 }); s.flush();
    fs.writeFileSync(at('document/taslaklar', `deneme.${s.id}.2.json`), '');
    s.close();
    const again = draftSession(type, '', s.id);
    again.update({ n: 3 }); again.flush();
    fs.writeFileSync(at('document/taslaklar', `deneme.${s.id}.3.json`), '');
    expect(readDraft(type, s.id)?.content).toEqual({ n: 1 });
  });

  it('okunamayan dosya atlanır; hiçbiri okunamıyorsa taslak silinmez', () => {
    const s = draftSession(type, '');
    s.update({ n: 1 }); s.flush();
    s.update({ n: 2 }); s.flush();
    const before = files();
    phone.failRead = /\.2\.json$/;
    expect(readDraft(type, s.id)?.content).toEqual({ n: 1 });
    phone.failRead = /./;
    expect(listDrafts([type], '')).toEqual([]);
    phone.failRead = null;
    expect(files()).toEqual(before);
  });

  it('bozuk, eski sürüm, geçersiz içerik ve başka veritabanı taslağı önerilmez ve silinir', () => {
    fs.mkdirSync(at('document/taslaklar'));
    const put = (name: string, text: string) => fs.writeFileSync(at('document/taslaklar', name), text);
    put('deneme.a.1.json', '{"v":2,"sco');
    put('deneme.b.1.json', JSON.stringify({ v: 1, scope: '', savedAt: 1, content: { n: 1 } }));
    put('deneme.c.1.json', JSON.stringify({ v: 2, scope: '', savedAt: 1, content: { n: 'x' } }));
    put('deneme.d.1.json', JSON.stringify({ v: 2, scope: 'eski', savedAt: 1, content: { n: 1 } }));
    put('deneme.e.1.json', 'null');
    put('deneme.f.1.json', JSON.stringify({ v: 2, scope: '', savedAt: 5, content: { n: 7 } }));
    put('not.txt', 'x');
    expect(listDrafts([type], '').map((d) => d.content)).toEqual([{ n: 7 }]);
    expect(files()).toEqual(['deneme.f.1.json', 'not.txt']);
  });

  it('bittikten sonra bekleyen yazma dosyayı geri getirmez; açık form önerilmez; boşalan form silinir', () => {
    const s = draftSession(type, '');
    s.open(); s.update({ n: 1 }); s.flush();
    expect(listDrafts([type], '')).toEqual([]);
    s.update({ n: 2 });
    s.finish(); s.update({ n: 3 }); vi.advanceTimersByTime(1000); s.flush(); s.close();
    expect(files()).toEqual([]);

    const id = keep(type, { n: 4 });
    expect(listDrafts([type], '')).toMatchObject([{ id, content: { n: 4 } }]);
    const again = draftSession(type, '', id);
    again.open(); again.update(null); again.close();
    expect(files()).toEqual([]);
  });

  it('değişmeden açılıp kapanan taslağın zamanı değişmez', () => {
    const id = keep(type, { n: 1 });
    vi.setSystemTime(NOON + DAY);
    const s = draftSession(type, '', id);
    s.open(); s.update({ n: 1 }); s.close();
    expect(readDraft(type, id)?.savedAt).toBe(NOON);
    removeDraft('deneme', id);
    expect(files()).toEqual([]);
  });
});

const sale = (productId: number, patch: Partial<SaleDraft> = {}): SaleDraft => ({
  branchId: 1, discount: '', discountKind: 'amount', moment: { day: '', time: '' }, payment: null,
  lines: [{ productId, name: 'Çikolata', unit: 'adet', qty: '2', price: '30,00', discount: '', discountKind: 'amount', listPrice: 3000 }], ...patch,
});

describe('çift kayıt koruması', () => {
  it('kayıttan sonra dosya silinemeden kapanırsa taslak önerilmez ve ikinci kez kaydedilemez', async () => {
    const db = await testDb();
    const p = await addProduct(db, { initialStock: 10_000 });
    const id = keep(SALE_DRAFT, sale(p));
    const save = () => saveOnce(db, id, (tx) => createSale(tx, { items: [{ productId: p, quantity: 2000, unitPrice: 3000 }], payments: [{ method: 'cash', amount: 6000 }] }));
    await save();
    expect(files()).toHaveLength(1);
    await expect(save()).rejects.toMatchObject({ code: 'already_saved' });
    expect(await resumeSale(db, id)).toBeNull();
    expect(await listOpenDrafts(db)).toEqual([]);
    expect(files()).toEqual([]);
    expect(await listSales(db)).toHaveLength(1);
    expect((await getProduct(db, p))!.stock_quantity).toBe(8000);
  });

  it('kayıt geri alınırsa kimlik yazılmaz, taslak durur; eski kimlikler birikmez', async () => {
    const db = await testDb();
    const p = await addProduct(db, { initialStock: 1000 });
    const id = keep(SALE_DRAFT, sale(p));
    await expect(saveOnce(db, id, (tx) => createSale(tx, { items: [{ productId: p, quantity: 2000, unitPrice: 3000 }], payments: [{ method: 'cash', amount: 6000 }] }))).rejects.toThrow('yetersiz stok');
    expect(await listOpenDrafts(db)).toMatchObject([{ id, kind: 'sale', summary: '1 ürün, ₺60,00', savedAt: NOON }]);
    for (let i = 0; i < 205; i++) await saveOnce(db, `x${i}`, async () => i);
    expect(await db.get("SELECT COUNT(*) AS n FROM counters WHERE key LIKE 'draft:%'")).toEqual({ n: 200 });
    await expect(saveOnce(db, 'x204', async () => 1)).rejects.toThrow('ikinci kez');
  });

  it('alış ve sayım da bir kez kaydedilir', async () => {
    const db = await testDb();
    const p = await addProduct(db, { initialStock: 1000 });
    const buy = () => saveOnce(db, 'a', (tx) => createPurchase(tx, { items: [{ productId: p, quantity: 1000, unitPrice: 100 }], paymentMethod: 'cash' }));
    await buy();
    await expect(buy()).rejects.toThrow();
    expect(await listPurchases(db)).toHaveLength(1);
    const count = () => saveOnce(db, 'b', (tx) => saveStockCount(tx, { lines: [{ productId: p, systemQuantity: 2000, countedQuantity: 2000 }] }));
    await count();
    await expect(count()).rejects.toThrow('ikinci kez');
  });
});

describe('satışa devam', () => {
  it('bütün alanlar geri gelir, değişiklik yoksa bir şey söylenmez', async () => {
    const db = await testDb();
    const p = await addProduct(db, { initialStock: 10_000 });
    const expected = { day: '2026-05-08', branchId: 1, amount: 6000, method: 'credit_card' as const, reference: '77', timeMissing: false };
    const content = sale(p, { discount: '5', discountKind: 'percent', moment: { day: '2026-05-08', time: '14:30' }, expected, payment: { ...initialPayment(expected, 6000), mode: 'split', note: 'veresiye' } });
    const resumed = await resumeSale(db, keep(SALE_DRAFT, content));
    expect(resumed).toMatchObject({ content, notes: [] });
    expect(readCart(resumed!.content.lines, '5', 'percent').totals.total).toBe(5700);
  });

  it('fiyat, stok, pasif ve silinmiş ürün değişiklikleri söylenir; elle yazılan fiyat korunur', async () => {
    const db = await testDb();
    const [a, b, c] = [await addProduct(db, { initialStock: 1000 }), await addProduct(db, { name: 'Su', initialStock: 9000 }), await addProduct(db, { name: 'Cips' })];
    const line = sale(a).lines[0];
    const id = keep(SALE_DRAFT, sale(a, { lines: [line, { ...line, productId: b, name: 'Su', price: '25,00' }, { ...line, productId: c, name: 'Cips' }, { ...line, productId: 99, name: 'Ayran' }] }));
    await db.run('UPDATE products SET sale_price = 3500 WHERE id IN (?, ?)', [a, b]);
    await db.run('UPDATE products SET is_active = 0 WHERE id = ?', [c]);
    const { content, notes } = (await resumeSale(db, id))!;
    expect(content.lines.map((l) => [l.productId, l.price, l.listPrice])).toEqual([[a, '35,00', 3500], [b, '25,00', 3500]]);
    expect(notes).toEqual([
      'Silinen veya pasife alınan ürün çıkarıldı: Cips, Ayran.',
      'Çikolata: fiyat ₺30,00 yerine ₺35,00 oldu.',
      'Su: kayıtlı fiyat ₺35,00 oldu, sepetteki fiyat değişmedi.',
      'Stok sepetteki miktara yetmiyor: Çikolata (stok 1 adet).',
    ]);
  });

  it('veresiye ve müşteri taslakta kalır; arşivlenen müşteri söylenir, müşterisiz eski taslak açılır', async () => {
    const db = await testDb();
    const p = await addProduct(db, { initialStock: 10_000 });
    const customerId = await saveCustomer(db, { name: 'Ayşe Hanım' });
    const payment = { ...initialPayment(undefined, 6000), method: 'credit' as const };
    const id = keep(SALE_DRAFT, sale(p, { customerId, payment }));
    expect(await resumeSale(db, id)).toMatchObject({ content: { customerId, payment }, notes: [] });
    await archiveCustomer(db, customerId);
    expect(await resumeSale(db, id)).toMatchObject({ content: { customerId: null }, notes: ['Seçtiğiniz müşteri arşivlenmiş, yeniden seçin.'] });
    const { customerId: _none, ...old } = sale(p);
    expect(await resumeSale(db, keep(SALE_DRAFT, old))).toMatchObject({ content: { customerId: null }, notes: [] });
    expect(PURCHASE_DRAFT.valid({ cart: EMPTY_CART, vatMode: 'included', branchId: 1, supplierId: null, invoice: '', day: '2026-05-10', state: 'paid', paidText: '', method: 'credit', note: '' })).toBe(false);
  });
  it('ertesi gün açılan satışta gün kaymaz', async () => {
    const db = await testDb();
    const p = await addProduct(db, { initialStock: 10_000 });
    const now = keep(SALE_DRAFT, sale(p));
    const timed = keep(SALE_DRAFT, sale(p, { moment: { day: '', time: '11:15' } }));
    vi.setSystemTime(NOON + DAY);
    await db.run('UPDATE products SET sale_price = 3500');
    expect((await resumeSale(db, now))!.notes[0]).toContain('Sepet 10 Mayıs 2026 günü hazırlandı');
    const past = (await resumeSale(db, timed))!;
    expect(past.content.moment).toEqual({ day: '2026-05-10', time: '11:15' });
    // Geçmiş satış, yapıldığı günkü fiyatla kalır.
    expect(past.content.lines[0].price).toBe('30,00');
  });

  it('kapanan şube yerine etkin şube gelir; değişen etkin şube söylenir; tek şubede söz edilmez', async () => {
    const db = await testDb();
    const p = await addProduct(db, { initialStock: 10_000 });
    expect((await resumeSale(db, keep(SALE_DRAFT, sale(p))))!.notes).toEqual([]);
    const depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
    await saveBranch(db, { name: 'Çarşı', kind: 'branch' });
    const main = keep(SALE_DRAFT, sale(p));
    const other = keep(SALE_DRAFT, sale(p, { branchId: depot }));
    await updateSettings(db, { activeBranchId: depot });
    expect((await resumeSale(db, main))!).toMatchObject({ content: { branchId: 1 }, notes: [expect.stringContaining('ana ekranda Depo seçili')] });
    await updateSettings(db, { activeBranchId: 1 });
    await setBranchActive(db, depot, false);
    expect((await resumeSale(db, other))!).toMatchObject({ content: { branchId: 1 }, notes: [expect.stringMatching(/^Depo kapatılmış\. Satış .+ için sürüyor\.$/)] });
  });

  it('geri yüklemeden sonra eski taslak geçersizdir', async () => {
    const db = await testDb();
    const id = keep(SALE_DRAFT, sale(await addProduct(db)));
    await updateSettings(db, { draftScope: 'yeni' });
    expect(await resumeSale(db, id)).toBeNull();
    expect(await listOpenDrafts(db)).toEqual([]);
    expect(files()).toEqual([]);
  });
});

describe('sayıma devam', () => {
  const draft = (products: number[], branchId = 1) => ({ branchId, note: 'Ön raf', lines: products.map((productId) => ({ productId, name: 'Çikolata', unit: 'adet', system: 10_000, counted: '8' })) });
  const twoProducts = async (db: Db) => [await addProduct(db, { initialStock: 10_000 }), await addProduct(db, { name: 'Su', initialStock: 10_000 })];

  it('stoku değişen ürün yeniden saydırılır, diğerleri kalır', async () => {
    const db = await testDb();
    const [a, b] = await twoProducts(db);
    const id = keep(COUNT_DRAFT, draft([a, b]));
    expect((await listOpenDrafts(db, 'count'))[0].summary).toBe('2 ürün');
    await createSale(db, { items: [{ productId: b, quantity: 1000, unitPrice: 3000 }], payments: [{ method: 'cash', amount: 3000 }] });
    const { content, notes } = (await resumeCount(db, id))!;
    expect(content.note).toBe('Ön raf');
    expect(content.lines.map((l) => [l.product.id, l.system, l.counted])).toEqual([[b, 9000, ''], [a, 10_000, '8']]);
    expect(content.lines[0].notice).toContain('önceki sayımınız 8');
    expect(notes).toEqual(['1 ürünün stoku değişti. Başa alınan bu ürünleri yeniden sayın.']);
  });

  it('kapanan şubede sayılan miktar başka şubeye taşınmaz', async () => {
    const db = await testDb();
    const [a] = await twoProducts(db);
    const depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
    const id = keep(COUNT_DRAFT, draft([a], depot));
    await setBranchActive(db, depot, false);
    const { content, notes } = (await resumeCount(db, id))!;
    expect(content).toMatchObject({ branchId: 1, lines: [{ system: 10_000, counted: '', notice: 'Depo kapatıldı. Yeniden sayın (önceki sayımınız 8).' }] });
    expect(notes).toEqual(['Depo kapatılmış.']);
  });
});

it('alışa devam: kayıtlı fiyat, KDV oranı, tedarikçi ve SKT alanları', async () => {
  const db = await testDb();
  const a = (await getProduct(db, await addProduct(db)))!;
  const b = (await getProduct(db, await addProduct(db, { name: 'Su' })))!;
  const supplierId = await saveSupplier(db, { name: 'Ege' });
  let cart = addToCart(addToCart(EMPTY_CART, a, 'excluded'), b, 'excluded');
  cart = patchLine(cart, 2, { unitPrice: '10', basis: 'unit', expiry: '31.12.2026', batch: 'L-1', dated: true });
  const content = { cart, vatMode: 'excluded' as const, branchId: 1, supplierId, invoice: 'F-1', day: '2026-05-10', state: 'partial' as const, paidText: '5', method: 'transfer' as const, note: 'n' };
  const id = keep(PURCHASE_DRAFT, content);
  expect(describeDraft('purchase', content)).toBe('2 ürün, ₺32,00');
  expect(await resumePurchase(db, id)).toMatchObject({ content, notes: [] });

  vi.setSystemTime(NOON + DAY);
  await archiveSupplier(db, supplierId);
  await db.run('UPDATE products SET purchase_price = 2400');
  await db.run('UPDATE products SET vat_rate = 1000 WHERE id = ?', [b.id]);
  const resumed = (await resumePurchase(db, id))!;
  expect(resumed.content).toMatchObject({ supplierId: null, day: '2026-05-10', invoice: 'F-1' });
  const reads = resumed.content.cart.lines.map((l) => readBatchLine(l, 'excluded'));
  expect(reads.map((r) => [r.total, r.expiryDate])).toEqual([[2400, null], [1100, '2026-12-31']]);
  expect(resumed.notes).toEqual([
    'Seçtiğiniz tedarikçi silinmiş, yeniden seçin.', 'Alış tarihi 10 Mayıs 2026 olarak kaldı.',
    'Çikolata: kayıtlı alış fiyatı ₺20,00 yerine ₺24,00 oldu.', 'Su: KDV oranı %10 oldu, toplam buna göre yenilendi.',
  ]);
  expect((await getProductStats(db, a.id)).purchased_quantity).toBe(0);
});
