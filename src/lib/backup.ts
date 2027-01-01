import { randomUUID } from 'expo-crypto';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { backupDatabaseAsync, deserializeDatabaseAsync } from 'expo-sqlite';
import { Platform } from 'react-native';

import { expoDriver, getDb, notifyChange, repairDatabase, withSqlite } from '@/db/client';
import { replaceDatabaseFile } from '@/db/files';
import { updateSettings } from '@/services/settings';

import { DEVICE_SETTINGS_SQL, isImageName, keepDeviceSettings, readSummary, toMemoryImage, validateBackup, type DataSummary } from './backupCheck';
import { formatTime, toDay } from './dates';
import { AppError } from './errors';
import { imageDirectory } from './images';
import { readZipEntries, readZipEntry, zipWriter, type ReadAt } from './zip';

const DB_ENTRY = 'stok.db';
const INFO_ENTRY = 'yedek.json';
const IMAGE_PREFIX = 'images/';
/** Ham dosya paylaşımındaki klasör; yedekle karışmasın diye `stok.db` kökte durmaz. */
export const RAW_PREFIX = 'ham-veri/';
const web = Platform.OS === 'web';

const imageNames = (rows: { image_path: string }[]) => rows.map((r) => r.image_path).filter(isImageName);
const IMAGE_SQL = 'SELECT DISTINCT image_path FROM products WHERE image_path IS NOT NULL';

export const stamp = (at: number) => `${toDay(at)}-${formatTime(at).replace(':', '')}`;

/** Veritabanının tutarlı bir kopyasını alır; `fill` onu ve ürün görsellerini zip olarak parça parça yazar. */
export async function snapshot() {
  const { bytes, images } = await withSqlite(async (sqlite) => ({
    // serialize, WAL dosyasındaki henüz aktarılmamış sayfaları da içerir.
    bytes: await sqlite.serializeAsync(),
    images: imageNames(await sqlite.getAllAsync<{ image_path: string }>(IMAGE_SQL)),
  }));
  const now = Date.now();
  const fill = async (write: (chunk: Uint8Array) => Promise<void>) => {
    const zip = zipWriter(write);
    await zip.add(INFO_ENTRY, new TextEncoder().encode(JSON.stringify({ app: 'stok-yonetimi', createdAt: now })));
    await zip.add(DB_ENTRY, bytes, true);
    for (const image of web ? [] : images) {
      const file = new File(imageDirectory(), image);
      if (file.exists) await zip.add(IMAGE_PREFIX + image, await file.bytes());
    }
    await zip.finish();
  };
  return { name: `stok-yedek-${stamp(now)}.zip`, at: now, fill };
}

export type Fill = Awaited<ReturnType<typeof snapshot>>['fill'];

/** `directory` içine `name` adıyla yazar; yarım kalan dosya bırakmaz. */
export async function writeZip(directory: Directory, name: string, fill: Fill): Promise<File> {
  const file = new File(directory, name);
  file.create({ overwrite: true });
  const handle = file.open(FileMode.WriteOnly);
  try {
    await fill((chunk) => handle.writeBytes(chunk.slice()));
  } catch (error) {
    try { file.delete(); } catch { /* sonraki yazma üzerine yazar */ }
    throw error;
  } finally {
    handle.close();
  }
  return file;
}

/**
 * Önbellekteki `folder` klasörünü boşaltıp verir. Paylaşılan ve Drive'a yüklenen dosyalar birbirini
 * silmesin diye her kullanım kendi klasörünü kullanır.
 */
export function emptyCacheFolder(folder: string): Directory {
  const directory = new Directory(Paths.cache, folder);
  if (directory.exists) directory.delete();
  directory.create({ intermediates: true });
  return directory;
}

/** Yedeği önbelleğe yazar (yalnızca telefonda). */
export async function createBackupFile(folder: string): Promise<File> {
  const { name, fill } = await snapshot();
  return writeZip(emptyCacheFolder(folder), name, fill);
}

export async function shareZip(file: File, dialogTitle: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new AppError('Bu cihazda dosya paylaşımı kullanılamıyor.');
  await Sharing.shareAsync(file.uri, { mimeType: 'application/zip', dialogTitle });
}

