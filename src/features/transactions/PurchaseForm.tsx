import { router, Stack, usePreventRemove } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { DraftOffers, ResumeNotes } from '@/features/drafts/DraftOffers';
import type { Resumed } from '@/features/drafts/resume';
import { PURCHASE_DRAFT, type PurchaseDraft } from '@/features/drafts/types';
import { confirmLeave, useDraft } from '@/features/drafts/useDraft';
import { vatLabel } from '@/features/products/formModel';
import { confirmMissingExpiry } from '@/features/batches/labels';
import { addToCart, EMPTY_CART, patchLine, readBatchLine, removeLine, setCartVat, splitLine, type BatchLine, type VatMode } from '@/features/batches/purchaseLines';
import { toDay } from '@/lib/dates';
import { formatMoney, formatQty, parseMoney } from '@/lib/numbers';
import { PAYMENT_LABELS, PAYMENT_METHODS, type PaymentMethod } from '@/services/domain';
import { saveOnce } from '@/services/drafts';
import { effectivePrice, type Product } from '@/services/products';
import { createPurchase, PAYMENT_STATE_LABELS, type PaymentState } from '@/services/purchases';
import { updateSettings } from '@/services/settings';
import { listSuppliers } from '@/services/suppliers';
import { colors, radius, spacing } from '@/theme';
import { BranchField, Button, Card, DateField, EmptyState, ExpiryField, Field, FieldShell, Icon, IconButton, MoneyField, ProductImage, Screen, Section, Segmented, SelectField, Txt, useAction, useBranches, useQuery } from '@/ui';

import { QtyStepper, ResultView } from './parts';
import { ProductEntry } from './ProductEntry';
import { getProducts } from './queries';

const METHODS = PAYMENT_METHODS.map((value) => ({ value, label: PAYMENT_LABELS[value] }));
// "Kısmi ödendi" dar telefonda üçlü seçime sığmaz.
const STATES = (['paid', 'partial', 'unpaid'] as const).map((value) => ({ value, label: value === 'partial' ? 'Kısmen' : PAYMENT_STATE_LABELS[value] }));
const VAT_MODES: { value: VatMode; label: string }[] = [{ value: 'included', label: 'KDV dahil' }, { value: 'excluded', label: 'KDV hariç' }];

