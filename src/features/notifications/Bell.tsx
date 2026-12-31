import { useRouter } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { countUnread } from '@/services/notifications';
import { colors, radius } from '@/theme';
import { IconButton, useQuery } from '@/ui';

export const useUnreadCount = (): number => useQuery(countUnread).data ?? 0;

/** Bildirim merkezini açan zil; okunmamış sayısını gösterir. */
export function NotificationBell() {
  const router = useRouter();
  const unread = useUnreadCount();
  return (
    <View>
      <IconButton name="notifications-outline" label={unread ? `Bildirimler, ${unread} okunmamış` : 'Bildirimler'} onPress={() => router.push('/notifications')} />
      {unread ? <View pointerEvents="none" style={styles.badge}><Text style={styles.text}>{unread > 99 ? '99+' : unread}</Text></View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { position: 'absolute', top: 2, right: 0, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: radius.full, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center' },
  text: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
});
