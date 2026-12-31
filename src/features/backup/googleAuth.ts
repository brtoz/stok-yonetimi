import { driveError, signInError } from './driveErrors';

/** Yalnızca uygulamanın kendi oluşturduğu dosyalara erişir; Drive'daki öteki dosyaları göremez. */
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

let configured = false;
/** Kitaplık yüklenirken yerel modülü arar; modülün olmadığı ortamda (Expo Go) uygulama açılışta çökmesin diye geç yüklenir. */
async function google() {
  try {
    const { GoogleSignin } = await import('@react-native-google-signin/google-signin');
    if (!configured) GoogleSignin.configure({ scopes: [DRIVE_SCOPE] });
    configured = true;
    return GoogleSignin;
  } catch {
    throw driveError('drive_setup', 'Google Drive yalnızca telefona kurulan Android uygulamasında çalışır.');
  }
}

// Kitaplık aynı işlemin ikinci çağrısında birinciyi reddeder; bu yüzden sessiz işlemler sıraya konur.
let tail: Promise<unknown> = Promise.resolve();
function queued<T>(job: () => Promise<T>): Promise<T> {
  const run = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([job(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 60_000); })]);
    } catch (error) {
      throw signInError(error);
    } finally {
      clearTimeout(timer);
    }
  };
  const result = tail.then(run, run);
  tail = result.catch(() => undefined);
  return result;
}

/** Hesap seçtirir ve Drive izni ister. Kullanıcı vazgeçerse null döner. */
export async function connectAccount(): Promise<string | null> {
  const signin = await google();
  try {
    await signin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const result = await signin.signIn();
    if (result.type !== 'success') return null;
    // Google, izin ekranında Drive kutusunun boş bırakılmasına izin verir; giriş yine başarılı görünür.
    if (!result.data.scopes.includes(DRIVE_SCOPE)) {
      await signin.signOut();
      throw driveError('drive_auth', 'Drive izni verilmedi. Yeniden bağlanın ve izin ekranında Google Drive kutusunu işaretleyin.');
    }
    return result.data.user.email;
  } catch (error) {
    throw signInError(error);
  }
}

/** Ekran açmadan mevcut oturum; oturum ya da Drive izni yoksa null. */
export const currentAccount = (): Promise<string | null> => queued(async () => {
  const result = await (await google()).signInSilently();
  return result.type === 'success' && result.data.scopes.includes(DRIVE_SCOPE) ? result.data.user.email : null;
});

/** Süresi dolanı Play Hizmetleri kendisi yeniler; anahtar yalnızca istek süresince bellekte durur. */
const token = async () => (await (await google()).getTokens()).accessToken;
export const getToken = () => queued(token);
export const refreshToken = (expired: string) => queued(async () => {
  await (await google()).clearCachedAccessToken(expired);
  return token();
});

/**
 * Yalnızca bu telefondaki oturumu kapatır. `revokeAccess` kullanılmaz: izni hesabın tamamında kaldırır,
 * aynı hesaba yedek alan öteki telefonları da keserdi.
 */
export const disconnectAccount = () => queued(async () => { await (await google()).signOut(); });
