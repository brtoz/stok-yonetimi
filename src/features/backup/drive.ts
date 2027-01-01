import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { getNetworkStateAsync, NetworkStateType } from 'expo-network';
import { Platform } from 'react-native';

import { openAppDatabase } from '@/db/client';
import type { Db } from '@/db/types';
import { createBackupFile } from '@/lib/backup';
import { AppError, errorMessage } from '@/lib/errors';
import { getSettings, updateSettings } from '@/services/settings';

import { createDrive, type DriveBackup, type Fetch } from './driveApi';
import { driveError, isDriveCode } from './driveErrors';
import * as auth from './googleAuth';
import { dataFingerprint, isDue, nextTry, type DriveState } from './schedule';

export type { DriveBackup } from './driveApi';
export const driveSupported = Platform.OS === 'android';

const stateFile = () => new File(Paths.document, 'drive-durum.json');
async function readState(): Promise<DriveState> {
  const empty: DriveState = { deviceId: randomUUID(), lastId: null, fingerprint: null, failures: 0, nextTryAt: 0 };
  try {
    const stored = JSON.parse(await stateFile().text()) as Partial<DriveState>;
    if (stored.deviceId) return { ...empty, ...stored };
  } catch { /* ilk kullanım ya da bozuk dosya: yeni kimlikle başlanır */ }
  await stateFile().write(JSON.stringify(empty));
  return empty;
}
const saveState = async (patch: Partial<DriveState>) => stateFile().write(JSON.stringify({ ...(await readState()), ...patch }));

const connect = async () => createDrive({
  fetch: ((url, init) => fetch(url, init as RequestInit)) as Fetch,
  getToken: auth.getToken, refreshToken: auth.refreshToken, deviceId: (await readState()).deviceId,
});

/** Sürmekte olan yedekleme. Ekrandan çıkılsa da sürer; geri dönüldüğünde ilerleme buradan okunur. */
export interface DriveJob { phase: 'preparing' | 'uploading' | 'finishing'; progress: number }
let job: DriveJob | null = null;
let controller: AbortController | null = null;
const listeners = new Set<() => void>();
const setJob = (next: DriveJob | null) => { job = next; listeners.forEach((listener) => listener()); };
export const getDriveJob = () => job;
export const subscribeDriveJob = (listener: () => void) => { listeners.add(listener); return () => void listeners.delete(listener); };
export const cancelDriveBackup = () => controller?.abort();

/** Ortak yedekleme akışı; hata kaydını çağıranlar değil bu işlev tutar. */
async function backup(db: Db, fingerprint?: string): Promise<void> {
  if (job) throw driveError('drive_busy');
  setJob({ phase: 'preparing', progress: 0 });
  const abort = new AbortController();
  controller = abort;
  let file: File | null = null;
  try {
    // Özet dosyadan önce alınır: arada yapılan kayıt özeti eskitir ve bir sonraki seferde yeniden yedeklenir.
    const startedAt = Date.now();
    const digest = fingerprint ?? await fingerprintOf(db);
    file = await createBackupFile('drive-yedek');
    const size = file.size;
    const md5 = await file.digest('MD5');
    const drive = await connect();
    const handle = file.open(FileMode.ReadOnly);
    let uploaded: DriveBackup;
    try {
      uploaded = await drive.upload({
        name: file.name, size, md5,
        read: async (offset, length) => { handle.offset = offset; return handle.readBytes(length); },
      }, (sent) => setJob({ phase: sent >= size ? 'finishing' : 'uploading', progress: sent / size }), abort.signal);
    } finally {
      handle.close();
    }
    await saveState({ lastId: uploaded.id, fingerprint: digest, failures: 0, nextTryAt: 0 });
    await updateSettings(db, { driveLastAt: startedAt, driveLastError: null, driveLastErrorCode: null });
    // Yeni yedek güvende; eskiler silinemezse bir sonraki yedeklemede yeniden denenir.
    await drive.prune((await getSettings(db)).driveKeep).catch(() => undefined);
  } catch (error) {
    if (!isDriveCode(error, 'drive_cancelled')) {
      const failures = (await readState()).failures + 1;
      await saveState({ failures, nextTryAt: nextTry(failures, Date.now()) });
      await updateSettings(db, { driveLastError: errorMessage(error), driveLastErrorCode: error instanceof AppError ? error.code : null });
    }
    throw error;
  } finally {
    try { file?.parentDirectory.delete(); } catch { /* önbelleği işletim sistemi temizler */ }
    controller = null;
    setJob(null);
  }
}
const fingerprintOf = (db: Db) => dataFingerprint(db, (text) => digestStringAsync(CryptoDigestAlgorithm.SHA256, text));

