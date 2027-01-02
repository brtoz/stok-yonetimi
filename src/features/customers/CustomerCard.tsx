import { StyleSheet, View } from 'react-native';

import { formatDay, fromDay, toDay, type Day } from '@/lib/dates';
import type { CustomerRow } from '@/services/customers';
import { colors, spacing, toneColors } from '@/theme';
import { Badge, Card, Txt } from '@/ui';

import { balanceText, balanceView } from './labels';

export const daysAgo = (day: Day): number => Math.round((fromDay(toDay()).getTime() - fromDay(day).getTime()) / 864e5);
export const ageText = (day: Day): string => {
  const days = daysAgo(day);
  return days <= 0 ? 'bugün' : days === 1 ? 'dün' : `${days} gün önce`;
};

type Warned = Pick<CustomerRow, 'balance' | 'credit_limit' | 'promised_day'>;
const warningsOf = (c: Warned): string[] => [
  ...(c.balance > 0 && !!c.promised_day && c.promised_day < toDay() ? ['Söz günü geçti'] : []), ...(c.credit_limit !== null && c.balance > c.credit_limit ? ['Sınırı aştı'] : []),
];
/** Uyarı rozetleri; listede ve müşteri sayfasında aynı görünür. */
export function CustomerBadges({ customer }: { customer: Warned }) {
  const warnings = warningsOf(customer);
  if (!warnings.length) return null;
  return (
    <View style={styles.badges}>
      {warnings.map((text) => <Badge key={text} label={text} tone="warning" />)}
    </View>
  );
}

export function CustomerCard({ customer: c, onPress }: { customer: CustomerRow; onPress: () => void }) {
  const view = balanceView(c.balance);
  const details = [c.oldest_debt_day && `En eski borç ${ageText(c.oldest_debt_day)}`, c.promised_day && c.balance > 0 && c.promised_day >= toDay() && `Ödeme sözü ${formatDay(c.promised_day)}`].filter(Boolean).join('\n');
  return (
    <Card onPress={onPress} accessibilityLabel={[c.name, balanceText(c.balance), details.replace('\n', ', '), ...warningsOf(c)].filter(Boolean).join(', ')} style={styles.card}>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Txt variant="strong" style={styles.name} numberOfLines={2}>{c.name}</Txt>
          {details ? <Txt variant="small">{details}</Txt> : null}
        </View>
        <View style={styles.amount}>
          {c.balance ? <Txt variant="value" color={c.balance < 0 ? toneColors.primary.fg : undefined}>{view.amount}</Txt> : null}
          <Txt variant="small" color={c.balance < 0 ? toneColors.primary.fg : colors.textMuted}>{view.label}</Txt>
        </View>
      </View>
      <CustomerBadges customer={c} />
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: 2 },
  card: { padding: 14, gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44 },
  name: { fontSize: 16 },
  amount: { alignItems: 'flex-end' },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
});
