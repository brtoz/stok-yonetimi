import type { Db } from '@/db/types';
import { listCategories } from '@/services/categories';
import type { PaymentMethod } from '@/services/domain';
import { addOpeningDebt, collectPayment, saveCustomer, setPromisedDay } from '@/services/customers';
import { createProduct, getProduct, type ProductInput } from '@/services/products';
import { createPurchase } from '@/services/purchases';
import { calculateCart, cancelSale, createReturn, createSale, getSaleItems } from '@/services/sales';
import { saveBranch, transferStock } from '@/services/branches';
import { addDays, toDay } from '@/lib/dates';
import { saveSupplier } from '@/services/suppliers';

/** Yalnızca geliştirmede: `/?demo` ile açılan web önizlemesini 30 günlük örnek veriyle doldurur. */
export async function seedDemo(db: Db): Promise<void> {
  if (await db.get('SELECT 1 AS x FROM products LIMIT 1')) return;
  const realNow = Date.now;
  const start = realNow();
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  try {
    const categories = await listCategories(db);
    const add = async (category: string, group: string | null, input: Partial<ProductInput> & Pick<ProductInput, 'name'>) => {
      const c = categories.find((x) => x.name === category)!;
      const g = group ? (await listCategories(db, c.id)).find((x) => x.name === group) : undefined;
      return createProduct(db, { barcodes: [], unit: 'adet', purchasePrice: 1000, salePrice: 1500, vatRate: 1000, minimumStock: 10_000, categoryId: c.id, groupId: g?.id, ...input });
    };
    Date.now = () => start - 30 * 864e5;
    const ids = [
      await add('Atıştırmalık', 'Çikolata', { name: 'Sütlü Çikolata 80 g', brand: 'Örnek', barcodes: ['8690000000012'], purchasePrice: 2000, salePrice: 3000 }),
      await add('Atıştırmalık', 'Cips', { name: 'Klasik Cips 150 g', barcodes: ['8690000000029'], purchasePrice: 3200, salePrice: 4750 }),
      await add('İçecek', 'Su', { name: 'Su 0,5 L', barcodes: ['8690000000036', '8690000000043'], purchasePrice: 400, salePrice: 1000 }),
      await add('İçecek', 'Gazlı İçecek', { name: 'Kola 1 L', barcodes: ['8690000000050'], purchasePrice: 2800, salePrice: 4500, discountPrice: 3990 }),
      await add('Süt Ürünleri', null, { name: 'Süt 1 L', barcodes: ['8690000000067'], purchasePrice: 2900, salePrice: 3750, vatRate: 100 }),
      await add('Şarküteri', null, { name: 'Beyaz Peynir', unit: 'kg', purchasePrice: 22_000, salePrice: 32_000, vatRate: 100, minimumStock: 5000 }),
      await add('Temizlik', null, { name: 'Bulaşık Deterjanı 750 ml', barcodes: ['8690000000074'], purchasePrice: 5500, salePrice: 7900, vatRate: 2000 }),
    ];
    await add('Kişisel Bakım', null, { name: 'Diş Macunu 100 ml', barcodes: ['8690000000081'], purchasePrice: 4500, salePrice: 6900, vatRate: 2000 });
    const supplier = await saveSupplier(db, { name: 'Ege Toptan Gıda', contactPerson: 'Örnek Yetkili', phone: '0256 000 00 00' });
    await createPurchase(db, {
      items: await Promise.all(ids.map(async (id) => ({ productId: id, quantity: 100_000, unitPrice: (await getProduct(db, id))!.purchase_price }))),
      supplierId: supplier, invoiceNumber: 'EGE-1001', paymentMethod: 'transfer', paidAmount: 500_000,
    });
    const methods: PaymentMethod[] = ['cash', 'credit_card', 'debit_card', 'cash', 'credit_card'];
    for (let day = 29; day >= 0; day--) {
      for (let n = 0; n < 3; n++) {
        Date.now = () => Math.min(start - 1000, start - day * 864e5 - (3 - n) * 36e5);
        const picked = ids.filter(() => random() < 0.35);
        if (!picked.length) picked.push(ids[0]);
        const items = [];
        for (const id of picked) {
          const p = (await getProduct(db, id))!;
          items.push({ productId: id, quantity: p.unit === 'kg' ? 250 * (1 + Math.floor(random() * 5)) : 1000 * (1 + Math.floor(random() * 2)), unitPrice: p.discount_price ?? p.sale_price });
        }
        const { total } = calculateCart(items);
        const sale = await createSale(db, { items, payments: [{ method: methods[Math.floor(random() * 5)], amount: total, reference: random() < 0.5 ? String(100_000 + day * 10 + n) : undefined }] });
        if (day === 3 && n === 0) await cancelSale(db, sale, 'Yanlış ürün okutuldu');
        if (day === 0 && n === 0) await createReturn(db, { saleId: sale, items: [{ saleItemId: (await getSaleItems(db, sale))[0].id, quantity: 250 * 4 <= (await getSaleItems(db, sale))[0].quantity ? 1000 : 250, restockable: true }], reason: 'Müşteri vazgeçti', refundMethod: 'cash' });
      }
    }
    // Veresiye defteri: uydurma müşteriler
    const on = (days: number) => { Date.now = () => start - days * 864e5 - 2 * 36e5; };
    const credit = async (customerId: number, product: number, count: number, cash = 0) => {
      const unitPrice = (await getProduct(db, ids[product]))!.sale_price;
      return createSale(db, {
        customerId, items: [{ productId: ids[product], quantity: count * 1000, unitPrice }],
        payments: [{ method: 'credit', amount: count * unitPrice - cash }, ...(cash ? [{ method: 'cash' as const, amount: cash }] : [])],
      });
    };
    on(28);
    const ayse = await saveCustomer(db, { name: 'Ayşe Hanım (örnek)', address: '3. kat', creditLimit: 100_000 });
    const mehmet = await saveCustomer(db, { name: 'Mehmet Usta (örnek)', creditLimit: 20_000 });
    const sukru = await saveCustomer(db, { name: 'Şükrü Bey (örnek)' });
    const cigdem = await saveCustomer(db, { name: 'Çiğdem Öğretmen (örnek)' });
    await saveCustomer(db, { name: 'Komşu Terzi (örnek)' });
    await addOpeningDebt(db, { customerId: ayse, amount: 42_500, day: addDays(toDay(), -20), note: 'Kâğıt defterden' });
    on(18);
    await credit(mehmet, 0, 6);
    await credit(sukru, 4, 2);
    on(12);
    await credit(ayse, 3, 2, 2000);
    await collectPayment(db, { customerId: ayse, amount: 30_000, method: 'cash' });
    await setPromisedDay(db, mehmet, addDays(toDay(), 7));
    on(6);
    await collectPayment(db, { customerId: sukru, amount: 7500, method: 'transfer' });
    await credit(mehmet, 1, 3);
    on(0);
    await credit(cigdem, 2, 4);
    await collectPayment(db, { customerId: ayse, amount: 10_000, method: 'credit_card', reference: '100777' });
    Date.now = realNow;
    // Faz 5: farklı SKT'li partiler ve depo
    const today = toDay();
    const dated: [number, number, string][] = [[4, -3, 'S-101'], [4, 0, 'S-102'], [4, 6, 'S-103'], [5, 12, 'P-7'], [0, 45, 'C-22'], [1, 90, 'K-9']];
    await createPurchase(db, {
      items: dated.map(([index, days, batchNumber]) => ({ productId: ids[index], quantity: index === 5 ? 2500 : 6000, unitPrice: 3000, expiryDate: addDays(today, days), batchNumber })),
      supplierId: supplier, invoiceNumber: 'EGE-1002', paymentMethod: 'cash', paidAmount: 0,
    });
    await db.run('UPDATE products SET track_expiry = 1 WHERE id IN (?,?)', [ids[4], ids[5]]);
    const depot = await saveBranch(db, { name: 'Arka depo', kind: 'warehouse' });
    await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: ids[2], quantity: 20_000 }, { productId: ids[4], quantity: 5000 }], note: 'Depoya kaldırıldı' });
    await db.run('UPDATE products SET minimum_stock = 80000 WHERE id = ?', [ids[1]]);
  } finally {
    Date.now = realNow;
  }
}
