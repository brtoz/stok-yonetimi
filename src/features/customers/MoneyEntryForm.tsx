import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Expander, ResultView } from '@/features/transactions/parts';
import { METHOD_ICONS } from '@/features/transactions/PaymentStep';
import { addDays, formatDay, formatDayShort, toDay } from '@/lib/dates';
import { formatMoney, moneyToInput, parseMoney } from '@/lib/numbers';
import { collectPayment, entryMomentError, payBack, type CustomerDetail } from '@/services/customers';
import { methodGroup, PAYMENT_LABELS, PAYMENT_METHODS, type PaymentMethod } from '@/services/domain';
import { maskTime, parseTimeText, timeOn } from '@/services/notifications';
import { getBackdateWarnings } from '@/services/sales';
import { getSettings } from '@/services/settings';
import { spacing } from '@/theme';
import { BranchField, Button, Card, Chip, confirm, DateField, Field, FieldShell, MoneyField, Notice, Screen, useAction, useBranches, useQuery } from '@/ui';

import { BalanceAfter, FormHeader } from './BalanceHeader';
import { shareText } from './contact';
import { balanceText } from './labels';
import { slipText, type MoneySlip } from './messages';
import { backToCustomer } from './WithCustomer';

/** Tahsilat önerileri: borcun tamamı ve altında kalan yuvarlak tutarlar */
const ROUND = [5000, 10_000, 20_000, 50_000, 100_000];

