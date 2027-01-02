import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { balanceText } from '@/features/customers/labels';
import { offerPayBack } from '@/features/transactions/offerPayBack';
import { SALE_TONES, whenLabel } from '@/features/transactions/parts';
import { METHOD_ICONS } from '@/features/transactions/PaymentStep';
import { getSaleResult } from '@/features/transactions/queries';
import { formatMoney, formatPercent, formatQty } from '@/lib/numbers';
import { formatDateTime, formatDay, toDay } from '@/lib/dates';
import { getCustomer, type CustomerDetail } from '@/services/customers';
import { PAYMENT_LABELS, refundLabel, SALE_STATUS_LABELS } from '@/services/domain';
import { cancelSale, getSale, getSaleItems, getSalePayments, listReturns, type Sale, type SalePayment } from '@/services/sales';
import { getSettings, methodNote } from '@/services/settings';
import { colors, radius, spacing } from '@/theme';
import { Badge, Button, Card, Chip, Divider, EmptyState, ErrorState, Field, InfoRow, ListRow, Loading, Notice, Screen, Section, Sheet, toast, Txt, useAction, useBranches, useQuery } from '@/ui';

const REASONS = ['Yanlış ürün okutuldu', 'Yanlış tutar', 'Müşteri vazgeçti'];

