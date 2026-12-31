import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Linking, View } from 'react-native';

import { formatDay } from '@/lib/dates';
import { formatMoney, formatQty } from '@/lib/numbers';
import { listPurchases, PAYMENT_STATE_LABELS, paymentState } from '@/services/purchases';
import { archiveSupplier, getSupplier, listSupplierProducts } from '@/services/suppliers';
import { spacing } from '@/theme';
import {
  Badge, Button, Card, confirm, EmptyState, ErrorState, InfoRow, ListRow, Loading, Notice, Screen, Section, StatCard, StatGrid, toast, Txt, useAction, useQuery,
} from '@/ui';

const PREVIEW = 5;

export default function SupplierScreen() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const [allProducts, setAllProducts] = useState(false);
  const { run } = useAction();
  const { data, error, refresh } = useQuery(async (db) => ({
    supplier: await getSupplier(db, id), products: await listSupplierProducts(db, id), purchases: await listPurchases(db, { supplierId: id, limit: PREVIEW + 1 }),
  }), [id]);
  const supplier = data?.supplier;
  const title = <Stack.Screen options={{ title: 'Tedarikçi' }} />;
  if (!data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />}</Screen>;
  if (!supplier) return <Screen>{title}<EmptyState title="Tedarikçi bulunamadı" action={{ label: 'Tedarikçilere dön', onPress: () => router.replace('/suppliers') }} /></Screen>;

  const { products, purchases } = data;
  const params = { supplierId: String(id) };
  const openLink = (url: string, message: string) => void Linking.openURL(url).catch(() => toast(message, 'danger'));
  const archive = async () => {
    const ok = await confirm({
      title: 'Tedarikçi kaldırılsın mı?', confirmLabel: 'Kaldır', destructive: true,
      message: `${supplier.name} listeden ve yeni alışlardan kalkar. Geçmiş alış kayıtları korunur.${supplier.unpaid_total ? ` ${formatMoney(supplier.unpaid_total)} ödenmemiş borç var.` : ''} Bu işlem geri alınamaz.`,
    });
    if (!ok || !(await run(async (db) => { await archiveSupplier(db, id); return true; }))) return;
    toast('Tedarikçi kaldırıldı.');
    if (router.canGoBack()) router.back(); else router.replace('/suppliers');
  };

  return (
    <Screen footer={supplier.is_active ? <Button title="Bu firmadan alış yap" icon="cart-outline" onPress={() => router.push({ pathname: '/purchase/new', params })} /> : undefined}>
      {title}
      {supplier.is_active ? null : <Notice tone="warning" icon="archive-outline" text="Bu tedarikçi listeden kaldırıldı. Geçmiş kayıtları görüntülüyorsunuz." />}
      <Card>
        <Txt variant="title">{supplier.name}</Txt>
        {supplier.contact_person ? <InfoRow label="Yetkili" value={supplier.contact_person} /> : null}
        {supplier.phone ? <InfoRow label="Telefon" value={supplier.phone} /> : null}
        {supplier.email ? <InfoRow label="E-posta" value={supplier.email} /> : null}
        {supplier.tax_number ? <InfoRow label="Vergi numarası" value={supplier.tax_number} /> : null}
        {supplier.address ? <InfoRow label="Adres" value={supplier.address} /> : null}
        {supplier.description ? <InfoRow label="Açıklama" value={supplier.description} /> : null}
        {supplier.phone || supplier.email ? (
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            {supplier.phone ? <Button kind="secondary" title="Ara" icon="call-outline" style={{ flex: 1 }} onPress={() => openLink(`tel:${supplier.phone!.replace(/[^\d+]/g, '')}`, 'Bu cihazda arama yapılamıyor.')} /> : null}
            {supplier.email ? <Button kind="secondary" title="E-posta" icon="mail-outline" style={{ flex: 1 }} onPress={() => openLink(`mailto:${supplier.email}`, 'E-posta uygulaması açılamadı.')} /> : null}
          </View>
        ) : null}
      </Card>
      <StatGrid>
        <StatCard label="Toplam alış" value={formatMoney(supplier.purchase_total)} icon="cart-outline" />
        <StatCard label="Ödenmemiş" value={formatMoney(supplier.unpaid_total)} icon="wallet-outline" tone={supplier.unpaid_total ? 'warning' : 'success'} />
      </StatGrid>
      <Card style={{ paddingVertical: spacing.sm }}><InfoRow label="Son alış" value={supplier.last_purchase_day ? formatDay(supplier.last_purchase_day) : 'Henüz alış yok'} /></Card>
      <Section title="Alış geçmişi" action={purchases.length > PREVIEW ? { label: 'Tümünü gör', onPress: () => router.push({ pathname: '/purchase', params }) } : undefined}>
        <Card style={{ paddingVertical: spacing.xs, gap: 0 }}>
          {purchases.length ? purchases.slice(0, PREVIEW).map((p) => (
            <ListRow key={p.id} title={formatDay(p.purchase_day)} subtitle={`${p.item_names} · ${p.status === 'cancelled' ? 'İptal edildi' : PAYMENT_STATE_LABELS[paymentState(p)]}`} value={formatMoney(p.total_amount)} chevron
              right={p.status === 'cancelled' ? <Badge label="İptal" tone="danger" /> : undefined} onPress={() => router.push({ pathname: '/purchase/[id]', params: { id: String(p.id) } })} />
          )) : <Txt variant="small" style={{ paddingVertical: spacing.md }}>Bu firmadan henüz alış yapılmadı.</Txt>}
        </Card>
      </Section>
      {products.length ? (
        <Section title={`Alınan ürünler (${products.length})`} action={products.length > PREVIEW ? { label: allProducts ? 'Daha az' : 'Tümünü göster', onPress: () => setAllProducts(!allProducts) } : undefined}>
          <Card style={{ paddingVertical: spacing.xs, gap: 0 }}>
            {(allProducts ? products : products.slice(0, PREVIEW)).map((p) => (
              <ListRow key={p.product_id} title={p.product_name} subtitle={`${formatQty(p.quantity, p.unit)} · son alış ${formatDay(p.last_day)}`} value={formatMoney(p.total)} chevron
                onPress={() => router.push({ pathname: '/product/[id]', params: { id: String(p.product_id) } })} />
            ))}
          </Card>
        </Section>
      ) : null}
      {supplier.is_active ? (
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <Button kind="secondary" title="Düzenle" icon="create-outline" style={{ flex: 1 }} onPress={() => router.push({ pathname: '/supplier/edit/[id]', params: { id: String(id) } })} />
          <Button kind="danger" title="Kaldır" icon="archive-outline" style={{ flex: 1 }} onPress={archive} />
        </View>
      ) : null}
    </Screen>
  );
}
