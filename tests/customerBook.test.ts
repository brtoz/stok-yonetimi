import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { balanceText } from '@/features/customers/labels';
import { balanceMessage, dialNumber, slipText, whatsappNumber } from '@/features/customers/messages';
import { listForPicker } from '@/features/customers/queries';
import { statementReport } from '@/features/customers/statement';
import { toCsv } from '@/lib/export/csv';
import { toHtml } from '@/lib/export/pdf';
import { toXlsx } from '@/lib/export/xlsxWrite';
import { readXlsx } from '@/lib/xlsxRead';
import { addOpeningDebt, archiveCustomer, cancelEntry, collectPayment, correctBalance, getStatement, saveCustomer } from '@/services/customers';
import { createSale } from '@/services/sales';

import { addProduct, testDb } from './helpers';

let db: Db;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 20, 12));
  db = await testDb();
});
afterEach(() => { vi.useRealTimers(); });

it('telefon numarası uluslararası biçime çevrilir, anlaşılmayan numara reddedilir', () => {
  for (const phone of ['0500 000 00 00', '500 000 00 00', '+90 500 000 00 00', '0090 500 000 00 00', '905000000000', '+90 (0500) 000 00 00', '0500-000-00-00']) expect([phone, whatsappNumber(phone)]).toEqual([phone, '905000000000']);
  expect(whatsappNumber('+49 000 1234567')).toBe('490001234567');
  for (const phone of ['', '444 0 000', '12345', 'yok']) expect([phone, whatsappNumber(phone)]).toEqual([phone, null]);
  expect(['905000000000', '0500 000 00 00', '444 0 000', '+49 000 1234567'].map(dialNumber)).toEqual(['+905000000000', '+905000000000', '4440000', '+490001234567']);
});

it('mesajlar bakiyenin yönünü yazar', () => {
  expect([1250, 0, -500].map(balanceText)).toEqual(['Borcu ₺12,50', 'Borcu yok', 'Alacağı ₺5,00']);
  expect(balanceMessage({ name: 'Ali', balance: 1250 }, ' Köşe Bakkal ')).toBe('Merhaba Ali, veresiye hesabınızda kalan tutar ₺12,50. Uygun olduğunuzda ödeyebilirsiniz. Teşekkür ederiz.\nKöşe Bakkal');
  expect(balanceMessage({ name: 'Ali', balance: -500 }, '')).toBe('Merhaba Ali, hesabınızda ₺5,00 alacağınız görünüyor. Teşekkür ederiz.');
  expect(balanceMessage({ name: 'Ali', balance: 0 }, '')).toContain('borç görünmüyor');
  const slip = slipText({ kind: 'collection', name: 'Ali', amount: 1000, method: 'credit_card', reference: '77', at: Date.now(), balance: 250 }, 'Köşe Bakkal');
  expect(slip.split('\n')).toEqual(['Tahsilat bilgisi', 'Ali', '20.12.2026 12:00', 'Alınan: ₺10,00 (Kredi kartı, slip no 77)', 'Borcu ₺2,50', 'Bilgi amaçlıdır, mali belge yerine geçmez.', 'Köşe Bakkal']);
});

it('hesap özeti tabloda bakiyeye bağlanır, iç notları ve nedenleri dışa aktarmaz', async () => {
  const product = await addProduct(db, { initialStock: 10_000 });
  const id = await saveCustomer(db, { name: 'Ali <Usta>', phone: '0500 000 00 00', note: 'GİZLİ müşteri notu' });
  await addOpeningDebt(db, { customerId: id, amount: 5000, day: '2026-11-01', note: 'GİZLİ devir notu' });
  await createSale(db, { customerId: id, items: [{ productId: product, quantity: 1000, unitPrice: 2000 }], payments: [{ method: 'credit', amount: 1500 }, { method: 'cash', amount: 500 }], note: 'GİZLİ satış notu' });
  await collectPayment(db, { customerId: id, amount: 3000, method: 'credit_card', reference: 'S-1', note: 'GİZLİ tahsilat notu' });
  const wrong = await correctBalance(db, { customerId: id, amount: -700, reason: 'GİZLİ neden' });
  await cancelEntry(db, wrong.id, 'GİZLİ iptal nedeni');
  const statement = (await getStatement(db, id, { from: '2026-12-01', to: '2026-12-31' }))!;
  const { doc, empty } = statementReport(statement, { businessName: 'Köşe Bakkal', multi: false, createdAt: Date.now() });
  const [t] = doc.tables;
  expect(empty).toBeUndefined();
  expect(t.rows.map((r) => r.slice(3))).toEqual([[null, null, 5000], [1500, null, 6500], [null, 3000, 3500], [null, 700, 2800], [700, null, 3500]]);
  expect(t.rows.map((r) => r[1])).toEqual(['Önceki bakiye', expect.stringMatching(/^Veresiye satış: /), 'Tahsilat', 'Borç silme (iptal edildi)', 'Düzeltme iptali']);
  expect(t.total).toEqual(['Toplam', null, null, 2200, 3700, 3500]);
  expect(doc.stats.map((s) => s.value)).toEqual([5000, 2200, 3700, 3500]);
  expect(doc.stats.map((s) => s.label)).toContain('Dönem sonundaki borç');
  expect(doc.fileName).toBe('hesap-ozeti-ali-usta-2026-12-01_2026-12-31');
  const html = toHtml(doc);
  for (const text of [html, toCsv(doc), JSON.stringify(doc)]) { expect(text).not.toContain('GİZLİ'); expect(text).not.toContain('0500'); }
  expect(html).toContain('Ali &lt;Usta&gt;');
  expect(JSON.stringify(readXlsx(toXlsx(doc)))).toContain('Önceki bakiye');
  const none = (await getStatement(db, id, { from: '2026-01-01', to: '2026-01-31' }))!;
  expect(statementReport(none, { businessName: '', multi: false, createdAt: 0 }).empty).toBeTruthy();
});

it('seçici son işlem görenleri başa alır, arşivdekini göstermez, kimseyi iki kez yazmaz', async () => {
  const ids: number[] = [];
  for (let i = 0; i < 8; i++) {
    ids.push(await saveCustomer(db, { name: `Müşteri ${i}` }));
    vi.setSystemTime(Date.now() + 60_000);
    if (i < 7) await addOpeningDebt(db, { customerId: ids[i], amount: 1000 + i });
  }
  await collectPayment(db, { customerId: ids[6], amount: 1006, method: 'cash' });
  await archiveCustomer(db, ids[6]);
  const { recent, others } = await listForPicker(db, '');
  expect(recent.map((c) => c.id)).toEqual([5, 4, 3, 2, 1].map((i) => ids[i]));
  expect(others.map((c) => c.id)).toEqual([ids[0], ids[7]]);
  expect(await listForPicker(db, 'musteri 3')).toMatchObject({ recent: [], others: [{ id: ids[3] }] });
});
