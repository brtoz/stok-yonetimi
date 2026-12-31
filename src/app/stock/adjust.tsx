import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { formatMoney, formatQty, parseMoney, parseQty } from '@/lib/numbers';
import { isFractional } from '@/services/domain';
import { getProduct } from '@/services/products';
import { getSettings } from '@/services/settings';
import { adjustStock, type AdjustType } from '@/services/stock';
import { colors, spacing } from '@/theme';
import {
  Button, Card, Chip, Divider, Field, FieldShell, InfoRow, MoneyField, Notice, ProductPicker, ProductRow, QtyField, Screen, toast, useAction, useQuery,
} from '@/ui';

const TYPES: { value: AdjustType; label: string; hint: string }[] = [
  { value: 'manual_in', label: 'Stok girişi', hint: 'Alış kaydı olmadan stoku artırır. Tedarikçiden aldığınız mal için alış kaydı oluşturun.' },
  { value: 'manual_out', label: 'Stok çıkışı', hint: 'Satış dışındaki eksilmeler içindir. Ciroya yansımaz.' },
  { value: 'waste', label: 'Fire / bozulma', hint: 'Bozulan, kırılan veya kaybolan ürünleri stoktan düşer.' },
  { value: 'transfer_in', label: 'Transfer girişi', hint: 'Başka depodan veya şubeden gelen ürünler.' },
  { value: 'transfer_out', label: 'Transfer çıkışı', hint: 'Başka depoya veya şubeye gönderilen ürünler.' },
];

export default function AdjustScreen() {
  const params = useLocalSearchParams<{ type?: string; productId?: string }>();
  const [type, setType] = useState<AdjustType>(TYPES.find((t) => t.value === params.type)?.value ?? 'manual_in');
  const [productId, setProductId] = useState<number | null>(Number(params.productId) || null);
  const [picking, setPicking] = useState(false);
  const [quantity, setQuantity] = useState('');
  const [cost, setCost] = useState('');
  const [description, setDescription] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const { data: product } = useQuery((db) => (productId ? getProduct(db, productId) : Promise.resolve(null)), [productId]);
  const { data: settings } = useQuery(getSettings);
  const { busy, run } = useAction();

  const incoming = type === 'manual_in' || type === 'transfer_in';
  const qty = parseQty(quantity);
  const unitCost = parseMoney(cost);
  const after = product && qty ? product.stock_quantity + (incoming ? qty : -qty) : null;
  const short = after !== null && after < 0 && !incoming && settings?.allowNegativeStock === false;
  const qtyError = qty === null || qty <= 0 ? 'Sıfırdan büyük bir miktar girin.'
    : product && !isFractional(product.unit) && qty % 1000 ? `${product.unit} birimi için tam sayı girin.`
    : short ? `Stokta yalnızca ${formatQty(product!.stock_quantity, product!.unit)} var.` : null;
  const costError = cost.trim() && (unitCost === null || unitCost < 0) ? 'Geçerli bir tutar girin.' : null;
  const currentCost = product ? Math.round(product.avg_cost_x100 / 100) || product.purchase_price : 0;

  const save = async () => {
    setSubmitted(true);
    if (!product || qtyError || (incoming && costError)) return;
    const done = await run(async (db) => {
      await adjustStock(db, { productId: product.id, type, quantity: qty!, unitCost: incoming && unitCost !== null ? unitCost : undefined, description });
      return true;
    });
    if (!done) return;
    toast(`${product.name}: yeni stok ${formatQty(after!, product.unit)}`);
    if (router.canGoBack()) router.back(); else router.replace('/stock');
  };

  return (
    <Screen footer={<Button title="Kaydet" icon="checkmark" loading={busy} onPress={save} />}>
      <Stack.Screen options={{ title: TYPES.find((t) => t.value === type)!.label }} />
      <View style={{ gap: spacing.sm }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {TYPES.map((t) => <Chip key={t.value} label={t.label} selected={t.value === type} onPress={() => setType(t.value)} />)}
        </View>
        <Notice text={TYPES.find((t) => t.value === type)!.hint} />
      </View>
      <FieldShell label="Ürün" required error={submitted && !product ? 'Ürün seçin.' : null}>
        {product ? (
          <Card style={{ paddingVertical: spacing.xs }}><ProductRow product={product} price="purchase" onPress={() => setPicking(true)} /></Card>
        ) : <Button kind="secondary" icon="search" title="Ürün seç veya barkod tara" onPress={() => setPicking(true)} />}
      </FieldShell>
      <QtyField label="Miktar" required unit={product?.unit} value={quantity} onChangeText={setQuantity} error={(submitted || short) && product ? qtyError : null} />
      {incoming ? (
        <MoneyField label="Birim maliyet" value={cost} onChangeText={setCost} error={costError}
          hint={product ? `Boş bırakırsanız güncel maliyet (${formatMoney(currentCost)}) kullanılır.` : 'Boş bırakırsanız ürünün güncel maliyeti kullanılır.'} />
      ) : null}
      <Field label="Açıklama" value={description} onChangeText={setDescription} placeholder={type === 'waste' ? 'Örneğin: son kullanma tarihi geçti' : 'İsteğe bağlı'} multiline />
      {product && after !== null ? (
        <Card>
          <InfoRow label="Mevcut stok" value={formatQty(product.stock_quantity, product.unit)} />
          <InfoRow label={incoming ? 'Giriş' : 'Çıkış'} value={`${incoming ? '+' : '-'}${formatQty(qty!, product.unit)}`} color={incoming ? colors.success : colors.danger} />
          <Divider />
          <InfoRow strong label="Yeni stok" value={formatQty(after, product.unit)} color={after < 0 ? colors.danger : undefined} />
        </Card>
      ) : null}
      <ProductPicker visible={picking} onClose={() => setPicking(false)} onSelect={(p) => setProductId(p.id)} price="purchase"
        onCreate={(barcode) => router.push({ pathname: '/product/new', params: barcode ? { barcode } : {} })} />
    </Screen>
  );
}
