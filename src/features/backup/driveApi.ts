import { driveError, isRateLimit, responseError } from './driveErrors';

/*
 * Google Drive REST v3. React Native'den bağımsızdır; `fetch` ve erişim anahtarı dışarıdan verilir.
 * Yükleme adresi (session URI) tek başına yetki sayılır; bu yüzden o da kaydedilmez ve günlüğe yazılmaz.
 */
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FIELDS = 'id,name,size,md5Checksum,createdTime,appProperties';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
export const FOLDER_NAME = 'Stok Yönetimi Yedekleri';
/** Drive, son parça dışındaki parçaların 256 KB'ın katı olmasını ister. */
export const CHUNK_SIZE = 4 * 256 * 1024;
const MAX_FAILURES = 5;

export interface HttpInit { method: string; headers: Record<string, string>; body?: string | Uint8Array; signal: AbortSignal }
export interface HttpResponse { status: number; headers: { get(name: string): string | null }; text(): Promise<string> }
export type Fetch = (url: string, init: HttpInit) => Promise<HttpResponse>;

export interface DriveOptions {
  fetch: Fetch;
  getToken: () => Promise<string>;
  /** Süresi dolmuş anahtarı önbellekten atıp yenisini verir. */
  refreshToken: (expired: string) => Promise<string>;
  /** Yedekleri telefona göre ayırır: bir telefon ötekinin yedeklerini ayıklamaz. */
  deviceId: string;
  sleep?: (ms: number) => Promise<void>;
  timeout?: number;
}
export interface DriveBackup { id: string; name: string; size: number; createdAt: number; md5: string | null; mine: boolean }
export interface UploadSource { name: string; size: number; md5: string; read: (offset: number, length: number) => Promise<Uint8Array> }

interface RawFile { id: string; name: string; size?: string; md5Checksum?: string; createdTime: string; appProperties?: Record<string, string> }
interface Reply { status: number; body: string; headers: HttpResponse['headers'] }

