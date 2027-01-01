import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { BatchesSection } from '@/features/batches/BatchesSection';
import { costBasis, getFifoCost, priceProfit, vatLabel } from '@/features/products/formModel';
import { formatDateTime, formatDay } from '@/lib/dates';
import { formatMoney, formatPercent, formatQty } from '@/lib/numbers';
import { listBatches, type Batch } from '@/services/batches';
import { getStockByBranch } from '@/services/branches';
import { MOVEMENT_LABELS } from '@/services/domain';
import { effectivePrice, getBarcodes, getProduct, getProductStats, listPriceHistory, setProductActive, type PriceHistoryRow, type Product, type ProductStats } from '@/services/products';
import { getSettings, type Settings } from '@/services/settings';
import { listMovements, type StockMovement } from '@/services/stock';
import { colors, spacing } from '@/theme';
import {
  Badge, Button, Card, confirm, Divider, EmptyState, ErrorState, IconButton, InfoRow, ListRow, Loading, Notice, ProductImage, Screen, Section, StockBadge,
  toast, Txt, useAction, useBranches, useQuery,
} from '@/ui';

const RECENT = 5;
const KIND_LABELS: Record<PriceHistoryRow['kind'], string> = { purchase: 'Alış fiyatı', sale: 'Satış fiyatı', discount: 'İndirimli fiyat' };

export default function ProductScreen() {
  const router = useRouter();
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const { data, error, refresh } = useQuery(async (db) => {
    const product = await getProduct(db, id);
    if (!product) return { product: null };
    return {
      product, barcodes: await getBarcodes(db, id), stats: await getProductStats(db, id), history: await listPriceHistory(db, id),
      movements: await listMovements(db, { productId: id, limit: RECENT }), settings: await getSettings(db), fifoCost: await getFifoCost(db, id),
      batches: await listBatches(db, id), stocks: await getStockByBranch(db, id),
    };
  }, [id]);
  return (
    <>
      <Stack.Screen options={{
        title: 'Ürün detayı',
        headerRight: data?.product ? () => <IconButton name="create-outline" label="Ürünü düzenle" color={colors.primary} onPress={() => router.push({ pathname: '/product/edit/[id]', params: { id: String(id) } })} /> : undefined,
      }} />
      {data?.product ? <Detail {...data} />
        : data ? <EmptyState icon="cube-outline" title="Ürün bulunamadı" action={{ label: 'Ürünlere dön', onPress: () => router.replace('/products') }} />
          : error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}
    </>
  );
}

