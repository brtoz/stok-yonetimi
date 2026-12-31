import { createHash, randomBytes } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { CHUNK_SIZE, createDrive, type Fetch } from '@/features/backup/driveApi';
import { signInError } from '@/features/backup/driveErrors';
import { dataFingerprint, isDue, nextTry } from '@/features/backup/schedule';
import { updateSettings } from '@/services/settings';
import { applyMovement } from '@/services/stock';

import { addProduct, testDb } from './helpers';

const md5 = (bytes: Uint8Array) => createHash('md5').update(bytes).digest('hex');
interface Stored { id: string; name: string; mimeType: string; createdTime: string; appProperties?: Record<string, string>; content: Uint8Array; parents?: string[] }
type Hook = (method: string, url: URL, headers: Record<string, string>) => { status: number; body?: string; headers?: Record<string, string> } | 'lost' | 'offline' | undefined;

/** Bellekteki Drive: sayfalama, devam edilebilir yükleme, 401 ve arıza kancası. */
class FakeDrive {
  files: Stored[] = [];
  sessions = new Map<string, { meta: Omit<Stored, 'id' | 'content' | 'createdTime'>; size: number; data: Uint8Array; doneId?: string }>();
  validToken = 't1';
  pageSize = 100;
  corrupt = false;
  /** Sunucu parçanın yalnızca bu kadarını kabul eder */
  accept = Infinity;
  log: string[] = [];
  hook: Hook = () => undefined;
  private seq = 0;
  private clock = Date.UTC(2026, 0, 1);

  add(meta: Partial<Stored> & { name: string }): Stored {
    const file: Stored = { id: `f${++this.seq}`, mimeType: 'application/zip', createdTime: new Date((this.clock += 60_000)).toISOString(), content: new Uint8Array(3), ...meta };
    this.files.push(file);
    return file;
  }
  private json = (f: Stored) => ({
    id: f.id, name: f.name, size: String(f.content.length), md5Checksum: md5(f.content), createdTime: f.createdTime, appProperties: f.appProperties,
  });

  fetch: Fetch = async (address, init) => {
    const url = new URL(address);
    this.log.push(`${init.method} ${url.pathname}${init.headers['Content-Range'] ? ` ${init.headers['Content-Range']}` : ''}`);
    const forced = this.hook(init.method, url, init.headers);
    if (forced === 'offline') throw new TypeError('Network request failed');
    const reply = typeof forced === 'object' ? forced : this.handle(url, init);
    if (forced === 'lost') throw new TypeError('Connection reset');
    const headers = new Headers(reply.headers);
    return { status: reply.status, headers, text: async () => reply.body ?? '' };
  };

  private handle(url: URL, init: Parameters<Fetch>[1]): { status: number; body?: string; headers?: Record<string, string> } {
    const session = url.searchParams.get('upload_id');
    if (session) return this.put(session, init);
    if (init.headers.Authorization !== `Bearer ${this.validToken}`) return { status: 401, body: '{"error":{"errors":[{"reason":"authError"}]}}' };
    if (url.searchParams.get('uploadType') === 'resumable') {
      const id = `s${++this.seq}`;
      this.sessions.set(id, { meta: JSON.parse(init.body as string), size: Number(init.headers['X-Upload-Content-Length']), data: new Uint8Array() });
      return { status: 200, headers: { Location: `https://www.googleapis.com/upload/drive/v3/files?upload_id=${id}` } };
    }
    if (init.method === 'POST') return { status: 200, body: JSON.stringify(this.json(this.add(JSON.parse(init.body as string)))) };
    const id = /files\/(\w+)$/.exec(url.pathname)?.[1];
    if (id) {
      const at = this.files.findIndex((f) => f.id === id);
      if (at < 0) return { status: 404, body: '{"error":{"errors":[{"reason":"notFound"}]}}' };
      if (init.method === 'DELETE') { this.files.splice(at, 1); return { status: 204 }; }
      return { status: 200, body: JSON.stringify(this.json(this.files[at])) };
    }
    const query = url.searchParams.get('q') ?? '';
    const kind = /value='(\w+)'/.exec(query)?.[1];
    const found = this.files.filter((f) => f.appProperties?.kind === kind).sort((a, b) => b.createdTime.localeCompare(a.createdTime));
    const from = Number(url.searchParams.get('pageToken') ?? 0);
    const next = from + this.pageSize;
    return { status: 200, body: JSON.stringify({ files: found.slice(from, next).map(this.json), ...(next < found.length ? { nextPageToken: String(next) } : {}) }) };
  }

