import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { normalizeUsername, toEmail } from '@/features/auth/rules';

/*
 * supabase/functions/profiles/index.ts, bellekteki sahte Supabase ile. Sahtenin yanıtları gerçek GoTrue v2.200
 * ve PostgREST'ten alınmıştır. RLS ve izinler burada denenmez; onlar gerçek veritabanı ister.
 */
type Body = Record<string, unknown>;
interface Row { id: string; name: string; username: string; role: string; created_at: string; updated_at: string }
interface User { id: string; email: string; password: string; old?: boolean }

const SECRET = 'sb_secret_deneme';
const env: Record<string, string | undefined> = {};
let handler: (request: Request) => Promise<Response>;
let users: User[];
let rows: Row[];
let calls: { route: string; headers: Record<string, string>; body: Body }[];
/** Yanıtı değiştirir; 'lost' isteği işler ama yanıtı yolda kaybeder. */
let hook: (route: string, body: Body) => { status: number; body?: unknown } | 'offline' | 'lost' | undefined;
let admin: Row;
let clock = 0;

const stamp = () => new Date(Date.UTC(2027, 0, 1, 0, 0, ++clock)).toISOString();
const add = (name: string, username: string, role = 'staff'): Row => {
  const row = { id: randomUUID(), name, username, role, created_at: stamp(), updated_at: stamp() };
  users.push({ id: row.id, email: toEmail(username), password: 'eski-parola' });
  rows.push(row);
  return row;
};
const duplicate = { status: 500, body: { code: 500, error_code: '23505', msg: 'duplicate key value' } };

function server(method: string, url: URL, headers: Record<string, string>, body: Body): { status: number; body?: unknown } {
  const { pathname, searchParams } = url;
  const asAdmin = !headers.Authorization && headers.apikey === SECRET;
  if (pathname === '/auth/v1/user') {
    const user = users.find((u) => headers.Authorization === `Bearer jeton-${u.id}`);
    return user ? { status: 200, body: { id: user.id } } : { status: 403, body: { code: 403, error_code: 'bad_jwt', msg: 'invalid JWT' } };
  }
  if (!asAdmin) return { status: 401 };
  if (pathname === '/auth/v1/admin/users') {
    if (users.some((u) => u.email === body.email)) return { status: 422, body: { code: 422, error_code: 'email_exists', msg: 'exists' } };
    users.push({ id: body.id as string, email: body.email as string, password: body.password as string });
    return { status: 200, body: { id: body.id } };
  }
  if (pathname.startsWith('/auth/v1/admin/users/')) {
    const user = users.find((u) => u.id === pathname.split('/').at(-1));
    if (!user) return { status: 404, body: { code: 404, error_code: 'user_not_found' } };
    if (method === 'DELETE') {
      users = users.filter((u) => u !== user);
      rows = rows.filter((r) => r.id !== user.id);
      return { status: 200, body: {} };
    }
    if (method === 'PUT') {
      if (users.some((u) => u !== user && u.email === body.email)) return duplicate;
      Object.assign(user, { email: body.email, password: body.password ?? user.password });
    }
    return { status: 200, body: { id: user.id, email: user.email } };
  }
  if (pathname === '/rest/v1/rpc/orphan_account') {
    return { status: 200, body: users.find((u) => u.old && u.email === body.address && !rows.some((r) => r.id === u.id))?.id ?? null };
  }
  const match = rows.filter((r) => (['id', 'username', 'updated_at'] as const).every((k) => !searchParams.has(k) || searchParams.get(k) === `eq.${r[k]}`));
  if (method === 'GET') return { status: 200, body: match.map((r) => ({ ...r })) };
  const conflict = rows.some((r) => r.username === body.username && !(method === 'PATCH' && match.includes(r)));
  if (conflict) return { status: 409, body: { code: '23505', message: 'duplicate key value violates unique constraint' } };
  if (method === 'PATCH') {
    for (const r of match) Object.assign(r, body, { updated_at: stamp() });
    return { status: 200, body: match.map((r) => ({ ...r })) };
  }
  const row = { role: 'staff', created_at: stamp(), updated_at: stamp(), ...body } as Row;
  rows.push(row);
  return { status: 201, body: [{ ...row }] };
}