/** Tahsilat ve alacaklı müşteriye para iadesi */
export function MoneyEntryForm({ customer, kind }: { customer: CustomerDetail; kind: MoneySlip['kind'] }) {
  const collecting = kind === 'collection';
  // Kayıttan sonra müşteri yeniden okunur; form açıldığındaki bakiye değil, şimdiki bakiye kullanılır.
  const open = Math.max(0, collecting ? customer.balance : -customer.balance);
  const [text, setText] = useState(collecting ? '' : moneyToInput(open));
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [day, setDay] = useState('');
  const [time, setTime] = useState('12:00');
  const [chosenBranch, setBranch] = useState<number | null>(null);
  const [saved, setSaved] = useState<MoneySlip | null>(null);
  const branches = useBranches();
  const branchId = chosenBranch ?? branches?.activeId ?? null;
  const businessName = useQuery(getSettings).data?.businessName ?? '';
  const { busy, run } = useAction();

  const today = toDay();
  const past = day !== '' && day !== today;
  const clock = parseTimeText(time);
  const at = past && clock ? timeOn(day, clock) : undefined;
  const momentError = past ? (at === undefined ? 'Saati 14:30 gibi yazın.' : entryMomentError(at)) : null;
  const closed = useQuery(async (db) => (at === undefined || !branchId ? null : (await getBackdateWarnings(db, { at, branchId, productIds: [] })).closed), [at, branchId]).data;

  const amount = text.trim() ? parseMoney(text) : 0;
  const valid = amount !== null && amount > 0;
  const tooMuch = !collecting && valid && amount > open;
  const amountError = amount === null || amount < 0 ? 'Geçerli bir tutar yazın.' : tooMuch ? `En fazla ${formatMoney(open)} geri verilebilir.` : null;
  const after = customer.balance + (collecting ? -1 : 1) * (valid ? amount : 0);
  const card = methodGroup(method) === 'card';

  const save = async () => {
    if (!valid || amountError || momentError || busy) return;
    const over = collecting && amount > open;
    if (over && !(await confirm({
      title: open ? 'Tutar borçtan fazla' : 'Müşterinin borcu yok', confirmLabel: 'Kaydet',
      message: `${open ? `Borcu ${formatMoney(open)}. ` : ''}${formatMoney(amount)} alırsanız müşteri ${formatMoney(-after)} alacaklı olur; sonraki veresiyelerinden düşer.${method === 'cash' ? ' Para üstü verdiyseniz yalnızca kasada kalan tutarı yazın.' : ''}`,
    }))) return;
    const input = { customerId: customer.id, amount, method, reference: card ? reference : undefined, note, branchId: branchId ?? undefined, at };
    const result = await run(async (db) => ({ ...(await (collecting ? collectPayment(db, { ...input, allowCredit: over }) : payBack(db, input))), at: at ?? Date.now() }));
    if (result) setSaved({ kind, name: customer.name, amount, method, reference: card ? reference.trim() : null, at: result.at, balance: result.balance });
  };

  if (saved) {
    return (
      <ResultView title={collecting ? 'Tahsilat kaydedildi' : 'Para iadesi kaydedildi'} amount={saved.amount} message={`${saved.name} · ${PAYMENT_LABELS[saved.method]}`}
        highlight={{ label: 'Güncel durum', value: balanceText(saved.balance) }}
        again={{ label: 'Müşteriye dön', icon: 'arrow-back', onPress: () => backToCustomer(customer.id) }}
        view={{ label: 'Bilgi metnini paylaş', onPress: () => void shareText(slipText(saved, businessName)) }} />
    );
  }
  if (!collecting && !open) {
    return <Screen><FormHeader name={customer.name} balance={customer.balance} /><Notice text="Para iadesi yalnızca müşterinin alacağı varken yapılır." /><Button title="Müşteriye dön" onPress={() => backToCustomer(customer.id)} /></Screen>;
  }
  const quick = collecting ? ROUND.filter((v) => v < open).slice(-4) : [];
  return (
    <Screen footer={<Button icon="checkmark" title={`${collecting ? 'Tahsilatı' : 'Para iadesini'} kaydet${valid ? ` · ${formatMoney(amount)}` : ''}`} loading={busy} disabled={!valid || !!amountError || !!momentError} onPress={() => void save()} />}>
      <FormHeader name={customer.name} balance={customer.balance} />
      <MoneyField label={collecting ? 'Alınan tutar' : 'Geri verilen tutar'} value={text} onChangeText={setText} error={amountError} autoFocus={collecting} style={styles.amount} />
      <View style={styles.chips}>
        {open ? <Chip label={`Tamamı ${formatMoney(open)}`} selected={amount === open} onPress={() => setText(moneyToInput(open))} /> : null}
        {quick.map((v) => <Chip key={v} label={formatMoney(v)} selected={amount === v} onPress={() => setText(moneyToInput(v))} />)}
      </View>
      <FieldShell label={collecting ? 'Ödeme yöntemi' : 'Nasıl geri verildi?'}>
        <View style={styles.chips}>{PAYMENT_METHODS.map((m) => <Chip key={m} icon={METHOD_ICONS[m]} label={PAYMENT_LABELS[m]} selected={m === method} onPress={() => setMethod(m)} />)}</View>
      </FieldShell>
      {card ? <Field label="POS slip no (isteğe bağlı)" hint="Gün sonunda POS raporuyla kesin eşleşme sağlar." value={reference} onChangeText={setReference} autoCapitalize="characters" /> : null}
      <BranchField label={collecting ? 'Parayı alan şube' : 'Parayı veren şube'} value={branchId} onChange={setBranch} />
      {valid && !tooMuch ? <BalanceAfter balance={after} /> : null}
      <Field label="Not (isteğe bağlı)" value={note} onChangeText={setNote} multiline />
      <Card>
        <Expander title="Tarih" value={past ? formatDayShort(day) : 'Bugün, şimdi'}>
          <View style={styles.moment}>
            <View style={{ flex: 3 }}><DateField label="Gün" value={day || today} min={addDays(today, -365)} max={today} onChange={(d) => setDay(d === today ? '' : d)} /></View>
            {past ? <View style={{ flex: 2 }}><Field label="Saat" value={time} onChangeText={(t) => setTime(maskTime(t))} placeholder="SS:DD" keyboardType="number-pad" maxLength={5} selectTextOnFocus error={momentError} /></View> : null}
          </View>
        </Expander>
      </Card>
      {past ? <Notice tone="warning" icon="calendar-outline" text={`${formatDay(day)} gününün kasasına yazılır.${closed ? ' O günün gün sonu arşivlenmiş; arşiv değişmez, isterseniz yeni revizyon alabilirsiniz.' : ''}`} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  amount: { fontSize: 22, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  moment: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
});