  private put(id: string, init: Parameters<Fetch>[1]) {
    const s = this.sessions.get(id);
    if (!s) return { status: 404 };
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(init.headers['Content-Range']);
    if (range && !s.doneId) {
      const body = init.body as Uint8Array;
      expect(Number(range[1])).toBe(s.data.length);
      expect(Number(range[2]) - Number(range[1]) + 1).toBe(body.length);
      expect(Number(range[3])).toBe(s.size);
      if (Number(range[2]) + 1 < s.size) expect(body.length % (256 * 1024)).toBe(0);
      s.data = new Uint8Array(Buffer.concat([s.data, body.subarray(0, this.accept)]));
      if (s.data.length === s.size) s.doneId = this.add({ ...s.meta, content: this.corrupt ? s.data.slice(1) : s.data }).id;
    }
    if (s.doneId) return { status: 200, body: JSON.stringify(this.json(this.files.find((f) => f.id === s.doneId)!)) };
    return { status: 308, headers: s.data.length ? { Range: `bytes=0-${s.data.length - 1}` } : undefined };
  }
}

const source = (size: number) => {
  const bytes = new Uint8Array(randomBytes(size));
  return { bytes, name: 'stok-yedek.zip', size, md5: md5(bytes), read: async (o: number, l: number) => bytes.slice(o, o + l) };
};

