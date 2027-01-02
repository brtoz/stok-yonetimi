import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, View } from 'react-native';

import { AppError, errorMessage } from '@/lib/errors';
import { formatMoney, formatQty } from '@/lib/numbers';
import { UNITS } from '@/services/domain';
import { colors, spacing, type Tone } from '@/theme';
import {
  Badge, BranchField, Button, Card, Chip, ChipRow, confirm, Divider, ErrorState, Icon, InfoRow, ListRow, Notice, Screen, Section, SelectField, Sheet, SwitchRow, Txt, useAction, useBranches, useQuery,
  type IconName,
} from '@/ui';

import { IMPORT_LABELS, type UpdateField } from './fields';
import { Progress, Radio, SavingDialog, StepBar } from './parts';
import { buildPlan, EXAMPLE_ROW, filterRows, hasChanges, updatableFields, type ImportOptions, type ImportPlan, type PlanFilter, type PlanMessage, type PlanRow, type PlanSummary, type RowStatus } from './plan';
import { importProducts, loadCatalog } from './service';
import type { ImportOutcome, ImportSession } from './session';
import { useProductFiles } from './useProductFiles';
import { useProgress } from './useProgress';

const STATUS: Record<RowStatus, { label: string; tone: Tone }> = {
  new: { label: 'Yeni', tone: 'success' }, update: { label: 'Güncellenecek', tone: 'primary' }, unchanged: { label: 'Değişmeyecek', tone: 'neutral' },
  merged: { label: 'Tekrar', tone: 'neutral' }, rejected: { label: 'Aktarılamaz', tone: 'danger' },
};
const MESSAGE: Record<PlanMessage['level'], { icon: IconName; color: string }> = {
  error: { icon: 'close-circle-outline', color: colors.danger }, warning: { icon: 'warning-outline', color: colors.warningText }, info: { icon: 'information-circle-outline', color: colors.textMuted },
};
const FILTERS: { value: PlanFilter; label: string; count: (s: PlanSummary) => number }[] = [
  { value: 'new', label: 'Yeni', count: (s) => s.new }, { value: 'update', label: 'Güncellenecek', count: (s) => s.update }, { value: 'rejected', label: 'Aktarılamayan', count: (s) => s.rejected },
  { value: 'warned', label: 'Uyarılı', count: (s) => s.warned }, { value: 'unchanged', label: 'Değişmeyecek', count: (s) => s.unchanged + s.merged },
];
/** Bundan çoğu, birim sütununun yanlış seçildiğini gösterir. */
const MAX_UNITS = 12;
type Item = PlanRow | 'filters' | 'empty';

