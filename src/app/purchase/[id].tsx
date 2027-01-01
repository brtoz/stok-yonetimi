import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { PAYMENT_TONES } from '@/features/transactions/parts';
import { formatDateTime, formatDay, formatDayShort } from '@/lib/dates';
import { formatMoney, formatQty, moneyToInput, parseMoney } from '@/lib/numbers';
import { PAYMENT_LABELS } from '@/services/domain';
import { cancelPurchase, getPurchase, getPurchaseItems, PAYMENT_STATE_LABELS, paymentState, payPurchase } from '@/services/purchases';
import { colors, spacing } from '@/theme';
import { Badge, Button, Card, confirm, Divider, EmptyState, ErrorState, InfoRow, ListRow, Loading, MoneyField, Notice, Screen, Section, Sheet, toast, Txt, useAction, useBranches, useQuery } from '@/ui';

export default function PurchaseDetail() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const { busy, run } = useAction();
  const multi = useBranches()?.multi;
  const [payText, setPayText] = useState<string | null>(null);
  const { data, error, refresh } = useQuery(async (db) => ({ purchase: await getPurchase(db, id), items: await getPurchaseItems(db, id) }), [id]);
  const title = <Stack.Screen options={{ title: 'Alış detayı' }} />;
  if (!data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  const { purchase, items } = data;
  if (!purchase) return <Screen>{title}<EmptyState title="Alış bulunamadı" action={{ label: 'Alış geçmişi', onPress: () => router.replace('/purchase') }} /></Screen>;

  const supplierId = purchase.supplier_id;
  const cancelled = purchase.status === 'cancelled';
  const state = paymentState(purchase);
  const debt = purchase.total_amount - purchase.paid_amount;
  const amount = parseMoney(payText ?? '');
  const payError = amount === null || amount <= 0 ? 'Geçerli bir tutar girin' : amount > debt ? `En fazla ${formatMoney(debt)} ödenebilir` : null;

  const pay = async () => {
    if (payError) return;
    const ok = await run(async (db) => { await payPurchase(db, id, amount!); return true; });
    if (!ok) return;
    setPayText(null);
    toast(`${formatMoney(amount!)} ödeme kaydedildi`);
  };
  const cancel = async () => {
    const yes = await confirm({
      title: 'Alış iptal edilsin mi?', confirmLabel: 'İptal et', destructive: true,
      message: `Alınan ürünler ${multi ? `${purchase.branch_name} stokundan` : 'stoktan'} düşülür ve varsa önceki alışın fiyatına dönülür. Kayıt geçmişte kalır.${purchase.paid_amount > 0 ? ` Ödenen ${formatMoney(purchase.paid_amount)} için tedarikçiyle ayrıca hesaplaşın.` : ''}`,
    });
    if (!yes) return;
    if (await run(async (db) => { await cancelPurchase(db, id); return true; })) toast('Alış iptal edildi, stok düşüldü.');
  };
  return (
    <Screen footer={cancelled ? undefined : (
      <View style={styles.buttons}>
        <Button kind="danger" title="İptal et" icon="close-circle-outline" loading={busy && payText === null} onPress={() => void cancel()} style={styles.flex} />
        {debt > 0 ? <Button title="Ödeme yap" icon="wallet-outline" onPress={() => setPayText(moneyToInput(debt))} style={styles.flex} /> : null}
      </View>
    )}>
      {title}
      <Card>
        <View style={styles.head}>
          <View style={styles.flex}><Txt variant="strong">Alış #{purchase.id}</Txt><Txt variant="small">{formatDay(purchase.purchase_day)}{multi ? ` · ${purchase.branch_name}` : ''}</Txt></View>
          <Badge label={cancelled ? 'İptal edildi' : PAYMENT_STATE_LABELS[state]} tone={cancelled ? 'danger' : PAYMENT_TONES[state]} />
        </View>
        <Txt style={styles.amount}>{formatMoney(purchase.total_amount)}</Txt>
      </Card>
      {cancelled ? <Notice tone="danger" icon="close-circle-outline" text={`${formatDateTime(purchase.cancelled_at!)} tarihinde iptal edildi; ürünler stoktan düşüldü.`} /> : null}
      <Section title="Ürünler">
        <Card>
          {items.map((i) => <ListRow key={i.id} title={i.product_name} subtitle={[`${formatQty(i.quantity, i.unit)} × ${formatMoney(i.unit_price)}`, i.expiry_date && `SKT ${formatDayShort(i.expiry_date)}`, i.batch_number && `Parti no ${i.batch_number}`].filter(Boolean).join(' · ')} value={formatMoney(i.total_price)} onPress={() => router.push(`/product/${i.product_id}`)} />)}
          <Divider />
          <InfoRow label="Toplam (KDV dahil)" value={formatMoney(purchase.total_amount)} strong />
        </Card>
      </Section>
      <Section title="Ödeme ve fatura">
        <Card>
          <InfoRow label="Ödenen" value={formatMoney(purchase.paid_amount)} />
          {cancelled ? null : <InfoRow label="Kalan borç" value={formatMoney(debt)} color={debt > 0 ? colors.danger : undefined} />}
          <InfoRow label="Ödeme yöntemi" value={PAYMENT_LABELS[purchase.payment_method]} />
          <InfoRow label="Fatura no" value={purchase.invoice_number ?? 'Girilmedi'} />
          <Divider />
          {supplierId ? <ListRow icon="business-outline" title={purchase.supplier_name ?? ''} subtitle="Tedarikçi" chevron onPress={() => router.push(`/supplier/${supplierId}`)} />
            : <InfoRow label="Tedarikçi" value="Belirtilmedi" />}
        </Card>
      </Section>
      {purchase.description ? <Section title="Açıklama"><Card><Txt>{purchase.description}</Txt></Card></Section> : null}
      <Sheet visible={payText !== null} onClose={() => setPayText(null)} title="Kalan borca ödeme">
        <InfoRow label="Kalan borç" value={formatMoney(debt)} />
        <MoneyField label="Ödeme tutarı" value={payText ?? ''} onChangeText={setPayText} error={payError} />
        <Button title="Ödemeyi kaydet" loading={busy} disabled={!!payError} onPress={() => void pay()} />
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  buttons: { flexDirection: 'row', gap: spacing.sm },
  head: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
  amount: { fontSize: 30, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
});