export function PurchaseForm({ initial, initialVatMode, initialSupplierId, scope, resumed, onResume, onRestart }: {
  initial?: Product; initialVatMode: VatMode; initialSupplierId?: number; scope: string; resumed?: Resumed<PurchaseDraft>; onResume: (id: string) => void; onRestart: () => void;
}) {
  const draft = resumed?.content;
  const [vatMode, setVatMode] = useState(draft?.vatMode ?? initialVatMode);
  const [cart, setCart] = useState(() => draft?.cart ?? (initial ? addToCart(EMPTY_CART, initial, initialVatMode) : EMPTY_CART));
  const { lines } = cart;
  const branches = useBranches();
  const [chosenBranch, setChosenBranch] = useState<number | null>(draft?.branchId ?? null);
  const [chosenSupplier, setChosenSupplier] = useState<number | null>(draft ? draft.supplierId : initialSupplierId ?? null);
  const [newSupplierAfter, setNewSupplierAfter] = useState<number | null>(null);
  const [invoice, setInvoice] = useState(draft?.invoice ?? '');
  const [day, setDay] = useState(draft?.day ?? toDay());
  const [state, setState] = useState<PaymentState>(draft?.state ?? 'paid');
  const [paidText, setPaidText] = useState(draft?.paidText ?? '');
  const [method, setMethod] = useState<PaymentMethod>(draft?.method ?? 'cash');
  const [note, setNote] = useState(draft?.note ?? '');
  const [tried, setTried] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [saved, setSaved] = useState<{ id: number; total: number; unpaid: number } | null>(null);
  const { busy, run } = useAction();
  const branchName = branches?.multi ? branches.branches.find((b) => b.id === (chosenBranch ?? branches.activeId))?.name : undefined;

  const suppliers = useQuery((db) => listSuppliers(db));
  const ids = [...new Set(lines.map((l) => l.productId))];
  const live = useQuery((db) => getProducts(db, ids), [ids.join()]);
  // "Yeni tedarikçi" ile gidip dönünce, o andan sonra eklenen firma seçili gelir.
  const created = newSupplierAfter === null ? undefined : suppliers.data?.find((s) => s.id > newSupplierAfter);
  const supplierId = created?.id ?? chosenSupplier;
  const session = useDraft(PURCHASE_DRAFT, scope, resumed?.id, lines.length > 0
    ? { cart, vatMode, branchId: chosenBranch ?? branches?.activeId ?? null, supplierId, invoice, day, state, paidText, method, note } : null);

  usePreventRemove(lines.length > 0 && !saved && !leaving, ({ repeat }) => {
    void confirmLeave(session, { title: 'Alıştan çıkılsın mı?', message: 'Girdiğiniz ürünler henüz kaydedilmedi.', stay: 'Alışa dön' })
      .then((ok) => { if (ok) { setLeaving(true); repeat(); } });
  });

  const add = (product: Product) => setCart((c) => addToCart(c, product, vatMode));
  const changeVat = (mode: VatMode) => {
    setVatMode(mode);
    setCart((c) => setCartVat(c, mode));
    void run((db) => updateSettings(db, { purchaseVat: mode }));
  };
  const patch = (key: number, change: Partial<BatchLine>) => setCart((c) => patchLine(c, key, change));
  const remove = (key: number) => setCart((c) => removeLine(c, key));
  const tracked = (line: BatchLine) => !!live.data?.find((p) => p.id === line.productId)?.track_expiry;

  const reads = lines.map((l) => readBatchLine(l, vatMode));
  const excluded = vatMode === 'excluded';
  const vatNote = excluded ? 'KDV hariç' : 'KDV dahil';
  const total = reads.reduce((sum, r) => sum + r.total, 0);
  const netTotal = reads.reduce((sum, r) => sum + r.netTotal, 0);
  const partial = parseMoney(paidText);
  const paidError = state === 'partial' && (partial === null || partial <= 0 || partial >= total) ? `KDV dahil toplamdan (${formatMoney(total)}) az, sıfırdan fazla bir tutar girin` : null;
  const paid = state === 'paid' ? total : state === 'unpaid' ? 0 : (partial ?? 0);
  const invalid = !!paidError || reads.some((r) => r.error || r.expiryError);

  const save = async () => {
    setTried(true);
    if (invalid) return;
    if (!(await confirmMissingExpiry(lines.filter((l, i) => tracked(l) && !reads[i].expiryDate).map((l) => l.name)))) return;
    const items = lines.map((l, i) => ({
      productId: l.productId, quantity: reads[i].quantity!, unitPrice: reads[i].unitPrice!, totalPrice: reads[i].total, expiryDate: reads[i].expiryDate, batchNumber: l.batch,
    }));
    const id = await run((db) => saveOnce(db, session.id, (tx) => createPurchase(tx, { items, branchId: chosenBranch ?? undefined, supplierId, invoiceNumber: invoice, paymentMethod: method, paidAmount: paid, day, description: note })));
    if (id === undefined) return;
    session.finish();
    setSaved({ id, total, unpaid: total - paid });
  };

  if (saved) {
    return (
      <>
        <Stack.Screen options={{ title: 'Alış tamamlandı' }} />
        <ResultView title="Alış kaydedildi" amount={saved.total} highlight={saved.unpaid > 0 ? { label: 'Kalan borç', value: formatMoney(saved.unpaid) } : undefined} message={`${branchName ? `${branchName} stoku` : 'Stok'} ve ürün maliyetleri güncellendi.`}
          again={{ label: 'Yeni alış', onPress: onRestart }} view={{ label: 'Alışı görüntüle', onPress: () => router.replace(`/purchase/${saved.id}`) }} />
      </>
    );
  }

  const last = lines.find((l) => l.key === cart.last);
  return (
    <Screen footer={lines.length > 0 ? (
      <>
        <View style={styles.row}>
          <View style={styles.flex}><Txt variant="small">{branchName ? `${branchName} · ` : ''}{ids.length} ürün{lines.length > ids.length ? ` · ${lines.length} satır` : ''}</Txt><Txt variant="strong">Alış toplamı (KDV dahil)</Txt>{excluded ? <Txt variant="small">KDV hariç {formatMoney(netTotal)} + KDV {formatMoney(total - netTotal)}</Txt> : null}</View>
          <Txt style={styles.total}>{formatMoney(total)}</Txt>
        </View>
        {tried && invalid ? <Txt variant="small" color={colors.danger} accessibilityLiveRegion="polite">Kırmızı işaretli alanları düzeltin.</Txt> : null}
        <Button title="Alışı kaydet" icon="checkmark" loading={busy} onPress={() => void save()} />
      </>
    ) : undefined}>
      <Stack.Screen options={{ title: 'Yeni alış' }} />
      {resumed ? <ResumeNotes notes={resumed.notes} /> : null}
      {lines.length === 0 ? <DraftOffers kind="purchase" onResume={onResume} /> : null}
      <ProductEntry price="purchase" onAdd={add} scanStatus={last ? `${last.name} · ${last.qty} ${last.unit}` : undefined}>
        {lines.length === 0 ? <EmptyState icon="bag-add-outline" title="Alınan ürünleri ekleyin" message="Barkod simgesiyle okutun veya ürün adını yazın." /> : null}
      </ProductEntry>
      {lines.length > 0 ? (
        <FieldShell label="Faturadaki fiyatları nasıl yazıyorsunuz?" hint={excluded ? 'Yazdığınız fiyatlara ürünün KDV oranı eklenir; alış KDV dahil kaydedilir.' : 'Yazdığınız fiyatlar olduğu gibi kaydedilir.'}>
          <Segmented options={VAT_MODES} value={vatMode} onChange={changeVat} />
        </FieldShell>
      ) : null}
      {[...lines].reverse().map((line) => {
        const read = reads[lines.indexOf(line)];
        const product = live.data?.find((p) => p.id === line.productId);
        const same = lines.filter((l) => l.productId === line.productId);
        const part = same.length > 1 ? `${same.indexOf(line) + 1}. parti` : null;
        const name = part ? `${line.name}, ${part}` : line.name;
        const dated = line.dated || tracked(line);
        return (
          <Card key={line.key}>
            <View style={styles.row}>
              <ProductImage product={product ?? { image_path: null, category_icon: null, category_color: null }} size={44} />
              <View style={styles.flex}>
                <Txt variant="strong" numberOfLines={2}>{line.name}</Txt>
                {part ? <Txt variant="small" color={colors.primary}>{part}</Txt> : null}
                {product ? <Txt variant="small">{branches?.multi ? 'Toplam stok' : 'Stok'} {formatQty(product.stock_quantity, product.unit)} · Alış fiyatı {formatMoney(product.purchase_price)} (KDV dahil)</Txt> : null}
              </View>
              <IconButton name="close" label={`${name}: listeden çıkar`} color={colors.textMuted} onPress={() => remove(line.key)} />
            </View>
            <View style={styles.row}>
              <Txt style={styles.flex}>Alınan miktar</Txt>
              <QtyStepper label={name} value={line.qty} unit={line.unit} invalid={read.quantity === null} onChange={(qty) => patch(line.key, { qty })} onRemove={() => remove(line.key)} />
            </View>
            <View style={styles.prices}>
              <View style={styles.flex}><MoneyField label={`Birim (${vatNote})`} accessibilityLabel={`${name}: birim alış fiyatı, ${vatNote}`} value={line.unitPrice} onChangeText={(unitPrice) => patch(line.key, { unitPrice, basis: 'unit' })} /></View>
              <View style={styles.flex}><MoneyField label={`Toplam (${vatNote})`} accessibilityLabel={`${name}: toplam tutar, ${vatNote}`} value={line.total} onChangeText={(text) => patch(line.key, { total: text, basis: 'total' })} /></View>
            </View>
            {read.error ? <Txt variant="small" color={colors.danger}>{read.error}</Txt> : null}
            {excluded && !read.error ? (
              <View style={styles.converted}>
                <Txt variant="small" style={styles.flex}>{vatLabel(line.vatRate)} KDV ile · birim {formatMoney(read.unitPrice!)}</Txt>
                <Txt variant="strong">{formatMoney(read.total)}</Txt>
              </View>
            ) : null}
            {read.rounded && !excluded ? <Txt variant="small">Birim fiyat kuruşa yuvarlandı; toplam {formatMoney(read.total)} olarak kaydedilir.</Txt> : null}
            {!read.error && read.total === 0 ? <Txt variant="small">Bedelsiz ürün: ortalama maliyet düşer, kayıtlı alış fiyatı değişmez.</Txt> : null}
            {product && read.unitPrice !== null && !read.error && read.unitPrice >= effectivePrice(product) ? (
              <Txt variant="small" color={colors.warningText}>Bu fiyatla kâr kalmaz; KDV dahil satış fiyatı {formatMoney(effectivePrice(product))}.</Txt>
            ) : null}
            {dated ? (
              <>
                <View style={[styles.fields, { marginTop: spacing.sm }]}>
                  <View style={styles.flex}><ExpiryField accessibilityLabel={`${name}: son kullanma tarihi`} value={line.expiry} onChangeText={(expiry) => patch(line.key, { expiry })} error={tried ? read.expiryError : null} /></View>
                  <View style={styles.flex}><Field label="Parti no" accessibilityLabel={`${name}: parti no`} value={line.batch} onChangeText={(batch) => patch(line.key, { batch })} autoCapitalize="characters" autoCorrect={false} maxLength={60} placeholder="İsteğe bağlı" /></View>
                </View>
                <TextAction icon="copy-outline" label="Farklı tarihli parti ekle" accessibilityLabel={`${name}: farklı tarihli parti ekle`} onPress={() => setCart((c) => splitLine(c, line.key))} />
              </>
            ) : <TextAction icon="calendar-outline" label="SKT veya parti no ekle" accessibilityLabel={`${name}: SKT veya parti no ekle`} onPress={() => patch(line.key, { dated: true })} />}
          </Card>
        );
      })}
      {lines.length > 0 ? (
        <Section title="Alış bilgileri">
          <Card style={{ gap: spacing.lg }}>
            <BranchField label="Malın girdiği şube" value={chosenBranch ?? branches?.activeId ?? null} onChange={setChosenBranch} />
            <SelectField label="Tedarikçi" value={supplierId} searchable placeholder="Tedarikçi seçin"
              options={[{ value: null, label: 'Tedarikçi belirtilmedi' }, ...(suppliers.data ?? []).map((s) => ({ value: s.id, label: s.name }))]}
              onChange={(id) => { setNewSupplierAfter(null); setChosenSupplier(id); }}
              action={{ label: 'Yeni tedarikçi', onPress: () => { setNewSupplierAfter(Math.max(0, ...(suppliers.data ?? []).map((s) => s.id))); router.push('/supplier/new?back=1'); } }} />
            <Field label="Fatura no" value={invoice} onChangeText={setInvoice} autoCapitalize="characters" />
            <DateField label="Alış tarihi" value={day} max={toDay()} onChange={setDay} />
            <FieldShell label="Ödeme durumu"><Segmented options={STATES} value={state} onChange={setState} /></FieldShell>
            {state === 'partial' ? <MoneyField label="Ödenen tutar (KDV dahil)" value={paidText} onChangeText={setPaidText} error={tried || paidText ? paidError : null} hint={paidError ? undefined : `KDV dahil toplam ${formatMoney(total)}, kalan borç ${formatMoney(total - paid)}`} /> : null}
            <SelectField label={state === 'unpaid' ? 'Planlanan ödeme yöntemi' : 'Ödeme yöntemi'} value={method} options={METHODS} onChange={setMethod} />
            <Field label="Açıklama" value={note} onChangeText={setNote} multiline />
          </Card>
        </Section>
      ) : null}
    </Screen>
  );
}

const TextAction = ({ icon, label, accessibilityLabel, onPress }: { icon: string; label: string; accessibilityLabel: string; onPress: () => void }) => (
  <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} style={({ pressed }) => [styles.textAction, pressed && { opacity: 0.6 }]}>
    <Icon name={icon} size={18} color={colors.primary} />
    <Txt variant="strong" color={colors.primary}>{label}</Txt>
  </Pressable>
);

const styles = StyleSheet.create({
  textAction: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, minHeight: 44 },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  fields: { flexDirection: 'row', gap: spacing.sm },
  prices: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-end' },
  converted: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: colors.primarySoft, borderRadius: radius.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  total: { fontSize: 26, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
});