/** Yedek dosyasını oluşturup paylaşım panelini açar; web önizlemesinde indirir. Hazırlanma anını kaydeder. */
export async function shareBackup(): Promise<void> {
  const { name, at, fill } = await snapshot();
  if (web) {
    const chunks: BlobPart[] = [];
    await fill(async (chunk) => void chunks.push(chunk.slice()));
    const url = URL.createObjectURL(new Blob(chunks, { type: 'application/zip' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } else {
    // Alıcı uygulama dosyayı sonradan okuyabildiği için bir önceki yedek ancak yenisi alınırken silinir.
    await shareZip(await writeZip(emptyCacheFolder('yedek'), name, fill), 'Yedeği kaydet veya gönder');
  }
  await updateSettings(getDb(), { fileBackupAt: at });
}

export interface BackupSource {
  uri: string;
  file?: Blob;
  /** Dosya seçicinin geçici kopyası değilse kapatılırken silinmez */
  keep?: boolean;
}
export interface OpenedBackup {
  createdAt: number | null;
  summary: DataSummary;
  /** Telefondaki kayıtlar; `newSales` yedekten sonra girilen satışlardır. Okunamıyorsa null. */
  live: DataSummary | null;
  /** Yedeğin açılınca kaplayacağı yaklaşık yer */
  size: number;
  /** Canlı veriyi yedekle değiştirir; hata olursa mevcut veri olduğu gibi kalır. `undo`: kayıtlar bir yedekten değil, telefondaki kopyadan gelir. */
  restore: (options?: { undo?: boolean }) => Promise<void>;
  /** Canlı veritabanı açılamıyorken kullanılır: bozuk dosyayı ayırır, yerine yedeği koyar ve açar. */
  recover: (options?: { undo?: boolean }) => Promise<void>;
  /** Vazgeçilse de çağrılmalıdır; geçici kopyaları kaldırır. */
  close: () => Promise<void>;
}

/** Seçilen dosyayı denetler. Bu aşamada canlı veriye dokunulmaz. */
export async function openBackup(asset: BackupSource): Promise<OpenedBackup> {
  const source = openSource(asset);
  let staging: Awaited<ReturnType<typeof deserializeDatabaseAsync>> | null = null;
  const close = async () => {
    source.close();
    await staging?.closeAsync().catch(() => undefined);
    staging = null;
  };
  try {
    const entries = await readZipEntries(source.read, source.size);
    const dbEntry = entries.find((e) => e.name === DB_ENTRY);
    if (!dbEntry) {
      throw new AppError(entries.some((e) => e.name.startsWith(RAW_PREFIX))
        ? 'Bu dosya onarım için ayrılmış ham veritabanı, yedek değil. Buradan geri yüklenemez.'
        : 'Bu dosya bir Stok Yönetimi yedeği değil.', 'invalid_backup');
    }
    staging = await deserializeDatabaseAsync(toMemoryImage(await readZipEntry(source.read, dbEntry)));
    const memory = staging;
    const driver = expoDriver(memory);
    await validateBackup(driver);

    const summary = await readSummary(driver);
    const live = await withSqlite((sqlite) => readSummary(expoDriver(sqlite), summary.lastRecordAt ?? 0)).catch(() => null);
    const infoEntry = entries.find((e) => e.name === INFO_ENTRY);
    const createdAt = infoEntry ? readCreatedAt(await readZipEntry(source.read, infoEntry)) : null;
    const wanted = new Set(imageNames(await memory.getAllAsync<{ image_path: string }>(IMAGE_SQL)));

    /** Görselleri ekler, sonra `job`ı çalıştırır; iş tamamlanmazsa eklenenleri kaldırır. */
    const withImages = async <T>(job: () => Promise<T>): Promise<T> => {
      const images = web ? [] : entries.filter((e) => e.name.startsWith(IMAGE_PREFIX) && wanted.has(e.name.slice(IMAGE_PREFIX.length)));
      const written: File[] = [];
      try {
        // Görsel adları benzersizdir ve içerikleri değişmez; önce eklenmeleri mevcut veriyi etkilemez.
        const directory = imageDirectory();
        if (images.length && !directory.exists) directory.create({ intermediates: true });
        for (const entry of images) {
          const file = new File(directory, entry.name.slice(IMAGE_PREFIX.length));
          if (file.exists && file.size === entry.size) continue;
          const isNew = !file.exists;
          const bytes = await readZipEntry(source.read, entry);
          if (isNew) written.push(file);
          await file.write(bytes);
          if (file.size !== entry.size) throw new Error('ENOSPC: görsel eksik yazıldı');
        }
        return await job();
      } catch (error) {
        for (const file of written) try { file.delete(); } catch { /* sonraki geri yükleme üzerine yazar */ }
        throw error;
      }
    };
    /** Telefona özgü ayarları canlı veriden alır; telefondaki kopya yedek sayılmadığı için hatırlatma ertelenmez. */
    const setDeviceSettings = async (rows: { key: string; value: string }[], undo?: boolean) => {
      await keepDeviceSettings(driver, rows);
      await driver.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('lastRestoreAt', ?)", [undo ? 'null' : String(Date.now())]);
      // Taslaklar eski kayıtlara aittir; geri yüklemeyle aynı işlemde geçersiz olurlar.
      await driver.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('draftScope', ?)", [JSON.stringify(randomUUID())]);
    };

    const restore: OpenedBackup['restore'] = async ({ undo } = {}) => {
      const oldImages = await withImages(async () => {
        const token = JSON.stringify(randomUUID());
        await memory.runAsync("INSERT OR REPLACE INTO settings (key, value) VALUES ('restoreToken', ?)", [token]);
        return withSqlite(async (sqlite) => {
          const old = imageNames(await sqlite.getAllAsync<{ image_path: string }>(IMAGE_SQL));
          await setDeviceSettings(await sqlite.getAllAsync<{ key: string; value: string }>(DEVICE_SETTINGS_SQL), undo);
          // Hedefte tek yazma işlemi olarak çalışır: yarıda kalırsa SQLite eski içeriği korur.
          await backupDatabaseAsync({ sourceDatabase: memory, destDatabase: sqlite });
          // Sorgunun kendisi hata verirse aktarım bitmiş sayılır; "değişmedi" deyip önceki kayıtların kopyasını silmek veri kaybettirirdi.
          const row = await sqlite.getFirstAsync<{ value: string }>("SELECT value FROM settings WHERE key = 'restoreToken'").catch(() => ({ value: token }));
          if (row?.value !== token) throw new AppError('Yedek geri yüklenemedi. Mevcut verileriniz değiştirilmedi.');
          await sqlite.runAsync("DELETE FROM settings WHERE key = 'restoreToken'").catch(() => undefined);
          return old;
        });
      });
      if (!web) {
        for (const name of oldImages) {
          if (wanted.has(name)) continue;
          try {
            const file = new File(imageDirectory(), name);
            if (file.exists) file.delete();
          } catch { /* kullanılmayan görsel kalması veriyi etkilemez */ }
        }
      }
      notifyChange();
    };
    const recover: OpenedBackup['recover'] = async ({ undo } = {}) => {
      const bytes = await withImages(async () => {
        await setDeviceSettings([], undo);
        return memory.serializeAsync();
      });
      // Bundan sonraki hatada eklenen görseller kalır: değişim sonraki açılışta tamamlanabilir.
      await repairDatabase(() => replaceDatabaseFile(bytes));
      notifyChange();
    };
    const size = [dbEntry, ...entries.filter((e) => e.name.startsWith(IMAGE_PREFIX))].reduce((sum, e) => sum + e.size, 0);
    return { createdAt, summary, live, size, restore, recover, close };
  } catch (error) {
    await close();
    throw error;
  }
}

function readCreatedAt(bytes: Uint8Array): number | null {
  try {
    const value: unknown = (JSON.parse(new TextDecoder().decode(bytes)) as { createdAt?: unknown }).createdAt;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function openSource({ uri, file: blob, keep }: BackupSource): { read: ReadAt; size: number; close: () => void } {
  if (blob) {
    return {
      size: blob.size,
      read: async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
      close: () => URL.revokeObjectURL(uri),
    };
  }
  const file = new File(uri);
  const handle = file.open(FileMode.ReadOnly);
  return {
    size: handle.size ?? file.size,
    read: async (offset, length) => {
      handle.offset = offset;
      return handle.readBytes(length);
    },
    close: () => {
      handle.close();
      // Seçici, dosyanın önbellekteki kopyasını verir; asıl yedek kullanıcının seçtiği yerde kalır.
      if (!keep) try { file.delete(); } catch { /* önbelleği işletim sistemi temizler */ }
    },
  };
}
