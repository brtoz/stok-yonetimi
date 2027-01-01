import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { batchTitle, confirmMissingExpiry, hasBatchInfo } from '@/features/batches/labels';
import { readExpiry } from '@/features/batches/purchaseLines';
import { EXPIRED_NOTE } from '@/features/batches/useWasteBatch';
import { Expander } from '@/features/transactions/parts';
import { formatMoney, formatQty, parseMoney, parseQty, qtyToInput } from '@/lib/numbers';
import { EXPIRY_LABELS, expiryStatus, listBatches } from '@/services/batches';
import { getStockByBranch } from '@/services/branches';
import { isFractional } from '@/services/domain';
import { getProduct } from '@/services/products';
import { getSettings } from '@/services/settings';
import { adjustStock, stockCost, type AdjustType } from '@/services/stock';
import { colors, spacing } from '@/theme';
import {
  BranchField, Button, Card, Chip, Divider, EmptyState, ErrorState, ExpiryField, Field, FieldShell, InfoRow, Loading, MoneyField, Notice, ProductPicker, ProductRow, QtyField, Screen,
  SelectField, toast, useAction, useBranches, useQuery,
} from '@/ui';

const TYPES: { value: AdjustType; label: string; hint: string }[] = [
  { value: 'manual_in', label: 'Stok girişi', hint: 'Alış kaydı olmadan stoku artırır. Tedarikçiden aldığınız mal için alış kaydı oluşturun.' },
  { value: 'manual_out', label: 'Stok çıkışı', hint: 'Satış dışındaki eksilmeler içindir. Ciroya yansımaz.' },
  { value: 'waste', label: 'Fire / bozulma', hint: 'Bozulan, kırılan veya kaybolan ürünleri stoktan düşer.' },
];