describe('Google Drive', () => {
  let server: FakeDrive;
  let refreshed: string[];
  const client = (deviceId = 'a', options: { timeout?: number } = {}) => {
    let token = 't1';
    return createDrive({
      fetch: (url, init) => server.fetch(url, init), deviceId, sleep: async () => undefined, getToken: async () => token,
      refreshToken: async (old) => { refreshed.push(old); return (token = 't2'); }, ...options,
    });
  };
  const backups = () => server.files.filter((f) => f.appProperties?.kind === 'backup');
  beforeEach(() => { server = new FakeDrive(); refreshed = []; });

  it('klasörü bir kez açar, parçalar halinde yükler ve ilerlemeyi bildirir', async () => {
    const file = source(CHUNK_SIZE * 2 + 123);
    const sent: number[] = [];
    const uploaded = await client().upload(file, (n) => sent.push(n));
    await client().upload(source(10));
    expect(sent).toEqual([0, CHUNK_SIZE, CHUNK_SIZE * 2, file.size]);
    expect(uploaded).toMatchObject({ size: file.size, md5: file.md5, mine: true });
    expect(server.files.filter((f) => f.appProperties?.kind === 'folder')).toHaveLength(1);
    expect(Buffer.compare(backups()[0].content, file.bytes)).toBe(0);
    expect(backups()[0].parents).toEqual([server.files[0].id]);
  });

  it('bütün sayfaları okur, en yeniden eskiye sıralar', async () => {
    server.pageSize = 2;
    for (let i = 0; i < 5; i++) server.add({ name: `y${i}`, appProperties: { kind: 'backup', device: i % 2 ? 'a' : 'b' } });
    server.add({ name: 'baska.zip' });
    const list = await client().list();
    expect(list.map((b) => b.name)).toEqual(['y4', 'y3', 'y2', 'y1', 'y0']);
    expect(list.map((b) => b.mine)).toEqual([false, true, false, true, false]);
  });

  it('401 yanıtında anahtarı bir kez yeniler; yenisi de geçersizse izin hatası verir', async () => {
    server.validToken = 't2';
    await client().upload(source(10));
    expect(refreshed).toEqual(['t1']);
    server.validToken = 'yok';
    refreshed = [];
    await expect(client().list()).rejects.toMatchObject({ code: 'drive_auth' });
    expect(refreshed).toHaveLength(1);
  });

  it('kopan yüklemeye Drive’ın aldığı yerden devam eder', async () => {
    const file = source(CHUNK_SIZE * 3);
    let puts = 0;
    server.hook = (method) => (method === 'PUT' && [2, 3].includes(++puts) ? (puts === 2 ? 'lost' : 'offline') : undefined);
    await client().upload(file);
    expect(Buffer.compare(backups()[0].content, file.bytes)).toBe(0);
    // 2. parça ulaştı ama yanıtı kayboldu: yeniden gönderilmez.
    expect(server.log.filter((l) => l.includes(`bytes ${CHUNK_SIZE}-`))).toHaveLength(1);
    expect(server.log.some((l) => l.endsWith(`bytes */${file.size}`))).toBe(true);
  });

  it('parçanın bir kısmı alındıysa kalan yerden gönderir', async () => {
    server.accept = 256 * 1024;
    const file = source(CHUNK_SIZE + 5);
    await client().upload(file);
    expect(Buffer.compare(backups()[0].content, file.bytes)).toBe(0);
  });

  it('son yanıt kaybolursa ikinci kopya oluşturmaz', async () => {
    let first = true;
    server.hook = (method) => { if (method !== 'PUT' || !first) return undefined; first = false; return 'lost'; };
    await client().upload(source(50));
    expect(backups()).toHaveLength(1);
  });

  it('süresi dolan yükleme oturumunda baştan başlar', async () => {
    const file = source(CHUNK_SIZE * 2);
    let puts = 0;
    server.hook = (method) => { if (method === 'PUT' && ++puts === 2) server.sessions.clear(); return undefined; };
    await client().upload(file);
    expect(Buffer.compare(backups()[0].content, file.bytes)).toBe(0);
  });

  it('bağlantı geri gelmezse sınırlı denemeden sonra durur', async () => {
    server.hook = (method) => (method === 'PUT' ? 'offline' : undefined);
    await expect(client().upload(source(50))).rejects.toMatchObject({ code: 'drive_network' });
    expect(server.log.filter((l) => l.startsWith('PUT'))).toHaveLength(6);
  });

  it('yanıt vermeyen isteği zaman aşımıyla bitirir, durdurma isteğini uygular', async () => {
    const hanging = createDrive({ fetch: () => new Promise(() => undefined), getToken: async () => 't', refreshToken: async () => 't', deviceId: 'a', timeout: 10 });
    await expect(hanging.list()).rejects.toMatchObject({ code: 'drive_network' });
    const controller = new AbortController();
    const file = source(CHUNK_SIZE * 3);
    await expect(client().upload(file, (n) => { if (n) controller.abort(); }, controller.signal)).rejects.toMatchObject({ code: 'drive_cancelled' });
    expect(backups()).toHaveLength(0);
  });

  it('dolu depolama, kapalı API ve geri alınmış izin için ayrı hata verir', async () => {
    const reply = (status: number, reason: string) => ({ status, body: JSON.stringify({ error: { code: status, errors: [{ reason }] } }) });
    server.hook = (method, url) => (url.searchParams.get('uploadType') ? reply(403, 'storageQuotaExceeded') : undefined);
    await expect(client().upload(source(10))).rejects.toMatchObject({ code: 'drive_quota' });
    server.hook = (method) => (method === 'PUT' ? reply(403, 'storageQuotaExceeded') : undefined);
    await expect(client().upload(source(10))).rejects.toMatchObject({ code: 'drive_quota' });
    server.hook = () => reply(403, 'accessNotConfigured');
    await expect(client().list()).rejects.toMatchObject({ code: 'drive_setup' });
    server.hook = () => reply(403, 'insufficientPermissions');
    await expect(client().list()).rejects.toMatchObject({ code: 'drive_auth' });
  });

  it('geçici sunucu ve hız sınırı hatalarını yeniden dener', async () => {
    let calls = 0;
    server.hook = () => (++calls === 1 ? { status: 503 } : calls === 2 ? { status: 403, body: '{"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}' } : undefined);
    await expect(client().list()).resolves.toEqual([]);
    expect(calls).toBe(3);
  });

  it('bozuk ulaşan yedeği siler, eskilere dokunmaz', async () => {
    const old = server.add({ name: 'eski', appProperties: { kind: 'backup', device: 'a' } });
    server.corrupt = true;
    await expect(client().upload(source(100))).rejects.toMatchObject({ code: 'drive_server' });
    expect(backups().map((f) => f.id)).toEqual([old.id]);
  });

  it('yalnızca bu telefonun eski yedeklerini ayıklar', async () => {
    server.pageSize = 2;
    server.add({ name: 'kullanici.zip' });
    for (const name of ['a1', 'b1', 'a2', 'a3', 'b2', 'a4']) server.add({ name, appProperties: { kind: 'backup', device: name[0] } });
    expect(await client('a').prune(2)).toBe(2);
    expect(server.files.map((f) => f.name)).toEqual(['kullanici.zip', 'b1', 'a3', 'b2', 'a4']);
    expect(await client('a').prune(0)).toBe(1);
    expect(server.files.map((f) => f.name)).toContain('a4');
  });

  it('zaten silinmiş yedeği silmek hata değildir, indirmek hatadır', async () => {
    await expect(client().remove('yok')).resolves.toBeUndefined();
    await expect(client().downloadRequest('yok')).rejects.toMatchObject({ code: 'drive_missing' });
  });

  it('indirme isteği yenilenmiş anahtarı kullanır', async () => {
    const file = server.add({ name: 'y', appProperties: { kind: 'backup', device: 'b' } });
    server.validToken = 't2';
    const request = await client().downloadRequest(file.id);
    expect(request.headers.Authorization).toBe('Bearer t2');
    expect(request.url).toMatch(/\?alt=media$/);
  });

  it('giriş hatalarını nedenine göre ayırır', () => {
    expect(signInError({ code: '10', message: 'DEVELOPER_ERROR: …' })).toMatchObject({ code: 'drive_setup', message: expect.stringContaining('SHA-1') });
    expect(signInError({ code: '7', message: 'NETWORK_ERROR' }).code).toBe('drive_network');
    expect(signInError({ code: 'getTokens', message: 'NetworkError' }).code).toBe('drive_network');
    expect(signInError({ code: 'getTokens', message: 'NeedPermission' }).code).toBe('drive_auth');
  });
});

