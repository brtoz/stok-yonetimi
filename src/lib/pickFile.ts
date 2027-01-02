import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';

import { AppError, isDiskFull } from './errors';
import { MAX_FILE_SIZE } from './tableFile';

const UNREADABLE = 'Dosya okunamadı. Dosyayı telefona indirip tekrar seçin.';

/** Dosya seçtirir ve baytlarını okur; vazgeçilirse null. */
export async function pickFile(): Promise<{ name: string; bytes: Uint8Array } | null> {
  // Android'de CSV'nin türü sağlayıcıya göre değişir; tür süzgeci dosyayı seçilemez yapabildiği için içerik kontrol edilir
  const picked = await getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, base64: false }).catch((error: unknown) => {
    // Seçici dosyayı kendisi kopyalar; Drive'daki dosya internet yokken indirilemez.
    if (isDiskFull(error)) throw error;
    throw new AppError(UNREADABLE);
  });
  if (picked.canceled) return null;
  const [asset] = picked.assets;
  if ((asset.size ?? 0) > MAX_FILE_SIZE) throw new AppError('Dosya 15 MB sınırını aşıyor.');
  let bytes: Uint8Array;
  try {
    if (asset.file) bytes = new Uint8Array(await asset.file.arrayBuffer());
    else {
      const copy = new File(asset.uri);
      // Bazı sağlayıcılar boyutu bildirmez; büyük dosya belleğe alınmadan elenir.
      if (copy.size > MAX_FILE_SIZE) {
        copy.delete();
        throw new AppError('Dosya 15 MB sınırını aşıyor.');
      }
      bytes = await copy.bytes();
      copy.delete();
    }
  } catch (error) {
    if (error instanceof AppError || isDiskFull(error)) throw error;
    throw new AppError(UNREADABLE);
  }
  return { name: asset.name, bytes };
}
