import { StyleSheet, View } from 'react-native';

import { colors, toneColors } from '@/theme';
import { Card, fitFont, InfoRow, Txt } from '@/ui';

import { balanceText, balanceView } from './labels';

/** Büyük bakiye: yönü yazıyla, tutarı işaretsiz */
export function BalanceValue({ balance, size = 34 }: { balance: number; size?: number }) {
  const view = balanceView(balance);
  const text = balance ? view.amount : view.label;
  return (
    <View>
      {balance ? <Txt color={colors.textMuted}>{view.label}</Txt> : null}
      <Txt style={[styles.value, fitFont(text, size, 290)]} color={balance < 0 ? toneColors.primary.fg : balance ? undefined : toneColors.success.fg}>{text}</Txt>
    </View>
  );
}
/** Kayıt formlarının başındaki müşteri ve şimdiki bakiye */
export const FormHeader = ({ name, balance }: { name: string; balance: number }) => (
  <Card style={{ gap: 2 }}><Txt variant="heading">{name}</Txt><BalanceValue balance={balance} size={26} /></Card>
);
export const BalanceAfter = ({ balance }: { balance: number }) => <Card><InfoRow strong label="Kayıttan sonra" value={balanceText(balance)} valueStyle={styles.after} /></Card>;

const styles = StyleSheet.create({
  value: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  after: { fontSize: 18 },
});
