import { router, Stack, usePreventRemove } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { formatMoney, formatQty, moneyToInput, parseQty, qtyToInput, QTY } from '@/lib/numbers';
import { ActiveBranchBar } from '@/features/branches/ActiveBranchBar';
import { getExpiredQuantities } from '@/services/batches';
import { effectivePrice, type Product } from '@/services/products';
import { createSale } from '@/services/sales';
import { getSettings } from '@/services/settings';
import { colors, spacing } from '@/theme';
import { Button, Card, Chip, confirm, EmptyState, IconButton, InfoRow, MoneyField, Notice, ProductImage, Screen, Txt, useAction, useBranches, useQuery } from '@/ui';

import { readCart, type CartLine, type DiscountKind } from './cart';
import { DiscountInput, Expander, QtyStepper, ResultView } from './parts';
import { PaymentStep, type PaymentResult } from './PaymentStep';
import { ProductEntry } from './ProductEntry';
import { getProducts, listFrequentProducts } from './queries';

const newLine = (p: Product): CartLine => ({
  productId: p.id, name: p.name, unit: p.unit, qty: '1', price: moneyToInput(effectivePrice(p)), discount: '', discountKind: 'amount',
});

export function SaleForm({ initial, initialBranchId, onRestart }: { initial?: Product; initialBranchId: number; onRestart: () => void }) {
  // Satış, açıldığı şubeye yazılır; etkin şube arkada değişse de sepet şube değiştirmez.
  const [branchId, setBranchId] = useState(initialBranchId);
  const [lines, setLines] = useState<CartLine[]>(() => (initial ? [newLine(initial)] : []));
  const [lastAdded, setLastAdded] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [discount, setDiscount] = useState('');
  const [discountKind, setDiscountKind] = useState<DiscountKind>('amount');
  const [step, setStep] = useState<'cart' | 'payment'>('cart');
  const [leaving, setLeaving] = useState(false);
  const [saved, setSaved] = useState<{ id: number; total: number; change: number } | null>(null);
  const { busy, run } = useAction();
  const branches = useBranches();
  const branchName = branches?.multi ? branches.branches.find((b) => b.id === branchId)?.name : undefined;

  const ids = lines.map((l) => l.productId);
  // Stok, sepetteyken değişebilir (ör. stok girişi yapıp dönmek); fiyat ise eklendiği andaki hâliyle kalır.
  const live = useQuery(async (db) => ({
    products: await getProducts(db, ids, branchId), expired: await getExpiredQuantities(db, ids, branchId), allowNegative: (await getSettings(db)).allowNegativeStock,
  }), [ids.join(), branchId]);
  const frequent = useQuery((db) => listFrequentProducts(db));

  usePreventRemove(lines.length > 0 && !saved && !leaving, ({ repeat }) => {
    if (step === 'payment') return setStep('cart');
    void confirm({ title: 'Satıştan çıkılsın mı?', message: 'Sepetteki ürünler kaydedilmedi ve silinecek.', confirmLabel: 'Çık', cancelLabel: 'Satışa dön', destructive: true })
      .then((ok) => { if (ok) { setLeaving(true); repeat(); } });
  });

  const add = (product: Product) => {
    setLines((all) => all.some((l) => l.productId === product.id)
      ? all.map((l) => (l.productId === product.id ? { ...l, qty: qtyToInput(Math.max(0, parseQty(l.qty) ?? 0) + QTY) } : l))
      : [...all, newLine(product)]);
    setLastAdded(product.id);
  };
  const patch = (id: number, change: Partial<CartLine>) => setLines((all) => all.map((l) => (l.productId === id ? { ...l, ...change } : l)));
  const remove = (id: number) => setLines((all) => all.filter((l) => l.productId !== id));

  const cart = readCart(lines, discount, discountKind);
  const { totals } = cart;
  const shortage = (id: number, quantity: number): string | null => {
    const product = live.data?.products.find((p) => p.id === id);
    if (!product || quantity <= product.branch_stock) return null;
    const elsewhere = branchName && product.stock_quantity > product.branch_stock ? `, diğer şubelerde ${formatQty(product.stock_quantity - Math.max(0, product.branch_stock), product.unit)}` : '';
    const where = branchName ? `${branchName} stokunda` : 'Stokta';
    return `${where} ${product.branch_stock > 0 ? `${formatQty(product.branch_stock, product.unit)} var` : 'yok'}${elsewhere}`;
  };
  // Mal başka şubede duruyorsa stok girişi onu iki kez saydırır; doğrusu transferdir.
  const isElsewhere = (id: number) => {
    const product = live.data?.products.find((p) => p.id === id);
    return !!branchName && !!product && product.stock_quantity > Math.max(0, product.branch_stock);
  };
  const expiredOf = (id: number) => live.data?.expired.get(id) ?? 0;
  const short = cart.items.filter((i) => shortage(i.productId, i.quantity));
  const blocked = short.length > 0 && !live.data?.allowNegative;
  const ready = cart.valid && !blocked;

  const save = async ({ payments, note, change }: PaymentResult) => {
    const id = await run((db) => createSale(db, { branchId, items: cart.items, discount: cart.discount, payments, note }));
    if (id !== undefined) setSaved({ id, total: totals.total, change });
  };
  const quickPay = (method: 'cash' | 'credit_card') =>
    void save({ payments: totals.total > 0 ? [{ method, amount: totals.total }] : [], note: '', change: 0 });

  if (saved) {
    return (
      <>
        <Stack.Screen options={{ title: 'Satış tamamlandı' }} />
        <ResultView title="Satış kaydedildi" amount={saved.total} highlight={saved.change > 0 ? { label: 'Para üstü', value: formatMoney(saved.change) } : undefined} message={branchName ? `${branchName} stoku güncellendi.` : 'Stok güncellendi.'}
          again={{ label: 'Yeni satış', onPress: onRestart }} view={{ label: 'Satışı görüntüle', onPress: () => router.replace(`/sale/${saved.id}`) }} />
      </>
    );
  }
  if (step === 'payment') {
    return (
      <>
        <Stack.Screen options={{ title: 'Ödeme' }} />
        <PaymentStep total={totals.total} branchName={branchName} busy={busy} onSubmit={(result) => void save(result)} />
      </>
    );
  }

  const confirmBranch = async (target: { name: string }) => lines.length === 0 || confirm({
    title: `Satış şubesi ${target.name} olsun mu?`, message: `Sepetteki ${lines.length} ürün ${target.name} stokundan düşülür. Fiyatlar değişmez.`, confirmLabel: 'Şubeyi değiştir',
  });
  const last = lines.find((l) => l.productId === lastAdded);
  const warning = blocked ? 'Stoku yetersiz ürünün miktarını azaltın veya stoku tamamlayın.'
    : !cart.valid ? 'Kırmızı işaretli alanları düzeltin.'
      : short.length > 0 ? 'Stok yetersiz; kaydederseniz stok eksiye düşer.'
        : ids.some(expiredOf) ? 'Sepette son kullanma tarihi geçmiş stoku olan ürün var.' : null;
  return (
    <Screen footer={lines.length > 0 ? (
      <>
        <View style={styles.footerTotal}>
          <View style={styles.flex}>
            <Txt variant="small">{branchName ? `${branchName} · ` : ''}{lines.length} ürün{totals.discountTotal > 0 ? ` · İndirim ${formatMoney(totals.discountTotal)}` : ''}</Txt>
            <Txt variant="strong">Genel toplam</Txt>
          </View>
          <Txt style={styles.total}>{formatMoney(totals.total)}</Txt>
        </View>
        {warning ? <Txt variant="small" color={ready ? colors.warningText : colors.danger} accessibilityLiveRegion="polite">{warning}</Txt> : null}
        <View style={styles.row}>
          <Button title="Nakit" icon="cash-outline" loading={busy} disabled={!ready} onPress={() => quickPay('cash')} style={styles.flex} />
          <Button title="Kredi kartı" icon="card-outline" loading={busy} disabled={!ready} onPress={() => quickPay('credit_card')} style={styles.flex} />
        </View>
        <Button kind="secondary" title="Para üstü, bölünmüş ve diğer ödemeler" disabled={!ready || busy} onPress={() => setStep('payment')} />
      </>
    ) : undefined}>
      <Stack.Screen options={{ title: 'Yeni satış' }} />
      <ActiveBranchBar label="Satışın yapıldığı şube" value={branchId} beforeChange={confirmBranch} onChange={setBranchId} />
      <ProductEntry price="sale" branchId={branchId} onAdd={add}
        scanStatus={last ? `${last.name} · ${last.qty} ${last.unit}${expiredOf(last.productId) ? ' · SKT’si geçmiş stok var!' : ''} · Toplam ${formatMoney(totals.total)}` : undefined}>
        {lines.length === 0 ? (
          <>
            <EmptyState icon="cart-outline" title="Sepet boş" message="Barkod simgesiyle okutun veya ürün adını yazın." />
            {frequent.data?.length ? (
              <View style={styles.frequent}>
                <Txt variant="strong">Sık satılanlar</Txt>
                <View style={styles.chips}>{frequent.data.map((p) => <Chip key={p.id} label={p.name} icon="add" onPress={() => add(p)} />)}</View>
              </View>
            ) : null}
          </>
        ) : null}
      </ProductEntry>
      {[...lines].reverse().map((line) => {
        const index = lines.indexOf(line);
        const product = live.data?.products.find((p) => p.id === line.productId);
        const error = cart.errors[line.productId];
        const lack = shortage(line.productId, cart.items[index].quantity);
        const expired = expiredOf(line.productId);
        const open = editing === line.productId;
        const reduced = cart.items[index].discount > 0;
        return (
          <Card key={line.productId}>
            <View style={styles.row}>
              <ProductImage product={product ?? { image_path: null, category_icon: null, category_color: null }} size={44} />
              <View style={styles.flex}>
                <Txt variant="strong" numberOfLines={2}>{line.name}</Txt>
                <Txt variant="small">{formatMoney(cart.items[index].unitPrice)} / {line.unit}{reduced ? ` · İndirim ${formatMoney(cart.items[index].discount)}` : ''}</Txt>
              </View>
              <Txt variant="value">{formatMoney(totals.lineNet[index])}</Txt>
            </View>
            <View style={styles.row}>
              <QtyStepper label={line.name} value={line.qty} unit={line.unit} invalid={!!error || !!lack} onChange={(qty) => patch(line.productId, { qty })} onRemove={() => remove(line.productId)} />
              <View style={styles.flex} />
              <IconButton name={open ? 'chevron-up' : 'pricetag-outline'} label={`${line.name}: fiyat ve indirim`} color={colors.primary} onPress={() => setEditing(open ? null : line.productId)} />
              <IconButton name="close" label={`${line.name}: sepetten çıkar`} color={colors.textMuted} onPress={() => remove(line.productId)} />
            </View>
            {error ? <Txt variant="small" color={colors.danger}>{error}</Txt> : null}
            {lack ? (
              <View style={styles.row}>
                <Txt variant="small" color={live.data?.allowNegative ? colors.warningText : colors.danger} style={styles.flex}>{lack}</Txt>
                {isElsewhere(line.productId)
                  ? <Button kind="ghost" title="Transfer yap" onPress={() => router.push({ pathname: '/transfer/new', params: { productId: line.productId, to: branchId } })} />
                  : <Button kind="ghost" title="Stok girişi yap" onPress={() => router.push({ pathname: '/stock/adjust', params: { type: 'manual_in', productId: line.productId } })} />}
              </View>
            ) : null}
            {expired ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`${line.name}: tarihi geçmiş partileri göster`} onPress={() => router.push('/expiry?status=expired')} style={styles.expired}>
                <Notice tone="warning" icon="alert-circle-outline" text={`Tarihi geçmiş ${formatQty(expired, line.unit)} var, satışta önce o düşülür. Vereceğiniz ürünün SKT’sine bakın. Partiler için dokunun.`} />
              </Pressable>
            ) : null}
            {open ? (
              <View style={styles.edit}>
                <MoneyField label={`Birim fiyat (${line.unit})`} value={line.price} onChangeText={(price) => patch(line.productId, { price })} />
                <DiscountInput label="Satır indirimi" text={line.discount} kind={line.discountKind} onChange={(text, kind) => patch(line.productId, { discount: text, discountKind: kind })} />
              </View>
            ) : null}
          </Card>
        );
      })}
      {lines.length > 0 ? (
        <Card>
          <InfoRow label="Ara toplam" value={formatMoney(totals.subtotal)} />
          {totals.discountTotal > 0 ? <InfoRow label="Toplam indirim" value={formatMoney(-totals.discountTotal)} color={colors.success} /> : null}
          <Expander title="Sepete indirim uygula" value={cart.discount > 0 ? formatMoney(-cart.discount) : undefined} initiallyOpen={discount !== ''}>
            <DiscountInput label="Sepet indirimi" text={discount} kind={discountKind} error={cart.discountError} onChange={(text, kind) => { setDiscount(text); setDiscountKind(kind); }} />
          </Expander>
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  footerTotal: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  total: { fontSize: 26, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
  frequent: { gap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  expired: { minHeight: 44 },
  edit: { gap: spacing.md, borderTopWidth: 1, borderColor: colors.border, paddingTop: spacing.md },
});