export function PreviewStep({ session, onOptions, onSaving, onDone }: {
  session: ImportSession; onOptions: (options: ImportOptions) => void; onSaving: (saving: boolean) => void; onDone: (outcome: ImportOutcome) => void;
}) {
  const { file, sheet, layout, options } = session;
  const table = file.tables[sheet];
  const planning = useProgress();
  const writing = useProgress();
  const { busy, run } = useAction();
  const branches = useBranches();
  const [filter, setFilter] = useState<PlanFilter>('all');
  const [failure, setFailure] = useState<string | null>(null);
  const list = useRef<FlatList<Item>>(null);
  /** Uzun listenin ortasındayken süzgeç değişirse yeni liste baştan başlar. */
  const showOnly = (next: PlanFilter) => { setFilter(next); list.current?.scrollToIndex({ index: 0, animated: false }); };

  const key = JSON.stringify([session.key, sheet, layout, options]);
  const { data, error, refresh } = useQuery(async (db) => ({ key, plan: await planning.track(async (job) => buildPlan(table, layout, options, await loadCatalog(db), job)) }), [key]);
  const change = (patch: Partial<ImportOptions>) => { setFailure(null); onOptions({ ...options, ...patch }); };

  if (!data) {
    return <Screen><StepBar current={2} />{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Card><Progress label="Satırlar kontrol ediliyor" ratio={planning.ratio ?? 0} /></Card>}</Screen>;
  }
  const { plan } = data;
  const { summary } = plan;
  const current = data.key === key && planning.ratio === null && !error;
  const shown = filter !== 'all' && !FILTERS.find((f) => f.value === filter)!.count(summary) ? 'all' : filter;
  const rows = filterRows(plan, shown);
  const items: Item[] = plan.rows.length ? ['filters', ...rows] : ['empty'];

  const save = async () => {
    setFailure(null);
    if (summary.update && !(await confirm({
      title: `${summary.update} kayıtlı ürün güncellenecek`,
      message: `Değişecek alanlar: ${changedFields(plan).map((f) => IMPORT_LABELS[f].toLocaleLowerCase('tr')).join(', ')}. Eski değerler toplu olarak geri alınamaz. Yedek almadıysanız önce yedek alın.`,
      confirmLabel: 'Güncelle',
    }))) return;
    onSaving(true);
    const result = await run((db) => writing.track(async (job) => {
      try {
        return await importProducts(db, { table, layout, options: { ...options, branchId: options.branchId ?? branches?.activeId }, plan }, job);
      } catch (e) {
        const code = e instanceof AppError ? e.code : '';
        setFailure(code === 'cancelled' ? 'Aktarım durduruldu, hiçbir ürün kaydedilmedi.' : errorMessage(e));
        if (code === 'plan_changed') void refresh();
        return undefined;
      }
    }));
    onSaving(false);
    if (!result) return;
    onDone({ result, plan });
  };

  const title = !hasChanges(plan) ? 'Aktarılacak ürün yok'
    : [summary.new ? `${summary.new} ürünü ekle` : null, summary.update ? `${summary.update} ürünü güncelle` : null].filter(Boolean).join(', ');
  return (
    <Screen scroll={false} footer={(
      <>
        {failure ?? error ? <Notice tone="danger" icon="alert-circle-outline" text={(failure ?? error)!} /> : null}
        {planning.ratio !== null ? <Progress label="Satırlar yeniden kontrol ediliyor" ratio={planning.ratio} /> : null}
        <Button title={title} disabled={!current || !hasChanges(plan)} loading={busy} onPress={() => void save()} />
      </>
    )}>
      <FlatList<Item> ref={list} data={items} keyExtractor={(item) => (typeof item === 'string' ? item : String(item.line))} stickyHeaderIndices={plan.rows.length ? [1] : undefined}
        contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled" initialNumToRender={10} maxToRenderPerBatch={12} windowSize={9}
        ListHeaderComponent={<Summary session={session} plan={plan} onChange={change} />}
        renderItem={({ item }) => (item === 'filters' ? (
          <View style={styles.filters}>
            <ChipRow>
              <Chip label={`Tümü ${plan.rows.length}`} selected={shown === 'all'} onPress={() => showOnly('all')} />
              {FILTERS.filter((f) => f.count(summary)).map((f) => <Chip key={f.value} label={`${f.label} ${f.count(summary)}`} selected={shown === f.value} onPress={() => showOnly(f.value)} />)}
            </ChipRow>
          </View>
        ) : item === 'empty' ? null : <Row row={item} />)} />
      <SavingDialog ratio={writing.ratio} onStop={writing.stop} />
    </Screen>
  );
}

const changedFields = (plan: ImportPlan): UpdateField[] => [...new Set(plan.rows.flatMap((r) => (r.status === 'update' ? r.changes.map((c) => c.field) : [])))];

