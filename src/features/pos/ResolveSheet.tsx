import { useRouter } from 'expo-router';
import { useState } from 'react';
import { FlatList, ScrollView, StyleSheet, View } from 'react-native';

import { toDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { searchKey } from '@/lib/text';
import { METHOD_GROUP_LABELS } from '@/services/domain';
import { earliestSaleDay } from '@/services/sales';
import { colors, radius, spacing } from '@/theme';
import { saleLinkParams } from '@/features/transactions/moment';
import { Badge, Button, Chip, Divider, Field, ListRow, Notice, SearchBar, Sheet, toast, Txt, useAction, useBranches } from '@/ui';

import type { MatchStatus, Unit } from './engine';
import { formatMinutes } from './parse';
import { explainRecord, linkRecord, reasonLabel, REASONS, undoRecord, type DayDetail, type MatchRecord, type PosTransaction, type Reason } from './service';

export const STATUS: Record<MatchStatus, { label: string; tone: 'success' | 'warning' | 'danger' }> = {
  matched: { label: 'Eşleşti', tone: 'success' },
  amount_diff: { label: 'Tutar farklı', tone: 'danger' },
  missing_in_app: { label: 'Uygulamada yok', tone: 'danger' },
  missing_in_pos: { label: 'POS’ta yok', tone: 'danger' },
  manual_review: { label: 'Kontrol gerekli', tone: 'warning' },
};
const KINDS: Record<Unit['kind'], string> = {
  sale: 'Satış', cancel: 'Satış iptali', return: 'İade', collection: 'Veresiye tahsilatı', collection_cancel: 'Tahsilat iptali', payback: 'Müşteriye para iadesi', payback_cancel: 'Para iadesi iptali',
};

export const txText = (tx: PosTransaction) =>
  [tx.minutes === null ? 'Saat yok' : formatMinutes(tx.minutes), tx.group ? METHOD_GROUP_LABELS[tx.group] : 'Yöntemi belirsiz', tx.number ? `No ${tx.number}` : null].filter(Boolean).join(' · ');
export const unitText = (unit: Unit, withKind = true) =>
  [formatMinutes(unit.minutes), unit.group ? METHOD_GROUP_LABELS[unit.group] : 'Tüm ödemeler', unit.shape === 'part' ? 'tek çekim' : null, unit.saleNumber ?? (withKind ? KINDS[unit.kind] : null), unit.saleId === null || unit.group === 'credit' ? unit.customerName : null].filter(Boolean).join(' · ');

export function ReasonForm({ initialReason = null, initialNotes = '', busy, submitLabel, optional, onSubmit }: {
  initialReason?: Reason | null; initialNotes?: string | null; busy: boolean; submitLabel: string; optional?: boolean; onSubmit: (reason: Reason | null, notes: string) => void;
}) {
  const [reason, setReason] = useState<Reason | null>(initialReason);
  const [notes, setNotes] = useState(initialNotes ?? '');
  return (
    <View style={styles.form}>
      <View style={styles.reasons}>
        {REASONS.map((r) => <Chip key={r.value} label={r.label} selected={reason === r.value} onPress={() => setReason(reason === r.value ? null : r.value)} />)}
      </View>
      <Field label="Açıklama" value={notes} onChangeText={setNotes} multiline maxLength={500} />
      <Button title={submitLabel} loading={busy} disabled={!reason && !optional} onPress={() => onSubmit(reason, notes)} />
    </View>
  );
}

/** Tek kaydın iki tarafı ve kullanıcının verebileceği kararlar */
export function ResolveSheet({ record, detail, onClose }: { record: MatchRecord | null; detail: DayDetail; onClose: () => void }) {
  if (!record) return null;
  return <Content key={record.id} record={record} detail={detail} onClose={onClose} />;
}

function Content({ record, detail, onClose }: { record: MatchRecord; detail: DayDetail; onClose: () => void }) {
  const router = useRouter();
  const { busy, run } = useAction();
  const [mode, setMode] = useState<'main' | 'pick' | 'explain'>('main');
  const [search, setSearch] = useState('');
  const { tx, unit, status, confirmed } = record;
  const branches = useBranches();
  const missing = tx && tx.amount > 0 && status === 'missing_in_app' && !confirmed && detail.day <= toDay() ? tx : null;
  const blocked = !missing || !branches ? null : detail.day < earliestSaleDay() ? '1 yıldan eski kayıt eklenemez.'
    : !branches.branches.some((b) => b.id === detail.branchId) ? 'Bu şube kapalı. Kayıt eklemek için önce şubeyi açın.' : null;
  const addSale = (row: PosTransaction) => {
    onClose();
    router.push({ pathname: '/sale/new', params: saleLinkParams({ ...row, day: detail.day, branchId: detail.branchId }) });
  };

  const addCollection = () => {
    onClose();
    router.push({ pathname: '/pos/collect', params: { record: record.id, day: detail.day, branch: detail.branchId } });
  };

  const link = async (target: Unit) => {
    const done = await run(async (db) => { await linkRecord(db, record.id, target.key); return true; });
    if (!done) return;
    toast('Kayıtlar eşleştirildi');
    onClose();
  };
  const explain = async (reason: Reason | null, notes: string) => {
    if (!reason) return;
    const done = await run(async (db) => { await explainRecord(db, record.id, reason, notes); return true; });
    if (!done) return;
    toast('Açıklama kaydedildi');
    onClose();
  };
  const undo = async () => {
    const done = await run(async (db) => { await undoRecord(db, record.id); return true; });
    if (!done) return;
    toast('Karar geri alındı');
    onClose();
  };

  if (mode === 'pick' && tx) {
    const heldBy = (u: Unit) => detail.records.find((r) => r.id !== record.id && r.tx && r.unit?.atoms.some((a) => u.atoms.includes(a)));
    const key = searchKey(search);
    const options = detail.units.filter((u) => !heldBy(u)?.confirmed && (!key || searchKey(`${unitText(u)} ${formatMoney(u.amount, false)}`).includes(key)))
      .sort((a, b) => Math.abs(a.amount - tx.amount) - Math.abs(b.amount - tx.amount) || Math.abs(a.minutes - (tx.minutes ?? a.minutes)) - Math.abs(b.minutes - (tx.minutes ?? b.minutes)));
    return (
      <Sheet visible onClose={onClose} title="Uygulama kaydı seç" full>
        <Side label="POS" text={txText(tx)} amount={tx.amount} />
        <SearchBar value={search} onChangeText={setSearch} placeholder="Tutar, satış no veya müşteri ara" />
        <FlatList data={options} keyExtractor={(u) => u.key} ItemSeparatorComponent={Divider} keyboardShouldPersistTaps="handled" style={styles.flex}
          ListEmptyComponent={<Txt color={colors.textMuted} style={styles.none}>{key ? 'Sonuç yok' : 'Bu günde seçilebilecek kayıt yok'}</Txt>}
          renderItem={({ item }) => (
            <ListRow title={`${KINDS[item.kind]} · ${formatMoney(item.amount)}`} subtitle={`${unitText(item, false)}${heldBy(item) ? '\nBaşka POS satırıyla otomatik eşleşmiş' : ''}`}
              right={item.amount === tx.amount ? <View><Badge label="Aynı tutar" tone="success" /></View> : undefined} chevron onPress={busy ? undefined : () => void link(item)} />
          )} />
        <Button kind="ghost" title="Geri" onPress={() => setMode('main')} />
      </Sheet>
    );
  }
  if (mode === 'explain') {
    return (
      <Sheet visible onClose={onClose} title={status === 'amount_diff' ? 'Tutar farkının nedeni' : 'Karşılığı neden yok?'}>
        <ReasonForm busy={busy} submitLabel="Kaydet" onSubmit={(reason, notes) => void explain(reason, notes)} />
        <Button kind="ghost" title="Geri" onPress={() => setMode('main')} />
      </Sheet>
    );
  }
  return (
    <Sheet visible onClose={onClose} title={confirmed && status === 'matched' ? 'Eşleşti (onaylandı)' : STATUS[status].label}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.form}>
        {tx ? <Side label="POS" text={txText(tx)} amount={tx.amount} /> : null}
        {unit ? <Side label={KINDS[unit.kind]} text={unitText(unit, false)} amount={unit.amount} /> : null}
        {status === 'amount_diff' ? <Txt variant="strong" color={colors.danger}>Fark {formatMoney(record.difference)}</Txt> : null}
        {record.reason || record.notes ? <Notice tone="neutral" icon="chatbubble-outline" text={[reasonLabel(record.reason), record.notes].filter(Boolean).join(': ')} /> : null}
        {status === 'manual_review' ? (
          <View>
            <Txt variant="strong">{record.candidates.length > 1 ? `${record.candidates.length} olası kayıt var, doğru olanı seçin` : 'Olası kayıt, doğruysa seçin'}</Txt>
            {record.candidates.slice(0, 20).map((c, i) => (
              <View key={c.key}>
                {i ? <Divider /> : null}
                <ListRow icon="receipt-outline" title={`${KINDS[c.kind]} · ${formatMoney(c.amount)}`} subtitle={unitText(c, false)} onPress={busy ? undefined : () => void link(c)}
                  right={<View><Badge label="Eşleştir" tone="primary" /></View>} />
              </View>
            ))}
            {record.candidates.length > 20 ? <Txt variant="small">En yakın 20 kayıt gösteriliyor. Kalan {record.candidates.length - 20} kayıt “Başka kayıt seç” listesinde.</Txt> : null}
          </View>
        ) : null}
        {blocked ? <Txt variant="small">{blocked}</Txt> : missing ? <Txt variant="small">{missing.group === 'credit' ? 'Satışı girmeyi unuttuysanız ekleyin' : 'Satışı ya da veresiye tahsilatını girmeyi unuttuysanız ekleyin'}; bilgiler bu satırdan hazır gelir. {missing.minutes === null && !missing.number ? 'Raporda saat olmadığı için kaydettikten sonra eşleşmeyi burada onaylarsınız.' : 'Kaydedince bu satırla eşleşir.'}</Txt> : null}
        {status === 'missing_in_pos' && !confirmed ? <Txt variant="small">Bu kaydın POS satırı listedeyse o satırı açıp bu kaydı seçin.</Txt> : null}
      </ScrollView>
      {confirmed ? <Button kind="secondary" icon="arrow-undo-outline" title="Kararı geri al" loading={busy} onPress={() => void undo()} /> : (
        <>
          {missing && branches && !blocked ? <Button icon="add" title="Satışı ekle" onPress={() => addSale(missing)} /> : null}
          {missing && missing.group !== 'credit' && branches && !blocked ? <Button kind="secondary" icon="book-outline" title="Veresiye tahsilatı olarak ekle" onPress={addCollection} /> : null}
          {tx ? <Button kind="secondary" title={unit || record.candidates.length ? 'Başka kayıt seç' : 'Uygulama kaydı seç'} onPress={() => setMode('pick')} /> : null}
          <Button kind={tx ? 'ghost' : 'secondary'} title={status === 'matched' || status === 'manual_review' ? 'Uygulamada karşılığı yok' : 'Nedenini yaz ve kapat'} onPress={() => setMode('explain')} />
        </>
      )}
      {unit?.saleId === null && unit.customerId ? <Button kind="ghost" icon="person-outline" title="Müşteri hesabını aç" onPress={() => { onClose(); router.push(`/customer/${unit.customerId!}`); }} /> : null}
      {unit?.saleId ? <Button kind="ghost" icon="open-outline" title="Satış kaydını aç" onPress={() => { onClose(); router.push(`/sale/${unit.saleId}`); }} /> : null}
    </Sheet>
  );
}

const Side = ({ label, text, amount }: { label: string; text: string; amount: number }) => (
  <View style={styles.side}>
    <View style={styles.flex}>
      <Txt variant="small">{label}</Txt>
      <Txt>{text}</Txt>
    </View>
    <Txt variant="heading">{formatMoney(amount)}</Txt>
  </View>
);

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  form: { gap: spacing.md },
  reasons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  side: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.background, borderRadius: radius.md, padding: spacing.md },
  none: { textAlign: 'center', padding: spacing.xl },
});