describe('otomatik yedek zamanı', () => {
  const HOUR = 3_600_000;
  const now = Date.UTC(2026, 5, 1);
  it('kapalıyken, yakın zamanda alınmışken ve bekleme süresinde çalışmaz', () => {
    const state = { nextTryAt: 0 };
    expect(isDue({ driveAuto: false, driveLastAt: null }, state, now)).toBe(false);
    expect(isDue({ driveAuto: true, driveLastAt: null }, state, now)).toBe(true);
    expect(isDue({ driveAuto: true, driveLastAt: now - 10 * HOUR }, state, now)).toBe(false);
    expect(isDue({ driveAuto: true, driveLastAt: now - 23 * HOUR }, state, now)).toBe(true);
    expect(isDue({ driveAuto: true, driveLastAt: null }, { nextTryAt: now + HOUR }, now)).toBe(false);
  });
  it('telefonun saati geri alındığında takılmaz; bekleme en çok 24 saattir', () => {
    expect(isDue({ driveAuto: true, driveLastAt: now + 1000 * HOUR }, { nextTryAt: now + 1000 * HOUR }, now)).toBe(true);
    expect([1, 2, 3, 6, 50].map((n) => (nextTry(n, now) - now) / HOUR)).toEqual([1, 2, 4, 24, 24]);
  });

  it('veri özeti yalnızca yedeklenecek veri değişince değişir', async () => {
    const db = await testDb();
    const digest = async (text: string) => createHash('sha256').update(text).digest('hex');
    const id = await addProduct(db);
    const productId = typeof id === 'number' ? id : (id as { id: number }).id;
    const first = await dataFingerprint(db, digest);
    await updateSettings(db, { driveLastAt: 5, driveLastError: 'x', notificationsEnabled: true });
    await db.run("INSERT INTO notifications (kind, dedupe_key, title, body, created_at) VALUES ('out', 'k', 't', 'b', 1)");
    expect(await dataFingerprint(db, digest)).toBe(first);
    await db.run('UPDATE products SET image_path = ? WHERE id = ?', ['1-2.jpg', productId]);
    const second = await dataFingerprint(db, digest);
    expect(second).not.toBe(first);
    await db.tx((tx) => applyMovement(tx, { productId, type: 'manual_in', quantity: 1000 }));
    const third = await dataFingerprint(db, digest);
    expect(third).not.toBe(second);
    await updateSettings(db, { businessName: 'Bakkal' });
    expect(await dataFingerprint(db, digest)).not.toBe(third);
  });
});
