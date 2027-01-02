import type { ServerConfig } from './config';
import { authError, isAuthCode, type AuthCode } from './errors';
import { toEmail } from './rules';

export interface Profile { id: string; name: string; username: string; role: 'admin' | 'staff'; created_at: string; updated_at: string }
export interface Tokens { access: string; refresh: string; expiresIn: number; userId: string }
export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal; cache: 'no-store' }) => Promise<{ status: number; text(): Promise<string> }>;
export type CreateProfile = { name: string; username: string; password: string };
export type UpdateProfile = { id: string; name?: string; username?: string; password?: string };

const TIMEOUT_MS = 15_000;
const COLUMNS = 'id,name,username,role,created_at,updated_at';
/** Sunucunun oturum için verdiği kesin yanıtlar. Listede olmayan hiçbir hata oturumu kapatmaz. */
const SESSION_ENDED = new Set(['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired', 'user_not_found', 'user_banned']);
const FUNCTION_CODES: readonly string[] = ['unauthorized', 'forbidden', 'invalid_name', 'invalid_username', 'invalid_password', 'username_taken', 'not_found'] satisfies AuthCode[];

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Kod, API sürümüne göre `error_code` ya da `code` alanındadır. */
const codeOf = (data: unknown): string => (isObject(data) ? [data.error_code, data.code, data.error].find((c) => typeof c === 'string') as string | undefined : undefined) ?? '';
const setup = (status: number, code: string) => authError('setup', `Sunucu kurulumu eksik ya da hatalı (${code || status}). Kurulum adımları: docs/GIRIS.md`);

function toProfile(value: unknown): Profile {
  if (!isObject(value)) throw authError('server');
  const { id, name, username, role, created_at, updated_at } = value;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof username !== 'string' || (role !== 'admin' && role !== 'staff')) throw authError('server');
  return { id, name, username, role, created_at: String(created_at ?? ''), updated_at: String(updated_at ?? '') };
}
function toTokens(data: unknown): Tokens {
  if (!isObject(data) || !isObject(data.user) || typeof data.user.id !== 'string' || typeof data.access_token !== 'string' || !data.access_token || typeof data.refresh_token !== 'string' || !data.refresh_token) throw authError('server');
  return { access: data.access_token, refresh: data.refresh_token, expiresIn: typeof data.expires_in === 'number' ? data.expires_in : 3600, userId: data.user.id };
}

/** Sunucuyla konuşan tek yer; oturum tutmaz. Hataları `AuthCode` ile ayırır, parola ve anahtar hata metnine girmez. */
export function createApi({ url, key }: ServerConfig, fetch: Fetch) {
  async function call(method: string, path: string, { token, body }: { token?: string; body?: unknown } = {}): Promise<{ status: number; data: unknown }> {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const send = async () => {
      const headers: Record<string, string> = { apikey: key, Accept: 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: abort.signal, cache: 'no-store' });
      return { status: response.status, text: await response.text() };
    };
    let result: Awaited<ReturnType<typeof send>>;
    try {
      // İptali dinlemeyen bağlantı da süre dolunca bırakılır.
      result = await Promise.race([send(), new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Error('timeout')); abort.abort(); }, TIMEOUT_MS); })]);
    } catch {
      throw authError('network');
    } finally { clearTimeout(timer); }
    if (result.status === 429) throw authError('limit');
    // Duraklatılan Supabase projesi 540 döner.
    if (result.status >= 500 || result.status === 408) throw authError(result.text.includes('"server_error"') ? 'server_error' : 'server');
    try { return { status: result.status, data: result.text ? JSON.parse(result.text) as unknown : null }; } catch {
      // Otel ya da kafe Wi-Fi'ının giriş sayfası da buraya düşer.
      throw result.status < 300 ? authError('network') : setup(result.status, '');
    }
  }
  const ok = (status: number) => status >= 200 && status < 300;

  async function rows(token: string, query: string): Promise<Profile[]> {
    const { status, data } = await call('GET', `/rest/v1/profiles?select=${COLUMNS}${query}`, { token });
    if (status === 401) throw authError('unauthorized');
    if (!ok(status)) throw setup(status, codeOf(data));
    if (!Array.isArray(data)) throw authError('server');
    return data.map(toProfile);
  }
  async function manage(token: string, body: unknown): Promise<Profile> {
    const { status, data } = await call('POST', '/functions/v1/profiles', { token, body });
    if (ok(status)) return toProfile(isObject(data) ? data.profile : null);
    const code = isObject(data) && typeof data.error === 'string' ? data.error : '';
    if (FUNCTION_CODES.includes(code)) throw authError(code as AuthCode);
    // İşleve ulaşmadan geçitte reddedilen anahtar
    throw status === 401 ? authError('unauthorized') : setup(status, codeOf(data));
  }

  return {
    async signIn(username: string, password: string): Promise<Tokens> {
      const { status, data } = await call('POST', '/auth/v1/token?grant_type=password', { body: { email: toEmail(username), password } });
      if (ok(status)) return toTokens(data);
      const code = codeOf(data);
      throw code === 'invalid_credentials' || code === 'invalid_grant' ? authError('credentials') : code === 'user_banned' ? authError('banned') : setup(status, code);
    },
    async refresh(token: string): Promise<Tokens> {
      const { status, data } = await call('POST', '/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: token } });
      if (ok(status)) return toTokens(data);
      const code = codeOf(data);
      const text = isObject(data) ? String(data.msg ?? data.message ?? '') : '';
      // Başka bir sunucunun verdiği ya da bozulmuş anahtar genel bir kodla reddedilir.
      if (SESSION_ENDED.has(code) || (status === 400 && code === 'validation_failed' && /^(?:Invalid Refresh Token\b|Refresh token is not valid)/i.test(text))) throw authError('revoked');
      throw setup(status, code);
    },
    /** Yalnızca bu telefonun oturumunu kapatır. */
    logout: async (token: string): Promise<void> => void (await call('POST', '/auth/v1/logout?scope=local', { token })),
    /** Profil yoksa null */
    async ownProfile(token: string, id: string): Promise<Profile | null> {
      const [profile] = await rows(token, `&id=eq.${encodeURIComponent(id)}`);
      if (profile && profile.id !== id) throw authError('server');
      return profile ?? null;
    },
    list: (token: string) => rows(token, '&order=created_at.asc'),
    create: (token: string, input: CreateProfile) => manage(token, { action: 'create', ...input }),
    update: (token: string, input: UpdateProfile) => manage(token, { action: 'update', ...input }),
  };
}
/** İstek gitmiş ama yanıtı gelmemiş olabilir; kayıt yapılmış mı bilinmez. */
export const lostAnswer = (error: unknown) => isAuthCode(error, 'network', 'server');
