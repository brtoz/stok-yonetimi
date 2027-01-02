import { randomUUID } from 'node:crypto';

import type { Fetch, Profile } from '@/features/auth/api';
import { normalizeUsername } from '@/features/auth/rules';

interface Session { id: string; userId: string; /** İlk anahtardan sonuncuya; yalnızca sonuncusu ve bir öncekisi geçerlidir */ chain: string[] }
export type Reply = { status: number; body?: unknown; text?: string } | 'offline' | 'hang' | /** İstek işlenir, yanıt yolda kaybolur */ 'lost' | undefined;
const fail = (status: number, error_code: string, msg = '') => ({ status, body: { code: status, error_code, msg } });

/** Bellekteki Supabase: parola girişi, tek kullanımlık yenileme anahtarı, profil satırı kuralı ve `profiles` işlevi. */
export class FakeSupabase {
  profiles: Profile[] = [];
  passwords = new Map<string, string>();
  sessions: Session[] = [];
  access = new Map<string, { session: string; userId: string; until: number }>();
  log: string[] = [];
  /** Araya girip yanıtı değiştirir */
  hook: (path: string, body: Record<string, unknown>) => Reply | Promise<Reply> = () => undefined;
  ttl = 3600;
  private seq = 0;
  constructor(private now: () => number = Date.now) {}

  add(name: string, username: string, password: string, role: Profile['role'] = 'staff'): Profile {
    const at = new Date(this.now()).toISOString();
    const profile = { id: randomUUID(), name, username, role, created_at: at, updated_at: at };
    this.profiles.push(profile);
    this.passwords.set(profile.id, password);
    return profile;
  }
  edit(id: string, patch: Partial<Profile>) {
    this.profiles = this.profiles.map((p) => (p.id === id ? { ...p, ...patch, updated_at: `${p.updated_at}+` } : p));
    return this.profiles.find((p) => p.id === id)!;
  }
  /** Parola değişince ya da hesap silinince */
  endSessions(userId: string) { this.sessions = this.sessions.filter((s) => s.userId !== userId); }
  remove(id: string) { this.endSessions(id); this.passwords.delete(id); this.profiles = this.profiles.filter((p) => p.id !== id); }

  private grant(session: Session) {
    const access_token = `erisim-${++this.seq}`;
    this.access.set(access_token, { session: session.id, userId: session.userId, until: this.now() + this.ttl * 1000 });
    return { status: 200, body: { access_token, refresh_token: session.chain.at(-1), expires_in: this.ttl, token_type: 'bearer', user: { id: session.userId } } };
  }
  private handle(method: string, url: URL, token: string | undefined, body: Record<string, unknown>): { status: number; body?: unknown } {
    const route = `${method} ${url.pathname}`;
    const live = token ? this.access.get(token) : undefined;
    const valid = live && live.until > this.now() ? live : undefined;
    if (route === 'POST /auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      const profile = this.profiles.find((p) => `${p.username}@stok.invalid` === body.email);
      const id = profile?.id ?? [...this.passwords.keys()].find((k) => `${k}@stok.invalid` === body.email);
      if (!id || this.passwords.get(id) !== body.password) return fail(400, 'invalid_credentials', 'Invalid login credentials');
      const session = { id: randomUUID(), userId: id, chain: [`yenileme-${++this.seq}`] };
      this.sessions.push(session);
      return this.grant(session);
    }
    if (route === 'POST /auth/v1/token') {
      const used = String(body.refresh_token);
      const session = this.sessions.find((s) => s.chain.includes(used));
      if (!session) return fail(400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found');
      const age = session.chain.length - 1 - session.chain.indexOf(used);
      if (age === 0) session.chain.push(`yenileme-${++this.seq}`);
      if (age > 1) { this.sessions = this.sessions.filter((s) => s !== session); return fail(400, 'refresh_token_already_used', 'Invalid Refresh Token: Already Used'); }
      return this.grant(session);
    }
    if (route === 'POST /auth/v1/logout') {
      if (!valid) return fail(401, 'bad_jwt');
      this.sessions = this.sessions.filter((s) => s.id !== valid.session);
      return { status: 204 };
    }
    const me = this.profiles.find((p) => p.id === valid?.userId);
    if (route === 'GET /rest/v1/profiles') {
      if (!valid) return { status: 401, body: { code: 'PGRST303', message: 'JWT expired' } };
      const id = url.searchParams.get('id')?.replace('eq.', '');
      return { status: 200, body: this.profiles.filter((p) => (p.id === valid.userId || me?.role === 'admin') && (!id || p.id === id)) };
    }
    if (route === 'POST /functions/v1/profiles') {
      const error = (status: number, code: string) => ({ status, body: { error: code } });
      if (!valid || !this.sessions.some((s) => s.id === valid.session)) return error(401, 'unauthorized');
      if (me?.role !== 'admin') return error(403, 'forbidden');
      const target = this.profiles.find((p) => p.id === body.id);
      const username = body.username === undefined ? undefined : normalizeUsername(String(body.username));
      if (username && this.profiles.some((p) => p.username === username && p !== target)) return error(409, 'username_taken');
      if (body.password === 'password') return error(400, 'invalid_password');
      if (body.action === 'create') return { status: 200, body: { profile: this.add(String(body.name), username!, String(body.password)) } };
      if (!target) return error(404, 'not_found');
      const profile = this.edit(target.id, { name: String(body.name ?? target.name), username: username ?? target.username });
      if (body.password !== undefined) { this.passwords.set(target.id, String(body.password)); this.endSessions(target.id); }
      return { status: 200, body: { profile } };
    }
    return { status: 404, body: { code: 'NOT_FOUND', message: 'Requested function was not found' } };
  }

  fetch: Fetch = async (address, init) => {
    const url = new URL(address);
    const body = init.body ? JSON.parse(init.body) as Record<string, unknown> : {};
    const path = url.pathname + (url.searchParams.has('grant_type') ? `:${url.searchParams.get('grant_type')}` : '');
    this.log.push(path);
    const hooked = await this.hook(path, body);
    if (hooked === 'offline') throw new TypeError('Network request failed');
    if (hooked === 'hang') return new Promise(() => undefined);
    if (typeof hooked === 'object') return { status: hooked.status, text: async () => hooked.text ?? JSON.stringify(hooked.body ?? null) };
    const reply = this.handle(init.method, url, init.headers.Authorization?.replace('Bearer ', ''), body);
    if (hooked === 'lost') throw new TypeError('Network request failed');
    return { status: reply.status, text: async () => (reply.body === undefined ? '' : JSON.stringify(reply.body)) };
  };
}
