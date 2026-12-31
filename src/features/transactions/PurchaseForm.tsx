import { router, Stack, usePreventRemove } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { toDay } from '@/lib/dates';
import { formatMoney, formatQty, moneyToInput, parseMoney, parseQty, qtyToInput, QTY } from '@/lib/numbers';
import { PAYMENT_LABELS, PAYMENT_METHODS, type PaymentMethod } from '@/services/domain';
import { effectivePrice, type Product } from '@/services/products';
import { createPurchase, PAYMENT_STATE_LABELS, type PaymentState } from '@/services/purchases';
import { listSuppliers } from '@/services/suppliers';
import { colors, spacing } from '@/theme';
import { Button, Card, confirm, DateField, EmptyState, Field, FieldShell, IconButton, MoneyField, ProductImage, Screen, Section, Segmented, SelectField, Txt, useAction, useQuery } from '@/ui';

import { readPurchaseLine, type PurchaseLine } from './cart';
import { QtyStepper, ResultView } from './parts';
import { ProductEntry } from './ProductEntry';
import { getProducts } from './queries';

const METHODS = PAYMENT_METHODS.map((value) => ({ value, label: PAYMENT_LABELS[value] }));
const STATES = (['paid', 'partial', 'unpaid'] as const).map((value) => ({ value, label: PAYMENT_STATE_LABELS[value] }));

/** Elle girilmeyen alan (birim ya da toplam) diğerinden yazılır. */
const sync = (line: PurchaseLine): PurchaseLine => {
  const read = readPurchaseLine(line);
  if (read.error) return line;
  return line.basis === 'unit' ? { ...line, total: moneyToInput(read.total) } : { ...line, unitPrice: moneyToInput(read.unitPrice) };
};
const newLine = (p: Product): PurchaseLine =>
  sync({ productId: p.id, name: p.name, unit: p.unit, qty: '1', unitPrice: p.purchase_price > 0 ? moneyToInput(p.purchase_price) : '', total: '', basis: 'unit' });