const send = async (body: unknown, token: string | null = `jeton-${admin.id}`, method = 'POST') => {
  const response = await handler(new Request('http://x/profiles', {
    method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  }));
  const text = await response.text();
  return { status: response.status, text, body: (text ? JSON.parse(text) : null) as { profile?: Row; error?: string }, headers: response.headers };
};
const veli = { action: 'create', name: 'Veli', username: 'veli', password: 'çok-gizli-parola' };
const consistent = () => rows.every((r) => users.find((u) => u.id === r.id)?.email === toEmail(r.username)) && users.length === rows.length;
let logged: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: (name: string) => env[name] }, serve: (h: typeof handler) => { handler = h; } });
  await import('../supabase/functions/profiles/index');
});
beforeEach(() => {
  Object.assign(env, { SUPABASE_URL: 'http://sunucu', SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET }), SUPABASE_SERVICE_ROLE_KEY: undefined });
  users = []; rows = []; calls = []; hook = () => undefined;
  admin = add('Patron', 'patron', 'admin');
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', async (address: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const url = new URL(address);
    const body = init.body ? JSON.parse(init.body) as Body : {};
    const route = `${init.method} ${url.pathname}`;
    calls.push({ route, headers: init.headers, body });
    const forced = hook(route, body);
    if (forced === 'offline') throw new TypeError('fetch failed');
    const reply = forced && forced !== 'lost' ? forced : server(init.method, url, init.headers, body);
    if (forced === 'lost') throw new TypeError('connection reset');
    return new Response(JSON.stringify(reply.body ?? null), { status: reply.status });
  });
});
afterEach(() => logged.mockRestore());

describe('yetki', () => {
  it('yalnızca yönetici girebilir', async () => {
    const staff = add('Ayşe', 'ayse');
    users.push({ id: randomUUID(), email: 'yabanci@stok.invalid', password: 'x' });
    expect(await send(veli, null)).toMatchObject({ status: 401, body: { error: 'unauthorized' } });
    expect(await send(veli, 'uydurma')).toMatchObject({ status: 401, body: { error: 'unauthorized' } });
    expect(await send(veli, SECRET)).toMatchObject({ status: 401 });
    expect(await send(veli, `jeton-${staff.id}`)).toMatchObject({ status: 403, body: { error: 'forbidden' } });
    expect(await send(veli, `jeton-${users.at(-1)!.id}`)).toMatchObject({ status: 403, body: { error: 'forbidden' } });
    expect(rows).toHaveLength(2);
  });
  it('giriş sunucusuna ulaşılamaması "oturum geçersiz" sayılmaz', async () => {
    for (const reply of ['offline', { status: 503 }, { status: 429 }] as const) {
      hook = (route) => (route === 'GET /auth/v1/user' ? reply : undefined);
      expect(await send(veli)).toMatchObject({ status: 500, body: { error: 'server_error' } });
    }
  });
  it('yeni gizli anahtar Authorization ile gitmez, eski anahtar gider', async () => {
    await send(veli);
    expect(calls.find((c) => c.route === 'POST /auth/v1/admin/users')!.headers).toMatchObject({ apikey: SECRET });
    expect(calls.filter((c) => c.headers.Authorization).map((c) => c.route)).toEqual(['GET /auth/v1/user']);
    Object.assign(env, { SUPABASE_SECRET_KEYS: undefined, SUPABASE_SERVICE_ROLE_KEY: 'eski.anahtar.x' });
    calls = [];
    await send({ ...veli, username: 'veli2' });
    expect(calls.at(-1)!.headers).toMatchObject({ apikey: 'eski.anahtar.x', Authorization: 'Bearer eski.anahtar.x' });
  });
  it('tarayıcı önizlemesi için CORS yanıtı verir', async () => {
    const preflight = await send(null, null, 'OPTIONS');
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('authorization');
    expect((await send(veli, null)).headers.get('Access-Control-Allow-Origin')).toBe('*');
  });
});

