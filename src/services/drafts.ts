import type { Db } from '@/db/types';
import { AppError } from '@/lib/errors';

/*
 * Taslak dosyası veritabanıyla aynı anda silinemez. Kaydedilen taslağın kimliği kayıtla aynı işlemde yazılır;
 * uygulama arada kapanırsa dosya kalsa da iş ikinci kez kaydedilmez.
 */
const PREFIX = 'draft:';
const KEEP = 200;

export function saveOnce<T>(db: Db, draftId: string, save: (tx: Db) => Promise<T>): Promise<T> {
  return db.tx(async (tx) => {
    if ((await getSavedDrafts(tx, [draftId])).size) throw new AppError('Bu işlem zaten kaydedilmiş, ikinci kez yazılmadı. İşlemler sayfasından kontrol edin.', 'already_saved');
    const result = await save(tx);
    await tx.run('INSERT INTO counters (key, value) VALUES (?, ?)', [PREFIX + draftId, Date.now()]);
    await tx.run(`DELETE FROM counters WHERE key LIKE '${PREFIX}%' AND rowid NOT IN (SELECT rowid FROM counters WHERE key LIKE '${PREFIX}%' ORDER BY rowid DESC LIMIT ${KEEP})`);
    return result;
  });
}
export async function getSavedDrafts(db: Db, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db.all<{ key: string }>(`SELECT key FROM counters WHERE key IN (${ids.map(() => '?').join(',')})`, ids.map((id) => PREFIX + id));
  return new Set(rows.map((r) => r.key.slice(PREFIX.length)));
}
