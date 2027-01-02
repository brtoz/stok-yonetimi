export interface ServerConfig { url: string; key: string }
export type ConfigResult = { status: 'off' } | { status: 'error'; message: string } | { status: 'ready'; config: ServerConfig };

const LOCAL = /^(?:localhost|127\.0\.0\.1|10\.0\.2\.2)$/;

/** Eski biçimdeki (JWT) anahtarın yetkisi */
function jwtRole(key: string): string | null {
  try {
    const { role } = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { role?: unknown };
    return typeof role === 'string' ? role : null;
  } catch { return null; }
}

/** İkisi de boşsa giriş özelliği yoktur. Biri eksik ya da yanlışsa giriş sessizce kapanmaz; hata ekranda gösterilir. */
export function readConfig(rawUrl: string | undefined, rawKey: string | undefined): ConfigResult {
  const url = rawUrl?.trim() ?? '';
  const key = rawKey?.trim() ?? '';
  const error = (message: string): ConfigResult => ({ status: 'error', message });
  if (!url && !key) return { status: 'off' };
  if (!url) return error('EXPO_PUBLIC_SUPABASE_URL boş.');
  if (!key) return error('EXPO_PUBLIC_SUPABASE_KEY boş.');
  let parsed: URL;
  try { parsed = new URL(url); } catch { return error('EXPO_PUBLIC_SUPABASE_URL geçerli bir adres değil.'); }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && LOCAL.test(parsed.hostname))) return error('EXPO_PUBLIC_SUPABASE_URL “https://” ile başlamalı.');
  // Panelin adresi de sık yapıştırılır; proje adresinde yol bulunmaz.
  if (parsed.pathname.replace(/\/+$/, '') || parsed.search || parsed.hash || parsed.username || /^(?:www\.)?supabase\.com$/.test(parsed.hostname)) {
    return error('EXPO_PUBLIC_SUPABASE_URL proje adresi olmalı. Örnek: https://proje-kodu.supabase.co');
  }
  const role = jwtRole(key);
  if (key.startsWith('sb_secret_') || role === 'service_role') return error('EXPO_PUBLIC_SUPABASE_KEY gizli anahtar olmamalı. Bu anahtarı Supabase panelinden iptal edin, yerine “publishable” anahtarı yazın.');
  if (!/^sb_publishable_[\w-]+$/.test(key) && role !== 'anon') return error('EXPO_PUBLIC_SUPABASE_KEY geçerli değil. “sb_publishable_” ile başlayan anahtarı yazın.');
  return { status: 'ready', config: { url: `${parsed.protocol}//${parsed.host}`, key } };
}