export default function AdjustScreen() {
  const params = useLocalSearchParams<{ type?: string; productId?: string; batchId?: string }>();
  const [type, setType] = useState<AdjustType>(TYPES.find((t) => t.value === params.type)?.value ?? 'manual_in');
  const [productId, setProductId] = useState<number | null>(Number(params.productId) || null);
  const [presetId, setPresetId] = useState<number | null>(Number(params.batchId) || null);
  const [chosenBatch, setChosenBatch] = useState<number | null>(presetId);
  const [chosenBranch, setChosenBranch] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  // null: henüz yazılmadı; partiyle gelindiyse partinin kalanı önerilir.
  const [typedQuantity, setQuantity] = useState<string | null>(null);
  const [typedDescription, setDescription] = useState<string | null>(null);
  const [cost, setCost] = useState('');
  const [expiry, setExpiry] = useState('');
  const [batchNumber, setBatchNumber] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const { data: loaded, error, refresh } = useQuery(async (db) => (productId === null ? null : {
    product: await getProduct(db, productId), batches: await listBatches(db, productId), stocks: await getStockByBranch(db, productId),
  }), [productId]);
  const { data: settings } = useQuery(getSettings);
  const branches = useBranches();
  const { busy, run } = useAction();

  const data = loaded?.product?.id === productId ? loaded : null;
  const product = data?.product ?? null;
  const preset = data?.batches.find((b) => b.id === presetId);
  const branchId = chosenBranch ?? preset?.branch_id ?? branches?.activeId ?? null;
  const stock = data?.stocks.find((s) => s.branch_id === branchId)?.quantity ?? 0;
  const incoming = type === 'manual_in';
  const batches = data?.batches.filter((b) => b.branch_id === branchId) ?? [];
  const batch = incoming ? undefined : batches.find((b) => b.id === chosenBatch);
  const quantity = typedQuantity ?? (preset && !incoming ? qtyToInput(preset.remaining) : '');
  const expired = !!preset?.expiry_date && expiryStatus(preset.expiry_date, 0) === 'expired';
  const description = typedDescription ?? (expired && type === 'waste' ? EXPIRED_NOTE : '');

  // Ürün seçilmeden miktarın nasıl okunacağı belli değildir.
  const qty = product ? parseQty(quantity, product.unit) : null;
  const unitCost = parseMoney(cost);
  const after = product && qty !== null && qty > 0 ? stock + (incoming ? qty : -qty) : null;
  const short = after !== null && after < 0 && !incoming && settings?.allowNegativeStock === false;
  const overBatch = !!batch && (qty ?? 0) > batch.remaining;
  const qtyError = qty === null || qty <= 0 ? 'Sıfırdan büyük bir miktar girin.'
    : product && !isFractional(product.unit) && qty % 1000 ? `${product.unit} birimi için tam sayı girin.`
    : overBatch ? `Bu partide yalnızca ${formatQty(batch.remaining, batch.unit)} var.`
    : short ? `Stokta yalnızca ${formatQty(stock, product!.unit)} var.` : null;
  const costError = cost.trim() && (unitCost === null || unitCost < 0) ? 'Geçerli bir tutar girin.' : null;
  const expiryRead = readExpiry(expiry);
  const currentCost = product ? Math.round(stockCost(product) / 100) : 0;

  const pickProduct = (id: number) => { setProductId(id); if (id !== productId) { setPresetId(null); setChosenBatch(null); setExpiry(''); setBatchNumber(''); } };
  const pickBranch = (id: number) => { setChosenBranch(id); setChosenBatch(null); };

  const save = async () => {
    setSubmitted(true);
    if (!product || branchId === null || qtyError || (incoming && (costError || expiryRead.error))) return;
    if (incoming && product.track_expiry && !expiryRead.day && !(await confirmMissingExpiry([product.name]))) return;
    const done = await run(async (db) => {
      await adjustStock(db, {
        productId: product.id, type, quantity: qty!, branchId, unitCost: incoming && unitCost !== null ? unitCost : undefined, description,
        expiryDate: incoming ? expiryRead.day : undefined, batchNumber: incoming ? batchNumber : undefined, batchId: batch?.id,
      });
      return true;
    });
    if (!done) return;
    toast(`${product.name}: yeni stok ${formatQty(after!, product.unit)}`);
    if (router.canGoBack()) router.back(); else router.replace('/stock');
  };

  const title = <Stack.Screen options={{ title: TYPES.find((t) => t.value === type)!.label }} />;
  if (productId !== null && !data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : loaded && !loaded.product ? <EmptyState icon="cube-outline" title="Ürün bulunamadı" action={{ label: 'Başka ürün seç', onPress: () => setProductId(null) }} /> : <Loading />}</Screen>;

  const batchFields = (
    <View style={{ flexDirection: 'row', gap: spacing.md }}>
      <View style={{ flex: 1 }}><ExpiryField value={expiry} onChangeText={setExpiry} error={submitted ? expiryRead.error : null} /></View>
      <View style={{ flex: 1 }}><Field label="Parti no" value={batchNumber} onChangeText={setBatchNumber} autoCapitalize="characters" autoCorrect={false} maxLength={60} placeholder="İsteğe bağlı" /></View>
    </View>
  );
  return (
    <Screen footer={<Button title="Kaydet" icon="checkmark" loading={busy} onPress={() => void save()} />}>
      {title}
      <View style={{ gap: spacing.sm }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {TYPES.map((t) => <Chip key={t.value} label={t.label} selected={t.value === type} onPress={() => setType(t.value)} />)}
        </View>
        <Notice text={TYPES.find((t) => t.value === type)!.hint} />
        {branches?.multi ? (
          <Button kind="ghost" icon="swap-horizontal" title="Başka şubeye transfer et" onPress={() => router.push({ pathname: '/transfer/new', params: productId ? { productId: String(productId) } : {} })} />
        ) : null}
      </View>
      <FieldShell label="Ürün" required error={submitted && !product ? 'Ürün seçin.' : null}>
        {product ? (
          <Card style={{ paddingVertical: spacing.xs }}><ProductRow product={product} price="purchase" onPress={() => setPicking(true)} /></Card>
        ) : <Button kind="secondary" icon="search" title="Ürün seç veya barkod tara" onPress={() => setPicking(true)} />}
      </FieldShell>
      <BranchField value={branchId} onChange={pickBranch} />
      {!incoming && batches.some(hasBatchInfo) ? (
        <SelectField label="Parti" value={batch?.id ?? null} onChange={setChosenBatch}
          options={[
            { value: null, label: 'Otomatik', description: 'Önce son kullanma tarihi en yakın olan düşer' },
            ...batches.map((b) => ({
              value: b.id, label: `${batchTitle(b)}${b.batch_number ? ` · ${b.batch_number}` : ''}`,
              description: `${formatQty(b.remaining, b.unit)}${b.expiry_date ? ` · ${EXPIRY_LABELS[expiryStatus(b.expiry_date, product?.expiry_alert_days ?? settings?.expiryAlertDays ?? 0)]}` : ''}`,
            })),
          ]}
          hint={batch ? `Bu partide ${formatQty(batch.remaining, batch.unit)} var.` : 'Önce son kullanma tarihi en yakın olan düşer.'} />
      ) : null}
      <QtyField label="Miktar" required unit={product?.unit} value={quantity} onChangeText={setQuantity} error={(submitted || short || overBatch) && product ? qtyError : null} />
      {incoming ? (
        <>
          {product?.track_expiry ? batchFields : product ? <Expander key={product.id} title="SKT veya parti no ekle" initiallyOpen={!!(expiry || batchNumber)}>{batchFields}</Expander> : null}
          <MoneyField label="Birim maliyet (KDV dahil)" value={cost} onChangeText={setCost} error={costError}
            hint={product ? `Boş bırakırsanız güncel maliyet (${formatMoney(currentCost)}) kullanılır.` : 'Boş bırakırsanız ürünün güncel maliyeti kullanılır.'} />
        </>
      ) : null}
      <Field label="Açıklama" value={description} onChangeText={setDescription} placeholder={type === 'waste' ? 'Örneğin: ambalajı yırtıldı' : 'İsteğe bağlı'} multiline />
      {product && after !== null ? (
        <Card>
          <InfoRow label={branches?.multi ? `${branches.branches.find((b) => b.id === branchId)?.name ?? 'Şube'} stoku` : 'Mevcut stok'} value={formatQty(stock, product.unit)} />
          <InfoRow label={incoming ? 'Giriş' : 'Çıkış'} value={`${incoming ? '+' : '-'}${formatQty(qty!, product.unit)}`} color={incoming ? colors.success : colors.danger} />
          <Divider />
          <InfoRow strong label="Yeni stok" value={formatQty(after, product.unit)} color={after < 0 ? colors.danger : undefined} />
        </Card>
      ) : null}
      <ProductPicker visible={picking} onClose={() => setPicking(false)} onSelect={(p) => pickProduct(p.id)} price="purchase"
        onCreate={(barcode) => router.push({ pathname: '/product/new', params: barcode ? { barcode } : {} })} />
    </Screen>
  );
}
