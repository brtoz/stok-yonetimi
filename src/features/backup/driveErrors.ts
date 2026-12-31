import { AppError } from '@/lib/errors';

export type DriveErrorCode = 'drive_network' | 'drive_quota' | 'drive_auth' | 'drive_setup' | 'drive_missing' | 'drive_cancelled' | 'drive_busy' | 'drive_server';

const MESSAGES: Record<DriveErrorCode, string> = {
  drive_network: 'Google Drive’a ulaşılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.',
  drive_quota: 'Google Drive depolama alanınız dolu. Drive’da yer açıp tekrar deneyin.',
  drive_auth: 'Google Drive izni yok ya da geri alınmış. Google hesabınızı yeniden bağlayın ve Drive iznini verin.',
  drive_setup: 'Google Drive bağlantısı bu uygulama için kurulmamış ya da eksik kurulmuş. Kurulum adımları: docs/GOOGLE_DRIVE.md',
  drive_missing: 'Bu yedek artık Google Drive’da yok. Listeyi yenileyin.',
  drive_cancelled: 'Yedekleme durduruldu.',
  drive_busy: 'Bir yedekleme zaten sürüyor.',
  drive_server: 'Google Drive isteği tamamlayamadı. Biraz sonra tekrar deneyin.',
};
export const driveError = (code: DriveErrorCode, message = MESSAGES[code]) => new AppError(message, code);
export const isDriveCode = (error: unknown, code: DriveErrorCode) => error instanceof AppError && error.code === code;

/** Drive'ın hata yanıtındaki neden kodları (eski `errors[].reason` ve yeni `details[].reason`). */
export function errorReasons(body: string): string[] {
  try {
    const { error } = JSON.parse(body) as { error?: { errors?: { reason?: string }[]; details?: { reason?: string }[]; status?: string } };
    return [...(error?.errors ?? []), ...(error?.details ?? [])].flatMap((e) => (e.reason ? [e.reason] : []));
  } catch {
    return [];
  }
}

export const isRateLimit = (status: number, body: string) =>
  status === 429 || (status === 403 && errorReasons(body).some((r) => /^(user)?RateLimitExceeded$/i.test(r)));

export function responseError(status: number, body: string): AppError {
  const reasons = errorReasons(body);
  const has = (...names: string[]) => reasons.some((r) => names.includes(r));
  if (has('storageQuotaExceeded')) return driveError('drive_quota');
  if (has('accessNotConfigured', 'SERVICE_DISABLED')) {
    return driveError('drive_setup', 'Google Cloud projesinde Google Drive API açık değil. Kurulum adımları: docs/GOOGLE_DRIVE.md');
  }
  if (status === 401 || has('insufficientPermissions', 'insufficientScopes', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'appNotAuthorizedToFile')) return driveError('drive_auth');
  if (status === 404) return driveError('drive_missing');
  return driveError('drive_server', `Google Drive isteği tamamlayamadı (${status}). Biraz sonra tekrar deneyin.`);
}

/** Google girişi kitaplığının hatası. Kodlar Play Hizmetleri'nin CommonStatusCodes / GoogleSignInStatusCodes değerleridir. */
export function signInError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const { code = '', message = '' } = (error ?? {}) as { code?: unknown; message?: unknown };
  const id = String(code);
  const text = String(message);
  if (id === '10' || /DEVELOPER_ERROR|UNREGISTERED_ON_API_CONSOLE|UnregisteredOnApiConsole/i.test(text)) {
    return driveError('drive_setup', 'Google bu uygulamayı tanımadı (DEVELOPER_ERROR). Google Cloud’daki paket adı ve SHA-1 parmak izi, kurulu uygulamayla aynı olmalı. Adımlar: docs/GOOGLE_DRIVE.md');
  }
  if (id === '7' || /network|timeout/i.test(text)) return driveError('drive_network');
  if (id === 'PLAY_SERVICES_NOT_AVAILABLE') return driveError('drive_setup', 'Google Drive için bu telefonda güncel Google Play Hizmetleri gerekir.');
  if (id === '12500') return driveError('drive_setup', 'Google girişi tamamlanamadı (12500). Google Play Hizmetleri’ni güncelleyin. Sürerse kurulum adımlarını denetleyin: docs/GOOGLE_DRIVE.md');
  if (id === '12502' || id === 'ASYNC_OP_IN_PROGRESS') return driveError('drive_busy', 'Google girişi zaten sürüyor.');
  return driveError('drive_auth');
}
