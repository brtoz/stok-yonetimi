import { useRouter, type Href } from 'expo-router';
import { Fragment, useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, View } from 'react-native';

import type { Db } from '@/db/types';
import { trendRange } from '@/features/reports/load';
import { getStockByUnit, unitTotals } from '@/features/reports/queries';
import { formatDay, toDay } from '@/lib/dates';
import { formatMoney, formatPercent, formatQty } from '@/lib/numbers';
import { listProducts } from '@/services/products';
import { getDashboard, getProductSales, getSalesSeries, type Bucket } from '@/services/reports';
import { getSettings, methodNote } from '@/services/settings';
import { colors, spacing, toneColors, type Tone } from '@/theme';
import {
  Button, Card, Divider, EmptyState, ErrorState, Icon, InfoRow, ListRow, Loading, Notice, Screen, Section, Segmented, StatCard, StatGrid, TrendChart, Txt, useQuery, type IconName,
} from '@/ui';

const ACTIONS: { label: string; icon: IconName; href: Href; tone?: Tone }[] = [
  { label: 'Barkod tara', icon: 'barcode-outline', href: '/scan' },
  { label: 'Satış kaydı', icon: 'cash-outline', href: '/sale/new', tone: 'success' },
  { label: 'Alış kaydı', icon: 'cart-outline', href: '/purchase/new' },
  { label: 'Ürün ekle', icon: 'add-circle-outline', href: '/product/new' },
  { label: 'Stok girişi', icon: 'arrow-down-circle-outline', href: '/stock/adjust?type=manual_in', tone: 'success' },
  { label: 'Stok çıkışı', icon: 'arrow-up-circle-outline', href: '/stock/adjust?type=manual_out', tone: 'warning' },
  { label: 'Gün sonu', icon: 'moon-outline', href: '/day-end' },
];
const BUCKETS: { value: Bucket; label: string }[] = [{ value: 'day', label: 'Günlük' }, { value: 'week', label: 'Haftalık' }, { value: 'month', label: 'Aylık' }];
const SPANS: Record<Bucket, string> = { day: 'Son 7 gün', week: 'Son 8 hafta', month: 'Son 12 ay' };

async function load(db: Db, bucket: Bucket) {
  const today = toDay();
  const settings = await getSettings(db);
  const names = async (stock: 'out' | 'critical') => (await listProducts(db, { stock, limit: 3 })).map((p) => p.name).join(', ');
  return {
    today, bucket, businessName: settings.businessName, method: methodNote(settings),
    dashboard: await getDashboard(db),
    stockText: await getStockByUnit(db),
    sold: unitTotals(await getProductSales(db, { from: today, to: today })),
    outNames: await names('out'),
    criticalNames: await names('critical'),
    series: await getSalesSeries(db, trendRange(bucket, today), bucket),
  };
}

