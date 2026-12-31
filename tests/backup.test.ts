import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDb } from '@/db/createDb';
import { migrate } from '@/db/schema';
import type { RawDriver } from '@/db/types';
import { DEVICE_SETTINGS_SQL, isImageName, keepDeviceSettings, toMemoryImage, validateBackup } from '@/lib/backupCheck';
import { readZipEntries, readZipEntry, zipWriter, type ReadAt } from '@/lib/zip';
import { getSettings, updateSettings, type Settings } from '@/services/settings';

const reader = (bytes: Uint8Array): ReadAt => async (offset, length) => bytes.slice(offset, offset + length);
const join8 = (chunks: Uint8Array[]) => new Uint8Array(Buffer.concat(chunks));

const driver = (sqlite: DatabaseSync): RawDriver => ({
  exec: async (sql) => void sqlite.exec(sql),
  run: async (sql, params) => {
    const r = sqlite.prepare(sql).run(...params);
    return { lastId: Number(r.lastInsertRowid), changes: Number(r.changes) };
  },
  all: async <T>(sql: string, params: (string | number | null)[]) => sqlite.prepare(sql).all(...params) as T[],
});

describe('zip', () => {
  it('büyük ve küçük dosyaları yazar, standart araçlarla ve kendi okuyucumuzla açılır', async () => {
    const big = Uint8Array.from({ length: 1_300_000 }, (_, i) => (i * 7919) >> 5);
    const chunks: Uint8Array[] = [];
    const zip = zipWriter(async (c) => void chunks.push(c.slice()));
    await zip.add('stok.db', big, true);
    await zip.add('images/a.jpg', big);
    await zip.add('boş.txt', new Uint8Array());
    await zip.finish();
    const bytes = join8(chunks);
    expect(Object.keys(unzipSync(bytes))).toEqual(['stok.db', 'images/a.jpg', 'boş.txt']);
    const entries = await readZipEntries(reader(bytes), bytes.length);
    expect(entries.map((e) => e.name)).toEqual(['stok.db', 'images/a.jpg', 'boş.txt']);
    for (const entry of entries.slice(0, 2)) expect(Buffer.compare(await readZipEntry(reader(bytes), entry), big)).toBe(0);
    expect(await readZipEntry(reader(bytes), entries[2])).toHaveLength(0);
  });

  it('zip olmayan, kesik ve bozulmuş dosyayı reddeder', async () => {
    const bytes = zipSync({ 'a.txt': strToU8('merhaba merhaba') }, { level: 0 });
    await expect(readZipEntries(reader(strToU8('x'.repeat(100))), 100)).rejects.toThrow('zip dosyası değil');
    await expect(readZipEntries(reader(new Uint8Array()), 0)).rejects.toThrow('zip dosyası değil');
    await expect(readZipEntries(reader(bytes.slice(0, -10)), bytes.length - 10)).rejects.toThrow();
    const changed = bytes.slice();
    changed[40] ^= 255;
    const [entry] = await readZipEntries(reader(changed), changed.length);
    await expect(readZipEntry(reader(changed), entry)).rejects.toThrow('bozuk');
  });
});

