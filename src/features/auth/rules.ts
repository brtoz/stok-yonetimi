import { searchKey } from '@/lib/text';

/** Supabase e-posta ister; kullanıcı adı, kimseye ait olamayacak bu alan adıyla adrese çevrilir. Sunucudaki karşılığı: supabase/functions/profiles/index.ts */
const EMAIL_DOMAIN = 'stok.invalid';
export const NAME_MAX = 60;

/** "İSMAİL Işık" yazımındaki Türkçe harfler sadeleşir. Sunucu aynı çevirmeyi yapar. */
export const normalizeUsername = (text: string): string => searchKey(text.normalize('NFC'));
export const toEmail = (username: string): string => `${username}@${EMAIL_DOMAIN}`;

export const nameError = (name: string): string | null => (name.trim() ? null : 'Adı yazın.');
export function usernameError(text: string): string | null {
  const username = normalizeUsername(text);
  if (!username) return 'Kullanıcı adını yazın.';
  if (username.length < 3 || username.length > 30) return 'Kullanıcı adı 3 ile 30 karakter arasında olmalı.';
  if (!/^[a-z0-9._-]+$/.test(username)) return 'Yalnızca harf, rakam, nokta, tire ve alt çizgi kullanın. Boşluk olmaz.';
  return /^[a-z0-9].*[a-z0-9]$/.test(username) ? null : 'Kullanıcı adı harf ya da rakamla başlayıp bitmeli.';
}
/** Sınır bayttır: sunucu 72 bayttan sonrasını saklayamaz, Türkçe harf 2 bayt tutar. Parola kırpılmaz. */
export function passwordError(password: string): string | null {
  const bytes = new TextEncoder().encode(password).length;
  if (bytes < 8) return 'Parola en az 8 karakter olmalı.';
  return bytes > 72 ? 'Parola çok uzun. En çok 72 karakter olabilir, Türkçe harfler iki sayılır.' : null;
}
