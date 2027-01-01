import { Directory, File, Paths } from 'expo-file-system';

/*
 * Veritabanı dosyasının kendisi: yükseltme öncesi kopya ve açılamayan dosyanın yenisiyle değiştirilmesi.
 * Yalnızca telefonda ve bağlantı kapalıyken kullanılır; web'de dosya erişimi yoktur.
 */
export const DB_NAME = 'stok.db';
const NEXT = 'stok-yeni.db';
const UPGRADE_COPY = 'stok-yukseltme-oncesi.db';

/** expo-sqlite'ın varsayılan klasörü (`defaultDatabaseDirectory`) */
const folder = () => new Directory(Paths.document, 'SQLite');
const inFolder = (name: string) => new File(folder(), name);
const brokenFolder = () => new Directory(Paths.document, 'bozuk-veritabani');

/** Kaydedilen son işlemler -wal dosyasında durabilir; üçü birlikte tek veritabanıdır. */
export const databaseParts = (): File[] => ['', '-wal', '-shm'].map((suffix) => inFolder(DB_NAME + suffix)).filter((f) => f.exists);
const upgradeCopy = () => [inFolder(UPGRADE_COPY)].filter((f) => f.exists);
/** Destek için paylaşılacak ham dosyalar */
export const rawFiles = (): File[] => [...databaseParts(), ...upgradeCopy()];

/** Önce geçici adla yazılır; asıl adla duran dosya her zaman tamdır. */
async function writeWhole(name: string, bytes: Uint8Array): Promise<void> {
  const temp = inFolder(`${name}.gecici`);
  try {
    await temp.write(bytes);
    // Dolu depolamada yazma hata vermeden yarıda kesilebilir.
    if (temp.size !== bytes.length) throw new Error('ENOSPC: dosya eksik yazıldı');
    await temp.move(inFolder(name), { overwrite: true });
  } catch (error) {
    try { inFolder(`${name}.gecici`).delete(); } catch { /* hiç oluşmamış olabilir */ }
    throw error;
  }
}

/** Önceki denemeden kalan kopya varsa korunur: veritabanı o denemede zarar görmüş olabilir. */
export async function keepUpgradeCopy(read: () => Promise<Uint8Array>): Promise<void> {
  if (!upgradeCopy().length) await writeWhole(UPGRADE_COPY, await read());
}
export function dropUpgradeCopy(): void {
  for (const file of upgradeCopy()) try { file.delete(); } catch { /* sonraki açılışta yeniden denenir */ }
}

/**
 * Açılamayan dosyaları ayrı klasöre taşır ve hazırlanan veritabanını yerine koyar. `stok-yeni.db` durdukça iş
 * bitmemiştir; uygulama arada kapanırsa sonraki açılış buradan sürdürür ve boş veritabanı oluşmaz.
 */
export async function finishReplacement(): Promise<void> {
  const next = inFolder(NEXT);
  if (!next.exists) return;
  const old = rawFiles();
  if (old.length) {
    const target = new Directory(brokenFolder(), String(Date.now()));
    target.create({ intermediates: true, idempotent: true });
    for (const file of old) await file.move(new File(target, file.name));
  }
  await next.move(inFolder(DB_NAME));
}

export async function replaceDatabaseFile(bytes: Uint8Array): Promise<void> {
  const directory = folder();
  if (!directory.exists) directory.create({ intermediates: true });
  await writeWhole(NEXT, bytes);
  try {
    await finishReplacement();
  } catch (error) {
    // Eski dosya yerindeyse hiçbir şey değişmemiştir; değilse yarım kalan iş sonraki açılışta tamamlanır.
    const next = inFolder(NEXT);
    if (inFolder(DB_NAME).exists && next.exists) next.delete();
    throw error;
  }
}

export interface BrokenDatabase { at: number; size: number; files: { name: string; file: File }[] }
/** Kurtarma sırasında ayrılan dosyalar */
export function getBrokenDatabase(): BrokenDatabase | null {
  const root = brokenFolder();
  if (!root.exists) return null;
  const folders = root.list().filter((d): d is Directory => d instanceof Directory);
  const files = folders.flatMap((d) => d.list().filter((f): f is File => f instanceof File).map((file) => ({ name: `${d.name}/${file.name}`, file })));
  if (!files.length) return null;
  return { at: Math.max(...folders.map((d) => Number(d.name) || 0)), size: files.reduce((sum, { file }) => sum + file.size, 0), files };
}
export function deleteBrokenDatabase(): void {
  const root = brokenFolder();
  if (root.exists) root.delete();
}
