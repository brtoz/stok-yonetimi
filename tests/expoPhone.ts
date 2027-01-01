/// <reference types="node" />
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

const initial = () => ({
  root: '', free: 1e12, shared: [] as { name: string; bytes: Uint8Array }[], open: 0,
  /** Yazılan dosya adı eşleşirse depolama dolmuş gibi davranır */
  failWrite: null as RegExp | null,
  failMove: null as RegExp | null,
  failRead: null as RegExp | null,
  /** Geri yükleme sayfaları aktarılırken hata */
  failBackup: null as Error | null,
  /** Sayfalar aktarıldıktan sonraki denetim sorgusunda hata */
  failVerify: false,
  temp: 0,
  connections: new Set<string>(),
});
const shared = globalThis as typeof globalThis & { testPhone?: ReturnType<typeof initial> };
/** Testlerdeki telefon: gerçek klasör ve gerçek SQLite; yer ve hata durumu buradan yönetilir. `vi.resetModules` sonrasında da aynı kalır. */
export const phone = (shared.testPhone ??= initial());
export function resetPhone() {
  if (phone.root) fs.rmSync(phone.root, { recursive: true, force: true });
  Object.assign(phone, { root: fs.mkdtempSync(join(tmpdir(), 'telefon-')), free: 1e12, shared: [], open: 0, failWrite: null, failMove: null, failRead: null, failBackup: null, failVerify: false, connections: new Set() });
  fs.mkdirSync(join(phone.root, 'document/SQLite'), { recursive: true });
  fs.mkdirSync(join(phone.root, 'cache'));
}
export const at = (...parts: string[]) => join(phone.root, ...parts);