describe('ekleme', () => {
  it('profili ve hesabı açar, rolü istekten almaz', async () => {
    const { status, body } = await send({ ...veli, name: '  Ayşe   Işık ', username: ' AYŞE.Işık ', role: 'admin' });
    expect(status).toBe(200);
    expect(body.profile).toMatchObject({ name: 'Ayşe Işık', username: 'ayse.isik', role: 'staff' });
    expect(Object.keys(body.profile!).sort()).toEqual(['created_at', 'id', 'name', 'role', 'updated_at', 'username']);
    expect(users.at(-1)).toMatchObject({ email: 'ayse.isik@stok.invalid', password: 'çok-gizli-parola' });
  });
  it.each([
    ['invalid_name', { name: ' ' }], ['invalid_name', { name: 'x'.repeat(61) }], ['invalid_name', { name: 'a\u0000b' }], ['invalid_name', { name: 5 }],
    ['invalid_username', { username: 'ab' }], ['invalid_username', { username: 'veli.' }], ['invalid_username', { username: 'x'.repeat(31) }], ['invalid_username', { username: 'a@b.c' }],
    ['invalid_password', { password: '1234567' }], ['invalid_password', { password: 'ş'.repeat(37) }], ['invalid_password', { password: 12345678 }],
    ['invalid_request', { action: 'delete' }],
  ])('%s', async (error, patch) => {
    expect(await send({ ...veli, ...patch })).toMatchObject({ status: 400, text: JSON.stringify({ error }) });
    expect(rows).toHaveLength(1);
  });
  it('bozuk gövdeyi reddeder', async () => {
    for (const text of ['{', 'null', '5', JSON.stringify({ ...veli, name: 'x'.repeat(9000) })]) expect(await send(text)).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    expect(await send(null, null, 'GET')).toMatchObject({ status: 400 });
  });
  it('kullanılan adı reddeder', async () => {
    expect(await send({ ...veli, username: 'PATRON' })).toMatchObject({ status: 409, body: { error: 'username_taken' } });
  });
  it('profil yazılamazsa hesap geri alınır', async () => {
    for (const reply of ['offline', { status: 500 }, { status: 409, body: { code: '23505' } }] as const) {
      hook = (route) => (route === 'POST /rest/v1/profiles' ? reply : undefined);
      expect((await send(veli)).status).toBe(reply !== 'offline' && reply.status === 409 ? 409 : 500);
      expect(consistent()).toBe(true);
    }
  });
  it('hesap açılıp yanıt kaybolursa da geri alınır', async () => {
    hook = (route, body) => {
      if (route !== 'POST /auth/v1/admin/users') return undefined;
      users.push({ id: body.id as string, email: body.email as string, password: '' });
      return 'offline';
    };
    expect((await send(veli)).status).toBe(500);
    expect(users).toHaveLength(1);
  });
  it('profili olmayan eski hesabın tuttuğu ad boşalır, yenisine dokunulmaz', async () => {
    users.push({ id: randomUUID(), email: 'veli@stok.invalid', password: 'yabancı' });
    expect((await send(veli)).status).toBe(409);
    users.at(-1)!.old = true;
    expect((await send(veli)).status).toBe(200);
    expect(consistent()).toBe(true);
  });
});

