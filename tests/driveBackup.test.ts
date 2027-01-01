import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { backupToDrive, deleteDriveBackup, getDriveJob, runDriveBackupIfDue } from '@/features/backup/drive';
import { driveError } from '@/features/backup/driveErrors';
import { readSummary } from '@/lib/backupCheck';
import { getBackupState } from '@/services/backupReminder';
import { getSettings, updateSettings } from '@/services/settings';

import { addProduct, testDb } from './helpers';

const HOUR = 3_600_000;
const phone = vi.hoisted(() => ({
  db: null as unknown, files: new Map<string, string>(), network: { isConnected: true, type: 'WIFI' }, account: 'a@example.com' as string | null,
  uploads: 0, pruned: [] as number[], error: null as unknown, handles: 0, temp: 0, during: null as (() => Promise<void>) | null,
}));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('@/db/client', () => ({ openAppDatabase: async () => phone.db }));
vi.mock('expo-crypto', async () => {
  const { createHash, randomUUID } = await import('node:crypto');
  return { CryptoDigestAlgorithm: { SHA256: 'sha256' }, randomUUID, digestStringAsync: async (_: string, text: string) => createHash('sha256').update(text).digest('hex') };
});
vi.mock('expo-network', () => ({ NetworkStateType: { WIFI: 'WIFI', ETHERNET: 'ETHERNET' }, getNetworkStateAsync: async () => phone.network }));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'doc', cache: 'cache' }, FileMode: { ReadOnly: 'r' }, Directory: class {},
  File: class {
    path: string;
    constructor(...parts: string[]) { this.path = parts.join('/'); }
    async text() { const text = phone.files.get(this.path); if (text === undefined) throw new Error('yok'); return text; }
    async write(text: string) { phone.files.set(this.path, text); }
  },
}));
vi.mock('@/lib/backup', () => ({
  createBackupFile: async () => {
    phone.temp++;
    return {
      name: 'yedek.zip', size: 4, digest: async () => 'md5', parentDirectory: { delete: () => { phone.temp--; } },
      open: () => { phone.handles++; return { offset: 0, readBytes: async (n: number) => new Uint8Array(n), close: () => { phone.handles--; } }; },
    };
  },
}));
vi.mock('@/features/backup/googleAuth', () => ({ currentAccount: async () => phone.account, getToken: async () => 't', refreshToken: async () => 't' }));
vi.mock('@/features/backup/driveApi', () => ({
  createDrive: () => ({
    upload: async () => { if (phone.error) throw phone.error; await phone.during?.(); return { id: `yedek-${++phone.uploads}` }; },
    prune: async (keep: number) => { phone.pruned.push(keep); },
    remove: async () => undefined,
  }),
}));

let db: Db;
beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 5, 1, 9), toFake: ['Date'] });
  db = await testDb();
  Object.assign(phone, { db, files: new Map(), network: { isConnected: true, type: 'WIFI' }, account: 'a@example.com', uploads: 0, pruned: [], error: null, handles: 0, temp: 0, during: null });
  await addProduct(db);
  await updateSettings(db, { driveAuto: true });
});
const later = (hours: number) => vi.setSystemTime(Date.now() + hours * HOUR);
const clean = () => [phone.handles, phone.temp, getDriveJob()];

describe('Drive yedekleme akışı', () => {
  it('otomatik yedek günde bir ve yalnızca veri değiştiyse alınır', async () => {
    await Promise.all([runDriveBackupIfDue(), runDriveBackupIfDue()]);
    expect([phone.uploads, phone.pruned]).toEqual([1, [7]]);
    expect(await getSettings(db)).toMatchObject({ driveLastAt: Date.now(), driveLastError: null });
    await addProduct(db, { name: 'Süt' });
    await runDriveBackupIfDue();
    expect(phone.uploads).toBe(1);
    later(21);
    await runDriveBackupIfDue();
    expect(phone.uploads).toBe(2);
    later(21);
    await runDriveBackupIfDue();
    expect(phone.uploads).toBe(2);
    expect(clean()).toEqual([0, 0, null]);
  });
  it('yükleme sürerken girilen kayıt yedekte sayılmaz', async () => {
    phone.during = async () => { later(1); await addProduct(db, { name: 'Süt' }); later(1); };
    await backupToDrive(db);
    const last = (await getSettings(db)).driveLastAt!;
    expect((await readSummary(db)).lastRecordAt!).toBeGreaterThan(last);
    expect((await getBackupState(db, await getSettings(db))).next).not.toBeNull();
  });
  it('mobil veride otomatik yedek beklenir, elle yedek alınır', async () => {
    phone.network.type = 'CELLULAR';
    await runDriveBackupIfDue();
    expect(phone.uploads).toBe(0);
    await backupToDrive(db);
    expect(phone.uploads).toBe(1);
    await updateSettings(db, { driveWifiOnly: false });
    await addProduct(db, { name: 'Süt' });
    later(21);
    await runDriveBackupIfDue();
    expect(phone.uploads).toBe(2);
  });
  it('hata kaydedilir, giderek seyrekleşen aralıkla denenir, geçici dosya kalmaz', async () => {
    phone.error = driveError('drive_quota');
    await runDriveBackupIfDue();
    expect((await getSettings(db)).driveLastError).toContain('dolu');
    expect(clean()).toEqual([0, 0, null]);
    phone.error = null;
    await runDriveBackupIfDue();
    expect(phone.uploads).toBe(0);
    later(1);
    await runDriveBackupIfDue();
    expect(phone.uploads).toBe(1);
    expect((await getSettings(db)).driveLastError).toBeNull();
  });
  it('durdurulan yedekleme hata sayılmaz; kapanan oturum bildirilir', async () => {
    phone.error = driveError('drive_cancelled');
    await expect(backupToDrive(db)).rejects.toMatchObject({ code: 'drive_cancelled' });
    expect((await getSettings(db)).driveLastError).toBeNull();
    phone.account = null;
    await runDriveBackupIfDue();
    expect((await getSettings(db)).driveLastError).toContain('yeniden bağlayın');
    expect((await getSettings(db)).driveLastErrorCode).toBe('drive_auth');
  });
  it('son yedek silinirse veri değişmese de yenisi alınır', async () => {
    await runDriveBackupIfDue();
    await deleteDriveBackup(db, 'yedek-1');
    await runDriveBackupIfDue();
    expect(phone.uploads).toBe(2);
  });
});