export const backupToDrive = (db: Db): Promise<void> => backup(db);

let checking = false;
/**
 * Açılışta ve arka plan görevinde çağrılır; koşullar uygunsa sessizce yedek alır.
 * Hata fırlatmaz: sonuç `driveLastAt` / `driveLastError` ayarlarına yazılır.
 */
export async function runDriveBackupIfDue(): Promise<void> {
  if (!driveSupported || checking || job) return;
  checking = true;
  try {
    const db = await openAppDatabase();
    const settings = await getSettings(db);
    if (!isDue(settings, await readState(), Date.now())) return;
    const network = await getNetworkStateAsync();
    if (!network.isConnected) return;
    if (settings.driveWifiOnly && network.type !== NetworkStateType.WIFI && network.type !== NetworkStateType.ETHERNET) return;
    const fingerprint = await fingerprintOf(db);
    if (fingerprint === (await readState()).fingerprint) return;
    let account: string | null;
    try {
      account = await auth.currentAccount();
      if (!account) throw driveError('drive_auth');
    } catch (error) {
      const failures = (await readState()).failures + 1;
      await saveState({ failures, nextTryAt: nextTry(failures, Date.now()) });
      await updateSettings(db, { driveLastError: errorMessage(error), driveLastErrorCode: error instanceof AppError ? error.code : null });
      return;
    }
    await backup(db, fingerprint);
  } catch {
    // backup() hatayı ayarlara yazdı; açılış ve arka plan görevi etkilenmez.
  } finally {
    checking = false;
  }
}

export const driveAccount = auth.currentAccount;

/** Hesabı bağlar; vazgeçilirse null döner. Önceki hesabın yedek bilgisi yeni hesap için geçerli değildir. */
export async function connectDrive(db: Db): Promise<string | null> {
  const email = await auth.connectAccount();
  if (email) await forget(db);
  return email;
}
export async function disconnectDrive(db: Db): Promise<void> {
  if (job) throw driveError('drive_busy');
  await auth.disconnectAccount();
  await updateSettings(db, { driveAuto: false });
  await forget(db);
}
async function forget(db: Db) {
  await saveState({ lastId: null, fingerprint: null, failures: 0, nextTryAt: 0 });
  await updateSettings(db, { driveLastAt: null, driveLastError: null, driveLastErrorCode: null });
}

export const listDriveBackups = async (): Promise<DriveBackup[]> => (await connect()).list();

export async function deleteDriveBackup(db: Db, id: string): Promise<void> {
  await (await connect()).remove(id);
  if ((await readState()).lastId !== id) return;
  // Son yedek silindi: veri değişmemiş olsa da sıradaki otomatik yedek alınmalıdır.
  await saveState({ lastId: null, fingerprint: null });
  await updateSettings(db, { driveLastAt: null });
}

/** Yedeği önbelleğe indirir ve Drive'daki MD5 ile karşılaştırır. Dosyayı `openBackup` kapatılırken siler. */
export async function downloadDriveBackup(id: string, onProgress: (ratio: number) => void): Promise<{ uri: string }> {
  const { file, url, headers } = await (await connect()).downloadRequest(id);
  if (Paths.availableDiskSpace < file.size * 1.2) throw new AppError('Telefonda yedeği indirecek yer yok. Yer açıp tekrar deneyin.');
  const directory = new Directory(Paths.cache, 'drive-indirilen');
  if (directory.exists) directory.delete();
  directory.create({ intermediates: true });
  let local: File | null;
  try {
    // Bildirim her 8 KB'ta gelir; ekran yalnızca yüzde değişince yenilenir.
    let shown = -1;
    local = await File.createDownloadTask(url, new File(directory, 'yedek.zip'), {
      headers,
      onProgress: ({ bytesWritten }) => {
        const percent = Math.floor((bytesWritten / Math.max(1, file.size)) * 100);
        if (percent !== shown) onProgress(Math.min(1, (shown = percent) / 100));
      },
    }).downloadAsync();
  } catch {
    if (directory.exists) directory.delete();
    throw driveError('drive_network', 'Yedek indirilemedi. İnternet bağlantınızı kontrol edip tekrar deneyin.');
  }
  if (!local || local.size !== file.size || (file.md5 && (await local.digest('MD5')) !== file.md5)) {
    directory.delete();
    throw driveError('drive_server', 'İndirilen yedek eksik ya da bozuk. Tekrar deneyin.');
  }
  return { uri: local.uri };
}