describe('düzenleme', () => {
  let ayse: Row;
  beforeEach(() => { ayse = add('Ayşe', 'ayse'); });
  const edit = (patch: Body) => send({ action: 'update', id: ayse.id, ...patch });
  const auth = () => users.find((u) => u.id === ayse.id)!;

  it('yalnızca verilen alanlar değişir', async () => {
    expect((await edit({ name: 'Ayşe K.' })).body.profile).toMatchObject({ name: 'Ayşe K.', username: 'ayse' });
    expect(calls.some((c) => c.route.startsWith('PUT /auth/'))).toBe(false);
    expect((await edit({ username: 'Ayşe.K' })).body.profile).toMatchObject({ name: 'Ayşe K.', username: 'ayse.k' });
    expect(auth()).toMatchObject({ email: 'ayse.k@stok.invalid', password: 'eski-parola' });
    const last = await edit({ password: 'yeni parola ' });
    expect(auth().password).toBe('yeni parola ');
    expect(last.text).not.toContain('parola');
  });
  it('olmayan profil ve bozuk kimlik', async () => {
    for (const id of [randomUUID(), '1&role=eq.admin', undefined]) expect(await edit({ id, name: 'x' })).toMatchObject({ status: 404, body: { error: 'not_found' } });
  });
  it('geçersiz parola adı da değiştirmez', async () => {
    expect(await edit({ name: 'Yeni', password: 'kısa' })).toMatchObject({ status: 400 });
    hook = (route) => (route.startsWith('PUT /auth/') ? { status: 422, body: { error_code: 'weak_password' } } : undefined);
    expect(await edit({ name: 'Yeni', username: 'yeni', password: 'zayıf-parola' })).toMatchObject({ status: 400, body: { error: 'invalid_password' } });
    expect(rows[1]).toMatchObject({ name: 'Ayşe', username: 'ayse' });
  });
  it('kullanılan ada geçilemez', async () => {
    expect(await edit({ name: 'Yeni', username: 'patron' })).toMatchObject({ status: 409, body: { error: 'username_taken' } });
    expect(rows[1].name).toBe('Ayşe');
  });
  it('hesap güncellenemezse profil eski hâline döner', async () => {
    hook = (route) => (route.startsWith('PUT /auth/') ? 'offline' : undefined);
    expect((await edit({ name: 'Yeni', username: 'yeni' })).status).toBe(500);
    expect(rows[1]).toMatchObject({ name: 'Ayşe', username: 'ayse' });
    expect(consistent()).toBe(true);
  });
  it('hesap güncellenip yanıt kaybolursa yeni ad kalır', async () => {
    hook = (route) => (route.startsWith('PUT /auth/') ? (auth().email = 'yeni@stok.invalid', 'offline') : undefined);
    expect((await edit({ username: 'yeni' })).status).toBe(500);
    expect(rows[1].username).toBe('yeni');
    expect(consistent()).toBe(true);
  });
  it('aynı anda gelen değişiklikler tutarlı biter', async () => {
    await Promise.all(['a-bir', 'b-iki', 'c-uc', 'd-dort'].map((username) => edit({ username })));
    expect(consistent()).toBe(true);
  });
  it('ayrı düşmüş e-posta yeniden kaydedince düzelir', async () => {
    auth().email = 'baska@stok.invalid';
    await edit({ username: 'ayse' });
    expect(consistent()).toBe(true);
  });
});

it('yanıtlar ve günlük parola, anahtar ya da sunucu ayrıntısı taşımaz', async () => {
  const leak = { status: 500, body: { msg: `${SECRET} çok-gizli-parola relation "profiles"`, error_code: 'unexpected_failure' } };
  for (const step of ['GET /auth/v1/user', 'POST /auth/v1/admin/users', 'GET /rest/v1/profiles', 'POST /rest/v1/profiles']) {
    hook = (route) => (route === step ? leak : undefined);
    expect((await send(veli)).text).toBe('{"error":"server_error"}');
  }
  const log = JSON.stringify(logged.mock.calls);
  expect(log).toContain('unexpected_failure');
  for (const word of [SECRET, 'gizli', 'relation', 'veli']) expect(log).not.toContain(word);
});

it('kullanıcı adı uygulamada ve sunucuda aynı sadeleşir', async () => {
  for (const text of ['İSMAİL', 'ISIĞI', 'ışık', 'ÇĞÖŞÜ', 'çğöşü.1', ' Ali_Veli-2 ', 'I\u0307smail', 'AYS\u0327E', 'a..b']) {
    rows = rows.slice(0, 1);
    users = users.slice(0, 1);
    const { body } = await send({ ...veli, username: text });
    expect(body.profile?.username, text).toBe(normalizeUsername(text));
  }
});

it('sunucu dosyalarında gizli anahtar yoktur', () => {
  for (const file of ['functions/profiles/index.ts', 'migrations/20270102000000_profiller.sql', 'config.toml']) {
    expect(readFileSync(`supabase/${file}`, 'utf8')).not.toMatch(/sb_secret_[A-Za-z0-9]|eyJ[A-Za-z0-9_-]{10}/);
  }
});
