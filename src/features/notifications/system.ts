import * as Notifications from 'expo-notifications';
import { AndroidImportance, IosAuthorizationStatus } from 'expo-notifications';
import { Platform } from 'react-native';

import type { Channel, PlannedNotification, PushMessage } from '@/services/notifications';
import { colors } from '@/theme';

/** Telefon bildirimleri. Web karşılığı system.web.ts dosyasındadır. */
export const systemNotificationsAvailable = true;

const PREFIX = 'stok-plan:';
const CHANNEL_NAMES: Record<Channel, string> = {
  stock: 'Stok uyarıları', expiry: 'Son kullanma tarihi', dayend: 'Gün sonu hatırlatması', pos: 'POS mutabakatı', price: 'Fiyat değişiklikleri', backup: 'Yedek hatırlatması', credit: 'Ödeme sözü hatırlatması',
};

export type Permission = 'granted' | 'ask' | 'denied';
const toPermission = (p: Notifications.NotificationPermissionsStatus): Permission =>
  p.granted || p.ios?.status === IosAuthorizationStatus.PROVISIONAL ? 'granted' : p.canAskAgain ? 'ask' : 'denied';

export const getPermission = async (): Promise<Permission> => toPermission(await Notifications.getPermissionsAsync());

async function ensureChannels(): Promise<void> {
  if (Platform.OS !== 'android') return;
  for (const [id, name] of Object.entries(CHANNEL_NAMES)) {
    await Notifications.setNotificationChannelAsync(id, { name, importance: AndroidImportance.DEFAULT, lightColor: colors.primary });
  }
}

/** Android 13+ izin penceresini ancak bir kanal varsa gösterir. */
export async function requestPermission(): Promise<Permission> {
  await ensureChannels();
  return toPermission(await Notifications.requestPermissionsAsync());
}

const content = (message: PushMessage, data: Record<string, unknown>): Notifications.NotificationContentInput => ({
  title: message.title, body: message.body, data: { url: message.route, ...data }, color: colors.primary,
});

export async function present(message: PushMessage & { ids: number[] }): Promise<void> {
  await ensureChannels();
  await Notifications.scheduleNotificationAsync({ content: content(message, { ids: message.ids }), trigger: Platform.OS === 'android' ? { channelId: message.channel } : null });
}

/** Bekleyen bildirimleri plana eşitler. Yalnızca bu uygulamanın planladıklarına dokunur, değişmeyeni yeniden kurmaz. */
export async function reconcile(plan: PlannedNotification[]): Promise<void> {
  if (plan.length) await ensureChannels();
  const pending = new Map((await Notifications.getAllScheduledNotificationsAsync())
    .filter((r) => r.identifier.startsWith(PREFIX)).map((r) => [r.identifier, r.content.data?.signature]));
  const wanted = new Set(plan.map((p) => PREFIX + p.id));
  for (const identifier of pending.keys()) {
    if (!wanted.has(identifier)) await Notifications.cancelScheduledNotificationAsync(identifier);
  }
  for (const item of plan) {
    const identifier = PREFIX + item.id;
    const signature = [item.at, item.title, item.body, item.route, item.channel].join('|');
    // Plan hazırlanırken saati geçmiş olabilir.
    if (pending.get(identifier) === signature || item.at <= Date.now()) continue;
    await Notifications.scheduleNotificationAsync({
      identifier, content: content(item, { signature }),
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: item.at, channelId: item.channel },
    });
  }
}

/** Dokunulan bildirimin hedefi. Uygulama bildirimle açıldıysa o da bir kez iletilir. */
export function onNotificationTap(listener: (url: string, ids: number[]) => void): () => void {
  const open = (response: Notifications.NotificationResponse) => {
    const { url, ids } = response.notification.request.content.data ?? {};
    Notifications.clearLastNotificationResponse();
    if (typeof url === 'string' && url.startsWith('/')) listener(url, Array.isArray(ids) ? ids.filter((id): id is number => typeof id === 'number') : []);
  };
  const subscription = Notifications.addNotificationResponseReceivedListener(open);
  const initial = Notifications.getLastNotificationResponse();
  if (initial) open(initial);
  return () => subscription.remove();
}

export function onNotificationShown(listener: () => void): () => void {
  const subscription = Notifications.addNotificationReceivedListener(listener);
  return () => subscription.remove();
}

/** Uygulama açıkken gelen bildirim görünür ama ses çıkarmaz. */
export function setForegroundBehavior(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
  });
}
