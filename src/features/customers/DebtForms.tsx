import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { toDay } from '@/lib/dates';
import { formatMoney, moneyToInput, parseMoney } from '@/lib/numbers';
import { addOpeningDebt, correctBalance, type CustomerDetail } from '@/services/customers';
import { spacing } from '@/theme';
import { BranchField, Button, Chip, confirm, DateField, Field, MoneyField, Notice, Screen, Segmented, toast, useAction, useBranches } from '@/ui';

import { BalanceAfter, FormHeader } from './BalanceHeader';
import { backToCustomer } from './WithCustomer';

const read = (text: string) => {
  const amount = text.trim() ? parseMoney(text) : 0;
  return { amount: amount ?? 0, error: amount === null || amount < 0 ? 'Geçerli bir tutar yazın.' : null };
};
function useBranchChoice() {
  const [chosen, setBranch] = useState<number | null>(null);
  const state = useBranches();
  return { branchId: chosen ?? state?.activeId ?? null, setBranch };
}

/** Kâğıt defterden devreden borç */
export function OpeningForm({ customer }: { customer: CustomerDetail }) {
  const [text, setText] = useState('');
  const [day, setDay] = useState(toDay());
  const [note, setNote] = useState('');
  const { branchId, setBranch } = useBranchChoice();
  const { busy, run } = useAction();
  const { amount, error } = read(text);
  const save = async () => {
    if (!(await run((db) => addOpeningDebt(db, { customerId: customer.id, amount, day, note, branchId: branchId ?? undefined })))) return;
    toast('Borç deftere eklendi.');
    backToCustomer(customer.id);
  };
  return (
    <Screen footer={<Button icon="checkmark" title={`Borcu ekle${amount > 0 ? ` · ${formatMoney(amount)}` : ''}`} loading={busy} disabled={!!error || amount <= 0} onPress={() => void save()} />}>
      <FormHeader name={customer.name} balance={customer.balance} />
      <Notice icon="book-outline" text="Kâğıt defterde kalan borç içindir; ciroya ve kasaya girmez. Yeni veresiyeyi satış ekranından yazın." />
      <MoneyField label="Defterdeki borç" value={text} onChangeText={setText} error={error} autoFocus style={styles.amount} />
      <DateField label="Borcun tarihi" value={day} min="2000-01-01" max={toDay()} onChange={setDay} />
      <BranchField value={branchId} onChange={setBranch} />
      {amount > 0 ? <BalanceAfter balance={customer.balance + amount} /> : null}
      <Field label="Not (isteğe bağlı)" value={note} onChangeText={setNote} multiline />
    </Screen>
  );
}

const REASONS = { remove: ['Borçtan vazgeçildi', 'Yuvarlama', 'Yanlış kayıt'], add: ['Eksik kayıt', 'Yanlış kayıt'] };
/** Elle düzeltme; para hareketi değildir */
export function CorrectionForm({ customer }: { customer: CustomerDetail }) {
  const open = Math.max(0, customer.balance);
  const [mode, setMode] = useState<keyof typeof REASONS>(open ? 'remove' : 'add');
  const [text, setText] = useState('');
  const [reason, setReason] = useState('');
  const { branchId, setBranch } = useBranchChoice();
  const { busy, run } = useAction();
  const { amount, error } = read(text);
  const removing = mode === 'remove';
  const after = customer.balance + (removing ? -amount : amount);
  const save = async () => {
    const over = removing && amount > open;
    if (over ? !(await confirm({
      title: open ? 'Tutar borçtan fazla' : 'Müşterinin borcu yok', message: `Kaydederseniz müşteri ${formatMoney(-after)} alacaklı olur.`, confirmLabel: 'Kaydet',
    })) : removing && !(await confirm({
      title: `${formatMoney(amount)} borç silinsin mi?`, message: 'Kasaya para girmez. Kaydı sonradan iptal edebilirsiniz.', confirmLabel: 'Borcu sil', destructive: true,
    }))) return;
    if (!(await run((db) => correctBalance(db, { customerId: customer.id, amount: removing ? -amount : amount, reason, branchId: branchId ?? undefined, allowCredit: over })))) return;
    toast(removing ? 'Borç silindi.' : 'Borç eklendi.');
    backToCustomer(customer.id);
  };
  return (
    <Screen footer={<Button icon="checkmark" kind={removing ? 'danger' : 'primary'} title={`${removing ? 'Borcu sil' : 'Borca ekle'}${amount > 0 ? ` · ${formatMoney(amount)}` : ''}`} loading={busy} disabled={!!error || amount <= 0 || !reason.trim()} onPress={() => void save()} />}>
      <FormHeader name={customer.name} balance={customer.balance} />
      <Segmented options={[{ value: 'remove', label: 'Borç sil' }, { value: 'add', label: 'Borç ekle' }]} value={mode} onChange={(m) => { setMode(m); setReason(''); }} />
      <Notice text={removing ? 'Alınmayacak borcu silmek içindir. Para aldıysanız Tahsilat al ekranını kullanın.' : 'Eksik yazılmış borcu düzeltir; ciroya girmez ve stok düşmez.'} />
      <MoneyField label={removing ? 'Silinecek tutar' : 'Eklenecek tutar'} value={text} onChangeText={setText} error={error} style={styles.amount} />
      {removing && open ? <View style={styles.chips}><Chip label={`Tamamı ${formatMoney(open)}`} selected={amount === open} onPress={() => setText(moneyToInput(open))} /></View> : null}
      <Field label="Neden" required value={reason} onChangeText={setReason} hint="Hareketlerde görünür; hesap özetine yazılmaz." />
      <View style={styles.chips}>{REASONS[mode].map((r) => <Chip key={r} label={r} selected={r === reason} onPress={() => setReason(r)} />)}</View>
      <BranchField value={branchId} onChange={setBranch} />
      {amount > 0 ? <BalanceAfter balance={after} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  amount: { fontSize: 22, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