describe('yedek denetimi', () => {
  let dir: string;
  let open: DatabaseSync[];
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'yedek-')); open = []; });
  afterEach(() => { open.forEach((d) => d.close()); rmSync(dir, { recursive: true }); });
  const openFile = (name: string) => {
    const sqlite = new DatabaseSync(join(dir, name));
    open.push(sqlite);
    return { sqlite, raw: driver(sqlite) };
  };
  const reopen = (bytes: Uint8Array) => {
    writeFileSync(join(dir, 'kopya.db'), bytes);
    return openFile('kopya.db');
  };

  it('WAL kipindeki veritabanının işaretini temizler ve kabul eder', async () => {
    const { raw } = openFile('asil.db');
    await raw.exec('PRAGMA journal_mode = WAL');
    await migrate(raw);
    await raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const bytes = new Uint8Array(readFileSync(join(dir, 'asil.db')));
    expect([bytes[18], bytes[19]]).toEqual([2, 2]);
    const image = toMemoryImage(bytes);
    expect([image[18], image[19], bytes[18]]).toEqual([1, 1, 2]);
    await expect(validateBackup(reopen(image).raw)).resolves.toBeUndefined();
  });

  it('SQLite olmayan, yabancı, yeni sürüm ve bozuk veritabanını reddeder', async () => {
    expect(() => toMemoryImage(strToU8('x'.repeat(2000)))).toThrow('veritabanı değil');

    const foreign = openFile('yabanci.db').raw;
    await foreign.exec('CREATE TABLE a (x); PRAGMA user_version = 1');
    await expect(validateBackup(foreign)).rejects.toMatchObject({ code: 'invalid_backup' });

    const newer = openFile('yeni.db').raw;
    await migrate(newer);
    await newer.exec('PRAGMA user_version = 99');
    await expect(validateBackup(newer)).rejects.toMatchObject({ code: 'newer_backup' });

    await migrate(openFile('bozuk.db').raw);
    const bytes = new Uint8Array(readFileSync(join(dir, 'bozuk.db')));
    bytes.fill(0xff, 4096 * 3, 4096 * 6);
    await expect(validateBackup(reopen(bytes).raw)).rejects.toMatchObject({ code: 'invalid_backup' });
  });

  it('tablosu ya da görünümü eksik yedeği reddeder', async () => {
    for (const drop of ['DROP TABLE reconciliation_days', 'DROP VIEW payment_facts']) {
      const raw = driver(new DatabaseSync(':memory:'));
      await migrate(raw);
      await expect(validateBackup(raw)).resolves.toBeUndefined();
      await raw.exec(drop);
      await expect(validateBackup(raw)).rejects.toMatchObject({ code: 'invalid_backup' });
    }
  });

  it('telefona özgü ayarlar yedekten alınmaz, ötekiler taşınır', async () => {
    const make = async (values: Partial<Settings>) => {
      const raw = driver(new DatabaseSync(':memory:'));
      await migrate(raw);
      const db = createDb(raw);
      await updateSettings(db, values);
      return { raw, db };
    };
    const old = { businessName: 'Bakkal', driveKeep: 14, notifyTime: '08:00', driveAuto: true, driveLastAt: 5, driveLastError: 'x', notificationsEnabled: true };
    const fresh = await make({});
    const toNewPhone = await make(old);
    await keepDeviceSettings(toNewPhone.raw, await fresh.db.all(DEVICE_SETTINGS_SQL));
    expect(await getSettings(toNewPhone.db)).toMatchObject({
      businessName: 'Bakkal', driveKeep: 14, notifyTime: '08:00', driveAuto: false, driveLastAt: null, driveLastError: null, notificationsEnabled: false,
    });
    const live = await make({ driveAuto: true, driveLastAt: 99, notificationsEnabled: false });
    const samePhone = await make(old);
    await keepDeviceSettings(samePhone.raw, await live.db.all(DEVICE_SETTINGS_SQL));
    expect(await getSettings(samePhone.db)).toMatchObject({ driveAuto: true, driveLastAt: 99, driveLastError: null, notificationsEnabled: false });
  });

  it('klasör dışına çıkan görsel adlarını kabul etmez', () => {
    expect(isImageName('1700000000000-123.jpg')).toBe(true);
    for (const name of ['../stok.db', 'a/b.jpg', '..', '.gizli', '', 'data:image/png;base64,xx']) expect(isImageName(name)).toBe(false);
  });

  it('kuyruktaki tekil iş, süren transaction bitmeden başlamaz', async () => {
    const { raw } = openFile('kuyruk.db');
    await migrate(raw);
    const db = createDb(raw);
    const order: string[] = [];
    await Promise.all([
      db.tx(async (tx) => { await tx.run('DELETE FROM counters'); await new Promise((r) => setTimeout(r, 20)); order.push('tx'); }),
      db.exclusive(async () => void order.push('yedek')),
      db.all('SELECT 1').then(() => order.push('sorgu')),
    ]);
    expect(order).toEqual(['tx', 'yedek', 'sorgu']);
  });
});
