import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { formatDateTime, formatDay, toDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { cancelEntry, ledgerTitle, type LedgerRow } from '@/services/customers';
import { PAYMENT_LABELS } from '@/services/domain';
import { spacing } from '@/theme';
import { Button, Chip, Field, InfoRow, Notice, Sheet, toast, Txt, useAction } from '@/ui';

import { shareText } from './contact';
import { balanceText } from './labels';
import { slipText } from './messages';

const REASONS = ['Yanlış tutar', 'Yanlış müşteri', 'İki kez yazıldı'];

/** Satış dışındaki defter kaydının ayrıntısı ve iptali */
export function EntrySheet({ row, name, businessName, multi, canCancel, onClose }: { row: LedgerRow; name: string; businessName: string; multi: boolean; canCancel: boolean; onClose: () => void }) {
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const { busy, run } = useAction();
  const title = ledgerTitle(row);
  const reversal = row.kind.endsWith('_cancel');
  const amount = formatMoney(Math.abs(row.amount));
  const money = row.kind === 'collection' || row.kind === 'payback' ? row.kind : null;
  const cancel = async () => {
    const result = await run((db) => cancelEntry(db, row.ref_id, reason));
    if (!result) return;
    toast(`Kayıt iptal edildi. ${balanceText(result.balance)}.`);
    onClose();
  };
  return (
    <Sheet visible onClose={onClose} title={cancelling ? `${title}: iptal` : title}>
      <ScrollView style={styles.scroll} contentContainerStyle={{ gap: spacing.md }} keyboardShouldPersistTaps="handled">
        {cancelling ? (
          <>
            <Txt>{amount} {row.amount < 0 ? 'müşterinin borcuna geri eklenir' : 'müşterinin borcundan düşülür'}. Kayıt silinmez, hareketlerde iptal olarak kalır.{row.day === toDay() ? '' : ` İptal bugüne yazılır; ${formatDay(row.day)} rakamları değişmez.`}</Txt>
            <View style={styles.chips}>{REASONS.map((r) => <Chip key={r} label={r} selected={r === reason} onPress={() => setReason(r)} />)}</View>
            <Field label="İptal nedeni (isteğe bağlı)" value={reason} onChangeText={setReason} />
            <Button kind="danger" title="Kaydı iptal et" loading={busy} onPress={() => void cancel()} />
            <Button kind="ghost" title="Vazgeç" onPress={() => setCancelling(false)} />
          </>
        ) : (
          <>
            <View>
              <InfoRow strong label={row.amount < 0 ? 'Borçtan düşen' : 'Borca eklenen'} value={amount} />
              {row.kind === 'opening' ? <InfoRow label="Borcun tarihi" value={formatDay(row.day)} /> : <InfoRow label="Zaman" value={formatDateTime(row.at)} />}
              {row.payment_method ? <InfoRow label="Yöntem" value={PAYMENT_LABELS[row.payment_method]} /> : null}
              {row.payment_reference ? <InfoRow label="POS slip no" value={row.payment_reference} /> : null}
              {multi ? <InfoRow label="Şube" value={row.branch_name} /> : null}
              {row.note ? <InfoRow label={reversal ? 'İptal nedeni' : row.kind === 'correction' ? 'Neden' : 'Not'} value={row.note} /> : null}
              <InfoRow label="Bu kayıttan sonra" value={balanceText(row.balance)} />
            </View>
            {row.cancelled ? <Notice tone="danger" icon="close-circle-outline" text="Bu kayıt sonradan iptal edildi." /> : null}
            {money && !row.cancelled ? (
              <Button kind="secondary" icon="share-outline" title="Bilgi metnini paylaş"
                onPress={() => void shareText(slipText({ kind: money, name, amount: Math.abs(row.amount), method: row.payment_method!, reference: row.payment_reference, at: row.at, balance: row.balance }, businessName))} />
            ) : null}
            {canCancel && !reversal && !row.cancelled ? <Button kind="danger" icon="close-circle-outline" title="Kaydı iptal et" onPress={() => setCancelling(true)} /> : null}
          </>
        )}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