export default function HomeScreen() {
  const router = useRouter();
  const [bucket, setBucket] = useState<Bucket>('day');
  const { data, error, refresh } = useQuery((db) => load(db, bucket), [bucket]);
  // Uygulama ertesi gün arka plandan açılırsa "bugün" yenilenmelidir.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void refresh(); });
    return () => subscription.remove();
  }, [refresh]);

  if (!data) return <Screen topInset>{error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />}</Screen>;
  const { dashboard, today } = data;
  const s = dashboard.today;
  const units = data.stockText.filter((u) => u.quantity > 0);
  const extra = (names: string, count: number) => (count > 3 ? `${names} ve ${formatQty((count - 3) * 1000)} ürün daha` : names);
  const alerts: { key: string; title: string; subtitle: string; icon: IconName; tone: Tone; href: Href }[] = [
    ...(dashboard.outCount ? [{ key: 'out', title: `${dashboard.outCount} ürün stokta yok`, subtitle: extra(data.outNames, dashboard.outCount), icon: 'close-circle-outline' as const, tone: 'danger' as const, href: '/products?stock=out' as Href }] : []),
    ...(dashboard.criticalCount ? [{ key: 'critical', title: `${dashboard.criticalCount} ürün kritik seviyede`, subtitle: extra(data.criticalNames, dashboard.criticalCount), icon: 'warning-outline' as const, tone: 'warning' as const, href: '/products?stock=critical' as Href }] : []),
    ...(dashboard.unresolvedPos ? [{ key: 'pos', title: `${dashboard.unresolvedPos} POS kaydı çözülmedi`, subtitle: 'Eşleşmeyen kayıtları kontrol edin', icon: 'card-outline' as const, tone: 'warning' as const, href: '/pos' as Href }] : []),
  ];

  return (
    <Screen topInset onRefresh={refresh}>
      <View>
        <Txt variant="title" accessibilityRole="header" numberOfLines={1}>{data.businessName || 'Ana sayfa'}</Txt>
        <Txt variant="small">{formatDay(today)}</Txt>
      </View>
      {error ? <Notice tone="danger" text={error} /> : null}

      {dashboard.productCount === 0 ? (
        <Card>
          <EmptyState icon="cube-outline" title="İlk ürününüzü ekleyin" message="Barkodu tarayın ya da ürünü elle girin. Satış ve stok özeti burada oluşur." />
          <Button icon="barcode-outline" title="Barkod tara" onPress={() => router.push('/scan')} />
          <Button kind="secondary" icon="add" title="Elle ekle" onPress={() => router.push('/product/new')} />
        </Card>
      ) : null}

      <View style={styles.actions}>
        {ACTIONS.map((a) => (
          <Pressable key={a.label} accessibilityRole="button" accessibilityLabel={a.label} onPress={() => router.push(a.href)} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
            <View style={[styles.actionIcon, { backgroundColor: toneColors[a.tone ?? 'primary'].bg }]}><Icon name={a.icon} size={24} color={toneColors[a.tone ?? 'primary'].fg} /></View>
            <Txt variant="small" color={colors.text} style={styles.actionText} numberOfLines={2}>{a.label}</Txt>
          </Pressable>
        ))}
      </View>

      <StatGrid>
        <StatCard label="Bugünkü satış" value={formatMoney(s.netSales)} icon="cash-outline" onPress={() => router.push('/reports/daily')} />
        <StatCard label="Bugünkü tahmini brüt kâr" value={formatMoney(s.grossProfit)} icon="trending-up-outline" tone={s.grossProfit < 0 ? 'danger' : 'success'} onPress={() => router.push('/reports/profit')} />
        <StatCard label="Bugünkü alış" value={formatMoney(s.purchaseTotal)} icon="cart-outline" onPress={() => router.push('/purchase')} />
        <StatCard label="Kritik stoktaki ürün" value={formatQty(dashboard.criticalCount * 1000)} icon="warning-outline" tone="warning" onPress={() => router.push('/products?stock=critical')} />
        <StatCard label="Ürün çeşidi" value={formatQty(dashboard.productCount * 1000)} icon="pricetags-outline" onPress={() => router.push('/products')} />
        <StatCard label={units.length > 1 ? 'Toplam stok (birimler karışık)' : 'Toplam stok'} value={units.length > 1 ? formatQty(dashboard.stockQuantity) : unitTotals(units)}
          hint={units.length > 1 ? unitTotals(units) : undefined} icon="cube-outline" onPress={() => router.push('/stock')} />
      </StatGrid>

      {dashboard.productCount > 0 ? (
        <Section title="Uyarılar" action={alerts.length ? { label: 'Tümü', onPress: () => router.push('/alerts') } : undefined}>
          <Card style={styles.list}>
            {alerts.length ? alerts.map((a, i) => (
              <Fragment key={a.key}>
                {i ? <Divider /> : null}
                <ListRow title={a.title} subtitle={a.subtitle} icon={a.icon} iconTone={a.tone} chevron onPress={() => router.push(a.href)} />
              </Fragment>
            )) : <ListRow title="Uyarı yok" subtitle="Stoklar yeterli, POS kayıtları çözülmüş" icon="checkmark-circle-outline" iconTone="success" />}
          </Card>
        </Section>
      ) : null}

      <Section title="Satış performansı">
        <Card style={{ gap: spacing.md }}>
          <Segmented options={BUCKETS} value={bucket} onChange={setBucket} />
          <Txt variant="small">{SPANS[data.bucket]}</Txt>
          <TrendChart points={data.series.map((p) => ({ key: p.key, label: p.label, value: p.revenue, secondary: p.profit }))} seriesLabel="Ciro" secondaryLabel="Kâr" />
        </Card>
      </Section>

      <Section title="Bugünün özeti" action={{ label: 'Gün sonu', onPress: () => router.push('/day-end') }}>
        <Card style={{ gap: 0 }}>
          <InfoRow label="Toplam ciro" value={formatMoney(s.netSales)} />
          <InfoRow label="Satılan miktar" value={data.sold} />
          <InfoRow label="Satış işlemi" value={formatQty(s.saleCount * 1000)} />
          <InfoRow label="Nakit" value={formatMoney(s.groups.cash)} />
          <InfoRow label="Kart" value={formatMoney(s.groups.card)} />
          <InfoRow label="Diğer ödemeler" value={formatMoney(s.groups.other)} />
          {s.returnTotal || s.cancelTotal ? <InfoRow label="İade ve iptal" value={formatMoney(-(s.returnTotal + s.cancelTotal))} /> : null}
          <InfoRow label="Tahmini brüt kâr" value={`${formatMoney(s.grossProfit)}${s.margin === null ? '' : ` (${formatPercent(s.margin)})`}`} />
        </Card>
        <Txt variant="small">Ciro ve tahsilat, bugün yapılan iade ve iptaller düşülerek gösterilir. {data.method}</Txt>
      </Section>
    </Screen>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', rowGap: spacing.md },
  action: { width: '25%', alignItems: 'center', gap: 6, paddingHorizontal: 2 },
  actionIcon: { width: 54, height: 54, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  actionText: { textAlign: 'center' },
  pressed: { opacity: 0.6 },
  list: { gap: 0, paddingVertical: spacing.xs },
});
