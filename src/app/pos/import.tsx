import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';

import {
  bestTable, cellText, columnNames, detectLayout, FIELD_LABELS, FIELDS, formatMinutes, guessMapping, guessType, parseRows,
  type FieldKey, type Layout, type PosRow, type ReportType, type SkippedRow,
} from '@/features/pos/parse';
import { pickReportFile, type PickedFile } from '@/features/pos/pickFile';
import { countDuplicates, importTransactions, type ImportResult } from '@/features/pos/service';
import { formatDay, formatDayShort, toDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { isCreditText, METHOD_GROUP_LABELS } from '@/services/domain';
import { colors, spacing } from '@/theme';
import {
  Badge, BranchField, Button, Card, DateField, Divider, EmptyState, InfoRow, ListRow, Notice, Screen, Section, Segmented, SelectField, Sheet, SwitchRow, toast, Txt, useAction, useBranches, useQuery,
} from '@/ui';

const TYPES: { value: ReportType; label: string }[] = [{ value: 'pos', label: 'POS (yalnız kart)' }, { value: 'register', label: 'Kasa (tüm ödemeler)' }];

export default function ImportScreen() {
  const { busy, run } = useAction();
  const [file, setFile] = useState<{ key: number; data: PickedFile } | null>(null);
  const [result, setResult] = useState<(ImportResult & { failed: number; branchId?: number }) | null>(null);

  const pick = async () => {
    const data = await run(async () => pickReportFile());
    if (data) setFile((f) => ({ key: (f?.key ?? 0) + 1, data }));
  };
  if (result) return <ResultView result={result} onMore={() => { setResult(null); setFile(null); }} />;
  if (file) return <ImportForm key={file.key} file={file.data} picking={busy} onPick={() => void pick()} onDone={setResult} />;
  return (
    <Screen>
      <Stack.Screen options={{ title: 'Dosya aktar' }} />
      <EmptyState icon="document-text-outline" title="POS veya kasa raporunu seçin" message="Excel (.xlsx) ya da CSV dosyası. Sütunlar otomatik tanınır, aktarmadan önce kontrol edersiniz." />
      <Button icon="folder-open-outline" title="Dosya seç" loading={busy} onPress={() => void pick()} />
      <Notice text="Aynı dosyayı yeniden aktarırsanız yalnızca yeni işlemler eklenir." />
    </Screen>
  );
}

function ImportForm({ file, picking, onPick, onDone }: { file: PickedFile; picking: boolean; onPick: () => void; onDone: (result: ImportResult & { failed: number; branchId?: number }) => void }) {
  const { busy, run } = useAction();
  const params = useLocalSearchParams<{ branch?: string }>();
  const branches = useBranches();
  const [chosenBranch, setChosenBranch] = useState<number | null>(Number(params.branch) || null);
  const branchId = chosenBranch ?? branches?.activeId;
  const [initial] = useState(() => {
    const index = bestTable(file.tables);
    const layout = detectLayout(file.tables[index]);
    return { index, layout, type: guessType(file.tables[index], layout) };
  });
  const [index, setIndex] = useState(initial.index);
  const [layout, setLayout] = useState<Layout>(initial.layout);
  const [type, setType] = useState<ReportType>(initial.type);
  const [day, setDay] = useState(toDay());
  const [keepDuplicates, setKeepDuplicates] = useState(false);
  const [editing, setEditing] = useState(initial.layout.mapping.amount === null || initial.layout.mapping.date === null);
  const [list, setList] = useState<'rows' | 'skipped' | null>(null);

  const table = file.tables[index];
  const { mapping, header } = layout;
  const ready = mapping.amount !== null;
  const { rows, skipped } = useMemo(
    () => (ready ? parseRows(table, layout, { type, fallbackDay: day }) : { rows: [], skipped: [] }), [table, layout, type, day, ready]);
  const duplicates = useQuery((db) => (branchId ? countDuplicates(db, rows, branchId) : Promise.resolve(0)), [index, layout, type, day, branchId]).data ?? 0;
  const failed = skipped.filter((s) => s.kind === 'error').length;
  const adding = keepDuplicates ? rows.length : rows.length - duplicates;
  const days = useMemo(() => {
    const map = new Map<string, { count: number; total: number; refund: number }>();
    for (const r of rows) {
      const d = map.get(r.day) ?? { count: 0, total: 0, refund: 0 };
      map.set(r.day, { count: d.count + 1, total: d.total + r.amount, refund: d.refund + (r.amount < 0 ? -r.amount : 0) });
    }
    return [...map].sort(([a], [b]) => (a < b ? -1 : 1));
  }, [rows]);

  const changeSheet = (next: number) => {
    const detected = detectLayout(file.tables[next]);
    setIndex(next);
    setLayout(detected);
    setType(guessType(file.tables[next], detected));
  };
  const names = columnNames(table, header);
  const columns = [{ value: -1, label: 'Yok' }, ...names.map((label, i) => ({ value: i, label, description: sample(table.rows, header, i) }))];
  const headerOptions = [
    { value: -1, label: 'Başlık satırı yok' },
    ...table.rows.slice(0, 40).map((r, i) => ({ value: i, label: `${r.line}. satır`, description: r.cells.map(cellText).filter(Boolean).join(' · ').slice(0, 90) })),
  ];
  const setField = (field: FieldKey, column: number) => setLayout((l) => ({ ...l, mapping: { ...l.mapping, [field]: column < 0 ? null : column } }));

  const save = async () => {
    const result = await run((db) => importTransactions(db, { branchId, rows, type, source: file.source, file: file.name, keepDuplicates }));
    if (!result) return;
    if (result.added) toast(`${result.added} işlem aktarıldı`);
    onDone({ ...result, failed, branchId });
  };

  return (
    <Screen footer={<Button title={adding ? `${adding} işlemi aktar` : 'Aktarılacak yeni işlem yok'} disabled={!adding || !branchId} loading={busy} onPress={() => void save()} />}>
      <Stack.Screen options={{ title: 'Dosyayı kontrol et' }} />
      <Card>
        <ListRow icon="document-text-outline" title={file.name} subtitle={`${table.rows.length} satır`} />
        <Button kind="secondary" title="Başka dosya seç" loading={picking} onPress={onPick} />
        {file.tables.length > 1 ? (
          <SelectField label="Sayfa" value={index} options={file.tables.map((t, i) => ({ value: i, label: t.name, description: `${t.rows.length} satır` }))} onChange={changeSheet} />
        ) : null}
      </Card>

      <BranchField label="Raporun şubesi" value={branchId ?? null} onChange={setChosenBranch} />
      <Section title="Rapor türü">
        <Segmented options={TYPES} value={type} onChange={setType} />
        <Txt variant="small">{type === 'pos' ? 'Bütün işlemler kart sayılır, yalnızca kartla alınan ödemelerle karşılaştırılır.' : 'Nakit, kart ve diğer ödemelerin tamamıyla karşılaştırılır.'}</Txt>
        {mapping.date === null && ready ? <DateField label="Rapor tarihi (dosyada tarih sütunu yok)" value={day} max={toDay()} onChange={setDay} /> : null}
      </Section>

      <Section title="Sütunlar" action={{ label: editing ? 'Kapat' : 'Düzelt', onPress: () => setEditing(!editing) }}>
        <Card>
          {editing ? (
            <View style={styles.fields}>
              <SelectField label="Başlık satırı" value={header ?? -1} options={headerOptions}
                onChange={(i) => setLayout(i < 0 ? { header: null, mapping } : { header: i, mapping: guessMapping(table.rows[i].cells) })} />
              {FIELDS.map((f) => (
                <SelectField key={f} label={FIELD_LABELS[f]} required={f === 'amount'} value={mapping[f] ?? -1} options={columns} onChange={(c) => setField(f, c)}
                  error={f === 'amount' && mapping[f] === null ? 'Tutar sütununu seçin' : null} />
              ))}
            </View>
          ) : FIELDS.filter((f) => mapping[f] !== null).map((f) => <InfoRow key={f} label={FIELD_LABELS[f]} value={names[mapping[f]!] ?? '—'} />)}
        </Card>
      </Section>

      {ready ? (
        <Section title="Önizleme" action={rows.length > 5 ? { label: 'Tümünü gör', onPress: () => setList('rows') } : undefined}>
          <Card>
            {rows.length ? rows.slice(0, 5).map((r, i) => <View key={r.line}>{i ? <Divider /> : null}<PreviewRow row={r} type={type} /></View>)
              : <Txt color={colors.textMuted}>Okunabilen işlem yok. Sütunları kontrol edin.</Txt>}
            {rows.length > 5 ? <Txt variant="small">İlk 5 işlem gösteriliyor, toplam {rows.length}.</Txt> : null}
          </Card>
          {duplicates > 0 ? (
            <Card>
              <Txt variant="strong">{duplicates} işlem daha önce aktarılmış</Txt>
              <SwitchRow label="Yine de ekle" description="Yalnızca aynı görünen işlemler farklı bir cihazdan geldiyse açın." value={keepDuplicates} onChange={setKeepDuplicates} />
            </Card>
          ) : null}
          {skipped.length ? (
            <Card onPress={() => setList('skipped')} accessibilityLabel={`Aktarılmayacak ${skipped.length} satırı göster`}>
              <ListRow icon="alert-circle-outline" iconTone={failed ? 'danger' : 'neutral'} title={`${skipped.length} satır aktarılmayacak`} chevron
                subtitle={failed ? `${failed} satır okunamadı. Nedenlerini görün.` : 'Toplam satırları ve kapsam dışı işlemler'} />
            </Card>
          ) : null}
        </Section>
      ) : null}

      {days.length ? (
        <Section title={days.length > 1 ? `${days.length} güne ayrılacak` : 'Gün toplamı'}>
          <Card>
            {days.slice(0, 31).map(([d, s]) => (
              <InfoRow key={d} label={`${formatDay(d)}\n${s.count} işlem${s.refund ? ` · iade ${formatMoney(s.refund)}` : ''}`} value={formatMoney(s.total)} />
            ))}
            {days.length > 31 ? <Txt variant="small">İlk 31 gün gösteriliyor, {days.length} günün tamamı aktarılır.</Txt> : null}
          </Card>
        </Section>
      ) : null}

      <Sheet visible={list !== null} onClose={() => setList(null)} title={list === 'skipped' ? `Aktarılmayacak satırlar (${skipped.length})` : `İşlemler (${rows.length})`} full>
        {list === 'skipped' ? (
          <FlatList data={skipped} keyExtractor={(s) => String(s.line)} ItemSeparatorComponent={Divider} renderItem={({ item }) => <SkippedLine item={item} />} />
        ) : <FlatList data={rows} keyExtractor={(r) => String(r.line)} ItemSeparatorComponent={Divider} renderItem={({ item }) => <PreviewRow row={item} type={type} />} />}
      </Sheet>
    </Screen>
  );
}

function sample(rows: PickedFile['tables'][number]['rows'], header: number | null, column: number): string | undefined {
  const texts = rows.slice(header === null ? 0 : header + 1, (header ?? -1) + 30).map((r) => cellText(r.cells[column]).trim()).filter(Boolean);
  return texts.length ? `Örnek: ${texts.slice(0, 3).join(', ')}`.slice(0, 80) : undefined;
}

const PreviewRow = ({ row, type }: { row: PosRow; type: ReportType }) => (
  <ListRow title={`${formatDayShort(row.day)}${row.minutes === null ? '' : ` ${formatMinutes(row.minutes)}`}`}
    subtitle={[row.amount < 0 ? 'İade' : null, row.number ? `No ${row.number}` : null, isCreditText(row.rawMethod) ? METHOD_GROUP_LABELS.credit : row.group ? METHOD_GROUP_LABELS[row.group] : type === 'pos' ? 'Kart' : 'Yöntemi belirsiz'].filter(Boolean).join(' · ')}
    value={formatMoney(row.amount)} />
);
const SkippedLine = ({ item }: { item: SkippedRow }) => (
  <View style={styles.skipped}>
    <View style={styles.skippedHead}>
      <Txt variant="strong" style={styles.flex}>{item.line}. satır</Txt>
      <Badge label={item.reason} tone={item.kind === 'error' ? 'danger' : 'neutral'} />
    </View>
    <Txt variant="small">{item.text}</Txt>
  </View>
);

function ResultView({ result, onMore }: { result: ImportResult & { failed: number; branchId?: number }; onMore: () => void }) {
  const router = useRouter();
  const dayHref = (day: string) => (result.branchId ? `/pos/${day}?branch=${result.branchId}` as const : `/pos/${day}` as const);
  return (
    <Screen footer={(
      <>
        {result.days.length === 1 ? <Button title="Eşleştirmeyi gör" onPress={() => router.replace(dayHref(result.days[0].day))} /> : null}
        <Button kind="secondary" title="Başka dosya aktar" onPress={onMore} />
      </>
    )}>
      <Stack.Screen options={{ title: 'Aktarım sonucu' }} />
      <Card>
        <InfoRow label="Eklenen işlem" value={String(result.added)} strong />
        <InfoRow label="Daha önce aktarılmış, atlandı" value={String(result.duplicates)} />
        <InfoRow label="Okunamayan satır" value={String(result.failed)} color={result.failed ? colors.danger : undefined} />
      </Card>
      {result.added ? null : <Notice text="Dosyadaki bütün işlemler zaten kayıtlı." />}
      {result.days.length > 1 ? (
        <Section title="Günler">
          <Card>
            {result.days.map(({ day, added }, i) => (
              <View key={day}>
                {i ? <Divider /> : null}
                <ListRow icon="calendar-outline" title={formatDay(day)} subtitle={`${added} işlem eklendi`} chevron onPress={() => router.push(dayHref(day))} />
              </View>
            ))}
          </Card>
        </Section>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  fields: { gap: spacing.md },
  skipped: { gap: 4, paddingVertical: spacing.sm },
  skippedHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
