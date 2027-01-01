import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { withSqlite } from '@/db/client';
import { databaseParts, rawFiles, type BrokenDatabase } from '@/db/files';

import { emptyCacheFolder, RAW_PREFIX, shareZip, snapshot, stamp, writeZip, type OpenedBackup } from './backup';
import { AppError, errorMessage, isDiskFull } from './errors';
import { imageDirectory } from './images';
import { zipWriter } from './zip';

/*
 * Geri yüklemeden hemen önceki kayıtların kopyası. Önbellekte değil belge klasöründe durur; telefon kendiliğinden
 * silmez. Biçimi yedekle aynıdır, geri alma da aynı geri yükleme yolundan geçer.
 */
const native = Platform.OS !== 'web';
const MARGIN = 20 * 1_048_576;
const NAME = /^kayitlar-(\d+)\.zip$/;
const folder = () => new Directory(Paths.document, 'geri-alma');

export interface SafetyCopy { uri: string; createdAt: number; size: number }

const listCopies = () => {
  const directory = folder();
  if (!native || !directory.exists) return [];
  return directory.list().flatMap((file) => {
    const at = file instanceof File ? NAME.exec(file.name) : null;
    return at ? [{ file: file as File, createdAt: Number(at[1]) }] : [];
  }).sort((a, b) => b.createdAt - a.createdAt);
};
export function getSafetyCopy(): SafetyCopy | null {
  const [newest] = listCopies();
  return newest ? { uri: newest.file.uri, createdAt: newest.createdAt, size: newest.file.size } : null;
}
export function deleteSafetyCopy(): void {
  const directory = folder();
  if (native && directory.exists) directory.delete();
}

async function createSafetyCopy(restoreSize: number): Promise<File> {
  const [{ size }] = await withSqlite((sqlite) => sqlite.getAllAsync<{ size: number }>(
    'SELECT page_count * page_size AS size FROM pragma_page_count(), pragma_page_size()'));
  const images = imageDirectory();
  // Kopyadan sonra yedeğin kendisi de sığmalıdır; yoksa geri yükleme yarıda kalıp boşuna yer tutardı.
  if (Paths.availableDiskSpace < size + (images.exists ? images.size ?? 0 : 0) + restoreSize + MARGIN) throw new Error('ENOSPC');
  const directory = folder();
  directory.create({ intermediates: true, idempotent: true });
  const { at, fill } = await snapshot();
  const file = await writeZip(directory, 'hazirlaniyor.zip', fill);
  try {
    await file.move(new File(directory, `kayitlar-${at}.zip`), { overwrite: true });
  } catch (error) {
    try { file.delete(); } catch { /* sonraki kopya üzerine yazar */ }
    throw error;
  }
  return file;
}

/**
 * Bütün geri yüklemelerin tek yolu: önce şimdiki kayıtların kopyasını saklar, sonra yedeği koyar. Kopya
 * alınamazsa `copy_failed` / `copy_space` hatasıyla durur; kopyasız devam etmeye kullanıcı karar verir.
 */
export async function restoreBackup(backup: OpenedBackup, { undo, copy = true }: { undo?: boolean; copy?: boolean } = {}): Promise<void> {
  let kept: File | null = null;
  // Kayıt girilmemiş telefonda saklanacak bir şey yoktur.
  if (native && copy && backup.live?.records !== 0) {
    try {
      kept = await createSafetyCopy(backup.size);
    } catch (error) {
      if (isDiskFull(error)) throw new AppError('Şu anki kayıtlarınızın kopyası için telefonda yeterli yer yok.', 'copy_space');
      throw new AppError(`Şu anki kayıtlarınızın kopyası alınamadı. ${errorMessage(error)}`, 'copy_failed');
    }
  }
  try {
    await backup.restore({ undo });
  } catch (error) {
    try { kept?.delete(); } catch { /* sonraki geri yüklemede kaldırılır */ }
    throw error;
  }
  if (!kept) return;
  for (const old of listCopies()) {
    if (old.file.name !== kept.name) try { old.file.delete(); } catch { /* en yenisi gösterilir */ }
  }
}

/* ---------- Ham veritabanı ---------- */

/** Dosyaları olduğu gibi zipler; veritabanı açılmaz. */
async function shareFiles(files: { name: string; file: File }[]): Promise<void> {
  const now = Date.now();
  const zip = await writeZip(emptyCacheFolder('ham-veri'), `stok-ham-veri-${stamp(now)}.zip`, async (write) => {
    const writer = zipWriter(write);
    for (const { name, file } of files) await writer.add(RAW_PREFIX + name, await file.bytes(), true);
    await writer.finish();
  });
  await shareZip(zip, 'Ham veritabanını kaydet veya gönder');
}
export async function shareRawDatabase(): Promise<void> {
  if (!databaseParts().length) throw new AppError('Bu telefonda veritabanı dosyası bulunamadı.');
  await shareFiles(rawFiles().map((file) => ({ name: file.name, file })));
}
export const shareBrokenDatabase = (broken: BrokenDatabase): Promise<void> => shareFiles(broken.files);
