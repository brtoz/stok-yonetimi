/*
 * Profil ekleme ve düzenleme. Yalnızca yönetici çağırabilir.
 * Supabase'in fonksiyon düzenleyicisine yapıştırılabilmesi için tek dosyadır ve hiçbir paket kullanmaz.
 *
 *   POST {action:'create', name, username, password}        -> {profile}
 *   POST {action:'update', id, name?, username?, password?} -> {profile}
 *   Hata: {error: kod}
 *
 * Parola günlüğe yazılmaz ve yanıtta dönmez. Gizli anahtar yalnızca fonksiyonun ortamından okunur.
 */
declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): unknown;
};

/** Supabase e-posta ister. `.invalid` kimseye ait olamaz (RFC 2606). Uygulamadaki sabitle aynı olmalıdır. */
const EMAIL_DOMAIN = 'stok.invalid';
const TIMEOUT = 10_000;
const MAX_BODY = 8_192;

const STATUS = {
  invalid_request: 400, invalid_name: 400, invalid_username: 400, invalid_password: 400,
  unauthorized: 401, forbidden: 403, not_found: 404, username_taken: 409, server_error: 500,
} as const;
type Code = keyof typeof STATUS;

class Failure extends Error {
  code: Code;
  constructor(code: Code) {
    super(code);
    this.code = code;
  }
}

interface Profile { id: string; name: string; username: string; role: 'admin' | 'staff'; created_at: string; updated_at: string }
interface Reply { status: number; body: unknown }

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-retry-count',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// --- Girdiler ---

const TURKISH: Record<string, string> = { 'İ': 'i', I: 'i', 'ı': 'i', 'Ç': 'c', 'ç': 'c', 'Ğ': 'g', 'ğ': 'g', 'Ö': 'o', 'ö': 'o', 'Ş': 's', 'ş': 's', 'Ü': 'u', 'ü': 'u' };

/** Uygulamadaki `normalizeUsername` ile aynı sonucu vermelidir. */
const normalizeUsername = (text: string) => text.normalize('NFC').trim().replace(/[İIıÇçĞğÖöŞşÜü]/g, (c) => TURKISH[c]).toLowerCase();

function readName(value: unknown): string {
  const name = typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
  // Denetim karakteri ve eşi olmayan vekil çift veritabanına yazılamaz.
  if (!name || [...name].length > 60 || /[\p{Cc}\p{Cs}]/u.test(name)) throw new Failure('invalid_name');
  return name;
}

function readUsername(value: unknown): string {
  const username = typeof value === 'string' ? normalizeUsername(value) : '';
  if (!/^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$/.test(username)) throw new Failure('invalid_username');
  return username;
}

/** Sınır bayttır: bcrypt 72 bayttan sonrasını okumaz. Parola kırpılmaz. */
function readPassword(value: unknown): string {
  const size = typeof value === 'string' ? new TextEncoder().encode(value).length : 0;
  if (size < 8 || size > 72) throw new Failure('invalid_password');
  return value as string;
}

const isUuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const emailOf = (username: string) => `${username}@${EMAIL_DOMAIN}`;

// --- Supabase istekleri ---

/** Yeni gizli anahtar (sb_secret_…) varsa o, yoksa eski service_role anahtarı. */
function secretKey(): string {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>;
    const key = keys.default ?? Object.values(keys)[0];
    if (key) return key;
  } catch {
    // Okunamıyorsa eski anahtar denenir.
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
}

/** `token` verilirse istek o kullanıcı adına, verilmezse gizli anahtarla yapılır. Ağ hatasında durum 0'dır. */
async function call(method: string, path: string, body?: unknown, token?: string): Promise<Reply> {
  const key = secretKey();
  const base = Deno.env.get('SUPABASE_URL');
  if (!key || !base) throw new Failure('server_error');
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  // Yeni anahtarlar JWT değildir, Authorization ile gönderilmez.
  else if (!key.startsWith('sb_')) headers.Authorization = `Bearer ${key}`;
  if (path.startsWith('/rest/') && method !== 'GET') headers.Prefer = 'return=representation';
  try {
    const response = await fetch(base + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT),
    });
    const text = await response.text();
    let parsed: unknown = null;
    try { parsed = JSON.parse(text); } catch { /* JSON değilse gövde yok sayılır. */ }
    return { status: response.status, body: parsed };
  } catch {
    return { status: 0, body: null };
  }
}

