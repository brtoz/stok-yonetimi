import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '@/db/types';
import { addDays, toDay } from '@/lib/dates';
import { AppError, errorMessage, isCorrupt, isDiskFull } from '@/lib/errors';
import { getBackupState } from '@/services/backupReminder';
import { collectNotifications, markNotificationsRead, planNotifications, summarize, timeOn } from '@/services/notifications';
import { getSettings, updateSettings } from '@/services/settings';

import { addProduct, testDb } from './helpers';

const DAY = 864e5;
let db: Db;
let now: number;
beforeEach(async () => {
  db = await testDb();
  now = timeOn(toDay(), '12:00');
  await updateSettings(db, { notifyDayEnd: false, notifyOut: false, notifyCritical: false });
});
const age = (days: number) => db.run('UPDATE products SET created_at = ?, updated_at = ?', [now - days * DAY, now - days * DAY]);
const stock = async (count: number) => { for (let i = 0; i < count; i++) await addProduct(db, { name: `Ürün ${i}`, initialStock: 1000 }); };
const state = async (at = now) => getBackupState(db, await getSettings(db), at);
const title = async (at = now) => (await state(at)).alert?.title ?? null;
const collect = async (at: number) => (await collectNotifications(db, at)).map((n) => `${n.kind}: ${n.title}`);

describe('yedek hatırlatması', () => {
  it('boş ya da az kayıtlı yeni kurulumda ve süre dolmadan uyarmaz', async () => {
    expect(await title()).toBeNull();
    await stock(3);
    await age(60);
    expect(await state()).toMatchObject({ alert: null, next: null });
    await stock(10);
    await age(6);
    expect(await title()).toBeNull();
    await age(8);
    expect(await title()).toBe('Kayıtlarınızın yedeği yok');
    await updateSettings(db, { backupReminderDays: 0 });
    expect(await title()).toBeNull();
  });
  it('en yeni yedeğe bakar; yedekten sonra kayıt yoksa uyarmaz', async () => {
    await stock(2);
    await updateSettings(db, { fileBackupAt: now - 20 * DAY, driveLastAt: now - 9 * DAY });
    expect(await title()).toBe('Son yedek 9 gün önce');
    await updateSettings(db, { backupReminderDays: 14 });
    expect(await title()).toBeNull();
    await updateSettings(db, { backupReminderDays: 7, fileBackupAt: now + 30 * DAY });
    expect(await title()).toBeNull();
    // Son kayıt yedekten önce: bir ay geçse de yedek tamdır.
    const later = Date.now() + 1000;
    await updateSettings(db, { fileBackupAt: later, driveLastAt: null });
    expect(await title(later + 30 * DAY)).toBeNull();
  });
  it('geri yükleme süreyi yeniden başlatır', async () => {
    await stock(10);
    await age(60);
    await updateSettings(db, { lastRestoreAt: now - 2 * DAY });
    expect(await title()).toBeNull();
    expect(await title(now + 6 * DAY)).toBe('Kayıtlarınızın yedeği yok');
  });
  it('Drive: oturum hatası hemen, bağlantı hatası iki gün sürerse bildirilir; otomatik kapalıysa bildirilmez', async () => {
    await stock(1);
    await updateSettings(db, { backupReminderDays: 0, driveAuto: true, driveLastAt: now - DAY, driveLastError: 'Ulaşılamadı', driveLastErrorCode: 'drive_network' });
    expect(await title()).toBeNull();
    expect(await title(now + 1.5 * DAY)).toBe('Drive yedeği alınamıyor');
    await updateSettings(db, { driveLastErrorCode: 'drive_auth' });
    expect((await state()).alert).toMatchObject({ kind: 'drive', subtitle: 'Google hesabınızı yeniden bağlayın.' });
    await updateSettings(db, { driveAuto: false });
    expect(await title()).toBeNull();
  });
  it('bildirim her dönemde bir kez kaydedilir, yedek alınınca kapanır', async () => {
    await stock(2);
    await updateSettings(db, { fileBackupAt: now - 8 * DAY });
    const events = await collectNotifications(db, now);
    expect(events).toMatchObject([{ kind: 'backup', title: 'Son yedek 8 gün önce', route: '/settings/backup' }]);
    expect(summarize(events)).toBeNull();
    expect(await collect(now + 2 * DAY)).toEqual([]);
    expect(await collect(now + 7 * DAY)).toEqual(['backup: Son yedek 15 gün önce']);
    await updateSettings(db, { fileBackupAt: Date.now() + 1000 });
    expect(await collect(now + 7 * DAY)).toEqual([]);
    expect(await db.all("SELECT 1 FROM notifications WHERE instr(dedupe_key, '~') = 0")).toEqual([]);
  });
  it('telefon bildirimi süre dolunca, görülene kadar günde bir planlanır', async () => {
    await stock(2);
    await updateSettings(db, { notificationsEnabled: true, fileBackupAt: now - 2 * DAY });
    const today = toDay(now);
    const plan = async () => (await planNotifications(db, now)).map((p) => [p.id, p.channel, p.route, p.title]);
    // Süre öğlen doluyor, bildirim saati 09:00: ertesi sabah gelir.
    expect(await plan()).toEqual([[`backup:${addDays(today, 6)}`, 'backup', '/settings/backup', 'Yedek alma zamanı']]);
    await updateSettings(db, { fileBackupAt: now - 8 * DAY });
    const [event] = await collectNotifications(db, now);
    expect(await plan()).toEqual([[`backup:${addDays(today, 1)}`, 'backup', '/settings/backup', 'Son yedek 8 gün önce']]);
    await markNotificationsRead(db, [event.id]);
    expect(await plan()).toEqual([[`backup:${addDays(today, 7)}`, 'backup', '/settings/backup', 'Yedek alma zamanı']]);
    await updateSettings(db, { notifyBackup: false });
    expect(await plan()).toEqual([]);
  });
});

it('dolu depolama ve bozuk dosya hataları tanınır', () => {
  const full = [
    'Calling the \'runAsync\' function has failed\n→ Caused by: Error code 13: database or disk is full', "Unable to write to a file handle: 'write failed: ENOSPC (No space left on device)'",
    'SQLITE_FULL', 'The file couldn’t be saved because the volume “Data” is out of space.',
  ];
  for (const message of full) {
    expect(isDiskFull(new Error(message))).toBe(true);
    expect(errorMessage(new Error(message))).toContain('yer açın');
  }
  for (const message of ['Error code 1: near "x"', 'Error code 130: x', 'network']) expect(isDiskFull(new Error(message))).toBe(false);
  expect(errorMessage(new AppError('ENOSPC özel'))).toBe('ENOSPC özel');
  expect([isCorrupt(new Error('Error code 11: database disk image is malformed')), isCorrupt(new Error('Error code 26: file is not a database')), isCorrupt(new Error('Error code 5: locked'))]).toEqual([true, true, false]);
});