/** Hiçbir ürün aktarılamıyorsa nedeni ve yapılacak iş */
function nothingReason({ rows, summary, unknownUnits, ignored }: ImportPlan, options: ImportOptions): string {
  if (!rows.length && ignored.length && ignored.every((r) => r.reason === EXAMPLE_ROW)) return 'Dosyada yalnızca şablonun örnek satırları var. Ürünlerinizi yazıp dosyayı yeniden seçin.';
  if (!rows.length && !ignored.length) return 'Başlığın altında ürün satırı yok. Ürünlerinizi dosyaya yazıp yeniden seçin ya da bir adım geri gidip başlık satırını kontrol edin.';
  if (!rows.length) return 'Seçilen sayfada ve sütunlarda ürün satırı bulunamadı. Bir adım geri gidip sayfayı, başlık satırını ve ürün adı sütununu kontrol edin.';
  if (!summary.rejected) {
    return options.mode === 'update' ? 'Dosyadaki ürünlerin hepsi kayıtlı ve seçtiğiniz alanlarda fark yok.'
      : `Dosyadaki ürünlerin hepsi zaten kayıtlı.${summary.differing ? ` ${summary.differing} üründe bilgiler farklı; değiştirmek için “Mevcut ürünleri de güncelle”yi seçin.` : ''}`;
  }
  if (unknownUnits.some((u) => !options.units[u.key])) return 'Önce aşağıdaki birimlerin karşılığını seçin.';
  if (summary.missingPrice === summary.rejected) return `${summary.unchanged ? 'Kalan satırlarda' : 'Satırlarda'} satış fiyatı yok. Geri gidip satış fiyatı sütununu seçin ya da aşağıdan fiyatsız eklemeye izin verin.`;
  return `${summary.unchanged ? 'Kalan satırların' : 'Satırların'} hepsinde sorun var. Nedenleri aşağıda, her satırın altında yazıyor.`;
}