type Part = string | { uri: string };
const toPath = (parts: Part[]) => join(...parts.map((p) => (typeof p === 'string' ? p : p.uri).replace(/^file:\/\//, '')));
const full = () => new Error("Unable to write to a file handle: 'write failed: ENOSPC (No space left on device)'");

class Entry {
  path: string;
  constructor(...parts: Part[]) { this.path = toPath(parts); }
  get uri() { return `file://${this.path}`; }
  get name() { return basename(this.path); }
  async move(to: Entry, options?: { overwrite?: boolean }) {
    if (phone.failMove?.test(this.name)) throw new Error('Unable to move file');
    if (fs.existsSync(to.path) && !options?.overwrite) throw new Error('Destination already exists');
    fs.renameSync(this.path, to.path);
    this.path = to.path;
  }
  delete() {
    if (!fs.existsSync(this.path)) throw new Error('does not exist');
    fs.rmSync(this.path, { recursive: true });
  }
}
class File extends Entry {
  get exists() { return fs.existsSync(this.path) && fs.statSync(this.path).isFile(); }
  get size() { return this.exists ? fs.statSync(this.path).size : 0; }
  get parentDirectory() { return new Directory(dirname(this.path)); }
  create(options?: { overwrite?: boolean }) {
    if (this.exists && !options?.overwrite) throw new Error('already exists');
    fs.writeFileSync(this.path, '');
  }
  async bytes() { return new Uint8Array(fs.readFileSync(this.path)); }
  async write(data: Uint8Array | string) {
    if (phone.failWrite?.test(this.name)) { fs.writeFileSync(this.path, data.slice(0, 5)); throw full(); }
    fs.writeFileSync(this.path, data);
  }
  writeSync(data: string) {
    if (phone.failWrite?.test(this.name)) { fs.writeFileSync(this.path, data.slice(0, 5)); throw full(); }
    fs.writeFileSync(this.path, data);
  }
  textSync() { if (phone.failRead?.test(this.name)) throw new Error('read failed'); return fs.readFileSync(this.path, 'utf8'); }
  open(mode: string) {
    const fd = fs.openSync(this.path, mode === 'r' ? 'r' : 'r+');
    const name = this.name;
    phone.open++;
    return {
      offset: 0, size: this.size,
      async readBytes(length: number) { const b = new Uint8Array(length); return b.subarray(0, fs.readSync(fd, b, 0, length, this.offset)); },
      async writeBytes(bytes: Uint8Array) { if (phone.failWrite?.test(name)) throw full(); fs.writeSync(fd, bytes); },
      close: () => { phone.open--; fs.closeSync(fd); },
    };
  }
}
class Directory extends Entry {
  get exists() { return fs.existsSync(this.path) && fs.statSync(this.path).isDirectory(); }
  get size(): number { return this.list().reduce((sum, e) => sum + e.size, 0); }
  create(options?: { intermediates?: boolean; idempotent?: boolean }) {
    if (this.exists && !options?.idempotent) throw new Error('already exists');
    fs.mkdirSync(this.path, { recursive: true });
  }
  list(): (File | Directory)[] {
    return fs.readdirSync(this.path, { withFileTypes: true }).map((e) => (e.isDirectory() ? new Directory(this.path, e.name) : new File(this.path, e.name)));
  }
}
export const fileSystem = () => ({
  File, Directory, FileMode: { ReadOnly: 'r', WriteOnly: 'w' },
  Paths: {
    get document() { return new Directory(phone.root, 'document'); },
    get cache() { return new Directory(phone.root, 'cache'); },
    get availableDiskSpace() { return phone.free; },
  },
});

/** Android'in hata biçimi: `Error code 13: …` */
const wrap = <T>(job: () => T): T => {
  try { return job(); } catch (error) {
    const { errcode, message } = error as { errcode?: number; message: string };
    throw new Error(errcode ? `Error code ${errcode}: ${message}` : message, { cause: error });
  }
};
/** node:sqlite kilitleri dosya başınadır; kapatılmayan bağlantı testte görülür. */
export const openConnections = () => [...phone.connections];
function database(path: string) {
  const sqlite = wrap(() => new DatabaseSync(path));
  phone.connections.add(path);
  type Params = (string | number | null)[];
  const all = (sql: string, params: Params = []) => wrap(() => sqlite.prepare(sql).all(...params).map((r) => ({ ...r })));
  return {
    sqlite,
    execAsync: async (sql: string) => wrap(() => void sqlite.exec(sql)),
    runAsync: async (sql: string, params: Params = []) => wrap(() => { const r = sqlite.prepare(sql).run(...params); return { lastInsertRowId: Number(r.lastInsertRowid), changes: Number(r.changes) }; }),
    getAllAsync: async (sql: string, params?: Params) => all(sql, params),
    getFirstAsync: async (sql: string, params?: Params) => {
      if (phone.failVerify && sql.includes('restoreToken')) throw new Error('disk I/O error');
      return all(sql, params)[0] ?? null;
    },
    serializeAsync: async () => {
      const copy = at('cache', `serialize-${phone.temp++}`);
      await wrap(() => backup(sqlite, copy));
      const bytes = new Uint8Array(fs.readFileSync(copy));
      fs.rmSync(copy);
      return bytes;
    },
    closeAsync: async () => { phone.connections.delete(path); sqlite.close(); },
  };
}
export const expoSqlite = () => ({
  openDatabaseAsync: async (name: string) => database(at('document/SQLite', name)),
  deserializeDatabaseAsync: async (bytes: Uint8Array) => {
    const path = at('cache', `bellek-${phone.temp++}`);
    fs.writeFileSync(path, bytes);
    return database(path);
  },
  backupDatabaseAsync: async ({ sourceDatabase, destDatabase }: Record<string, ReturnType<typeof database>>) => {
    const target = destDatabase.sqlite.location()!;
    // Her adımda tek sayfa kopyalanır; hata ortada çıkınca SQLite yazdıklarını geri alır.
    await backup(sourceDatabase.sqlite, target, phone.failBackup ? { rate: 1, progress: () => { throw phone.failBackup; } } : {});
  },
});
export const sharing = () => ({
  isAvailableAsync: async () => true,
  shareAsync: async (uri: string) => { const path = toPath([uri]); phone.shared.push({ name: basename(path), bytes: new Uint8Array(fs.readFileSync(path)) }); },
});
export const crypto = () => ({ randomUUID: () => createHash('md5').update(String(phone.temp++)).digest('hex') });