const isOk = (r: Reply) => r.status >= 200 && r.status < 300;
const field = (r: Reply, name: string) => (r.body as Record<string, unknown> | null)?.[name];
const errorCode = (r: Reply) => String(field(r, 'error_code') ?? field(r, 'code') ?? '');

/** Günlüğe yalnızca adım, durum ve hata kodu yazılır. */
function serverError(step: string, r: Reply): Failure {
  console.error(`profiles: ${step} ${r.status} ${errorCode(r)}`);
  return new Failure('server_error');
}

async function findProfile(id: string): Promise<Profile | null> {
  const r = await call('GET', `/rest/v1/profiles?id=eq.${id}&select=*`);
  if (!isOk(r) || !Array.isArray(r.body)) throw serverError('read', r);
  return (r.body[0] as Profile | undefined) ?? null;
}

/** Giriş hesabının hatasını uygulamanın koduna çevirir. */
function authError(step: string, r: Reply): Failure {
  const code = errorCode(r);
  // 23505: adres düzenlemede ya da aynı andaki eklemede veritabanının teklik kuralına takıldı.
  if (code === 'email_exists' || code === 'user_already_exists' || code === '23505') return new Failure('username_taken');
  if (code === 'weak_password') return new Failure('invalid_password');
  if (r.status === 404) return new Failure('not_found');
  return serverError(step, r);
}

/** Adres, profili olmayan bir hesapta takılı kaldıysa onu silip isteği bir kez daha dener. */
async function claimEmail(username: string, send: () => Promise<Reply>): Promise<Reply> {
  const first = await send();
  if (isOk(first) || authError('claim', first).code !== 'username_taken') return first;
  const orphan = await call('POST', '/rest/v1/rpc/orphan_account', { address: emailOf(username) });
  if (!isOk(orphan) || !isUuid(orphan.body)) return first;
  await call('DELETE', `/auth/v1/admin/users/${orphan.body}`);
  return send();
}

// --- İşlemler ---

/** Belirtecin geçerliliğini giriş sunucusu, yetkiyi veritabanı söyler; belirtecin içindekine güvenilmez. */
async function requireAdmin(request: Request): Promise<void> {
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token) throw new Failure('unauthorized');
  const user = await call('GET', '/auth/v1/user', undefined, token);
  if (user.status === 401 || user.status === 403 || user.status === 404) throw new Failure('unauthorized');
  const id = field(user, 'id');
  if (!isOk(user) || !isUuid(id)) throw serverError('caller', user);
  if ((await findProfile(id))?.role !== 'admin') throw new Failure('forbidden');
}

async function create(input: Record<string, unknown>): Promise<Profile> {
  const name = readName(input.name);
  const username = readUsername(input.username);
  const password = readPassword(input.password);

  // Kimlik önceden belirlenir; yanıt yolda kaybolsa da hesap geri alınabilir.
  const id = crypto.randomUUID();
  const user = await claimEmail(username, () =>
    call('POST', '/auth/v1/admin/users', { id, email: emailOf(username), password, email_confirm: true }));
  if (isOk(user)) {
    const row = await call('POST', '/rest/v1/profiles', { id, name, username });
    if (isOk(row) && Array.isArray(row.body) && row.body[0]) return row.body[0] as Profile;
    await undoCreate(id);
    throw errorCode(row) === '23505' ? new Failure('username_taken') : serverError('insert', row);
  }
  if (user.status === 0 || user.status >= 500) await undoCreate(id);
  throw authError('create', user);
}

/** Hesap silinince profil satırı da silinir. Silinemezse hesabın erişimi yoktur, adı sonra `claimEmail` boşaltır. */
async function undoCreate(id: string): Promise<void> {
  const r = await call('DELETE', `/auth/v1/admin/users/${id}`);
  if (!isOk(r) && r.status !== 404) serverError('undo', r);
}

