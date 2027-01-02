import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readConfig } from '@/features/auth/config';
import { normalizeUsername, passwordError, toEmail, usernameError } from '@/features/auth/rules';
import { createAuth, type SessionStorage } from '@/features/auth/session';

import { FakeSupabase, type Reply } from './authServer';

const URL_ = 'https://proje.supabase.co';
const KEY = 'sb_publishable_deneme';
const config = readConfig(URL_, KEY);
const HOUR = 3_600_000;
const REFRESH = '/auth/v1/token:refresh_token';

let clock: number;
let server: FakeSupabase;
/** Telefonun güvenli deposu; yeniden açılan uygulamada aynı kalır. */
let disk: { value: string | null; failGet?: boolean; failSet?: boolean; failRemove?: boolean; beforeSet?: () => Promise<void> };
const storage: SessionStorage = {
  get: async () => { if (disk.failGet) throw new Error('keystore'); return disk.value; },
  set: async (v) => { await disk.beforeSet?.(); if (disk.failSet) throw new Error('keystore'); disk.value = v; },
  remove: async () => { if (disk.failRemove) throw new Error('keystore'); disk.value = null; },
};
/** Uygulamanın yeni açılışı */
const open = () => createAuth({ config, fetch: server.fetch, storage, now: () => clock });
const stored = () => JSON.parse(disk.value!) as { refresh: string; profile: { name: string; role: string } };
const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
async function signedIn(username = 'ayse') {
  const auth = open();
  await auth.start();
  await auth.signIn(username, 'parola-123');
  return auth;
}
async function reopened() {
  const auth = open();
  await auth.start();
  await settle();
  return auth;
}
const gate = () => { let release!: () => void; const wait = new Promise<void>((r) => { release = r; }); return { wait, release }; };

beforeEach(() => {
  clock = Date.UTC(2027, 0, 1);
  server = new FakeSupabase(() => clock);
  server.add('Patron', 'patron', 'parola-123', 'admin');
  server.add('Ayşe', 'ayse', 'parola-123');
  disk = { value: null };
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('ayar', () => {
  const jwt = (role: string) => `eyJhbGciOiJIUzI1NiJ9.${btoa(JSON.stringify({ role }))}.imza`;
  it('ikisi de boşsa giriş yoktur', () => {
    expect(readConfig(undefined, undefined).status).toBe('off');
    expect(readConfig(' ', '').status).toBe('off');
  });
  it.each([
    [URL_, ''], ['', KEY], ['proje.supabase.co', KEY], ['http://proje.supabase.co', KEY], ['https://supabase.com/dashboard/project/abc', KEY],
    [`${URL_}/rest/v1`, KEY], [URL_, 'sb_secret_abc'], [URL_, jwt('service_role')], [URL_, 'rastgele'], [URL_, 'sb_publishable_'],
  ])('eksik ya da yanlış ayar hatadır: %s %s', (url, key) => expect(readConfig(url, key).status).toBe('error'));
  it('doğru ayar', () => {
    expect(readConfig(` ${URL_}/ `, KEY)).toEqual({ status: 'ready', config: { url: URL_, key: KEY } });
    expect(readConfig(URL_, jwt('anon')).status).toBe('ready');
    expect(readConfig('http://127.0.0.1:54321', KEY).status).toBe('ready');
  });
  it('hata metni anahtarı içermez', () => expect(JSON.stringify(readConfig(URL_, 'sb_secret_cokgizli'))).not.toContain('cokgizli'));
  it('ayar yokken ve hatalıyken ağa ve depoya dokunulmaz', async () => {
    disk.failGet = true;
    for (const [url, key, status] of [['', '', 'off'], [URL_, '', 'setup']]) {
      const auth = createAuth({ config: readConfig(url, key), fetch: server.fetch, storage });
      await auth.start(); await auth.check();
      expect(auth.getState().status).toBe(status);
    }
    expect(server.log).toEqual([]);
  });
});

describe('kurallar', () => {
  it('kullanıcı adı Türkçe harflerden sadeleşir', () => {
    expect(normalizeUsername('  İSMAİL.IŞIK ')).toBe('ismail.isik');
    expect(normalizeUsername('ığüşöçĞÜŞÖÇ')).toBe('igusocgusoc');
    expect(normalizeUsername('I\u0307smail')).toBe('ismail');
    expect(toEmail('ayse')).toBe('ayse@stok.invalid');
  });
  it('kullanıcı adı sınırları', () => {
    for (const good of ['abc', 'a.b', 'a_b-c.1', 'A'.repeat(30), 'Şükrü']) expect(usernameError(good)).toBeNull();
    for (const bad of ['', 'ab', 'a'.repeat(31), '.abc', 'abc-', 'a b', 'a@b', 'аyse']) expect(usernameError(bad)).not.toBeNull();
  });
  it('parola bayt sayılır ve kırpılmaz', () => {
    expect(passwordError('1234567')).not.toBeNull();
    expect(passwordError(' 123456 ')).toBeNull();
    expect(passwordError('a'.repeat(72))).toBeNull();
    expect(passwordError('ş'.repeat(37))).not.toBeNull();
  });
});

describe('giriş', () => {
  it('oturum açar; parola ve erişim anahtarı saklanmaz', async () => {
    const auth = await signedIn(' AYŞE ');
    expect(auth.getState()).toMatchObject({ status: 'in', profile: { name: 'Ayşe', role: 'staff' } });
    expect(disk.value).not.toMatch(/parola-123|erisim-/);
    expect(disk.value!.length).toBeLessThan(1000);
  });
  it.each<[Reply, string]>([
    ['offline', 'network'], [{ status: 429, body: {} }, 'limit'], [{ status: 540, text: '<html>' }, 'server'], [{ status: 503, text: '' }, 'server'],
    [{ status: 200, text: '<html>wifi</html>' }, 'network'], [{ status: 401, body: { message: 'Invalid API key' } }, 'setup'],
    [{ status: 422, body: { error_code: 'email_provider_disabled' } }, 'setup'], [{ status: 400, body: { code: 'invalid_credentials' } }, 'credentials'],
    [{ status: 400, body: { error_code: 'user_banned' } }, 'banned'], [{ status: 200, body: {} }, 'server'],
  ])('hata ayrımı %j -> %s', async (reply, code) => {
    const auth = await reopened();
    server.hook = () => reply;
    await expect(auth.signIn('ayse', 'parola-123')).rejects.toMatchObject({ code });
    expect(auth.getState()).toEqual({ status: 'out' });
    expect(disk.value).toBeNull();
  });
  it('yanlış parola ve geçersiz ad aynı iletiyi verir', async () => {
    const auth = await reopened();
    const wrong = await auth.signIn('ayse', 'yanlis-parola').catch((e: Error) => e.message);
    expect(await auth.signIn('a b', 'x').catch((e: Error) => e.message)).toBe(wrong);
  });
  it('yanıt gelmeyince süre dolar', async () => {
    const auth = await reopened();
    vi.useFakeTimers();
    server.hook = () => 'hang';
    const result = expect(auth.signIn('ayse', 'parola-123')).rejects.toMatchObject({ code: 'network' });
    await vi.advanceTimersByTimeAsync(15_000);
    await result;
  });
  it('profili olmayan hesap giremez, açılan oturum sunucuda kapatılır', async () => {
    server.passwords.set('yabanci', 'parola-123');
    const auth = await reopened();
    await expect(auth.signIn('yabanci', 'parola-123')).rejects.toMatchObject({ code: 'no_profile' });
    await settle();
    expect(server.sessions).toEqual([]);
    expect(disk.value).toBeNull();
  });
  it('kaydedilemeyen oturum çalışır ve bildirilir', async () => {
    const auth = await reopened();
    disk.failSet = true;
    expect(await auth.signIn('ayse', 'parola-123')).toEqual({ saved: false });
    expect(auth.getState().status).toBe('in');
  });
});

describe('açılış ve denetim', () => {
  it('internetsiz, süre sınırı olmadan açılır', async () => {
    await signedIn();
    clock += 400 * 24 * HOUR;
    server.hook = () => 'offline';
    expect((await reopened()).getState()).toMatchObject({ status: 'in', profile: { name: 'Ayşe' } });
  });
  it('açılış sunucuyu beklemez', async () => {
    await signedIn();
    server.hook = () => 'hang';
    const auth = open();
    await auth.start();
    expect(auth.getState().status).toBe('in');
  });
  it.each<[string, Reply]>([
    ['ağ yok', 'offline'], ['429', { status: 429, body: { error_code: 'over_request_rate_limit' } }], ['500', { status: 500, body: { error_code: 'refresh_token_not_found' } }],
    ['540 duraklatılmış', { status: 540, text: 'paused' }], ['geçit 401', { status: 401, body: { message: 'Invalid API key' } }], ['403 sayfa', { status: 403, text: '<html>' }],
    ['404', { status: 404, body: {} }], ['409', { status: 409, body: { error_code: 'conflict' } }], ['Wi-Fi sayfası', { status: 200, text: '<html>' }], ['bozuk yanıt', { status: 200, body: { access_token: 'x' } }],
    ['ilgisiz 400', { status: 400, body: { error_code: 'validation_failed', msg: 'Could not parse' } }],
  ])('kesin olmayan yanıt oturumu kapatmaz: %s', async (_, reply) => {
    await signedIn();
    const before = disk.value;
    for (const path of [REFRESH, '/rest/v1/profiles']) {
      server.hook = (p) => (p === path ? reply : undefined);
      expect((await reopened()).getState().status).toBe('in');
      expect(disk.value).not.toBeNull();
    }
    server.hook = () => undefined;
    expect((await reopened()).getState().status).toBe('in');
    expect(disk.value).not.toBe(before);
  });
  it.each(['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired', 'user_banned'])('kesin yanıt çıkış yaptırır: %s', async (error_code) => {
    await signedIn();
    server.hook = () => ({ status: 400, body: { error_code } });
    expect((await reopened()).getState()).toEqual({ status: 'out', reason: 'revoked' });
    expect(disk.value).toBeNull();
  });
  it.each(['Refresh token is not valid', 'Invalid Refresh Token: Not Issued By This Server'])('sunucunun tanımadığı anahtar: %s', async (msg) => {
    await signedIn();
    server.hook = () => ({ status: 400, body: { code: 400, error_code: 'validation_failed', msg } });
    expect((await reopened()).getState()).toEqual({ status: 'out', reason: 'revoked' });
  });
  it('silinen hesap ve profili kalmayan hesap', async () => {
    const auth = await signedIn();
    const ayse = server.profiles[1];
    server.profiles = [server.profiles[0]];
    clock += HOUR;
    await auth.check();
    expect(auth.getState()).toEqual({ status: 'out', reason: 'no_profile' });
    server.profiles.push(ayse);
    await signedIn();
    server.remove(ayse.id);
    expect((await reopened()).getState()).toEqual({ status: 'out', reason: 'revoked' });
  });
  it('erişim anahtarının süresi dolmamışken de kapatılan oturum fark edilir', async () => {
    server.ttl = 24 * 3600;
    const auth = await signedIn();
    server.endSessions(server.profiles[1].id);
    clock += HOUR;
    await auth.check();
    expect(auth.getState()).toEqual({ status: 'out', reason: 'revoked' });
  });
  it('ad ve rol değişikliği alınır, saklanır', async () => {
    const auth = await signedIn();
    server.edit(server.profiles[1].id, { name: 'Ayşe Yılmaz', role: 'admin' });
    clock += HOUR;
    await auth.check();
    expect(auth.getState()).toMatchObject({ status: 'in', profile: { name: 'Ayşe Yılmaz', role: 'admin' } });
    expect(stored().profile).toMatchObject({ name: 'Ayşe Yılmaz', role: 'admin' });
  });
  it('en çok saatte bir, başarısızsa daha erken sorar; saat geri alınırsa beklemez', async () => {
    const auth = await signedIn();
    const count = async () => { const before = server.log.length; await auth.check(); return server.log.length - before; };
    clock += HOUR - 1;
    expect(await count()).toBe(0);
    clock += 1;
    server.hook = () => 'offline';
    expect(await count()).toBe(1);
    clock += 30_000;
    expect(await count()).toBe(0);
    clock += 30_000;
    server.hook = () => undefined;
    expect(await count()).toBe(2);
    clock -= 24 * HOUR;
    expect(await count()).toBe(2);
  });
  it('bozuk, eski ya da başka sunucuya ait kayıt yok sayılır', async () => {
    await signedIn();
    const good = disk.value!;
    for (const bad of ['', '{', 'null', '[]', '{}', good.replace(URL_, 'https://baska.supabase.co'), good.replace('"staff"', '"patron"'), good.slice(0, -5)]) {
      disk.value = bad;
      expect((await reopened()).getState()).toEqual({ status: 'out' });
    }
  });
  it('depo okunamazsa uygulama çökmez; okunabilince oturum geri gelir', async () => {
    await signedIn();
    disk.failGet = true;
    const auth = await reopened();
    expect(auth.getState()).toEqual({ status: 'out', reason: 'unreadable' });
    await auth.check();
    expect(auth.getState().status).toBe('out');
    disk.failGet = false;
    await auth.check();
    expect(auth.getState().status).toBe('in');
  });
});

describe('yenileme anahtarı', () => {
  it('her yenilemede yenisi, kullanılmadan önce kaydedilir', async () => {
    await signedIn();
    const first = stored().refresh;
    let atUse = '';
    server.hook = (path) => { if (path === '/rest/v1/profiles') atUse = stored().refresh; return undefined; };
    await reopened();
    expect(atUse).toBe(server.sessions[0].chain.at(-1));
    expect(atUse).not.toBe(first);
    for (let i = 0; i < 5; i++) expect((await reopened()).getState().status).toBe('in');
  });
  it('aynı anda gelen istekler tek yenilemeyi paylaşır', async () => {
    const auth = await signedIn('patron');
    clock += HOUR;
    server.log = [];
    await Promise.all([auth.check(), auth.listProfiles(), auth.listProfiles(), auth.check()]);
    expect(server.log.filter((p) => p === REFRESH)).toHaveLength(1);
  });
  it('yanıtı kaybolan yenileme sonra aynı anahtarla sürer', async () => {
    await signedIn();
    server.hook = () => 'lost';
    await reopened(); await reopened();
    server.hook = () => undefined;
    expect((await reopened()).getState().status).toBe('in');
  });
  it('yenileme ile kayıt arasında kapanan uygulama oturumu kaybetmez', async () => {
    await signedIn();
    const before = disk.value;
    disk.beforeSet = () => new Promise(() => undefined);
    await reopened();
    expect(disk.value).toBe(before);
    disk.beforeSet = undefined;
    expect((await reopened()).getState().status).toBe('in');
    expect(server.sessions).toHaveLength(1);
  });
  it('kaydedilemiyorken yeniden yenilemez; yoksa telefondaki anahtar iki adım geride kalırdı', async () => {
    const auth = await signedIn();
    disk.failSet = true;
    for (let i = 0; i < 4; i++) { clock += HOUR; await auth.check(); }
    expect(server.sessions[0].chain).toHaveLength(2);
    expect(auth.getState().status).toBe('in');
    disk.failSet = false;
    expect((await reopened()).getState().status).toBe('in');
  });
});

describe('çıkış', () => {
  it('telefonda ve sunucuda kapanır, yalnızca bu oturum', async () => {
    const other = await signedIn();
    const mine = other && await (async () => { disk = { value: null }; return signedIn(); })();
    await mine.signOut();
    await settle();
    expect(mine.getState()).toEqual({ status: 'out' });
    expect(disk.value).toBeNull();
    expect(server.sessions).toHaveLength(1);
  });
  it('internetsiz çalışır ve beklemez', async () => {
    const auth = await signedIn();
    server.hook = () => 'hang';
    await auth.signOut();
    expect(auth.getState()).toEqual({ status: 'out' });
    expect((await reopened()).getState()).toEqual({ status: 'out' });
  });
  it('erişim anahtarı yokken sunucudaki oturumu yenileyip kapatır', async () => {
    await signedIn();
    server.hook = () => 'offline';
    const auth = await reopened();
    server.hook = () => undefined;
    await auth.signOut();
    await settle();
    expect(server.sessions).toEqual([]);
  });
  it('yenileme sürerken çıkış: geç gelen yanıt oturumu geri getirmez', async () => {
    await signedIn();
    const { wait, release } = gate();
    server.hook = async (path) => { if (path === REFRESH) await wait; return undefined; };
    const auth = await reopened();
    await auth.signOut();
    release();
    await settle();
    expect(auth.getState()).toEqual({ status: 'out' });
    expect(disk.value).toBeNull();
    expect(server.sessions).toEqual([]);
  });
  it('kayıt sürerken çıkış: silme yazmadan sonra olur', async () => {
    await signedIn();
    const { wait, release } = gate();
    disk.beforeSet = () => wait;
    const auth = await reopened();
    const out = auth.signOut();
    release();
    await out; await settle();
    expect(disk.value).toBeNull();
    expect(auth.getState()).toEqual({ status: 'out' });
  });
  it('eski oturumdan geç gelen ret yeni girişi etkilemez', async () => {
    await signedIn();
    const { wait, release } = gate();
    let first = true;
    server.hook = async (path) => { if (path !== REFRESH || !first) return undefined; first = false; await wait; return { status: 400, body: { error_code: 'session_not_found' } }; };
    const auth = await reopened();
    await auth.signOut();
    await auth.signIn('patron', 'parola-123');
    release();
    await settle();
    expect(auth.getState()).toMatchObject({ status: 'in', profile: { username: 'patron' } });
    expect(stored().profile.role).toBe('admin');
    await auth.listProfiles();
  });
  it('silinemeyen oturum boş değerle ezilir; o da olmazsa çıkış yapılmış gibi görünmez', async () => {
    const auth = await signedIn();
    disk.failRemove = true;
    disk.failSet = true;
    await expect(auth.signOut()).rejects.toMatchObject({ code: 'storage' });
    expect(auth.getState().status).toBe('in');
    disk.failSet = false;
    await auth.signOut();
    expect((await reopened()).getState()).toEqual({ status: 'out' });
  });
});

describe('profil yönetimi', () => {
  it('ekler, listeler, düzenler', async () => {
    const auth = await signedIn('patron');
    const added = await auth.createProfile({ name: ' Işıl ', username: 'IŞIL', password: ' parola 9 ' });
    expect(added).toMatchObject({ name: 'Işıl', username: 'isil', role: 'staff' });
    expect(server.passwords.get(added.id)).toBe(' parola 9 ');
    expect(await auth.listProfiles()).toHaveLength(3);
    expect(await auth.updateProfile({ id: added.id, username: 'isil2' })).toMatchObject({ name: 'Işıl', username: 'isil2' });
    await expect(auth.updateProfile({ id: added.id, username: 'ayse' })).rejects.toMatchObject({ code: 'username_taken' });
    await expect(auth.updateProfile({ id: 'yok', name: 'x' })).rejects.toMatchObject({ code: 'not_found' });
  });
  it('parolası değişen kişinin açık telefonu çıkış yapar', async () => {
    const admin = await signedIn('patron');
    disk = { value: null };
    const staff = await signedIn();
    await admin.updateProfile({ id: server.profiles[1].id, password: 'yeni-parola' });
    clock += HOUR;
    await staff.check();
    expect(staff.getState()).toEqual({ status: 'out', reason: 'revoked' });
  });
  it('kendi adını değiştiren yönetici yeni adını görür', async () => {
    const auth = await signedIn('patron');
    await auth.updateProfile({ id: server.profiles[0].id, name: 'Yeni Ad', username: 'yeni.ad' });
    expect(auth.getState()).toMatchObject({ profile: { name: 'Yeni Ad', username: 'yeni.ad' } });
    expect(stored().profile.name).toBe('Yeni Ad');
  });
  it('kendi parolasını değiştiren yönetici bu telefonda açık kalır', async () => {
    const auth = await signedIn('patron');
    await auth.updateProfile({ id: server.profiles[0].id, username: 'patron2', password: 'yeni-parola' });
    expect(auth.getState()).toMatchObject({ status: 'in', profile: { username: 'patron2' } });
    expect((await reopened()).getState().status).toBe('in');
    expect(server.sessions).toHaveLength(1);
  });
  it('yeniden giremezse nedenini söyleyip çıkar', async () => {
    const auth = await signedIn('patron');
    server.hook = (path) => (path.endsWith(':password') ? 'offline' : undefined);
    await auth.updateProfile({ id: server.profiles[0].id, password: 'yeni-parola' });
    expect(auth.getState()).toEqual({ status: 'out', reason: 'password' });
    expect(disk.value).toBeNull();
  });
  it('kendi parolası değişirken çıkış yapan yönetici yeniden içeri alınmaz', async () => {
    for (const at of ['/functions/v1/profiles', '/auth/v1/token:password']) {
      const auth = await signedIn('patron');
      const { wait, release } = gate();
      const reached = gate();
      server.hook = async (path) => {
        if (path === at) { reached.release(); await wait; }
        return path.startsWith('/functions') ? { status: 200, body: { profile: server.profiles[0] } } : undefined;
      };
      const saving = auth.updateProfile({ id: server.profiles[0].id, password: 'parola-123' });
      await reached.wait;
      await auth.signOut();
      release();
      await saving; await settle();
      expect(auth.getState()).toEqual({ status: 'out' });
      expect(disk.value).toBeNull();
    }
  });
  it('kendi parolası değişirken süren denetim yöneticiyi dışarı atmaz', async () => {
    const auth = await signedIn('patron');
    const refresh = gate(), login = gate(), reached = gate();
    server.hook = async (path) => {
      if (path === REFRESH) { await refresh.wait; return { status: 400, body: { error_code: 'refresh_token_not_found' } }; }
      if (path.endsWith(':password')) { reached.release(); await login.wait; }
      return undefined;
    };
    const saving = auth.updateProfile({ id: server.profiles[0].id, password: 'yeni-parola' });
    clock += HOUR - 2 * 60_000;
    await reached.wait;
    clock += 2 * 60_000;
    const checking = auth.check();
    refresh.release();
    await checking;
    login.release();
    await saving;
    expect(auth.getState()).toMatchObject({ status: 'in', profile: { username: 'patron' } });
  });
  it('yanıt kaybolursa sonucun bilinmediğini söyler, isteği yinelemez', async () => {
    const auth = await signedIn('patron');
    server.hook = (path) => (path.startsWith('/functions') ? 'lost' : undefined);
    await expect(auth.createProfile({ name: 'Ali', username: 'ali', password: 'parola-123' })).rejects.toThrow('Kaydedilmiş olabilir');
    expect(server.profiles.filter((p) => p.username === 'ali')).toHaveLength(1);
    server.hook = () => ({ status: 500, body: { error: 'server_error' } });
    await expect(auth.createProfile({ name: 'Ali', username: 'ali2', password: 'parola-123' })).rejects.toMatchObject({ code: 'server_error' });
  });
  it('reddedilen erişim anahtarını bir kez yeniler', async () => {
    const auth = await signedIn('patron');
    server.access.clear();
    expect(await auth.listProfiles()).toHaveLength(2);
  });
  it('yetkisi kalkan yönetici mağaza rolüne döner', async () => {
    const auth = await signedIn('patron');
    server.edit(server.profiles[0].id, { role: 'staff' });
    await expect(auth.createProfile({ name: 'Ali', username: 'ali', password: 'parola-123' })).rejects.toMatchObject({ code: 'forbidden' });
    await settle();
    expect(auth.getState()).toMatchObject({ status: 'in', profile: { role: 'staff' } });
  });
  it('işlev kurulmamışsa kurulum hatası', async () => {
    const auth = await signedIn('patron');
    server.hook = (path) => (path.startsWith('/functions') ? { status: 404, body: { code: 'NOT_FOUND', message: 'Requested function was not found' } } : undefined);
    await expect(auth.createProfile({ name: 'Ali', username: 'ali', password: 'parola-123' })).rejects.toMatchObject({ code: 'setup' });
  });
});
