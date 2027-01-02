import { Stack, useRouter, type Href } from 'expo-router';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { ListFooter } from '@/features/stock/ListFooter';
import { usePaged } from '@/features/stock/usePaged';
import { formatDay, formatTime, toDay } from '@/lib/dates';
import { clearNotifications, listNotifications, markNotificationsRead, type AppNotification, type NotificationKind } from '@/services/notifications';
import { colors, radius, spacing, toneColors, type Tone } from '@/theme';
import { Button, Card, confirm, EmptyState, ErrorState, Icon, IconButton, Loading, Screen, toast, Txt, useAction, type IconName } from '@/ui';

const LOOK: Record<NotificationKind, { icon: IconName; tone: Tone }> = {
  out: { icon: 'close-circle-outline', tone: 'danger' },
  critical: { icon: 'warning-outline', tone: 'warning' },
  expiry_soon: { icon: 'hourglass-outline', tone: 'warning' },
  expiry_today: { icon: 'calendar-outline', tone: 'danger' },
  day_end: { icon: 'moon-outline', tone: 'primary' },
  pos: { icon: 'card-outline', tone: 'warning' },
  price: { icon: 'pricetag-outline', tone: 'primary' },
  backup: { icon: 'cloud-offline-outline', tone: 'warning' },
  promise: { icon: 'book-outline', tone: 'warning' },
};

export default function NotificationsScreen() {
  const router = useRouter();
  const { items, error, refresh, hasMore, loadMore } = usePaged(listNotifications);
  const { busy, run } = useAction();
  const unread = items?.some((n) => !n.read_at) ?? false;

  const open = (item: AppNotification) => {
    if (!item.read_at) void run((db) => markNotificationsRead(db, [item.id]));
    if (item.route) router.push(item.route as Href);
  };
  const clear = async () => {
    if (!(await confirm({ title: 'Bildirimler temizlensin mi?', message: 'Liste boşalır. Ürün, stok ve satış kayıtlarınız etkilenmez.', confirmLabel: 'Temizle', destructive: true }))) return;
    void run(async (db) => { await clearNotifications(db); toast('Bildirimler temizlendi.'); });
  };

  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: 'Bildirimler', headerRight: () => <IconButton name="settings-outline" label="Bildirim ayarları" onPress={() => router.push('/settings/notifications')} /> }} />
      {!items ? (error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />) : (
        <FlatList
          data={items}
          keyExtractor={(n) => String(n.id)}
          contentContainerStyle={styles.list}
          onEndReached={loadMore}
          ListHeaderComponent={items.length ? (
            <View style={styles.actions}>
              {unread ? <Button kind="secondary" title="Tümü okundu" disabled={busy} onPress={() => void run((db) => markNotificationsRead(db))} style={styles.action} /> : null}
              <Button kind="danger" title="Temizle" disabled={busy} onPress={() => void clear()} style={styles.action} />
            </View>
          ) : undefined}
          ListEmptyComponent={<EmptyState icon="notifications-outline" title="Bildirim yok" message="Biten veya azalan stok, yaklaşan son kullanma tarihleri, eşleşmeyen POS kayıtları ve geciken yedekler burada listelenir." />}
          ListFooterComponent={items.length ? <ListFooter hasMore={hasMore} /> : undefined}
          renderItem={({ item, index }) => {
            const { icon, tone } = LOOK[item.kind];
            const day = toDay(item.created_at);
            const heading = index === 0 || toDay(items[index - 1].created_at) !== day;
            return (
              <View style={styles.item}>
                {heading ? <Txt variant="heading" accessibilityRole="header" style={styles.heading}>{day === toDay() ? 'Bugün' : formatDay(day)}</Txt> : null}
                <Card style={[styles.card, !item.read_at && styles.unread]}>
                  <Pressable accessibilityRole="button" accessibilityLabel={`${item.read_at ? '' : 'Okunmadı. '}${item.title}. ${item.body}`} onPress={() => open(item)} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
                    <View style={[styles.icon, { backgroundColor: toneColors[tone].bg }]}><Icon name={icon} size={20} color={toneColors[tone].fg} /></View>
                    <View style={styles.texts}>
                      <Txt variant={item.read_at ? 'body' : 'strong'}>{item.title}</Txt>
                      <Txt variant="small">{item.body}</Txt>
                    </View>
                    <View style={styles.side}>
                      <Txt variant="small">{formatTime(item.created_at)}</Txt>
                      {item.read_at ? null : <View style={styles.dot} />}
                    </View>
                  </Pressable>
                </Card>
              </View>
            );
          }}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: { padding: spacing.lg, gap: spacing.sm },
  actions: { flexDirection: 'row', gap: spacing.sm },
  action: { flex: 1 },
  item: { gap: spacing.sm },
  heading: { marginTop: spacing.sm },
  card: { padding: 0 },
  unread: { borderColor: colors.primaryLight },
  row: { flexDirection: 'row', gap: spacing.md, padding: spacing.md, minHeight: 64 },
  pressed: { opacity: 0.6 },
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  texts: { flex: 1, gap: 2 },
  side: { alignItems: 'flex-end', gap: spacing.sm },
  dot: { width: 10, height: 10, borderRadius: radius.full, backgroundColor: colors.primary },
});
