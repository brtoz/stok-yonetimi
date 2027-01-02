import { AppError } from '@/lib/errors';

const MESSAGES = {
  network: 'Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.',
  limit: 'Çok fazla deneme yapıldı. Birkaç dakika bekleyip tekrar deneyin.',
  server: 'Sunucu şu an yanıt vermiyor. Biraz sonra tekrar deneyin.',
  setup: 'Sunucu kurulumu eksik ya da hatalı. Kurulum adımları: docs/GIRIS.md',
  storage: 'Oturum bu telefona kaydedilemedi. Telefonu yeniden başlatıp tekrar deneyin.',
  credentials: 'Kullanıcı adı ya da parola yanlış.',
  banned: 'Bu hesap kapatılmış. Yöneticinize danışın.',
  no_profile: 'Bu hesabın profili yok. Yöneticinize danışın.',
  revoked: 'Oturumunuz sona erdi. Yeniden giriş yapın.',
  cancelled: 'Oturum kapatıldı.',
  // Sunucudaki `profiles` işlevinin kodları
  unauthorized: 'Oturumunuz doğrulanamadı. Biraz sonra tekrar deneyin.',
  forbidden: 'Bunu yalnızca yönetici yapabilir.',
  invalid_name: 'Ad geçerli değil.',
  invalid_username: 'Kullanıcı adı geçerli değil.',
  invalid_password: 'Parola geçerli değil. 8 ile 72 karakter arasında, tahmin edilmesi zor bir parola yazın.',
  username_taken: 'Bu kullanıcı adı başka bir profilde var. Başka bir ad yazın.',
  server_error: 'Sunucu işlemi yapamadı. Listeyi yenileyip tekrar deneyin.',
  not_found: 'Bu profil artık yok. Listeyi yenileyin.',
} as const;
export type AuthCode = keyof typeof MESSAGES;

export const authError = (code: AuthCode, message: string = MESSAGES[code]) => new AppError(message, code);
export const isAuthCode = (error: unknown, ...codes: AuthCode[]) => error instanceof AppError && (codes as string[]).includes(error.code);