async function update(input: Record<string, unknown>): Promise<Profile> {
  const id = input.id;
  const name = input.name === undefined ? undefined : readName(input.name);
  const username = input.username === undefined ? undefined : readUsername(input.username);
  const password = input.password === undefined ? undefined : readPassword(input.password);
  if (!isUuid(id)) throw new Failure('not_found');
  const before = await findProfile(id);
  if (!before) throw new Failure('not_found');

  // Önce profil: kullanıcı adının tekliğini veritabanı sağlar, aynı ada geçen iki istekten biri burada durur.
  let current = before;
  if (name !== undefined || username !== undefined) {
    const r = await call('PATCH', `/rest/v1/profiles?id=eq.${id}`, { name, username });
    if (errorCode(r) === '23505') throw new Failure('username_taken');
    if (!isOk(r) || !Array.isArray(r.body)) throw serverError('update', r);
    if (!r.body[0]) throw new Failure('not_found');
    current = r.body[0] as Profile;
  }
  if (username === undefined && password === undefined) return current;

  // Parola değişince giriş sunucusu o hesabın bütün oturumlarını aynı işlemde kapatır.
  // E-posta her seferinde yazılır: önceden ayrı düşmüşse düzelir.
  const sent = current.username;
  const auth = await claimEmail(sent, () =>
    call('PUT', `/auth/v1/admin/users/${id}`, { email: emailOf(sent), email_confirm: true, password }));
  if (!isOk(auth)) {
    if (current !== before) await undoUpdate(before, current);
    throw authError('account', auth);
  }
  return settle(current);
}

/** Giriş hesabı değişmediyse profili eski hâline döndürür. */
async function undoUpdate(before: Profile, written: Profile): Promise<void> {
  const user = await call('GET', `/auth/v1/admin/users/${before.id}`);
  // Yanıt kaybolmuş ama e-posta değişmişse profil de yeni adla kalır.
  if (before.username !== written.username && field(user, 'email') === emailOf(written.username)) return;
  // Bu arada başka bir istek yazdıysa onun değerine dokunulmaz.
  const r = await call('PATCH', `/rest/v1/profiles?id=eq.${before.id}&username=eq.${written.username}&updated_at=eq.${encodeURIComponent(written.updated_at)}`,
    { name: before.name, username: before.username });
  if (!isOk(r)) serverError('undo', r);
}

/** Aynı profili aynı anda değiştiren iki istekten sonra e-posta ile kullanıcı adını aynı değerde buluşturur. */
async function settle(written: Profile): Promise<Profile> {
  let email = written.username;
  for (let i = 0; i < 5; i++) {
    const latest = await findProfile(written.id);
    if (!latest) throw new Failure('not_found');
    if (latest.username === email) return latest;
    const r = await call('PUT', `/auth/v1/admin/users/${written.id}`, { email: emailOf(latest.username), email_confirm: true });
    if (!isOk(r)) throw authError('settle', r);
    email = latest.username;
  }
  throw new Failure('server_error');
}

async function handle(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
    if (request.method !== 'POST') throw new Failure('invalid_request');
    await requireAdmin(request);
    const text = await request.text();
    let input: unknown = null;
    try { input = text.length <= MAX_BODY ? JSON.parse(text) : null; } catch { /* Aşağıda reddedilir. */ }
    if (!input || typeof input !== 'object') throw new Failure('invalid_request');
    const { action } = input as Record<string, unknown>;
    if (action === 'create') return json(200, { profile: await create(input as Record<string, unknown>) });
    if (action === 'update') return json(200, { profile: await update(input as Record<string, unknown>) });
    throw new Failure('invalid_request');
  } catch (e) {
    const code = e instanceof Failure ? e.code : 'server_error';
    if (!(e instanceof Failure)) console.error('profiles: unexpected', e instanceof Error ? e.name : '');
    return json(STATUS[code], { error: code });
  }
}

Deno.serve(handle);