function Summary({ session, plan, onChange }: { session: ImportSession; plan: ImportPlan; onChange: (patch: Partial<ImportOptions>) => void }) {
  const router = useRouter();
  const { layout, options, file, sheet } = session;
  const { summary, categories, ignored, notices } = plan;
  const branches = useBranches();
  const files = useProductFiles();
  const [list, setList] = useState<'categories' | 'ignored' | null>(null);
  const updating = options.mode === 'update';
  const known = updating || plan.rows.some((r) => r.productId !== null);
  const fields = updatableFields(layout.mapping);
  const mains = categories.filter((c) => c.parent === null).length;
  const groups = categories.length - mains;
  const toggle = (field: UpdateField) => onChange({ fields: options.fields.includes(field) ? options.fields.filter((f) => f !== field) : [...options.fields, field] });
  const waiting = plan.unknownUnits.filter((u) => !options.units[u.key]).length;

  return (
    <View style={styles.header}>
      <StepBar current={2} />
      {hasChanges(plan) ? null : <Notice tone="warning" icon="alert-circle-outline" text={nothingReason(plan, options)} />}
      {plan.rows.length ? (
        <Card>
          <InfoRow label="Eklenecek yeni ürün" value={String(summary.new)} strong color={summary.new ? colors.success : undefined} />
          {updating ? <InfoRow label="Güncellenecek ürün" value={String(summary.update)} strong color={summary.update ? colors.primary : undefined} /> : null}
          {summary.unchanged ? <InfoRow label="Zaten kayıtlı, değişmeyecek" value={String(summary.unchanged)} /> : null}
          {summary.merged ? <InfoRow label="Dosyada tekrarlanan satır" value={String(summary.merged)} /> : null}
          <InfoRow label="Aktarılamayan satır" value={String(summary.rejected)} color={summary.rejected ? colors.danger : undefined} />
          {summary.warned ? <InfoRow label="Kaydedileceklerden uyarısı olan" value={String(summary.warned)} color={colors.warningText} /> : null}
          {summary.withStock ? <InfoRow label="Başlangıç stoku yazılacak ürün" value={String(summary.withStock)} /> : null}
          {summary.rejected ? (
            <Button kind="ghost" icon="download-outline" title="Aktarılamayanları Excel’e al" loading={files.busy} onPress={() => files.shareRejected(plan, file.tables[sheet], layout, options)} />
          ) : null}
        </Card>
      ) : null}

      {plan.unknownUnits.length ? (
        <Section title="Tanınmayan birimler">
          <Card style={styles.fields}>
            <Txt variant="small">{waiting ? 'Karşılığını bir kez seçin, bu birimi kullanan bütün satırlara uygulanır.' : 'Seçtiğiniz karşılıklar uygulandı.'}</Txt>
            {plan.unknownUnits.slice(0, MAX_UNITS).map((u) => (
              <SelectField key={u.key} label={`“${u.text}” (${u.count} satır)`} value={options.units[u.key]} placeholder="Birim seçin"
                options={UNITS.map(({ value, label }) => ({ value: value as string, label }))} onChange={(unit) => onChange({ units: { ...options.units, [u.key]: unit } })} />
            ))}
            {plan.unknownUnits.length > MAX_UNITS ? <Txt variant="small" color={colors.warningText}>{plan.unknownUnits.length - MAX_UNITS} birim daha var. Geri gidip birim sütununun doğru seçildiğini kontrol edin.</Txt> : null}
          </Card>
        </Section>
      ) : null}

      {known ? (
        <Section title="Uygulamada kayıtlı ürünler">
          <Card>
            <Radio label="Yalnızca yeni ürünleri ekle" selected={!updating} onPress={() => onChange({ mode: 'new' })}
              description={summary.differing ? `Kayıtlı ürünlere dokunulmaz. ${summary.differing} tanesinde dosyadaki bilgiler farklı.` : 'Kayıtlı ürünlere dokunulmaz.'} />
            <Radio label="Mevcut ürünleri de güncelle" selected={updating} onPress={() => onChange({ mode: 'update' })} description="Seçtiğiniz alanlar dosyadaki değerlerle değişir. Boş hücreler ve stok değişmez." />
            {updating ? (
              <>
                <Divider />
                <Txt variant="strong">Güncellenecek alanlar</Txt>
                <View style={styles.chips}>
                  {fields.map((f) => <Chip key={f} icon={options.fields.includes(f) ? 'checkmark' : undefined} label={IMPORT_LABELS[f]} selected={options.fields.includes(f)} onPress={() => toggle(f)} />)}
                </View>
                {plan.skipped.length ? (
                  <Txt variant="small" color={colors.warningText}>Dosyada farklı olup seçili olmadığı için değişmeyecek: {plan.skipped.map((s) => `${IMPORT_LABELS[s.field].toLocaleLowerCase('tr')} (${s.count} ürün)`).join(', ')}.</Txt>
                ) : null}
                <Divider />
                <ListRow icon="cloud-upload-outline" iconTone="warning" title="Önce yedek alın" subtitle="Toplu güncelleme geri alınamaz. Seçimleriniz durur." chevron onPress={() => router.push('/settings/backup')} />
              </>
            ) : null}
          </Card>
        </Section>
      ) : null}

      {summary.missingPrice || options.allowMissingPrice || summary.sameName || options.allowSameName ? (
        <Card>
          {summary.missingPrice || options.allowMissingPrice ? (
            <SwitchRow label="Satış fiyatı olmayanları da ekle" value={options.allowMissingPrice} onChange={(allowMissingPrice) => onChange({ allowMissingPrice })}
              description={options.allowMissingPrice ? 'Fiyatları 0 olur, satmadan önce fiyat girin.' : `${summary.missingPrice} satırda satış fiyatı yok. Açarsanız 0 fiyatla eklenir.`} />
          ) : null}
          {summary.sameName || options.allowSameName ? (
            <SwitchRow label="Aynı adlı ürünleri ayrı ekle" value={options.allowSameName} onChange={(allowSameName) => onChange({ allowSameName })}
              description={options.allowSameName ? 'Adı aynı, barkodu farklı satırlar ayrı ürün sayılıyor.' : `${summary.sameName} satırın adı başka bir barkodla kullanılıyor. Gerçekten farklı ürünlerse açın.`} />
          ) : null}
        </Card>
      ) : null}

      {summary.withStock && branches?.multi ? (
        <Card>
          <BranchField label="Yeni ürünlerin stoku hangi şubede?" value={options.branchId ?? branches.activeId} onChange={(branchId) => onChange({ branchId })} />
        </Card>
      ) : null}

      {categories.length || ignored.length ? (
        <Card style={styles.links}>
          {categories.length ? (
            <ListRow icon="folder-outline" title={`${[mains ? `${mains} kategori` : null, groups ? `${groups} grup` : null].filter(Boolean).join(' ve ')} oluşturulacak`}
              subtitle={categories.slice(0, 6).map((c) => c.name).join(', ')} chevron onPress={() => setList('categories')} />
          ) : null}
          {ignored.length ? (
            <ListRow icon="remove-circle-outline" iconTone="neutral" title={`${ignored.length} satır ürün sayılmadı`} subtitle={[...new Set(ignored.map((r) => r.reason))].join(', ')} chevron onPress={() => setList('ignored')} />
          ) : null}
        </Card>
      ) : null}
      {notices.length ? <Notice text={notices.join('\n\n')} /> : null}

      <Sheet visible={list !== null} onClose={() => setList(null)} title={list === 'categories' ? 'Oluşturulacak kategoriler' : 'Ürün sayılmayan satırlar'} full={(list === 'categories' ? categories : ignored).length > 6}>
        {list === 'categories' ? (
          <FlatList data={categories} keyExtractor={(c) => c.key} ItemSeparatorComponent={Divider} style={styles.sheetList}
            renderItem={({ item }) => <ListRow title={item.name} subtitle={item.parentName ? `${item.parentName} altında grup` : 'Kategori'} value={`${item.count} ürün`} />} />
        ) : list === 'ignored' ? (
          <FlatList data={ignored} keyExtractor={(r) => String(r.line)} ItemSeparatorComponent={Divider} style={styles.sheetList}
            renderItem={({ item }) => <ListRow title={`${item.line}. satır: ${item.reason}`} subtitle={item.text} />} />
        ) : <ScrollView />}
      </Sheet>
    </View>
  );
}