export function createDrive({ fetch, getToken, refreshToken, deviceId, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), timeout = 120_000 }: DriveOptions) {
  /** Tek istek. Ağ hatası ve zaman aşımı `drive_network` olur. */
  async function send(url: string, init: Omit<HttpInit, 'signal'>, signal?: AbortSignal): Promise<Reply> {
    if (signal?.aborted) throw driveError('drive_cancelled');
    const controller = new AbortController();
    let stop: () => void = () => undefined;
    // React Native'de isteklerin varsayılan zaman aşımı yoktur; takılan istek yedeklemeyi süresiz kilitlerdi.
    const stopped = new Promise<never>((_, reject) => {
      stop = () => { controller.abort(); reject(new Error('stopped')); };
    });
    stopped.catch(() => undefined);
    const timer = setTimeout(stop, timeout);
    signal?.addEventListener('abort', stop);
    try {
      return await Promise.race([stopped, (async () => {
        const response = await fetch(url, { ...init, signal: controller.signal });
        return { status: response.status, headers: response.headers, body: await response.text() };
      })()]);
    } catch {
      throw driveError(signal?.aborted ? 'drive_cancelled' : 'drive_network');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }
  const backoff = (attempt: number) => sleep(1000 * 2 ** attempt);

  /** Yetkili istek: 401'de anahtar bir kez yenilenir; tekrarı zararsız isteklerde geçici hatalar yeniden denenir. */
  async function call(method: string, url: string, { json, headers, signal, retry = method !== 'POST' }: {
    json?: unknown; headers?: Record<string, string>; signal?: AbortSignal; retry?: boolean;
  } = {}): Promise<Reply> {
    let token = await getToken();
    let refreshed = false;
    for (let attempt = 0; ;) {
      const reply = await send(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(json === undefined ? {} : { 'Content-Type': 'application/json; charset=UTF-8' }), ...headers },
        body: json === undefined ? undefined : JSON.stringify(json),
      }, signal);
      if (reply.status >= 200 && reply.status < 300) return reply;
      if (reply.status === 401 && !refreshed) {
        refreshed = true;
        token = await refreshToken(token);
        continue;
      }
      const limited = isRateLimit(reply.status, reply.body);
      if ((limited || (retry && reply.status >= 500)) && attempt < 3) {
        await backoff(attempt++);
        continue;
      }
      throw responseError(reply.status, reply.body);
    }
  }

  async function search<T>(query: string, fields: string): Promise<T[]> {
    const files: T[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ q: query, fields: `nextPageToken,files(${fields})`, orderBy: 'createdTime desc', pageSize: '100', spaces: 'drive' });
      if (pageToken) params.set('pageToken', pageToken);
      const page = JSON.parse((await call('GET', `${API}?${params.toString()}`)).body) as { files?: T[]; nextPageToken?: string };
      files.push(...(page.files ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return files;
  }

  // appProperties yalnızca bu uygulamaya görünür; kullanıcı klasörün ya da dosyanın adını değiştirse de bulunur.
  const tagged = (kind: string) => `appProperties has { key='kind' and value='${kind}' } and trashed = false`;

  async function ensureFolder(): Promise<string> {
    const [folder] = await search<{ id: string }>(`${tagged('folder')} and mimeType = '${FOLDER_TYPE}'`, 'id');
    if (folder) return folder.id;
    const { body } = await call('POST', `${API}?fields=id`, { json: { name: FOLDER_NAME, mimeType: FOLDER_TYPE, appProperties: { kind: 'folder' } } });
    return (JSON.parse(body) as { id: string }).id;
  }

  const toBackup = (f: RawFile): DriveBackup => ({
    id: f.id, name: f.name, size: Number(f.size ?? 0), createdAt: Date.parse(f.createdTime), md5: f.md5Checksum ?? null, mine: f.appProperties?.device === deviceId,
  });
  const list = async (): Promise<DriveBackup[]> =>
    (await search<RawFile>(tagged('backup'), FIELDS)).map(toBackup).sort((a, b) => b.createdAt - a.createdAt);

  async function remove(id: string): Promise<void> {
    try {
      await call('DELETE', `${API}/${encodeURIComponent(id)}`);
    } catch (error) {
      if ((error as { code?: string }).code !== 'drive_missing') throw error;
    }
  }

  async function transfer(source: UploadSource, folder: string, onProgress: (sent: number) => void, signal?: AbortSignal): Promise<RawFile> {
    for (let session = 0; ; session++) {
      const start = await call('POST', `${UPLOAD}?uploadType=resumable&fields=${FIELDS}`, {
        json: { name: source.name, mimeType: 'application/zip', parents: [folder], appProperties: { kind: 'backup', device: deviceId } },
        headers: { 'X-Upload-Content-Type': 'application/zip', 'X-Upload-Content-Length': String(source.size) },
        signal, retry: true,
      });
      const url = start.headers.get('Location');
      if (!url) throw driveError('drive_server');
      const done = await sendChunks(url, source, onProgress, signal);
      if (done) return done;
      if (session === 2) throw driveError('drive_server');
    }
  }

  /** Oturum geçersizleştiyse null döner; yükleme yeni oturumla baştan başlar. */
  async function sendChunks(url: string, source: UploadSource, onProgress: (sent: number) => void, signal?: AbortSignal): Promise<RawFile | null> {
    let offset = 0;
    let failures = 0;
    let ask = false;
    onProgress(0);
    for (;;) {
      let reply: Reply | null = null;
      try {
        if (ask) {
          // Kesintiden sonra Drive'ın gerçekten kaç bayt aldığı sorulur.
          reply = await send(url, { method: 'PUT', headers: { 'Content-Range': `bytes */${source.size}` } }, signal);
        } else {
          const bytes = await source.read(offset, Math.min(CHUNK_SIZE, source.size - offset));
          if (!bytes.length) throw driveError('drive_server', 'Yedek dosyası okunamadı. Tekrar deneyin.');
          reply = await send(url, {
            method: 'PUT', headers: { 'Content-Type': 'application/zip', 'Content-Range': `bytes ${offset}-${offset + bytes.length - 1}/${source.size}` }, body: bytes,
          }, signal);
        }
      } catch (error) {
        if ((error as { code?: string }).code !== 'drive_network' || ++failures > MAX_FAILURES) throw error;
      }
      if (reply?.status === 200 || reply?.status === 201) {
        onProgress(source.size);
        return JSON.parse(reply.body) as RawFile;
      }
      if (reply?.status === 308) {
        const received = /^bytes=0-(\d+)$/.exec(reply.headers.get('Range') ?? '');
        const next = received ? Number(received[1]) + 1 : 0;
        if (next > offset) failures = 0;
        else if (!ask && ++failures > MAX_FAILURES) throw driveError('drive_server');
        offset = next;
        ask = false;
        onProgress(offset);
        continue;
      }
      if (reply && reply.status < 500 && !isRateLimit(reply.status, reply.body)) {
        const error = responseError(reply.status, reply.body);
        if (error.code === 'drive_quota') throw error;
        return null;
      }
      if (reply && ++failures > MAX_FAILURES) throw responseError(reply.status, reply.body);
      await backoff(Math.min(failures - 1, 4));
      ask = true;
    }
  }

  /** Yükler ve Drive'daki kopyayı boyut ve MD5 ile doğrular. */
  async function upload(source: UploadSource, onProgress: (sent: number) => void = () => undefined, signal?: AbortSignal): Promise<DriveBackup> {
    const backup = toBackup(await transfer(source, await ensureFolder(), onProgress, signal));
    if (backup.size !== source.size || backup.md5 !== source.md5) {
      await remove(backup.id).catch(() => undefined);
      throw driveError('drive_server', 'Yedek Drive’a bozuk ulaştı ve silindi. Tekrar deneyin.');
    }
    return backup;
  }

  /** Bu telefonun en yeni `keep` yedeği dışındakileri siler; yalnızca doğrulanmış yüklemeden sonra çağrılır. */
  async function prune(keep: number): Promise<number> {
    const old = (await list()).filter((b) => b.mine).slice(Math.max(1, keep));
    for (const { id } of old) await remove(id);
    return old.length;
  }

  /** İndirme yerel kitaplıkla yapılır; önce dosyanın durduğu ve anahtarın geçerli olduğu burada görülür. */
  async function downloadRequest(id: string) {
    const url = `${API}/${encodeURIComponent(id)}`;
    const file = toBackup(JSON.parse((await call('GET', `${url}?fields=${FIELDS}`)).body) as RawFile);
    return { file, url: `${url}?alt=media`, headers: { Authorization: `Bearer ${await getToken()}` } };
  }

  return { list, upload, prune, remove, downloadRequest };
}
export type Drive = ReturnType<typeof createDrive>;
