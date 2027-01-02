import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';

import type { MatchStatus } from '@/features/pos/engine';
import { ReasonForm, ResolveSheet, STATUS, txText, unitText } from '@/features/pos/ResolveSheet';
import { deleteReport, getDayDetail, linkMany, reasonLabel, saveDayNote, type DayDetail, type MatchRecord, type PosReport } from '@/features/pos/service';
import { formatDay, isDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { colors, spacing, toneColors } from '@/theme';
import {
  Badge, BranchField, Button, Card, Chip, ChipRow, confirm, Divider, EmptyState, ErrorState, Icon, IconButton, ListRow, Loading, Notice, Screen, Section, Sheet, toast,
  Txt, useAction, useBranches, useQuery,
} from '@/ui';

export default function PosDayScreen() {
  const { day, branch } = useLocalSearchParams<{ day: string; branch?: string }>();
  const branches = useBranches();
  const [chosen, setChosen] = useState<number | null>(Number(branch) || null);
  const branchId = chosen ?? branches?.activeId ?? null;
  const router = useRouter();
  const valid = isDay(day);
  const { data, error, loading, refresh } = useQuery(async (db) => (valid && branchId ? getDayDetail(db, day, branchId) : null), [day, branchId]);
  // Şube bilgisi gelmeden "rapor yok" yazılmasın
  const waiting = valid && !branchId;
  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: valid ? formatDay(day) : 'Eşleştirme' }} />
      {branches?.multi ? <View style={styles.branch}><BranchField value={branchId} onChange={setChosen} /></View> : null}
      {(loading || waiting) && !data ? <Loading /> : error && !data ? <ErrorState message={error} onRetry={() => void refresh()} /> : data ? <Detail key={`${data.day}-${data.branchId}`} detail={data} /> : (
        <EmptyState icon="git-compare-outline" title={valid ? (branches?.multi ? 'Bu şubenin o güne ait raporu yok' : 'Bu günün raporu yok') : 'Geçersiz tarih'} message={valid ? 'Karşılaştırmak için POS veya kasa raporu ekleyin.' : undefined}
          action={{ label: 'Dosya aktar', onPress: () => router.push(`/pos/import?branch=${branchId}`) }} />
      )}
    </Screen>
  );
}

type Filter = 'open' | 'all' | MatchStatus;
const isOpen = (r: MatchRecord) => !r.confirmed && r.status !== 'matched';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'open', label: 'Bekleyen' }, { value: 'all', label: 'Tümü' }, { value: 'matched', label: 'Eşleşti' }, { value: 'amount_diff', label: 'Tutar farklı' },
  { value: 'missing_in_app', label: 'Uygulamada yok' }, { value: 'missing_in_pos', label: 'POS’ta yok' }, { value: 'manual_review', label: 'Kontrol gerekli' },
];

function Detail({ detail }: { detail: DayDetail }) {
  const { busy, run } = useAction();
  const [chosen, setChosen] = useState<Filter | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const { counts, records } = detail;
  const count = (f: Filter) => (f === 'open' ? counts.unresolved : f === 'all' ? records.length : counts[f]);
  // Seçili süzgeç boşalırsa (son kayıt çözülünce) boş liste yerine varsayılana dön
  const filter = chosen && (count(chosen) || chosen === 'all') ? chosen : counts.unresolved ? 'open' : 'all';
  const shown = records.filter((r) => (filter === 'open' ? isOpen(r) : filter === 'all' || r.status === filter));

  const approve = async () => {
    const pairs = detail.suggestions;
    const ok = await confirm({ title: `${pairs.length} kayıt eşleştirilsin mi?`, message: 'Tutarı aynı, saati en çok 10 dakika farklı olan ve başka uygun adayı bulunmayan satırlar eşleştirilir.', confirmLabel: 'Eşleştir' });
    if (!ok) return;
    const done = await run((db) => linkMany(db, pairs));
    if (done) toast(`${done} kayıt eşleştirildi`);
  };

  return (
    <>
      <FlatList data={shown} keyExtractor={(r) => String(r.id)} contentContainerStyle={styles.list}
        ListHeaderComponent={(
          <View style={styles.header}>
            <Summary detail={detail} />
            {detail.mixedTypes ? <Notice tone="warning" text="Bu günde hem kasa hem POS raporu var. Kart tutarı toplamda bir kez sayıldı. Kartlı satışlar iki raporda da varsa listede çift satır görünür; bunu önlemek için raporlardan birini silin." /> : null}
            <Reports detail={detail} />
            {detail.hasTransactions ? (
              <>
                <Card style={styles.counts}>
                  <Count label="Eşleşen" value={counts.matched} color={toneColors.success.fg} />
                  <Count label="Tutar farklı" value={counts.amount_diff} color={colors.danger} />
                  <Count label="Eşleşmeyen" value={counts.missing_in_app + counts.missing_in_pos} color={colors.danger} />
                  <Count label="Kontrol" value={counts.manual_review} color={toneColors.warning.fg} />
                </Card>
                {detail.unlinked.count ? (
                  <Notice text={`${detail.unlinked.count} uygulama kaydının (${formatMoney(detail.unlinked.total)}) POS satırı bulunamadı. Bu günde yalnızca toplam içeren bir rapor da olduğu için bunlar “POS’ta yok” sayılmadı.`} />
                ) : null}
                {detail.suggestions.length ? (
                  <Button kind="secondary" icon="checkmark-done-outline" title={`Saati uyan ${detail.suggestions.length} kaydı eşleştir`} loading={busy} onPress={() => void approve()} />
                ) : null}
                <ChipRow>
                  {FILTERS.filter((f) => f.value === 'all' || count(f.value)).map((f) => (
                    <Chip key={f.value} label={`${f.label} (${count(f.value)})`} selected={filter === f.value} onPress={() => setChosen(f.value)} />
                  ))}
                </ChipRow>
              </>
            ) : (
              <Notice text="Raporda tek tek işlem yok. Yalnızca toplam ve ödeme yöntemi karşılaştırıldı; satış veya ürün bazında doğrulama yapılmadı." />
            )}
          </View>
        )}
        ListEmptyComponent={detail.hasTransactions ? <Txt color={colors.textMuted} style={styles.none}>Kayıt yok</Txt> : undefined}
        renderItem={({ item }) => <RecordCard record={item} onPress={() => setSelected(item.id)} />} />
      <ResolveSheet record={records.find((r) => r.id === selected) ?? null} detail={detail} onClose={() => setSelected(null)} />
    </>
  );
}

