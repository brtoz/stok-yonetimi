import { useRouter } from 'expo-router';
import type { ReactElement, ReactNode } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { formatDateTime } from '@/lib/dates';
import { formatCell } from '@/lib/export/format';
import { colors, radius, spacing, toneColors } from '@/theme';
import { Card, EmptyState, Icon, InfoRow, Section, ShareBars, StatCard, StatGrid, TrendChart, Txt } from '@/ui';

import type { ReportChart, ReportResult, ReportTable, RowView } from './types';

type Item =
  | { kind: 'heading'; key: string; title: string }
  | { kind: 'row'; key: string; row: RowView; first: boolean; last: boolean }
  | { kind: 'note'; key: string; text: string };

const flatten = (tables: ReportTable[]): Item[] =>
  tables.flatMap((t): Item[] => [
    { kind: 'heading', key: t.title, title: t.view.length > 10 ? `${t.title} (${t.view.length})` : t.title },
    ...t.view.map((row, i): Item => ({ kind: 'row', key: `${t.title}-${i}`, row, first: i === 0, last: i === t.view.length - 1 })),
    ...(t.view.length ? [] : [{ kind: 'note', key: `${t.title}-empty`, text: t.emptyText ?? 'Kayıt yok.' } as const]),
    ...(t.note ? [{ kind: 'note', key: `${t.title}-note`, text: t.note } as const] : []),
  ]);

export function ChartBlock({ chart }: { chart: ReportChart }) {
  return (
    <Section title={chart.title}>
      <Card>
        {chart.kind === 'share' ? <ShareBars items={chart.items} format={chart.format} />
          : <TrendChart points={chart.points} type={chart.type} seriesLabel={chart.label} secondaryLabel={chart.secondary} format={chart.format} formatAxis={chart.formatAxis} />}
      </Card>
    </Section>
  );
}

function Row({ row, first, last }: { row: RowView; first: boolean; last: boolean }) {
  const router = useRouter();
  const { href } = row;
  const style = [styles.row, first && styles.first, last ? styles.last : styles.border];
  const content = (
    <>
      <View style={styles.flex}>
        <Txt variant="strong" numberOfLines={2}>{row.title}</Txt>
        {row.subtitle ? <Txt variant="small" numberOfLines={4}>{row.subtitle}</Txt> : null}
      </View>
      {row.value ? <Txt variant="strong" color={row.tone ? toneColors[row.tone].fg : undefined} style={styles.value}>{row.value}</Txt> : null}
      {href ? <Icon name="chevron-forward" size={16} color={colors.textMuted} /> : null}
    </>
  );
  return href
    ? <Pressable accessibilityRole="button" onPress={() => router.push(href)} style={({ pressed }) => [...style, pressed && styles.pressed]}>{content}</Pressable>
    : <View style={style}>{content}</View>;
}

/** Bütün rapor ekranlarının gövdesi. Satır sayısı sınırlanmaz; uzun listeyi FlatList sanallaştırır. */
export function ReportList({ result, top, bottom, topInset }: { result: ReportResult; top?: ReactNode; bottom?: ReactElement; topInset?: boolean }) {
  const insets = useSafeAreaInsets();
  const { doc, charts, empty } = result;
  const cards = doc.stats.filter((s) => s.icon);
  const lines = doc.stats.filter((s) => !s.icon);
  const header = (
    <View style={styles.header}>
      {top}
      {empty ? <EmptyState icon="bar-chart-outline" title={empty.title} message={empty.message} /> : (
        <>
          {doc.branch ? <Txt variant="small">Kapsam: {doc.branch}</Txt> : null}
          <StatGrid>
            {cards.map((s) => <StatCard key={s.label} label={s.label} value={formatCell(s.type, s.value)} icon={s.icon!} tone={s.tone} />)}
          </StatGrid>
          {lines.length ? <Card style={styles.lines}>{lines.map((s) => <InfoRow key={s.label} label={s.label} value={formatCell(s.type, s.value)} />)}</Card> : null}
          {charts.map((c) => <ChartBlock key={c.title} chart={c} />)}
        </>
      )}
    </View>
  );
  const footer = (
    <View style={styles.footer}>
      {bottom}
      <View style={styles.meta}>
        {[...doc.notes, doc.methodNote, `Saat dilimi: ${doc.timeZone}. Hazırlanma: ${formatDateTime(doc.createdAt)}.`].map((n) => <Txt key={n} variant="small">{n}</Txt>)}
      </View>
    </View>
  );
  return (
    <FlatList
      data={empty ? [] : flatten(doc.tables)}
      keyExtractor={(item) => item.key}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: spacing.lg, paddingTop: topInset ? insets.top + spacing.lg : spacing.lg, paddingBottom: spacing.xl }}
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      renderItem={({ item }) =>
        item.kind === 'heading' ? <Txt variant="heading" accessibilityRole="header" style={styles.heading}>{item.title}</Txt>
          : item.kind === 'note' ? <Txt variant="small" style={styles.note}>{item.text}</Txt>
            : <Row row={item.row} first={item.first} last={item.last} />}
    />
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { gap: spacing.lg },
  footer: { gap: spacing.lg, marginTop: spacing.xl },
  lines: { gap: 0 },
  meta: { gap: spacing.xs },
  heading: { marginTop: spacing.xl, marginBottom: spacing.sm },
  note: { marginTop: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 56, paddingVertical: spacing.sm, paddingHorizontal: spacing.lg, backgroundColor: colors.card, borderColor: colors.border, borderLeftWidth: 1, borderRightWidth: 1 },
  first: { borderTopWidth: 1, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
  last: { borderBottomWidth: 1, borderBottomLeftRadius: radius.lg, borderBottomRightRadius: radius.lg },
  border: { borderBottomWidth: 1 },
  pressed: { backgroundColor: colors.primarySoft },
  value: { fontVariant: ['tabular-nums'], textAlign: 'right', maxWidth: '58%' },
});
