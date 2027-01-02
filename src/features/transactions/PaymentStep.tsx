import { Pressable, StyleSheet, View } from 'react-native';

import { CustomerPicker } from '@/features/customers/CustomerPicker';
import { formatMoney, moneyToInput } from '@/lib/numbers';
import { creditAfter, type CustomerDetail } from '@/services/customers';
import { methodGroup, PAYMENT_LABELS, PAYMENT_METHODS, SALE_PAYMENT_METHODS, type SalePaymentMethod } from '@/services/domain';
import type { PaymentInput } from '@/services/sales';
import { colors, radius, spacing } from '@/theme';
import { Button, Card, Chip, ChipRow, Field, FieldShell, Icon, IconButton, InfoRow, MoneyField, Notice, Screen, Segmented, SelectField, Txt, type IconName } from '@/ui';

import { cashSuggestions } from './cart';
import type { ExpectedSale } from './moment';
import { Expander } from './parts';
import { hasCredit, readPayment, type PaymentDraft, type SplitRow } from './payment';

export const METHOD_ICONS: Record<SalePaymentMethod, IconName> = {
  cash: 'cash-outline', credit_card: 'card-outline', debit_card: 'card-outline', transfer: 'swap-horizontal-outline', other: 'ellipsis-horizontal-circle-outline', credit: 'book-outline',
};
const option = (value: SalePaymentMethod) => ({ value, label: PAYMENT_LABELS[value], icon: METHOD_ICONS[value] });
const OPTIONS = SALE_PAYMENT_METHODS.map(option);
const MONEY_OPTIONS = PAYMENT_METHODS.map(option);

export interface PaymentResult { payments: PaymentInput[]; credit: number; note: string; change: number }

