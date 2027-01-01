import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { QtyStepper } from '@/features/transactions/parts';
import { readQty } from '@/features/transactions/cart';
import { formatDateTime } from '@/lib/dates';
import { formatMoney, formatQty, parseQty, qtyToInput } from '@/lib/numbers';
import { PAYMENT_LABELS, PAYMENT_METHODS, type PaymentMethod } from '@/services/domain';
import { createReturn, getSale, getSaleItems, getSalePayments, refundShare, type Sale, type SaleItem } from '@/services/sales';
import { colors, spacing } from '@/theme';
import { BranchField, Button, Card, Chip, EmptyState, ErrorState, Field, FieldShell, Loading, Screen, SwitchRow, toast, Txt, useAction, useBranches, useQuery } from '@/ui';

const REASONS = ['Müşteri vazgeçti', 'Hasarlı ürün', 'Yanlış ürün'];

export default function ReturnScreen() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const { data, error, refresh } = useQuery(async (db) => ({ sale: await getSale(db, id), items: await getSaleItems(db, id), payments: await getSalePayments(db, id) }), [id]);
  const title = <Stack.Screen options={{ title: 'İade al' }} />;
  if (!data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  const { sale, items, payments } = data;
  if (!sale || sale.status === 'cancelled' || sale.status === 'returned') {
    return (
      <Screen>
        {title}
        <EmptyState icon="return-down-back-outline" title={!sale ? 'Satış bulunamadı' : sale.status === 'cancelled' ? 'Bu satış iptal edilmiş' : 'Bu satışın tamamı iade edilmiş'}
          action={{ label: sale ? 'Satışı görüntüle' : 'Satış geçmişi', onPress: () => router.dismissTo(sale ? `/sale/${id}` : '/sale') }} />
      </Screen>
    );
  }
  return <>{title}<ReturnForm sale={sale} items={items.filter((i) => i.returned_quantity < i.quantity)} defaultMethod={payments[0]?.payment_method ?? 'cash'} /></>;
}

function ReturnForm({ sale, items, defaultMethod }: { sale: Sale; items: SaleItem[]; defaultMethod: PaymentMethod }) {
  const { busy, run } = useAction();
  const [qty, setQty] = useState<Record<number, string>>({});
  const [damaged, setDamaged] = useState<Record<number, boolean>>({});
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState(defaultMethod);
  const [chosenBranch, setChosenBranch] = useState<number | null>(null);
  const branches = useBranches();
  // Satışın şubesi sonradan kapatıldıysa mal etkin şubeye döner; kapalı şubede stok oluşmaz.
  const branchId = chosenBranch ?? (branches?.branches.some((b) => b.id === sale.branch_id) ? sale.branch_id : branches?.activeId);

  const lines = items.map((item) => {
    const left = item.quantity - item.returned_quantity;
    const text = qty[item.id] ?? '0';
    const empty = !text.trim() || parseQty(text, item.unit) === 0;
    const quantity = empty ? 0 : readQty(text, item.unit);
    const error = quantity === null ? 'Geçerli bir miktar girin' : quantity > left ? `En fazla ${formatQty(left, item.unit)} iade alınabilir` : null;
    const amount = error || !quantity ? 0 : refundShare(item.total_price, item.quantity, item.returned_quantity, quantity);
    return { item, left, text, quantity: quantity ?? 0, error, amount };
  });
  const selected = lines.filter((l) => l.quantity > 0);
  const total = lines.reduce((sum, l) => sum + l.amount, 0);
  const allSelected = lines.every((l) => l.quantity === l.left);

  const save = async () => {
    const id = await run((db) => createReturn(db, {
      saleId: sale.id, branchId, reason, refundMethod: method,
      items: selected.map((l) => ({ saleItemId: l.item.id, quantity: l.quantity, restockable: !damaged[l.item.id] })),
    }));
    if (id === undefined) return;
    toast(`${formatMoney(total)} iade kaydedildi`);
    router.dismissTo(`/sale/${sale.id}`);
  };
  return (
    <Screen footer={
      <>
        <View style={styles.row}><Txt variant="strong" style={styles.flex}>İade tutarı</Txt><Txt style={styles.total}>{formatMoney(total)}</Txt></View>
        <Button title="İadeyi kaydet" icon="checkmark" loading={busy} disabled={!branches || selected.length === 0 || lines.some((l) => l.error)} onPress={() => void save()} />
      </>
    }>
      <View style={styles.row}>
        <View style={styles.flex}><Txt variant="strong">{sale.transaction_number}</Txt><Txt variant="small">{formatDateTime(sale.sale_at)} · {formatMoney(sale.total_amount)}</Txt></View>
        <Button kind="secondary" title={allSelected ? 'Seçimi temizle' : 'Tümünü seç'} onPress={() => setQty(allSelected ? {} : Object.fromEntries(lines.map((l) => [l.item.id, qtyToInput(l.left)])))} />
      </View>
      {lines.map(({ item, left, text, quantity, error, amount }) => (
        <Card key={item.id}>
          <View style={styles.row}>
            <View style={styles.flex}><Txt variant="strong">{item.product_name}</Txt><Txt variant="small">İade edilebilir {formatQty(left, item.unit)}</Txt></View>
            {amount > 0 ? <Txt variant="strong">{formatMoney(amount)}</Txt> : null}
          </View>
          <View style={styles.row}>
            <Txt style={styles.flex}>İade miktarı</Txt>
            <QtyStepper label={item.product_name} value={text} unit={item.unit} invalid={!!error} max={left} onChange={(value) => setQty({ ...qty, [item.id]: value })} />
          </View>
          {error ? <Txt variant="small" color={colors.danger}>{error}</Txt> : null}
          {quantity > 0 ? (
            <SwitchRow label="Tekrar satılabilir" description={damaged[item.id] ? 'Hasarlı: stoka dönmez, maliyeti zarar yazılır.' : 'Stoka geri eklenir.'} value={!damaged[item.id]} onChange={(ok) => setDamaged({ ...damaged, [item.id]: !ok })} />
          ) : null}
        </Card>
      ))}
      {branches?.multi ? (
        <View style={styles.branch}>
          <BranchField label="İadenin alındığı şube" value={branchId ?? null} onChange={setChosenBranch} />
          <Txt variant="small">Ürünler bu şubenin stokuna döner, ödenen para da bu şubeden düşülür.{branchId !== sale.branch_id ? ` Satış ${sale.branch_name} şubesinde yapılmıştı.` : ''}</Txt>
        </View>
      ) : null}
      <FieldShell label="İade yöntemi">
        <View style={styles.chips}>{PAYMENT_METHODS.map((m) => <Chip key={m} label={PAYMENT_LABELS[m]} selected={method === m} onPress={() => setMethod(m)} />)}</View>
      </FieldShell>
      <Field label="İade nedeni" value={reason} onChangeText={setReason} />
      <View style={styles.chips}>{REASONS.map((r) => <Chip key={r} label={r} selected={reason === r} onPress={() => setReason(r)} />)}</View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  branch: { gap: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  total: { fontSize: 24, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
});