function Detail({ product: p, barcodes, stats, history, movements, settings, fifoCost, batches, stocks }: {
  product: Product; barcodes: string[]; stats: ProductStats; history: PriceHistoryRow[]; movements: StockMovement[]; settings: Settings; fifoCost: number | null;
  batches: Batch[]; stocks: Awaited<ReturnType<typeof getStockByBranch>>;
}) {
  const router = useRouter();
  const { busy, run } = useAction();
  const multi = useBranches()?.multi ?? false;
  const [allPrices, setAllPrices] = useState(false);
  const basis = costBasis(p, p.purchase_price, settings.costMethod, fifoCost);
  const { profit, margin } = priceProfit({ sale: p.sale_price, discount: p.discount_price, vatRate: p.vat_rate }, basis.unitCost, settings.profitVat);
  // Bedelsiz alınan malın maliyeti 0 olabilir; bu, fiyatın girilmemiş olmasından farklıdır.
  const costKnown = basis.unitCost > 0 || p.purchase_price > 0;
  const qty = (value: number) => formatQty(value, p.unit);
  const day = (value: string | null) => (value ? formatDay(value) : '—');
  const productId = String(p.id);
  /** Transferin açıklaması iki şubeyi de yazar; diğerlerinde şube adı eklenir. */
  const movementNote = (m: StockMovement) => {
    const note = [multi && m.reference_type !== 'transfer' ? m.branch_name : null, m.description].filter(Boolean).join(' · ');
    return `${formatDateTime(m.created_at)} · Kalan ${qty(multi ? m.branch_stock_after : m.stock_after)}${note ? `\n${note}` : ''}`;
  };

  const setActive = async (active: boolean) => {
    if (!active && !(await confirm({
      title: 'Ürün pasife alınsın mı?',
      message: `${p.stock_quantity > 0 ? `Stokta ${qty(p.stock_quantity)} var; pasif olsa da stok değerine dahil kalır. Mal artık yoksa önce stok çıkışı yapın. ` : ''}Ürün listelerde ve satışta görünmez; geçmiş kayıtları korunur. İstediğinizde yeniden etkinleştirebilirsiniz.`,
      confirmLabel: 'Pasife al', destructive: true,
    }))) return;
    if (await run(async (db) => { await setProductActive(db, p.id, active); return true; })) toast(active ? 'Ürün yeniden etkin.' : 'Ürün pasife alındı.');
  };

  return (
    <Screen>
      {p.is_active ? null : (
        <Card>
          <Notice tone="warning" icon="archive-outline" text={`Bu ürün pasif. Satış ve alış ekranlarında görünmez.${p.stock_quantity > 0 ? ` Eldeki ${qty(p.stock_quantity)} stok değerine dahildir.` : ''}`} />
          <Button title="Yeniden etkinleştir" icon="refresh" loading={busy} onPress={() => void setActive(true)} />
        </Card>
      )}
      <Card style={styles.head}>
        <ProductImage product={p} size={96} />
        <View style={styles.headText}>
          <Txt variant="heading">{p.name}</Txt>
          <Txt variant="value" color={colors.primary}>{formatMoney(effectivePrice(p))}</Txt>
          {p.brand ? <Txt variant="small">{p.brand}</Txt> : null}
          <Txt variant="small">{p.category_name ? `${p.category_name}${p.group_name ? ` › ${p.group_name}` : ''}` : 'Kategorisiz'}</Txt>
          <View style={styles.badges}><StockBadge product={p} />{p.is_active ? null : <Badge label="Pasif" />}</View>
        </View>
      </Card>

      {p.is_active ? (
        <View style={styles.actions}>
          <Button title="Sat" icon="cart-outline" onPress={() => router.push({ pathname: '/sale/new', params: { productId } })} style={styles.action} />
          <Button title="Alış" kind="secondary" icon="download-outline" onPress={() => router.push({ pathname: '/purchase/new', params: { productId } })} style={styles.action} />
          <Button title="Stok düzelt" kind="secondary" onPress={() => router.push({ pathname: '/stock/adjust', params: { type: 'manual_in', productId } })} style={styles.action} />
          {multi ? <Button title="Transfer" icon="swap-horizontal" kind="secondary" onPress={() => router.push({ pathname: '/transfer/new', params: { productId } })} style={styles.action} /> : null}
        </View>
      ) : null}

      <Section title="Stok">
        <Card style={styles.rows}>
          <InfoRow label={multi ? 'Toplam stok' : 'Mevcut stok'} value={qty(p.stock_quantity)} />
          {multi ? <>{stocks.map((s) => <InfoRow key={s.branch_id} label={`${s.name}${s.branch_id === settings.activeBranchId ? ' (etkin)' : ''}`} value={qty(s.quantity)} color={s.quantity < 0 ? colors.danger : undefined} />)}<Divider /></> : null}
          <InfoRow label="Minimum stok" value={p.minimum_stock ? qty(p.minimum_stock) : 'Tanımlı değil'} />
          {p.maximum_stock !== null ? <InfoRow label="Maksimum stok" value={qty(p.maximum_stock)} /> : null}
          {p.location ? <InfoRow label="Konum" value={p.location} /> : null}
          <Divider />
          <InfoRow label="Toplam alış" value={qty(stats.purchased_quantity)} />
          <InfoRow label="Toplam satış" value={qty(stats.sold_quantity)} />
          <InfoRow label="Son alış" value={day(stats.last_purchase_day)} />
          <InfoRow label="Son satış" value={day(stats.last_sale_day)} />
        </Card>
      </Section>

      <BatchesSection product={p} batches={batches} alertDays={p.expiry_alert_days ?? settings.expiryAlertDays} multi={multi} />

      <Section title="Fiyat">
        <Card style={styles.rows}>
          <InfoRow label="Satış fiyatı" value={formatMoney(p.sale_price)} valueStyle={p.discount_price !== null ? styles.old : undefined} />
          {p.discount_price !== null ? <InfoRow label="İndirimli fiyat" value={formatMoney(p.discount_price)} color={colors.primary} /> : null}
          {/* Elle değiştirilen alış fiyatı, son alışın fiyatından farklı olabilir. */}
          {p.purchase_price !== stats.last_purchase_price ? <InfoRow label="Kayıtlı alış fiyatı" value={p.purchase_price ? formatMoney(p.purchase_price) : 'Girilmemiş'} /> : null}
          <InfoRow label="Son alış fiyatı" value={stats.last_purchase_price === null ? '—' : formatMoney(stats.last_purchase_price)} />
          <InfoRow label="KDV oranı" value={vatLabel(p.vat_rate)} />
          <Divider />
          <InfoRow label={`Birim maliyet (${basis.label})`} value={costKnown ? formatMoney(basis.unitCost) : 'Girilmemiş'} />
          {costKnown ? (
            <>
              <InfoRow label={profit < 0 ? 'Birim zarar' : 'Birim kâr'} value={formatMoney(Math.abs(profit))} color={profit < 0 ? colors.danger : colors.success} />
              {margin !== null ? <InfoRow label="Kâr marjı" value={`${margin < 0 ? '-' : ''}${formatPercent(Math.abs(margin))}`} /> : null}
              <Txt variant="small">{`Kâr, KDV ${settings.profitVat === 'included' ? 'dahil' : 'hariç'} tutarlarla hesaplanır.`}</Txt>
            </>
          ) : <Txt variant="small">Kârı görmek için alış fiyatını girin.</Txt>}
        </Card>
      </Section>

      {barcodes.length || p.description ? (
        <Section title="Ürün bilgileri">
          <Card style={styles.rows}>
            {barcodes[0] ? <InfoRow label="Barkod" value={barcodes[0]} /> : null}
            {barcodes.length > 1 ? <InfoRow label="Alternatif barkodlar" value={barcodes.slice(1).join('\n')} /> : null}
            {p.description ? <Txt>{p.description}</Txt> : null}
          </Card>
        </Section>
      ) : null}

      <Section title="Son hareketler" action={movements.length ? { label: 'Tümü', onPress: () => router.push({ pathname: '/stock/movements', params: { productId } }) } : undefined}>
        <Card style={styles.list}>
          {movements.length ? movements.map((m) => (
            <ListRow key={m.id} icon={m.quantity > 0 ? 'arrow-down' : 'arrow-up'} iconTone={m.quantity > 0 ? 'success' : 'neutral'} title={MOVEMENT_LABELS[m.movement_type]}
              subtitle={movementNote(m)} value={`${m.quantity > 0 ? '+' : ''}${qty(m.quantity)}`} />
          )) : <Txt color={colors.textMuted} style={styles.none}>Henüz stok hareketi yok.</Txt>}
        </Card>
      </Section>

      <Section title="Fiyat geçmişi" action={history.length > RECENT ? { label: allPrices ? 'Daha az' : `Tümü (${history.length})`, onPress: () => setAllPrices(!allPrices) } : undefined}>
        <Card style={styles.list}>
          {history.length ? (allPrices ? history : history.slice(0, RECENT)).map((h) => (
            <ListRow key={h.id} title={KIND_LABELS[h.kind]} subtitle={`${formatDateTime(h.created_at)} · ${h.source}`}
              value={h.new_price === null ? 'Kaldırıldı' : h.old_price === null ? formatMoney(h.new_price) : `${formatMoney(h.old_price)} → ${formatMoney(h.new_price)}`} />
          )) : <Txt color={colors.textMuted} style={styles.none}>Fiyat kaydı yok.</Txt>}
        </Card>
      </Section>

      {p.is_active ? <Button kind="danger" icon="archive-outline" title="Pasife al" loading={busy} onPress={() => void setActive(false)} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', gap: spacing.lg },
  headText: { flex: 1, gap: 3 },
  badges: { flexDirection: 'row', gap: spacing.sm, marginTop: 4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  action: { flexGrow: 1, paddingHorizontal: spacing.md },
  rows: { gap: 2 },
  list: { gap: 0, paddingVertical: spacing.xs },
  old: { textDecorationLine: 'line-through', color: colors.textMuted, fontWeight: '400' },
  none: { paddingVertical: spacing.lg },
});
