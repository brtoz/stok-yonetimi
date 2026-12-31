import { ActivityIndicator, View } from 'react-native';

import { colors, spacing } from '@/theme';

export const ListFooter = ({ hasMore }: { hasMore: boolean }) => (
  <View style={{ height: 56, padding: spacing.lg }}>{hasMore ? <ActivityIndicator color={colors.primary} accessibilityLabel="Devamı yükleniyor" /> : null}</View>
);
