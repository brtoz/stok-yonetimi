import { router, Stack, useLocalSearchParams } from 'expo-router';

import { formatDateTime } from '@/lib/dates';
import { formatMoney, formatQty } from '@/lib/numbers';
import { getTransfer, getTransferItems } from '@/services/branches';
import { Card, Divider, EmptyState, ErrorState, InfoRow, ListRow, Loading, Screen, Section, Txt, useQuery } from '@/ui';

export default function TransferDetail() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const { data, error, refresh } = useQuery(async (db) => ({ transfer: await getTransfer(db, id), items: await getTransferItems(db, id) }), [id]);
  const title = <Stack.Screen options={{ title: 'Transfer detayı' }} />;
  if (!data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  const { transfer: t, items } = data;
  if (!t) return <Screen>{title}<EmptyState icon="swap-horizontal-outline" title="Transfer bulunamadı" action={{ label: 'Transferler', onPress: () => router.replace('/transfer') }} /></Screen>;
  return (
    <Screen>
      {title}
      <Card>
        <Txt variant="small">Transfer #{t.id} · {formatDateTime(t.created_at)}</Txt>
        <InfoRow label="Çıkış" value={t.from_name} strong />
        <InfoRow label="Varış" value={t.to_name} strong />
        {t.note ? <InfoRow label="Not" value={t.note} /> : null}
      </Card>
      <Section title={`Ürünler (${items.length})`}>
        <Card>
          {items.map((i) => (
            <ListRow key={i.id} title={i.product_name} subtitle={`Maliyet ${formatMoney(i.cost_total)}`} value={formatQty(i.quantity, i.unit)} chevron
              onPress={() => router.push({ pathname: '/product/[id]', params: { id: String(i.product_id) } })} />
          ))}
          <Divider />
          <InfoRow label="Toplam maliyet" value={formatMoney(t.cost_total)} strong />
        </Card>
      </Section>
      <Txt variant="small">Ürünler son kullanma tarihi ve parti bilgileriyle birlikte taşındı. İşletmenin toplam stoku ve maliyeti değişmedi.</Txt>
    </Screen>
  );
}