export function PaymentStep({ value, total, branchName, busy, past, expected, customerId, customer, onCustomer, onChange, onSubmit }: {
  value: PaymentDraft;   total: number; /** Yalnızca birden çok şube varken */ branchName?: string; busy: boolean;
  /** Satış geçmişe yazılacaksa */
  past?: { day: string; text: string };
  /** Satış bir POS satırı için giriliyorsa yöntem ve slip numarası hazır gelir */
  expected?: ExpectedSale;
  /** Veresiyede zorunlu, öbür ödemelerde isteğe bağlı */
  customerId: number | null;
  /** Seçili müşterinin güncel bakiyesi ve sınırı; okunana kadar boştur */
  customer: CustomerDetail | null;
  onCustomer: (id: number | null) => void;
  onChange: (value: PaymentDraft) => void; onSubmit: (result: PaymentResult) => void;
}) {
  const { mode, method, reference, received, note, rows, paidNow = '', paidMethod = 'cash' } = value;
  const set = (change: Partial<PaymentDraft>) => onChange({ ...value, ...change });
  const patch = (key: number, change: Partial<SplitRow>) => set({ rows: rows.map((r) => (r.key === key ? { ...r, ...change } : r)) });
  const { payments, credit, taken, paidNowError, amounts, badAmount, remaining, cash, cashDue, cashInvalid, change, valid } = readPayment(value, total, expected);
  const onCredit = mode === 'single' && method === 'credit';
  const ready = valid && (credit === 0 || !!customerId);
  const slip = <Field label="POS slip no (isteğe bağlı)" hint="Gün sonunda POS raporuyla kesin eşleşme sağlar." value={reference} onChangeText={(text) => set({ reference: text })} autoCapitalize="characters" />;
  // Veresiyede ilk iş müşteriyi seçmektir; bölünmüş ödemede yöntem paneli kapanırken ikinci panel açılmaz.
  const picker = <CustomerPicker askFirst={onCredit} value={customerId} onChange={(c) => onCustomer(c?.id ?? null)} />;
  const preview = customer && credit > 0 && !paidNowError ? <DebtPreview customer={customer} credit={credit} /> : null;

  return (
    <Screen footer={<Button title={past ? `${past.day} tarihine kaydet · ${formatMoney(total)}` : `Satışı tamamla · ${formatMoney(total)}`} icon="checkmark" loading={busy} disabled={!ready} onPress={() => onSubmit({ payments, credit, note, change })} />}>
      {past ? <Notice tone="warning" icon="calendar-outline" text={past.text} /> : null}
      <View style={styles.total}><Txt color={colors.textMuted}>Ödenecek tutar{branchName ? ` · ${branchName}` : ''}</Txt><Txt style={styles.totalValue}>{formatMoney(total)}</Txt></View>
      <Segmented options={[{ value: 'single', label: 'Tek yöntem' }, { value: 'split', label: 'Bölünmüş ödeme' }]} value={mode} onChange={(next) => set({ mode: next })} />
      {mode === 'single' ? (
        <View style={styles.methods}>
          {OPTIONS.map((o) => {
            const selected = o.value === method;
            return (
              <Pressable key={o.value} accessibilityRole="radio" accessibilityLabel={o.label} accessibilityState={{ checked: selected }} onPress={() => set({ method: o.value })} style={[styles.method, selected && styles.methodSelected]}>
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
                <View style={styles.flex}><SelectField label="Yöntem" value={row.method} options={row.method === 'credit' || !rows.some((r) => r.method === 'credit') ? OPTIONS : MONEY_OPTIONS} onChange={(m) => patch(row.key, { method: m })} /></View>
                <View style={styles.flex}><MoneyField label="Tutar" accessibilityLabel={`${index + 1}. ödeme tutarı`} value={row.amount} onChangeText={(amount) => patch(row.key, { amount })} error={amounts[index] === null || amounts[index]! < 0 ? 'Geçersiz tutar' : null} /></View>
                {rows.length > 2 ? <IconButton name="trash-outline" label={`${index + 1}. ödemeyi kaldır`} color={colors.danger} style={{ marginTop: 26 }} onPress={() => set({ rows: rows.filter((r) => r.key !== row.key) })} /> : null}
              </View>
              {methodGroup(row.method) === 'card' ? <Field label="POS slip no (isteğe bağlı)" value={row.reference} onChangeText={(text) => patch(row.key, { reference: text })} autoCapitalize="characters" /> : null}
              {remaining > 0 && !badAmount ? <Button kind="ghost" title={`Kalan ${formatMoney(remaining)} buraya yaz`} onPress={() => patch(row.key, { amount: moneyToInput((amounts[index] ?? 0) + remaining) })} /> : null}
            </Card>
          ))}
          <Button kind="secondary" icon="add" title="Ödeme ekle" onPress={() => set({ rows: [...rows, { key: Math.max(...rows.map((r) => r.key)) + 1, method: 'debit_card', amount: '', reference: '' }] })} />
          {badAmount ? null : remaining === 0 ? <Notice tone="success" icon="checkmark-circle-outline" text="Ödemeler toplamı satış tutarına eşit." />
            : <Notice tone="warning" text={remaining > 0 ? `Dağıtılacak ${formatMoney(remaining)} kaldı.` : `Ödemeler satış tutarını ${formatMoney(-remaining)} aşıyor.`} />}
        </View>
      )}
      {onCredit ? (
        <Card>
          {picker}
          <MoneyField label="Şimdi alınan (isteğe bağlı)" value={paidNow} onChangeText={(text) => set({ paidNow: text })} error={paidNowError} />
          {taken > 0 ? (
            <>
              <FieldShell label="Nasıl alındı">
                <View style={styles.chips}>{PAYMENT_METHODS.map((m) => <Chip key={m} label={PAYMENT_LABELS[m]} selected={paidMethod === m} onPress={() => set({ paidMethod: m })} />)}</View>
              </FieldShell>
              {methodGroup(paidMethod) === 'card' ? slip : null}
            </>
          ) : null}
          {paidNowError ? null : <InfoRow label="Deftere yazılacak" value={formatMoney(credit)} />}
          {preview}
          {total > 0 && taken === total ? <Txt variant="small">Tutarın tamamı alındığı için borç yazılmaz.</Txt> : null}
        </Card>
      ) : mode === 'split' && rows.some((r) => r.method === 'credit') ? <Card>{picker}{preview}</Card> : null}
      {credit > 0 && !customerId ? <Txt variant="small" color={colors.warningText} accessibilityLiveRegion="polite">Veresiye yazmak için müşteri seçin.</Txt> : null}
      {mode === 'single' && methodGroup(method) === 'card' ? slip : null}
      {cashDue > 0 ? (
        <Card>
          <MoneyField label={mode === 'split' ? `Alınan nakit (nakit payı ${formatMoney(cashDue)})` : 'Alınan nakit (isteğe bağlı)'} value={received} onChangeText={(text) => set({ received: text })}
            error={cashInvalid ? (cash === null ? 'Geçersiz tutar' : `${formatMoney(cashDue - cash)} eksik`) : null} />
          <ChipRow>{cashSuggestions(cashDue).map((v) => <Chip key={v} label={formatMoney(v)} selected={cash === v} onPress={() => set({ received: moneyToInput(v) })} />)}</ChipRow>
          {cash !== null && !cashInvalid ? <InfoRow label="Para üstü" value={formatMoney(change)} strong valueStyle={styles.change} /> : null}
        </Card>
      ) : null}
      {hasCredit(value) ? null : (
        <Card style={styles.customer}>
          <Expander title="Müşteri (isteğe bağlı)" value={customer?.name} initiallyOpen={customerId !== null}>{picker}</Expander>
        </Card>
      )}
      <Field label="Not (isteğe bağlı)" value={note} onChangeText={(text) => set({ note: text })} multiline />
    </Screen>
  );
}

/** Veresiye yazılınca borcun ne olacağı; şu anki bakiye müşteri alanında yazar. */
function DebtPreview({ customer, credit }: { customer: CustomerDetail; credit: number }) {
  const { balance, overLimit } = creditAfter(customer, credit);
  return (
    <View>
      <InfoRow label={balance < 0 ? 'Bu satıştan sonra alacağı' : 'Bu satıştan sonra borcu'} value={formatMoney(Math.abs(balance))} strong color={overLimit ? colors.danger : undefined} />
      {overLimit ? <Notice tone="warning" text={`Veresiye sınırı ${formatMoney(customer.credit_limit!)}. Bu satışla sınır ${formatMoney(overLimit)} aşılır.`} /> : null}
    </View>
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
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  customer: { paddingVertical: spacing.sm },
  change: { fontSize: 22, color: colors.primary },
});
