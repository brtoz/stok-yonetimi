import { randomUUID } from 'expo-crypto';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { backupDatabaseAsync, deserializeDatabaseAsync } from 'expo-sqlite';
import { Platform } from 'react-native';

import { expoDriver, notifyChange, withSqlite } from '@/db/client';

import { DEVICE_SETTINGS_SQL, isImageName, keepDeviceSettings, toMemoryImage, validateBackup } from './backupCheck';
import { formatTime, toDay } from './dates';
import { AppError } from './errors';
import { imageDirectory } from './images';
import { readZipEntries, readZipEntry, zipWriter, type ReadAt } from './zip';

const DB_ENTRY = 'stok.db';
const INFO_ENTRY = 'yedek.json';
const IMAGE_PREFIX = 'images/';
const web = Platform.OS === 'web';

const imageNames = (rows: { image_path: string }[]) => rows.map((r) => r.image_path).filter(isImageName);
const IMAGE_SQL = 'SELECT DISTINCT image_path FROM products WHERE image_path IS NOT NULL';

/** Veritabanının tutarlı bir kopyasını alır; `fill` onu ve ürün görsellerini zip olarak parça parça yazar. */
async function snapshot() {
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
  return { name: `stok-yedek-${toDay(now)}-${formatTime(now).replace(':', '')}.zip`, fill };
}

/**
 * Yedeği önbellekte `folder` klasörüne yazar (yalnızca telefonda). Klasörün önceki içeriği silinir;
 * paylaşılan ve Drive'a yüklenen dosyalar birbirini silmesin diye her kullanım kendi klasörünü verir.
 */
export async function createBackupFile(folder: string): Promise<File> {
  const { name, fill } = await snapshot();
  const directory = new Directory(Paths.cache, folder);
  if (directory.exists) directory.delete();
  directory.create({ intermediates: true });
  const file = new File(directory, name);
  file.create();
  const handle = file.open(FileMode.WriteOnly);
  try {
    await fill((chunk) => handle.writeBytes(chunk.slice()));
  } finally {
    handle.close();
  }
  return file;
}

/** Yedek dosyasını oluşturup paylaşım panelini açar; web önizlemesinde indirir. */
export async function shareBackup(): Promise<void> {
  if (web) {
    const { name, fill } = await snapshot();
    const chunks: BlobPart[] = [];
    await fill(async (chunk) => void chunks.push(chunk.slice()));
    const url = URL.createObjectURL(new Blob(chunks, { type: 'application/zip' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }
  if (!(await Sharing.isAvailableAsync())) throw new AppError('Bu cihazda dosya paylaşımı kullanılamıyor.');
  // Alıcı uygulama dosyayı sonradan okuyabildiği için bir önceki yedek ancak yenisi alınırken silinir.
  const file = await createBackupFile('yedek');
  await Sharing.shareAsync(file.uri, { mimeType: 'application/zip', dialogTitle: 'Yedeği kaydet veya gönder' });
}

export interface OpenedBackup {
  createdAt: number | null;
  products: number;
  sales: number;
  /** Canlı veriyi yedekle değiştirir; hata olursa mevcut veri olduğu gibi kalır. */
  restore: () => Promise<void>;
  /** Vazgeçilse de çağrılmalıdır; geçici kopyaları kaldırır. */
  close: () => Promise<void>;
}

/** Seçilen dosyayı denetler. Bu aşamada canlı veriye dokunulmaz. */
export async function openBackup(asset: { uri: string; file?: Blob }): Promise<OpenedBackup> {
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
    if (!dbEntry) throw new AppError('Bu dosya bir Stok Yönetimi yedeği değil.', 'invalid_backup');
    staging = await deserializeDatabaseAsync(toMemoryImage(await readZipEntry(source.read, dbEntry)));
    const memory = staging;
    await validateBackup(expoDriver(memory));

    const counts = await memory.getFirstAsync<{ products: number; sales: number }>(
      'SELECT (SELECT COUNT(*) FROM products WHERE is_active = 1) AS products, (SELECT COUNT(*) FROM sales) AS sales');
    const infoEntry = entries.find((e) => e.name === INFO_ENTRY);
    const createdAt = infoEntry ? readCreatedAt(await readZipEntry(source.read, infoEntry)) : null;

    const restore = async () => {
      const wanted = new Set(imageNames(await memory.getAllAsync<{ image_path: string }>(IMAGE_SQL)));
      const images = web ? [] : entries.filter((e) => e.name.startsWith(IMAGE_PREFIX) && wanted.has(e.name.slice(IMAGE_PREFIX.length)));
      const written: File[] = [];
      let oldImages: string[];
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
        }
        const token = JSON.stringify(randomUUID());
        await memory.runAsync("INSERT OR REPLACE INTO settings (key, value) VALUES ('restoreToken', ?)", [token]);
        oldImages = await withSqlite(async (live) => {
          const old = imageNames(await live.getAllAsync<{ image_path: string }>(IMAGE_SQL));
          await keepDeviceSettings(expoDriver(memory), await live.getAllAsync<{ key: string; value: string }>(DEVICE_SETTINGS_SQL));
          // Hedefte tek yazma işlemi olarak çalışır: yarıda kalırsa SQLite eski içeriği korur.
          await backupDatabaseAsync({ sourceDatabase: memory, destDatabase: live });
          const row = await live.getFirstAsync<{ value: string }>("SELECT value FROM settings WHERE key = 'restoreToken'");
          if (row?.value !== token) throw new AppError('Yedek geri yüklenemedi. Mevcut verileriniz değiştirilmedi.');
          await live.runAsync("DELETE FROM settings WHERE key = 'restoreToken'").catch(() => undefined);
          return old;
        });
      } catch (error) {
        for (const file of written) try { file.delete(); } catch { /* sonraki geri yükleme üzerine yazar */ }
        throw error;
      }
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
    return { createdAt, products: counts?.products ?? 0, sales: counts?.sales ?? 0, restore, close };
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

function openSource({ uri, file: blob }: { uri: string; file?: Blob }): { read: ReadAt; size: number; close: () => void } {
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
      try { file.delete(); } catch { /* önbelleği işletim sistemi temizler */ }
    },
  };
}