const Count = ({ label, value, color }: { label: string; value: number; color: string }) => (
  <View style={styles.count}>
    <Txt variant="value" color={value ? color : colors.textMuted}>{value}</Txt>
    <Txt variant="small" numberOfLines={1} adjustsFontSizeToFit>{label}</Txt>
  </View>
);

function Summary({ detail }: { detail: DayDetail }) {
  const { busy, run } = useAction();
  const [editing, setEditing] = useState(false);
  const { pos, app, difference, coversAll, unknownMethod } = detail;
  const entries = detail.units.filter((u) => u.shape === 'group' && u.saleId === null && (coversAll || u.group === 'card'));
  const sum = (kind: string) => entries.filter((u) => u.kind.startsWith(kind)).reduce((n, u) => n + u.amount, 0);
  const [collected, paidBack] = [sum('collection'), -sum('payback')];
  const note = [reasonLabel(detail.differenceReason), detail.differenceNotes].filter(Boolean).join(': ');
  const rows = [
    ...(coversAll ? [
      { label: 'Nakit', pos: pos.cash, app: app.cash }, { label: 'Kart', pos: pos.card, app: app.card }, { label: 'Diğer', pos: pos.other, app: app.other },
      ...(pos.credit ? [{ label: 'Veresiye', pos: pos.credit, app: app.credit }] : []),
    ].filter((r) => r.pos || r.app) : []),
  ];
  const save = async (reason: Parameters<typeof saveDayNote>[3], notes: string) => {
    const done = await run(async (db) => { await saveDayNote(db, detail.day, detail.branchId, reason, notes); return true; });
    if (!done) return;
    toast('Açıklama kaydedildi');
    setEditing(false);
  };
  return (
    <Card>
      <Line cells={['', coversAll ? 'Rapor' : 'POS', 'Uygulama', 'Fark']} head />
      {rows.map((r) => <Line key={r.label} cells={[r.label, formatMoney(r.pos, false), formatMoney(r.app, false), unknownMethod ? '—' : formatMoney(r.pos - r.app, false)]} />)}
      {unknownMethod ? <Line cells={['Belirsiz', formatMoney(unknownMethod, false), '', '']} /> : null}
      {rows.length ? <Divider /> : null}
      <Line cells={[coversAll ? 'Toplam' : 'Kart', formatMoney(coversAll ? pos.total : pos.card, false), formatMoney(app.total, false), formatMoney(difference, false)]} strong color={difference ? colors.danger : toneColors.success.fg} />
      {coversAll ? null : <Txt variant="small">POS raporu yalnızca kartlı ödemelerle karşılaştırılır.</Txt>}
      {collected ? <Txt variant="small">Uygulama tutarına {formatMoney(collected)} veresiye tahsilatı dahildir{paidBack ? `, müşterilere geri verilen ${formatMoney(paidBack)} düşülmüştür` : ''}.</Txt> : paidBack ? <Txt variant="small">Müşterilere geri verilen {formatMoney(paidBack)} uygulama tutarından düşülmüştür.</Txt> : null}
      {detail.creditLeftOut ? <Txt variant="small">{formatMoney(detail.creditLeftOut)} veresiye satış raporda ayrı listelenmediği için farka katılmadı.</Txt> : null}
      {unknownMethod ? <Txt variant="small">Raporda ödeme yöntemi belli olmayan tutar olduğu için yöntem bazında fark hesaplanmadı.</Txt> : null}
      {note ? <Notice tone="neutral" icon="chatbubble-outline" text={note} /> : null}
      {difference || note ? <Button kind="secondary" title={note ? 'Fark açıklamasını düzenle' : 'Farkı açıkla'} onPress={() => setEditing(true)} /> : null}
      {editing ? (
        <Sheet visible onClose={() => setEditing(false)} title={difference ? `Fark ${formatMoney(difference)}` : 'Fark açıklaması'}>
          <ReasonForm initialReason={detail.differenceReason} initialNotes={detail.differenceNotes} busy={busy} submitLabel="Kaydet" optional onSubmit={(reason, notes) => void save(reason, notes)} />
        </Sheet>
      ) : null}
    </Card>
  );
}