export default function SaleDetail() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const { busy, run } = useAction();
  const multi = useBranches()?.multi;
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const { data, error, refresh } = useQuery(async (db) => {
    const sale = await getSale(db, id);
    return {
    sale, customer: sale?.customer_id ? await getCustomer(db, sale.customer_id) : null, items: await getSaleItems(db, id), payments: await getSalePayments(db, id),
    returns: await listReturns(db, { saleId: id }), result: await getSaleResult(db, id), settings: await getSettings(db),
    };
  }, [id]);
  const title = <Stack.Screen options={{ title: 'Satış detayı' }} />;
  if (!data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  const { sale, customer, items, payments, returns, result, settings } = data;
  if (!sale) return <Screen>{title}<EmptyState title="Satış bulunamadı" action={{ label: 'Satış geçmişi', onPress: () => router.replace('/sale') }} /></Screen>;

  const cancel = async () => {
    const result = await run((db) => cancelSale(db, id, reason));
    if (!result) return;
    setCancelling(false);
    toast(multi ? `Satış iptal edildi, ürünler ${sale.branch_name} stokuna döndü.` : 'Satış iptal edildi, ürünler stoka döndü.');
    if (result.customerId) await offerPayBack(result.customerId, sale.customer_name!, result.balance);
  };
  const returnedCredit = [...new Map(returns.map((r) => [r.return_id, r.return_credit])).values()].reduce((sum, v) => sum + v, 0);
  const late = sale.created_at - sale.sale_at >= 60_000;
  const returnable = sale.status === 'completed' || sale.status === 'partially_returned';
  return (
    <Screen footer={returnable ? (
      <View style={styles.buttons}>
        {sale.status === 'completed' ? <Button kind="danger" title="İptal et" icon="close-circle-outline" onPress={() => setCancelling(true)} style={styles.flex} /> : null}
        <Button title="İade al" icon="return-down-back-outline" onPress={() => router.push(`/sale/return/${id}`)} style={styles.flex} />
      </View>
    ) : undefined}>
      {title}
      <Card>
        <View style={styles.head}>
          <View style={styles.flex}><Txt variant="strong">{sale.transaction_number}</Txt><Txt variant="small">{whenLabel(sale.sale_at)}{multi ? ` · ${sale.branch_name}` : ''}</Txt></View>
          <Badge label={SALE_STATUS_LABELS[sale.status]} tone={SALE_TONES[sale.status]} />
        </View>
        <Txt style={styles.amount}>{formatMoney(sale.total_amount)}</Txt>
        {late ? <InfoRow label="Sonradan kaydedildi" value={formatDateTime(sale.created_at)} /> : null}
        {sale.note ? <Txt color={colors.textMuted}>{sale.note}</Txt> : null}
      </Card>
      {sale.status === 'cancelled' ? <Notice tone="danger" icon="close-circle-outline" text={`İptal edildi: ${whenLabel(sale.cancelled_at!)}${sale.cancel_reason ? `. Neden: ${sale.cancel_reason}` : ''}`} /> : null}
      <Section title="Ürünler">
        <Card>
          {items.map((item) => (
            <ListRow key={item.id} title={item.product_name} value={formatMoney(item.total_price)} onPress={() => router.push(`/product/${item.product_id}`)}
              subtitle={[
                `${formatQty(item.quantity, item.unit)} × ${formatMoney(item.unit_price)}`,
                item.discount_amount > 0 && `İndirim ${formatMoney(item.discount_amount)}`,
                `Maliyet ${formatMoney(item.cost_total)}`,
                item.returned_quantity > 0 && `İade ${formatQty(item.returned_quantity, item.unit)}`,
              ].filter(Boolean).join(' · ')} />
          ))}
          <Divider />
          <InfoRow label="Ara toplam" value={formatMoney(sale.subtotal)} />
          {sale.discount_amount > 0 ? <InfoRow label="İndirim" value={formatMoney(-sale.discount_amount)} /> : null}
          <InfoRow label="Genel toplam" value={formatMoney(sale.total_amount)} strong />
        </Card>
      </Section>
      {payments.length > 0 ? (
        <Section title="Ödeme">
          <Card>{payments.map((p) => <ListRow key={p.id} icon={METHOD_ICONS[p.payment_method]} title={PAYMENT_LABELS[p.payment_method]} subtitle={p.payment_reference ? `POS slip no ${p.payment_reference}` : undefined} value={formatMoney(p.amount)} />)}</Card>
        </Section>
      ) : null}
      {customer ? (
        <Section title="Müşteri">
          <Card>
            <ListRow icon="person-outline" title={customer.name} subtitle={balanceText(customer.balance)} chevron onPress={() => router.push(`/customer/${customer.id}`)} />
            {sale.credit_amount ? <InfoRow label="Bu satıştan deftere yazılan" value={formatMoney(sale.credit_amount)} /> : null}
            {sale.status === 'cancelled' && sale.credit_amount ? <InfoRow label="İptalle borçtan silinen" value={formatMoney(-sale.credit_amount)} /> : null}
            {returnedCredit ? <InfoRow label="İadeyle borçtan düşülen" value={formatMoney(-returnedCredit)} /> : null}
          </Card>
        </Section>
      ) : null}
      {returns.length > 0 ? (
        <Section title="İadeler">
          <Card>
            {returns.map((r, i) => (
              <ListRow key={`${r.return_id}-${i}`} icon="return-down-back-outline" iconTone={r.restockable ? 'success' : 'danger'} title={`${r.product_name} · ${formatQty(r.quantity, r.unit)}`} value={formatMoney(-r.amount)}
                subtitle={[whenLabel(r.created_at), refundLabel(r), r.restockable ? 'Stoka döndü' : 'Hasarlı, stoka dönmedi', multi && r.branch_id !== sale.branch_id && r.branch_name, r.reason].filter(Boolean).join(' · ')} />
            ))}
          </Card>
        </Section>
      ) : null}
      {sale.status === 'cancelled' ? null : (
        <Section title="Kâr">
          <Card>
            <InfoRow label={returns.length ? 'Net gelir (iade düşülmüş)' : 'Net gelir'} value={formatMoney(result.revenue)} />
            <InfoRow label="Ürün maliyeti" value={formatMoney(result.cost)} />
            <InfoRow label="Brüt kâr" value={formatMoney(result.profit)} strong color={result.profit < 0 ? colors.danger : colors.success} />
            {result.revenue > 0 && settings.profitVat === 'included' ? <InfoRow label="Kâr marjı" value={formatPercent((result.profit / result.revenue) * 100)} /> : null}
            <Txt variant="small">{methodNote(settings)}{late ? ' Satış sonradan girildiği için maliyet, kaydedildiği andaki maliyettir.' : ''}</Txt>
          </Card>
        </Section>
      )}
      <Sheet visible={cancelling} onClose={() => setCancelling(false)} title="Satışı iptal et">
        <Txt color={colors.textMuted}>Ürünler {multi ? `${sale.branch_name} stokuna` : 'stoka'} döner, {formatMoney(sale.total_amount)} satış toplamından düşülür. Kayıt geçmişte iptal olarak kalır.{sale.sale_day === toDay() ? '' : ` İptal bugüne yazılır; ${formatDay(sale.sale_day)} rakamları değişmez.`}</Txt>
        {customer && sale.credit_amount ? <CancelEffect sale={sale} customer={customer} payments={payments} /> : null}
        <View style={styles.chips}>{REASONS.map((r) => <Chip key={r} label={r} selected={reason === r} onPress={() => setReason(r)} />)}</View>
        <Field label="İptal nedeni" value={reason} onChangeText={setReason} />
        <Button kind="danger" title="Satışı iptal et" loading={busy} onPress={() => void cancel()} />
      </Sheet>
    </Screen>
  );
}

/** İptalin borca ve kasaya etkisi, onaydan önce */
function CancelEffect({ sale, customer, payments }: { sale: Sale; customer: CustomerDetail; payments: SalePayment[] }) {
  const after = customer.balance - sale.credit_amount;
  return (
    <View style={styles.effect}>
      <InfoRow label="Borçtan silinecek" value={formatMoney(sale.credit_amount)} />
      {payments.filter((p) => p.payment_method !== 'credit').map((p) => <InfoRow key={p.id} label={`Geri verilecek (${PAYMENT_LABELS[p.payment_method]})`} value={formatMoney(p.amount)} />)}
      <InfoRow label={`${customer.name}, iptalden sonra`} value={balanceText(after)} strong />
      {after < 0 ? <Notice text={`Müşteri borcunu ödediği için ${formatMoney(-after)} alacaklı olur. İptalden sonra parasını geri verebilir ya da alacağını defterde bırakabilirsiniz.`} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  buttons: { flexDirection: 'row', gap: spacing.sm },
  head: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
  amount: { fontSize: 30, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
  effect: { backgroundColor: colors.background, borderRadius: radius.md, padding: spacing.md },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