function Row({ row }: { row: PlanRow }) {
  const { draft, status } = row;
  const facts = status === 'new' && draft ? [
    `Satış ${formatMoney(draft.salePrice)}`, draft.discountPrice ? `indirimli ${formatMoney(draft.discountPrice)}` : null, draft.purchasePrice ? `Alış ${formatMoney(draft.purchasePrice)}` : null,
    draft.initialStock ? `Stok ${formatQty(draft.initialStock, draft.unit)}` : 'Stok yok',
  ].filter(Boolean).join(' · ') : null;
  const renamed = row.productName && row.productName !== row.name ? `Uygulamadaki adı: ${row.productName}` : null;
  return (
    <Card style={styles.row}>
      <View style={styles.rowHead}>
        <View style={styles.flex}>
          <Txt variant="strong">{row.name || 'Adı yok'}</Txt>
          <Txt variant="small">{[`${row.line}. satır`, row.barcode ?? (status === 'rejected' ? null : 'barkodsuz')].filter(Boolean).join(' · ')}</Txt>
        </View>
        <Badge {...STATUS[status]} />
      </View>
      {renamed ? <Txt variant="small">{renamed}</Txt> : null}
      {facts ? <Txt variant="small" color={colors.text}>{facts}</Txt> : null}
      {row.changes.map((c) => (
        <Txt key={c.field} variant="small">{c.label}: {c.from} <Txt variant="small" color={colors.text} style={styles.bold}>→ {c.to}</Txt></Txt>
      ))}
      {row.differs.length ? <Txt variant="small">Dosyada farklı: {row.differs.map((f) => IMPORT_LABELS[f].toLocaleLowerCase('tr')).join(', ')}</Txt> : null}
      {row.messages.map((m) => (
        <View key={m.text} style={styles.message}>
          <Icon name={MESSAGE[m.level].icon} size={16} color={MESSAGE[m.level].color} />
          <Txt variant="small" color={MESSAGE[m.level].color} style={styles.flex}>{m.text}</Txt>
        </View>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bold: { fontWeight: '600' },
  list: { padding: spacing.lg, paddingBottom: spacing.xl },
  header: { gap: spacing.lg, paddingBottom: spacing.sm },
  fields: { gap: spacing.md },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  links: { paddingVertical: spacing.xs, gap: 0 },
  filters: { backgroundColor: colors.background, paddingVertical: spacing.sm },
  sheetList: { flexShrink: 1 },
  row: { gap: 6, padding: spacing.md, marginBottom: spacing.sm },
  rowHead: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  message: { flexDirection: 'row', gap: 6 },
});