export function PurchaseForm({ initial, initialSupplierId, onRestart }: { initial?: Product; initialSupplierId?: number; onRestart: () => void }) {
  const [lines, setLines] = useState<PurchaseLine[]>(() => (initial ? [newLine(initial)] : []));
  const [lastAdded, setLastAdded] = useState<number | null>(null);
  const [chosenSupplier, setChosenSupplier] = useState<number | null>(initialSupplierId ?? null);
  const [newSupplierAfter, setNewSupplierAfter] = useState<number | null>(null);
  const [invoice, setInvoice] = useState('');
  const [day, setDay] = useState(toDay());
  const [state, setState] = useState<PaymentState>('paid');
  const [paidText, setPaidText] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [saved, setSaved] = useState<{ id: number; total: number; unpaid: number } | null>(null);
  const { busy, run } = useAction();

  const suppliers = useQuery((db) => listSuppliers(db));
  const ids = lines.map((l) => l.productId);
  const live = useQuery((db) => getProducts(db, ids), [ids.join()]);
  // "Yeni tedarikçi" ile gidip dönünce, o andan sonra eklenen firma seçili gelir.
  const created = newSupplierAfter === null ? undefined : suppliers.data?.find((s) => s.id > newSupplierAfter);
  const supplierId = created?.id ?? chosenSupplier;

  usePreventRemove(lines.length > 0 && !saved && !leaving, ({ repeat }) => {
    void confirm({ title: 'Alıştan çıkılsın mı?', message: 'Girilen ürünler kaydedilmedi ve silinecek.', confirmLabel: 'Çık', cancelLabel: 'Alışa dön', destructive: true })
      .then((ok) => { if (ok) { setLeaving(true); repeat(); } });
  });

  const add = (product: Product) => {
    setLines((all) => all.some((l) => l.productId === product.id)
      ? all.map((l) => (l.productId === product.id ? sync({ ...l, qty: qtyToInput(Math.max(0, parseQty(l.qty) ?? 0) + QTY) }) : l))
      : [...all, newLine(product)]);
    setLastAdded(product.id);
  };
  const patch = (id: number, change: Partial<PurchaseLine>) => setLines((all) => all.map((l) => (l.productId === id ? sync({ ...l, ...change }) : l)));
  const remove = (id: number) => setLines((all) => all.filter((l) => l.productId !== id));

  const reads = lines.map(readPurchaseLine);
  const total = reads.reduce((sum, r) => sum + r.total, 0);
  const partial = parseMoney(paidText);
  const paidError = state === 'partial' && (partial === null || partial <= 0 || partial >= total) ? 'Toplamdan az, sıfırdan fazla bir tutar girin' : null;
  const paid = state === 'paid' ? total : state === 'unpaid' ? 0 : (partial ?? 0);
  const invalid = !!paidError || reads.some((r) => r.error);

  const save = async () => {
    setTried(true);
    if (invalid) return;
    const items = lines.map((l, i) => ({ productId: l.productId, quantity: reads[i].quantity!, unitPrice: reads[i].unitPrice!, totalPrice: reads[i].total }));
    const id = await run((db) => createPurchase(db, { items, supplierId, invoiceNumber: invoice, paymentMethod: method, paidAmount: paid, day, description: note }));
    if (id !== undefined) setSaved({ id, total, unpaid: total - paid });
  };

  if (saved) {
    return (
      <>
        <Stack.Screen options={{ title: 'Alış tamamlandı' }} />
        <ResultView title="Alış kaydedildi" amount={saved.total} highlight={saved.unpaid > 0 ? { label: 'Kalan borç', value: formatMoney(saved.unpaid) } : undefined} message="Stok ve ürün maliyetleri güncellendi."
          again={{ label: 'Yeni alış', onPress: onRestart }} view={{ label: 'Alışı görüntüle', onPress: () => router.replace(`/purchase/${saved.id}`) }} />
      </>
    );
  }

  const last = lines.find((l) => l.productId === lastAdded);
  return (
    <Screen footer={lines.length > 0 ? (
      <>
        <View style={styles.row}>
          <View style={styles.flex}><Txt variant="small">{lines.length} ürün</Txt><Txt variant="strong">Alış toplamı</Txt></View>
          <Txt style={styles.total}>{formatMoney(total)}</Txt>
        </View>
        {tried && invalid ? <Txt variant="small" color={colors.danger} accessibilityLiveRegion="polite">Kırmızı işaretli alanları düzeltin.</Txt> : null}
        <Button title="Alışı kaydet" icon="checkmark" loading={busy} onPress={() => void save()} />
      </>
    ) : undefined}>
      <Stack.Screen options={{ title: 'Yeni alış' }} />
      <ProductEntry price="purchase" onAdd={add} scanStatus={last ? `${last.name} · ${last.qty} ${last.unit}` : undefined}>
        {lines.length === 0 ? <EmptyState icon="bag-add-outline" title="Alınan ürünleri ekleyin" message="Barkod simgesiyle okutun veya ürün adını yazın." /> : null}
      </ProductEntry>
      {[...lines].reverse().map((line) => {
        const read = reads[lines.indexOf(line)];
        const product = live.data?.find((p) => p.id === line.productId);
        const name = line.name;
        return (
          <Card key={line.productId}>
            <View style={styles.row}>
              <ProductImage product={product ?? { image_path: null, category_icon: null, category_color: null }} size={44} />
              <View style={styles.flex}>
                <Txt variant="strong" numberOfLines={2}>{name}</Txt>
                {product ? <Txt variant="small">Stok {formatQty(product.stock_quantity, product.unit)} · Alış fiyatı {formatMoney(product.purchase_price)}</Txt> : null}
              </View>
              <IconButton name="close" label={`${name}: listeden çıkar`} color={colors.textMuted} onPress={() => remove(line.productId)} />
            </View>
            <View style={styles.row}>
              <Txt style={styles.flex}>Alınan miktar</Txt>
              <QtyStepper label={name} value={line.qty} unit={line.unit} invalid={read.quantity === null} onChange={(qty) => patch(line.productId, { qty })} onRemove={() => remove(line.productId)} />
            </View>
            <View style={styles.fields}>
              <View style={styles.flex}><MoneyField label="Birim alış fiyatı" accessibilityLabel={`${name}: birim alış fiyatı`} value={line.unitPrice} onChangeText={(unitPrice) => patch(line.productId, { unitPrice, basis: 'unit' })} /></View>
              <View style={styles.flex}><MoneyField label="Toplam tutar" accessibilityLabel={`${name}: toplam tutar`} value={line.total} onChangeText={(text) => patch(line.productId, { total: text, basis: 'total' })} /></View>
            </View>
            {read.error ? <Txt variant="small" color={colors.danger}>{read.error}</Txt> : null}
            {read.rounded ? <Txt variant="small">Birim fiyat kuruşa yuvarlandı; toplam {formatMoney(read.total)} olarak kaydedilir.</Txt> : null}
            {product && read.unitPrice !== null && !read.error && read.unitPrice >= effectivePrice(product) ? (
              <Txt variant="small" color={colors.warningText}>Bu fiyatla kâr kalmaz; satış fiyatı {formatMoney(effectivePrice(product))}.</Txt>
            ) : null}
          </Card>
        );
      })}
      {lines.length > 0 ? (
        <Section title="Alış bilgileri">
          <Card style={{ gap: spacing.lg }}>
            <SelectField label="Tedarikçi" value={supplierId} searchable placeholder="Tedarikçi seçin"
              options={[{ value: null, label: 'Tedarikçi belirtilmedi' }, ...(suppliers.data ?? []).map((s) => ({ value: s.id, label: s.name }))]}
              onChange={(id) => { setNewSupplierAfter(null); setChosenSupplier(id); }}
              action={{ label: 'Yeni tedarikçi', onPress: () => { setNewSupplierAfter(Math.max(0, ...(suppliers.data ?? []).map((s) => s.id))); router.push('/supplier/new?back=1'); } }} />
            <Field label="Fatura no" value={invoice} onChangeText={setInvoice} autoCapitalize="characters" />
            <DateField label="Alış tarihi" value={day} max={toDay()} onChange={setDay} />
            <FieldShell label="Ödeme durumu"><Segmented options={STATES} value={state} onChange={setState} /></FieldShell>
            {state === 'partial' ? <MoneyField label="Ödenen tutar" value={paidText} onChangeText={setPaidText} error={tried || paidText ? paidError : null} hint={paidError ? undefined : `Kalan borç ${formatMoney(total - paid)}`} /> : null}
            <SelectField label={state === 'unpaid' ? 'Planlanan ödeme yöntemi' : 'Ödeme yöntemi'} value={method} options={METHODS} onChange={setMethod} />
            <Field label="Açıklama" value={note} onChangeText={setNote} multiline />
          </Card>
        </Section>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  fields: { flexDirection: 'row', gap: spacing.sm },
  total: { fontSize: 26, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
});