const Line = ({ cells, head, strong, color }: { cells: string[]; head?: boolean; strong?: boolean; color?: string }) => (
  <View style={styles.line}>
    {cells.map((text, i) => (
      <Txt key={i} variant={head ? 'small' : strong || i === 3 ? 'strong' : 'body'} color={i === 3 ? color : undefined} numberOfLines={1} adjustsFontSizeToFit
        style={[i ? styles.number : styles.name]}>{text}</Txt>
    ))}
  </View>
);

const reportTitle = (r: PosReport) => (r.report_type === 'pos' ? 'POS raporu' : 'Kasa raporu');
function Reports({ detail }: { detail: DayDetail }) {
  const router = useRouter();
  const { run } = useAction();
  const remove = async (report: PosReport) => {
    const last = detail.reports.length === 1;
    const ok = await confirm({
      title: 'Rapor silinsin mi?', destructive: true, confirmLabel: 'Sil',
      message: `${reportTitle(report)} (${formatMoney(report.total_amount)}) ve onunla yapılan eşleştirmeler silinir. Satış kayıtlarınız değişmez.`,
    });
    if (!ok) return;
    const done = await run(async (db) => { await deleteReport(db, report.id); return true; });
    if (!done) return;
    toast('Rapor silindi');
    if (last && router.canGoBack()) router.back();
  };
  return (
    <Section title={detail.reports.length > 1 ? `Raporlar (${detail.reports.length})` : 'Rapor'} action={{ label: 'Rapor ekle', onPress: () => router.push(`/pos/import?branch=${detail.branchId}`) }}>
      <Card>
        {detail.reports.map((r, i) => (
          <View key={r.id}>
            {i ? <Divider /> : null}
            <ListRow icon={r.source === 'manual' ? 'create-outline' : 'document-text-outline'} title={reportTitle(r)} value={formatMoney(r.total_amount)}
              subtitle={[
                r.source === 'manual' ? 'Elle girildi' : r.imported_file, r.transaction_count ? `${r.transaction_count} işlem` : null,
                r.refund_amount ? `iade ${formatMoney(r.refund_amount)}` : null, r.notes,
              ].filter(Boolean).join(' · ')}
              right={<IconButton name="trash-outline" label={`${reportTitle(r)} sil`} color={colors.danger} onPress={() => void remove(r)} />} />
          </View>
        ))}
      </Card>
    </Section>
  );
}

function RecordCard({ record, onPress }: { record: MatchRecord; onPress: () => void }) {
  const { tx, unit, candidates, status } = record;
  const closed = record.confirmed && status !== 'matched';
  const badge = STATUS[status];
  return (
    <Card onPress={onPress} style={styles.record} accessibilityLabel={`${badge.label}, ${formatMoney(tx?.amount ?? unit?.amount ?? 0)}`}>
      <View style={styles.badges}>
        <Badge label={badge.label} tone={closed ? 'neutral' : badge.tone} />
        {status === 'amount_diff' ? <Badge label={`Fark ${formatMoney(record.difference)}`} tone={closed ? 'neutral' : 'danger'} /> : null}
        {record.confirmed ? <Badge label={status === 'matched' ? 'Onaylandı' : reasonLabel(record.reason) ?? 'Kapatıldı'} tone="neutral" /> : null}
        <View style={styles.flex} />
        <Icon name="chevron-forward" size={18} color={colors.textMuted} />
      </View>
      {tx ? <Side label="POS" text={txText(tx)} amount={tx.amount} /> : null}
      {unit ? <Side label="Uygulama" text={unitText(unit)} amount={unit.amount} /> : null}
      {!unit && candidates.length ? <Txt variant="small">{candidates.length === 1 ? `Aday: ${unitText(candidates[0])}` : `${candidates.length} olası kayıt`}</Txt> : null}
    </Card>
  );
}
const Side = ({ label, text, amount }: { label: string; text: string; amount: number }) => (
  <View style={styles.side}>
    <View style={styles.flex}>
      <Txt variant="small">{label}</Txt>
      <Txt numberOfLines={2}>{text}</Txt>
    </View>
    <Txt variant="strong">{formatMoney(amount)}</Txt>
  </View>
);

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { padding: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md },
  branch: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  header: { gap: spacing.lg },
  none: { textAlign: 'center', padding: spacing.xl },
  counts: { flexDirection: 'row', gap: spacing.xs, paddingHorizontal: spacing.sm },
  count: { flex: 1, alignItems: 'center' },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 26 },
  name: { flex: 0.8 },
  number: { flex: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  record: { padding: 14, gap: 6 },
  badges: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  side: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
});
