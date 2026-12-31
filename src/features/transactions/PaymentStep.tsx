import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { formatMoney, moneyToInput, parseMoney } from '@/lib/numbers';
import { methodGroup, PAYMENT_LABELS, PAYMENT_METHODS, type PaymentMethod } from '@/services/domain';
import type { PaymentInput } from '@/services/sales';
import { colors, radius, spacing } from '@/theme';
import { Button, Card, Chip, ChipRow, Field, Icon, IconButton, InfoRow, MoneyField, Notice, Screen, Segmented, SelectField, Txt, type IconName } from '@/ui';

import { cashSuggestions } from './cart';

export const METHOD_ICONS: Record<PaymentMethod, IconName> = {
  cash: 'cash-outline', credit_card: 'card-outline', debit_card: 'card-outline', transfer: 'swap-horizontal-outline', other: 'ellipsis-horizontal-circle-outline',
};
const OPTIONS = PAYMENT_METHODS.map((value) => ({ value, label: PAYMENT_LABELS[value], icon: METHOD_ICONS[value] }));

interface SplitRow { key: number; method: PaymentMethod; amount: string; reference: string }
export interface PaymentResult { payments: PaymentInput[]; note: string; change: number }

export function PaymentStep({ total, branchName, busy, onSubmit }: { total: number; /** Yalnızca birden çok şube varken */ branchName?: string; busy: boolean; onSubmit: (result: PaymentResult) => void }) {
  const [mode, setMode] = useState<'single' | 'split'>('single');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [received, setReceived] = useState('');
  const [note, setNote] = useState('');
  const [rows, setRows] = useState<SplitRow[]>([
    { key: 1, method: 'cash', amount: '', reference: '' }, { key: 2, method: 'credit_card', amount: '', reference: '' },
  ]);
  const patch = (key: number, change: Partial<SplitRow>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...change } : r)));

  const amounts = rows.map((r) => (r.amount.trim() ? parseMoney(r.amount) : 0));
  const badAmount = amounts.some((a) => a === null || a < 0);
  const remaining = total - amounts.reduce<number>((sum, a) => sum + (a ?? 0), 0);
  const payments: PaymentInput[] = mode === 'single'
    ? [{ method, amount: total, reference: methodGroup(method) === 'card' ? reference : undefined }].filter((p) => p.amount > 0)
    : rows.map((r, i) => ({ method: r.method, amount: amounts[i] ?? 0, reference: methodGroup(r.method) === 'card' ? r.reference : undefined })).filter((p) => p.amount > 0);
  const cashDue = payments.filter((p) => p.method === 'cash').reduce((sum, p) => sum + p.amount, 0);
  const cash = received.trim() ? parseMoney(received) : null;
  const cashInvalid = cashDue > 0 && received.trim() !== '' && (cash === null || cash < cashDue);
  const change = cashDue > 0 && cash !== null && cash > cashDue ? cash - cashDue : 0;
  const ready = !cashInvalid && (mode === 'single' || (!badAmount && remaining === 0));

  return (
    <Screen footer={<Button title={`Satışı tamamla · ${formatMoney(total)}`} icon="checkmark" loading={busy} disabled={!ready} onPress={() => onSubmit({ payments, note, change })} />}>
      <View style={styles.total}><Txt color={colors.textMuted}>Ödenecek tutar{branchName ? ` · ${branchName}` : ''}</Txt><Txt style={styles.totalValue}>{formatMoney(total)}</Txt></View>
      <Segmented options={[{ value: 'single', label: 'Tek yöntem' }, { value: 'split', label: 'Bölünmüş ödeme' }]} value={mode} onChange={setMode} />
      {mode === 'single' ? (
        <View style={styles.methods}>
          {OPTIONS.map((o) => {
            const selected = o.value === method;
            return (
              <Pressable key={o.value} accessibilityRole="radio" accessibilityLabel={o.label} accessibilityState={{ checked: selected }} onPress={() => setMethod(o.value)} style={[styles.method, selected && styles.methodSelected]}>
                <Icon name={o.icon} color={selected ? colors.primary : colors.textMuted} />
                <Txt variant="strong" color={selected ? colors.primary : undefined}>{o.label}</Txt>
              </Pressable>
            );
          })}
        </View>
      ) : (
        <View style={{ gap: spacing.md }}>
          {rows.map((row, index) => (
            <Card key={row.key}>
              <View style={styles.splitRow}>
                <View style={styles.flex}><SelectField label="Yöntem" value={row.method} options={OPTIONS} onChange={(m) => patch(row.key, { method: m })} /></View>
                <View style={styles.flex}><MoneyField label="Tutar" accessibilityLabel={`${index + 1}. ödeme tutarı`} value={row.amount} onChangeText={(amount) => patch(row.key, { amount })} error={amounts[index] === null || amounts[index]! < 0 ? 'Geçersiz tutar' : null} /></View>
                {rows.length > 2 ? <IconButton name="trash-outline" label={`${index + 1}. ödemeyi kaldır`} color={colors.danger} style={{ marginTop: 26 }} onPress={() => setRows((all) => all.filter((r) => r.key !== row.key))} /> : null}
              </View>
              {methodGroup(row.method) === 'card' ? <Field label="POS slip no (isteğe bağlı)" value={row.reference} onChangeText={(text) => patch(row.key, { reference: text })} autoCapitalize="characters" /> : null}
              {remaining > 0 && !badAmount ? <Button kind="ghost" title={`Kalan ${formatMoney(remaining)} buraya yaz`} onPress={() => patch(row.key, { amount: moneyToInput((amounts[index] ?? 0) + remaining) })} /> : null}
            </Card>
          ))}
          <Button kind="secondary" icon="add" title="Ödeme ekle" onPress={() => setRows((all) => [...all, { key: Math.max(...all.map((r) => r.key)) + 1, method: 'debit_card', amount: '', reference: '' }])} />
          {badAmount ? null : remaining === 0 ? <Notice tone="success" icon="checkmark-circle-outline" text="Ödemeler toplamı satış tutarına eşit." />
            : <Notice tone="warning" text={remaining > 0 ? `Dağıtılacak ${formatMoney(remaining)} kaldı.` : `Ödemeler satış tutarını ${formatMoney(-remaining)} aşıyor.`} />}
        </View>
      )}
      {mode === 'single' && methodGroup(method) === 'card' ? <Field label="POS slip no (isteğe bağlı)" hint="Gün sonunda POS raporuyla kesin eşleşme sağlar." value={reference} onChangeText={setReference} autoCapitalize="characters" /> : null}
      {cashDue > 0 ? (
        <Card>
          <MoneyField label={mode === 'split' ? `Alınan nakit (nakit payı ${formatMoney(cashDue)})` : 'Alınan nakit (isteğe bağlı)'} value={received} onChangeText={setReceived}
            error={cashInvalid ? (cash === null ? 'Geçersiz tutar' : `${formatMoney(cashDue - cash)} eksik`) : null} />
          <ChipRow>{cashSuggestions(cashDue).map((v) => <Chip key={v} label={formatMoney(v)} selected={cash === v} onPress={() => setReceived(moneyToInput(v))} />)}</ChipRow>
          {cash !== null && !cashInvalid ? <InfoRow label="Para üstü" value={formatMoney(change)} strong valueStyle={styles.change} /> : null}
        </Card>
      ) : null}
      <Field label="Not (isteğe bağlı)" value={note} onChangeText={setNote} multiline />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  total: { alignItems: 'center', gap: 2 },
  totalValue: { fontSize: 34, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
  methods: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  method: { flexGrow: 1, flexBasis: '45%', minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, backgroundColor: colors.card, borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md },
  methodSelected: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  splitRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
  change: { fontSize: 22, color: colors.primary },
});
