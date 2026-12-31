import { Fragment, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { formatDayShort, toDay } from '@/lib/dates';
import { formatMoney, formatQty } from '@/lib/numbers';
import type { Batch } from '@/services/batches';
import type { Product } from '@/services/products';
import { colors, spacing } from '@/theme';
import { Badge, Card, Icon, Notice, Section, Txt } from '@/ui';

import { BatchSheet } from './BatchSheet';
import { batchTitle, expiryBadge, hasBatchInfo } from './labels';

const SHOWN = 6;

/** Ürünün eldeki partileri, satışta düşecekleri sırayla. SKT takibi olmayan, bilgisi girilmemiş üründe görünmez. */
export function BatchesSection({ product: p, batches, alertDays, multi }: { product: Product; batches: Batch[]; alertDays: number; multi: boolean }) {
  const [editing, setEditing] = useState<Batch | null>(null);
  const [all, setAll] = useState(false);
  if (!p.track_expiry && !batches.some(hasBatchInfo)) return null;
  const undated = p.track_expiry ? batches.reduce((sum, b) => sum + (b.expiry_date ? 0 : b.remaining), 0) : 0;
  const shown = all ? batches : batches.slice(0, SHOWN);
  return (
    <Section title="Partiler" action={batches.length > SHOWN ? { label: all ? 'Daha az' : `Tümü (${batches.length})`, onPress: () => setAll(!all) } : undefined}>
      <Card style={styles.card}>
        {undated > 0 ? <Notice tone="warning" icon="calendar-outline" text={`${formatQty(undated, p.unit)} için son kullanma tarihi girilmemiş. Partiye dokunup tarihi yazın.`} /> : null}
        {batches.length ? shown.map((b, i) => {
          const first = i === 0 || shown[i - 1].branch_id !== b.branch_id;
          const badge = b.expiry_date ? expiryBadge(b.expiry_date, alertDays) : null;
          const details = [b.batch_number ? `Parti no ${b.batch_number}` : `Kayıt ${formatDayShort(toDay(b.created_at))}`, b.unit_cost_x100 ? `Maliyet ${formatMoney(b.unit_cost_x100 / 100)}` : null];
          return (
            <Fragment key={b.id}>
              {multi && first ? <Txt variant="small" accessibilityRole="header" style={styles.branch}>{b.branch_name}</Txt> : null}
              <Pressable accessibilityRole="button" accessibilityLabel={`${batchTitle(b)}, ${formatQty(b.remaining, p.unit)}: partiyi düzenle`} onPress={() => setEditing(b)} style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}>
                <View style={styles.flex}>
                  <Txt variant="strong">{batchTitle(b)}</Txt>
                  <Txt variant="small">{details.filter(Boolean).join(' · ')}</Txt>
                  <View style={styles.badges}>
                    {badge ? <Badge {...badge} /> : null}
                    {first && batches.length > 1 ? <Badge tone="primary" label="Satışta önce bu düşer" /> : null}
                  </View>
                </View>
                <Txt variant="strong" style={styles.tabular}>{formatQty(b.remaining, p.unit)}</Txt>
                <Icon name="chevron-forward" size={18} color={colors.textMuted} />
              </Pressable>
            </Fragment>
          );
        }) : <Txt color={colors.textMuted} style={styles.none}>Stokta parti yok. Alış veya stok girişinde tarih yazınca burada görünür.</Txt>}
      </Card>
      <BatchSheet batch={editing} onClose={() => setEditing(null)} />
    </Section>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: 2 },
  card: { gap: 0, paddingVertical: spacing.sm },
  branch: { fontWeight: '600', paddingTop: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 56, paddingVertical: spacing.sm },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  tabular: { fontVariant: ['tabular-nums'] },
  none: { paddingVertical: spacing.md },
});
