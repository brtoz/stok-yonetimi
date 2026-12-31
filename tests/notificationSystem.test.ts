import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { runNotificationCheck } from '@/features/notifications/check';
import { onNotificationTap } from '@/features/notifications/system';
import { closeDay } from '@/services/dayEnd';
import { MAX_DAY_ENDS, saveNotificationSettings, timeOn } from '@/services/notifications';
import { adjustStock } from '@/services/stock';
import { toDay } from '@/lib/dates';

import { addProduct, testDb } from './helpers';

type Request = { identifier?: string; content: { title: string; data: Record<string, unknown> }; trigger: { type?: string } | null };
const phone = vi.hoisted(() => ({
  granted: true, scheduled: new Map<string, unknown>(), presented: [] as unknown[], calls: 0, last: null as unknown, cleared: 0,
}));
vi.mock('react-native', () => ({ Platform: { OS: 'android' }, StyleSheet: { create: <T>(s: T) => s } }));
vi.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 5 }, IosAuthorizationStatus: { PROVISIONAL: 3 }, SchedulableTriggerInputTypes: { DATE: 'date' },
  getPermissionsAsync: async () => ({ granted: phone.granted, canAskAgain: false }),
  setNotificationChannelAsync: async () => null,
  getAllScheduledNotificationsAsync: async () => [...phone.scheduled.values()],
  cancelScheduledNotificationAsync: async (id: string) => { phone.calls++; phone.scheduled.delete(id); },
  scheduleNotificationAsync: async (r: Request) => { phone.calls++; if (r.trigger?.type) phone.scheduled.set(r.identifier!, r); else phone.presented.push(r); },
  addNotificationResponseReceivedListener: () => ({ remove: () => undefined }),
  getLastNotificationResponse: () => phone.last,
  clearLastNotificationResponse: () => { phone.cleared++; phone.last = null; },
}));

let db: Db;
beforeEach(async () => {
  vi.useFakeTimers({ now: timeOn(toDay(), '12:00'), toFake: ['Date'] });
  Object.assign(phone, { granted: true, scheduled: new Map(), presented: [], calls: 0, last: null, cleared: 0 });
  db = await testDb();
});
const presented = () => phone.presented as Request[];

describe('telefon bildirimleri', () => {
  it('bildirimler açılınca süren durumlar yığın halinde gönderilmez, sonraki olaylar tek bildirimde toplanır', async () => {
    const ids = [];
    for (let i = 1; i <= 4; i++) ids.push(await addProduct(db, { name: `Ürün ${i}`, minimumStock: 2000, initialStock: i === 1 ? 1000 : 5000 }));
    await saveNotificationSettings(db, { notificationsEnabled: true });
    await runNotificationCheck(db);
    expect(presented()).toEqual([]);
    for (const id of ids.slice(1)) await adjustStock(db, { productId: id, type: 'manual_out', quantity: 4000 });
    await Promise.all([runNotificationCheck(db), runNotificationCheck(db)]);
    expect(presented().map((r) => r.content.title)).toEqual(['3 ürün kritik seviyede']);
  });
  it('plan yalnızca değişince yenilenir ve başka bildirimlere dokunmaz', async () => {
    phone.scheduled.set('baska', { identifier: 'baska', content: {} });
    await saveNotificationSettings(db, { notificationsEnabled: true });
    await runNotificationCheck(db);
    expect(phone.scheduled.size).toBe(MAX_DAY_ENDS + 1);
    phone.calls = 0;
    await runNotificationCheck(db);
    expect(phone.calls).toBe(0);
    await closeDay(db, toDay());
    await runNotificationCheck(db);
    expect(phone.calls).toBe(1);
    await saveNotificationSettings(db, { dayEndTime: '20:00' });
    await runNotificationCheck(db);
    expect(phone.scheduled.size).toBe(MAX_DAY_ENDS);
    await saveNotificationSettings(db, { notificationsEnabled: false });
    await runNotificationCheck(db);
    expect([...phone.scheduled.keys()]).toEqual(['baska']);
  });
  it('izin yoksa gönderilmez ama kayıt tutulur', async () => {
    phone.granted = false;
    await saveNotificationSettings(db, { notificationsEnabled: true });
    const id = await addProduct(db, { initialStock: 1000 });
    await adjustStock(db, { productId: id, type: 'manual_out', quantity: 1000 });
    await runNotificationCheck(db);
    expect([presented().length, phone.scheduled.size]).toEqual([0, 0]);
    expect(await db.all('SELECT kind FROM notifications')).toEqual([{ kind: 'out' }]);
  });
  it('uygulamayı açan bildirimin hedefi bir kez iletilir', () => {
    phone.last = { notification: { request: { content: { data: { url: '/expiry', ids: [3, 'x'] } } } } };
    const listener = vi.fn();
    onNotificationTap(listener);
    onNotificationTap(listener);
    expect(listener.mock.calls).toEqual([['/expiry', [3]]]);
  });
});
