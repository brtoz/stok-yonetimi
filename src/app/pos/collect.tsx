import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { CustomerPicker } from '@/features/customers/CustomerPicker';
import { balanceText } from '@/features/customers/labels';
import { formatMinutes } from '@/features/pos/parse';
import { txText } from '@/features/pos/ResolveSheet';
import { collectForRecord, getDayDetail, type DayDetail, type PosTransaction } from '@/features/pos/service';
import { formatDay, isDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { getCustomer } from '@/services/customers';
import { PAYMENT_LABELS, PAYMENT_METHODS, type PaymentMethod } from '@/services/domain';
import { maskTime, parseTimeText, timeOn } from '@/services/notifications';
import { spacing } from '@/theme';
import { Button, Card, Chip, confirm, EmptyState, ErrorState, Field, FieldShell, InfoRow, Loading, Notice, Screen, toast, useAction, useBranches, useQuery } from '@/ui';

/** Uygulamada karşılığı olmayan POS satırını veresiye tahsilatı olarak yazar ve satırla eşleştirir. */
export default function CollectScreen() {
  const params = useLocalSearchParams<{ record?: string; day?: string; branch?: string }>();
  const { day = '' } = params;
  const branch = Number(params.branch);
  const { data, error, refresh } = useQuery(async (db) => {
    const detail = isDay(day) && branch ? await getDayDetail(db, day, branch) : null;
    return { detail, record: detail?.records.find((r) => r.id === Number(params.record)) };
  }, [day, branch, params.record]);
  const title = <Stack.Screen options={{ title: 'Veresiye tahsilatı ekle' }} />;
  if (!data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  const { detail, record } = data;
  if (!detail || !record?.tx || record.status !== 'missing_in_app' || record.confirmed || record.tx.amount <= 0) {
    return <Screen>{title}<EmptyState icon="git-compare-outline" title="Bu satır artık beklemiyor" message="Eşleşmiş ya da kapatılmış olabilir." action={{ label: 'Mutabakata dön', onPress: back }} /></Screen>;
  }
  return <>{title}<CollectForm recordId={record.id} tx={record.tx} detail={detail} /></>;
}
const back = () => (router.canGoBack() ? router.back() : router.replace('/pos'));

const methodsFor = (group: PosTransaction['group']): readonly PaymentMethod[] =>
  group === 'cash' ? ['cash'] : group === 'card' ? ['credit_card', 'debit_card'] : group === 'other' ? ['transfer', 'other'] : PAYMENT_METHODS;

function CollectForm({ recordId, tx, detail }: { recordId: number; tx: PosTransaction; detail: DayDetail }) {
  const { busy, run } = useAction();
  const branches = useBranches();
  const methods = methodsFor(tx.group);
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [method, setMethod] = useState<PaymentMethod>(tx.group ? methods[0] : 'credit_card');
  const [time, setTime] = useState(tx.minutes === null ? '' : formatMinutes(tx.minutes));
  const found = useQuery(async (db) => (customerId === null ? null : getCustomer(db, customerId)), [customerId]).data;
  const customer = found?.id === customerId ? found : null;
  const clock = parseTimeText(time);
  const branchName = branches?.multi ? branches.branches.find((b) => b.id === detail.branchId)?.name : undefined;

  const save = async () => {
    if (customerId === null || !clock) return;
    const current = await run((db) => getCustomer(db, customerId));
    if (!current) return;
    const debt = Math.max(0, current.balance);
    if (tx.amount > debt && !(await confirm({
      title: 'Tutar borçtan fazla', confirmLabel: 'Yine de ekle',
      message: `${current.name}: ${balanceText(current.balance).toLocaleLowerCase('tr')}. ${formatMoney(tx.amount - current.balance)} alacağı olur. Müşterinin doğru olduğundan emin olun.`,
    }))) return;
    const done = await run((db) => collectForRecord(db, recordId, { customerId, method, at: timeOn(detail.day, clock), allowCredit: tx.amount > debt }));
    if (!done) return;
    toast(`Tahsilat eklendi ve eşleşti. ${balanceText(done.balance)}`);
    back();
  };
  return (
    <Screen footer={<Button title={`Tahsilatı ekle · ${formatMoney(tx.amount)}`} icon="checkmark" loading={busy} disabled={customerId === null || !clock} onPress={() => void save()} />}>
      <Card>
        <InfoRow label="POS satırı" value={txText(tx)} />
        <InfoRow label="Gün" value={formatDay(detail.day)} />
        {branchName ? <InfoRow label="Şube" value={branchName} /> : null}
        <InfoRow label="Tutar" value={formatMoney(tx.amount)} strong />
      </Card>
      <CustomerPicker value={customerId} onChange={(c) => setCustomerId(c?.id ?? null)} />
      {customer ? <Card><InfoRow label="Tahsilattan sonra" value={balanceText(customer.balance - tx.amount)} strong /></Card> : null}
      {methods.length > 1 ? (
        <FieldShell label="Ödeme yöntemi">
          <View style={styles.chips}>{methods.map((m) => <Chip key={m} label={PAYMENT_LABELS[m]} selected={m === method} onPress={() => setMethod(m)} />)}</View>
        </FieldShell>
      ) : null}
      {tx.minutes === null ? (
        <Field label="Saat" value={time} onChangeText={(text) => setTime(maskTime(text))} placeholder="SS:DD" keyboardType="number-pad" maxLength={5} hint="Raporda saat yok. Yaklaşık saat yeterli." error={time.length === 5 && !clock ? 'Saati 14:30 gibi yazın.' : null} />
      ) : null}
      <Notice text="Tahsilat o günün kasasına yazılır, satış cirosunu değiştirmez ve bu satırla eşleşir. Alınmış gün sonu arşivi değişmez." />
    </Screen>
  );
}

const styles = StyleSheet.create({ chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm } });
