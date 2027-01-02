import { createApi, lostAnswer, type CreateProfile, type Fetch, type Profile, type Tokens, type UpdateProfile } from './api';
import type { ConfigResult } from './config';
import { authError, isAuthCode } from './errors';
import { normalizeUsername, usernameError } from './rules';

/** 'revoked': sunucu oturumu kapattı; 'no_profile': profil silindi; 'password': yönetici kendi parolasını değiştirdi; 'unreadable': telefondaki oturum okunamadı */
export type OutReason = 'revoked' | 'no_profile' | 'password' | 'unreadable';
export type AuthState =
  | { status: 'off' }
  | { status: 'setup'; message: string }
  | { status: 'loading' }
  | { status: 'out'; reason?: OutReason }
  | { status: 'in'; profile: Profile };
export interface SessionStorage { get(): Promise<string | null>; set(value: string): Promise<void>; remove(): Promise<void> }

/** Telefonda duran her şey. Kısa ömürlü erişim anahtarı ve parola yazılmaz; değer SecureStore sınırının (2 KB) çok altındadır. */
interface Saved { url: string; refresh: string; profile: Profile }

const HOUR = 3_600_000;
const MINUTE = 60_000;

function decode(text: string | null, url: string): Saved | null {
  try {
    const value = JSON.parse(text ?? '') as Partial<Saved> | null;
    const p = value?.profile;
    if (value?.url !== url || typeof value.refresh !== 'string' || !value.refresh) return null;
    if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || typeof p.username !== 'string' || (p.role !== 'admin' && p.role !== 'staff')) return null;
    return { url, refresh: value.refresh, profile: p };
  } catch { return null; }
}
const same = (a: Profile, b: Profile) => a.name === b.name && a.username === b.username && a.role === b.role && a.updated_at === b.updated_at;

/**
 * Oturum. Kural: yalnızca sunucunun kesin yanıtı ('revoked', 'no_profile') çıkış yaptırır; ağ, süre aşımı, 5xx ve 429 yaptırmaz.
 * Yenileme anahtarı tek kullanımlıktır: yenisi kullanılmadan önce kaydedilir. Kaydedilemeden uygulama kapanırsa eldeki
 * bir önceki anahtardır ve sunucu onu bir kez daha kabul eder; bu yüzden kaydedilmemişken yeniden yenilenmez.
 */
export function createAuth({ config: read, fetch, storage, now = Date.now }: { config: ConfigResult; fetch: Fetch; storage: SessionStorage; now?: () => number }) {
  let state: AuthState = read.status === 'off' ? { status: 'off' } : read.status === 'error' ? { status: 'setup', message: read.message } : { status: 'loading' };
  const server = read.status === 'ready' ? read.config : null;
  const url = server?.url ?? '';
  const api = createApi(server ?? { url: '', key: '' }, fetch);

  const listeners = new Set<() => void>();
  const setState = (next: AuthState) => { state = next; listeners.forEach((listener) => listener()); };

  let saved: Saved | null = null;
  let unsaved = false;
  let access: { token: string; from: number; until: number } | null = null;
  /** Giriş ve çıkışta artar; eski oturumdan geç gelen yanıt yenisine karışmaz. */
  let epoch = 0;
  let rotation: Promise<Tokens> | null = null;
  let refreshing: Promise<string> | null = null;
  let checking: Promise<void> | null = null;
  let lastCheck: { at: number; ok: boolean } | null = null;

  // Yazma ve silme sırayla yapılır; yoksa geç biten bir yazma, silinen oturumu geri getirirdi.
  let tail: Promise<unknown> = Promise.resolve();
  const queued = <T>(job: () => Promise<T>): Promise<T> => {
    const result = tail.then(job);
    tail = result.catch(() => undefined);
    return result;
  };
  const persist = (mine: number) => queued(async () => {
    if (mine !== epoch || !saved) return;
    const value = saved;
    try { await storage.set(JSON.stringify(value)); } catch { throw authError('storage'); }
    if (saved === value) unsaved = false;
  });
  /** Silinemeyen oturum boş değerle ezilir. */
  const erase = () => queued(() => storage.remove().catch(() => storage.set('')));

  const isLive = (a: typeof access): a is NonNullable<typeof access> => !!a && now() >= a.from && now() < a.until;
  const toAccess = (t: Tokens) => ({ token: t.access, from: now(), until: now() + Math.max(0, t.expiresIn * 1000 - MINUTE) });
  const reset = () => { epoch++; saved = null; access = null; unsaved = false; rotation = null; refreshing = null; lastCheck = null; };

  async function end(mine: number, reason: OutReason): Promise<void> {
    if (mine !== epoch) return;
    reset();
    setState({ status: 'out', reason });
    await erase().catch((error: unknown) => console.warn('Oturum silinemedi', error));
  }

  async function rotate(mine: number): Promise<string> {
    if (!saved) throw authError('cancelled');
    if (unsaved) await persist(mine);
    if (mine !== epoch) throw authError('cancelled');
    const request = api.refresh(saved.refresh);
    rotation = request;
    let tokens: Tokens;
    try { tokens = await request; } catch (error) {
      if (isAuthCode(error, 'revoked')) await end(mine, 'revoked');
      throw error;
    } finally { if (rotation === request) rotation = null; }
    if (mine !== epoch) throw authError('cancelled');
    saved = { ...saved, refresh: tokens.refresh };
    unsaved = true;
    await persist(mine);
    if (mine !== epoch) throw authError('cancelled');
    access = toAccess(tokens);
    return tokens.access;
  }
  /** Aynı anda tek yenileme; aynı anahtarın iki kez kullanılması oturumu düşürebilir. */
  function refresh(): Promise<string> {
    if (refreshing) return refreshing;
    const run = rotate(epoch).finally(() => { if (refreshing === run) refreshing = null; });
    refreshing = run;
    return run;
  }
  async function withToken<T>(job: (token: string) => Promise<T>): Promise<T> {
    const token = isLive(access) && !refreshing ? access.token : await refresh();
    try { return await job(token); } catch (error) {
      if (!isAuthCode(error, 'unauthorized')) throw error;
      // Telefonun saati yanlış ya da oturum kapatılmış olabilir; yenileme hangisi olduğunu söyler.
      return job(access && access.token !== token ? access.token : await refresh());
    }
  }

  async function adopt(mine: number, profile: Profile): Promise<void> {
    if (mine !== epoch || !saved || same(saved.profile, profile)) return;
    saved = { ...saved, profile };
    unsaved = true;
    setState({ status: 'in', profile });
    await persist(mine);
  }
  async function verify(): Promise<void> {
    const mine = epoch;
    if (!saved) return;
    const { id } = saved.profile;
    const at = now();
    let ok = false;
    try {
      // Erişim anahtarı kapatılan oturumda da süresi dolana kadar geçer; yenileme kesin yanıt verir.
      await refresh();
      const profile = await withToken((token) => api.ownProfile(token, id));
      if (profile) await adopt(mine, profile); else await end(mine, 'no_profile');
      ok = true;
    } catch { /* kesin yanıt yoksa oturum sürer */ }
    if (mine === epoch) lastCheck = { at, ok };
  }

  async function load(): Promise<void> {
    const mine = epoch;
    let text: string | null;
    try { text = await storage.get(); } catch (error) {
      console.warn('Oturum okunamadı', error);
      if (mine === epoch) setState({ status: 'out', reason: 'unreadable' });
      return;
    }
    if (mine !== epoch) return;
    saved = decode(text, url);
    setState(saved ? { status: 'in', profile: saved.profile } : { status: 'out' });
  }

  async function signIn(text: string, password: string): Promise<{ saved: boolean }> {
    // Kurala uymayan ad kayıtlı olamaz; sunucuya sormaya gerek yok.
    if (usernameError(text)) throw authError('credentials');
    const mine = epoch;
    const tokens = await api.signIn(normalizeUsername(text), password);
    let profile: Profile | null;
    try {
      profile = await api.ownProfile(tokens.access, tokens.userId);
      if (!profile) throw authError('no_profile');
      if (mine !== epoch) throw authError('cancelled');
    } catch (error) {
      void api.logout(tokens.access).catch(() => undefined);
      throw isAuthCode(error, 'unauthorized') ? authError('server') : error;
    }
    reset();
    saved = { url, refresh: tokens.refresh, profile };
    unsaved = true;
    access = toAccess(tokens);
    lastCheck = { at: now(), ok: true };
    const stored = await persist(epoch).then(() => true, () => false);
    setState({ status: 'in', profile });
    return { saved: stored };
  }

  /** Sunucudaki oturumu kapatır; internet yoksa sunucuda kalır. */
  async function revoke(old: Saved, live: typeof access, flight: Promise<Tokens> | null): Promise<void> {
    const tokens = await flight?.catch(() => null);
    await api.logout(tokens?.access ?? (isLive(live) ? live.token : (await api.refresh(old.refresh)).access));
  }
  async function signOut(): Promise<void> {
    if (!saved) return;
    const old = saved, live = access, flight = rotation;
    // Süren yenileme bundan sonra telefona yazamaz.
    epoch++;
    refreshing = null;
    try { await erase(); } catch { throw authError('storage', 'Çıkış yapılamadı. Telefonu yeniden başlatıp tekrar deneyin.'); }
    reset();
    setState({ status: 'out' });
    void revoke(old, live, flight).catch(() => undefined);
  }

  /** Yönetici isteği. Yetki kalkmışsa profil yeniden okunur, ekran ona göre değişir. */
  async function manage<T>(job: (token: string) => Promise<T>): Promise<T> {
    try { return await withToken(job); } catch (error) {
      if (isAuthCode(error, 'forbidden')) void verify();
      throw error;
    }
  }
  const write = (job: (token: string) => Promise<Profile>) => manage((token) => job(token).catch((error: unknown) => {
    throw lostAnswer(error) ? authError('network', 'Sunucudan yanıt gelmedi. Kaydedilmiş olabilir; listeyi yenileyip bakın.') : error;
  }));

  return {
    getState: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => void listeners.delete(listener); },
    /** Telefondaki oturumu okur ve hemen döner; sunucuya arka planda sorulur. */
    async start(): Promise<void> {
      if (state.status !== 'loading') return;
      await load();
      void this.check();
    },
    /** Başlangıçta ve uygulama öndeyken çağrılır. Saatte bir, son deneme başarısızsa dakikada bir sunucuya sorar. */
    async check(): Promise<void> {
      if (state.status === 'out' && state.reason === 'unreadable') await load();
      if (state.status !== 'in') return;
      const passed = lastCheck ? now() - lastCheck.at : Infinity;
      if (passed >= 0 && passed < (lastCheck?.ok ? HOUR : MINUTE)) return;
      if (!checking) {
        const run = verify().finally(() => { if (checking === run) checking = null; });
        checking = run;
      }
      return checking;
    },
    signIn,
    signOut,
    listProfiles: () => manage(api.list),
    createProfile: (input: CreateProfile) => write((token) => api.create(token, { ...input, name: input.name.trim(), username: normalizeUsername(input.username) })),
    async updateProfile(input: UpdateProfile): Promise<Profile> {
      const mine = epoch;
      const own = saved?.profile.id === input.id;
      const profile = await write((token) => api.update(token, input));
      if (!own) return profile;
      await adopt(mine, profile).catch(() => undefined);
      if (input.password === undefined) return profile;
      // Yanıt beklenirken çıkış yapıldıysa yeniden girilmez. Denetim kapanan oturumu önce fark etmişse girilir.
      if (mine !== epoch && !(state.status === 'out' && state.reason === 'revoked')) return profile;
      // Parola değişince sunucu bütün oturumları kapatır; yönetici bu telefonda yeni parolayla yeniden girer.
      // O sırada süren ya da başlayacak denetim, kapanan eski oturum yüzünden çıkış yaptırmamalıdır.
      epoch++;
      refreshing = null;
      lastCheck = { at: now(), ok: true };
      const current = epoch;
      await signIn(profile.username, input.password).catch(() => end(current, 'password'));
      return profile;
    },
  };
}
export type Auth = ReturnType<typeof createAuth>;
