import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

/*
 * Yarım kalan işlerin diskteki kopyası. Android'de üzerine taşıma önce eski dosyayı sildiği için her yazış yeni
 * numaralı dosyaya yapılır; yarım yazılan dosya okunamaz ve bir önceki geçerli olur.
 */
export interface DraftType<T> {
  kind: string;
  /** İçeriğin biçimi değişince artırılır; eski sürümdeki taslak yok sayılır. */
  version: number;
  valid: (content: unknown) => content is T;
}
export interface Draft<T> {
  id: string;
  kind: string;
  /** Taslağın ait olduğu veritabanı (`Settings.draftScope`) */
  scope: string;
  savedAt: number;
  content: T;
}

interface Store { names(): string[]; read(name: string): string | null; write(name: string, text: string): void; remove(name: string): void }
const PREFIX = 'taslak/';
const webStore: Store = {
  names: () => Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)).map((k) => k.slice(PREFIX.length)),
  read: (name) => localStorage.getItem(PREFIX + name),
  write: (name, text) => localStorage.setItem(PREFIX + name, text),
  remove: (name) => localStorage.removeItem(PREFIX + name),
};
const folder = () => new Directory(Paths.document, 'taslaklar');
const fileStore: Store = {
  names: () => { const directory = folder(); return directory.exists ? directory.list().flatMap((f) => (f instanceof File ? [f.name] : [])) : []; },
  read: (name) => new File(folder(), name).textSync(),
  write: (name, text) => { folder().create({ intermediates: true, idempotent: true }); new File(folder(), name).writeSync(text); },
  remove: (name) => { const file = new File(folder(), name); if (file.exists) file.delete(); },
};
const store = Platform.OS === 'web' ? webStore : fileStore;

const listeners = new Set<() => void>();
let version = 0;
/** Taslak eklenince, silinince ya da ekranı açılıp kapanınca değişir. */
export const subscribeDrafts = (listener: () => void) => { listeners.add(listener); return () => void listeners.delete(listener); };
export const getDraftVersion = () => version;
const emit = () => { version++; listeners.forEach((listener) => listener()); };

/** Ekranı açık olan taslaklar; yarım kalmış diye önerilmez. */
const active = new Set<string>();

interface Entry { name: string; kind: string; id: string; generation: number }
const NAME = /^([a-z]+)\.([\w-]+)\.(\d+)\.json$/;
/** En yeni yazım önce */
function entries(): Entry[] {
  return store.names().flatMap((name) => {
    const m = NAME.exec(name);
    return m ? [{ name, kind: m[1], id: m[2], generation: Number(m[3]) }] : [];
  }).sort((a, b) => b.generation - a.generation);
}
const entriesOf = (kind: string, id: string) => entries().filter((e) => e.kind === kind && e.id === id);

function decode<T>(type: DraftType<T>, id: string, text: string | null): Draft<T> | null {
  try {
    const value = JSON.parse(text ?? '') as { v?: unknown; scope?: unknown; savedAt?: unknown; content?: unknown } | null;
    if (value?.v !== type.version || typeof value.scope !== 'string' || !Number.isSafeInteger(value.savedAt) || !type.valid(value.content)) return null;
    return { id, kind: type.kind, scope: value.scope, savedAt: value.savedAt as number, content: value.content };
  } catch { return null; }
}
function firstValid<T>(type: DraftType<T>, id: string, files: Entry[]): Draft<T> | null {
  let failure: unknown;
  for (const { name } of files) {
    try {
      const draft = decode(type, id, store.read(name));
      if (draft) return draft;
    } catch (error) { failure = error; }
  }
  // Okunamayan dosya bozuk sayılmaz; çağıran taslağı silmesin.
  if (failure) throw failure;
  return null;
}

export function readDraft<T>(type: DraftType<T>, id: string): Draft<T> | null {
  try { return firstValid(type, id, entriesOf(type.kind, id)); } catch (error) { console.warn('Taslak okunamadı', error); return null; }
}

export function removeDraft(kind: string, id: string): void {
  try {
    // Yarıda kalırsa en yenisi durur.
    const files = entriesOf(kind, id).reverse();
    files.forEach((e) => store.remove(e.name));
    if (files.length) emit();
  } catch (error) { console.warn('Taslak silinemedi', error); }
}

/** Ekranı açık olmayan geçerli taslaklar, en yenisi önce. Bozuk, eski sürüm ya da başka veritabanından kalanlar silinir. */
export function listDrafts<T>(types: DraftType<T>[], scope: string): Draft<T>[] {
  let files: Entry[];
  try { files = entries(); } catch (error) { console.warn('Taslaklar okunamadı', error); return []; }
  const found: Draft<T>[] = [];
  for (const type of types) {
    for (const id of new Set(files.filter((e) => e.kind === type.kind).map((e) => e.id))) {
      if (active.has(id)) continue;
      try {
        const draft = firstValid(type, id, files.filter((e) => e.kind === type.kind && e.id === id));
        if (draft?.scope === scope) found.push(draft);
        else removeDraft(type.kind, id);
      } catch (error) { console.warn('Taslak okunamadı', error); }
    }
  }
  return found.sort((a, b) => b.savedAt - a.savedAt);
}

const DELAY = 500;

/** Açık bir formun taslağı. İçerik en geç yarım saniyede bir, `flush` ile hemen yazılır. */
export function draftSession<T>(type: DraftType<T>, scope: string, id: string = randomUUID()) {
  const before = readDraft(type, id);
  let latest: T | null = before?.content ?? null;
  let written: string | null = before ? JSON.stringify(before.content) : null;
  let generation: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;

  const flush = (): boolean => {
    clearTimeout(timer);
    timer = undefined;
    if (finished) return true;
    if (latest === null) {
      if (written !== null) removeDraft(type.kind, id);
      written = null;
      return true;
    }
    let name: string | undefined;
    try {
      const text = JSON.stringify(latest);
      if (text === written) return true;
      const old = entriesOf(type.kind, id);
      generation = (generation ?? old[0]?.generation ?? 0) + 1;
      name = `${type.kind}.${id}.${generation}.json`;
      store.write(name, JSON.stringify({ v: type.version, scope, savedAt: Date.now(), content: latest }));
      written = text;
      // Bir önceki yazım kalır: elektrik kesilirse son dosya diske hiç inmemiş olabilir.
      // O da bozuksa daha eski sağlam kopya tutulur.
      const readable = old.findIndex((e) => { try { return decode(type, id, store.read(e.name)) !== null; } catch { return false; } });
      for (const e of readable < 0 ? [] : old.slice(readable + 1)) try { store.remove(e.name); } catch { /* sonraki yazışta yeniden denenir */ }
      return true;
    } catch (error) {
      console.warn('Taslak yazılamadı', error);
      // Yarım dosya kalırsa sonraki yazış onu "bir önceki" sayıp sağlam olanı silerdi.
      if (name) try { store.remove(name); } catch { /* okunurken atlanır */ }
      return false;
    }
  };
  return {
    id,
    open: () => { active.add(id); emit(); },
    /** `null`: saklanacak bir şey kalmadı */
    update: (content: T | null) => {
      latest = content;
      if (!finished) timer ??= setTimeout(flush, DELAY);
    },
    /** Yazılamazsa false döner. */
    flush,
    /** İş kaydedildi ya da bilerek silindi; bundan sonra hiçbir şey yazılmaz. */
    finish: () => { finished = true; clearTimeout(timer); removeDraft(type.kind, id); },
    close: () => { flush(); active.delete(id); emit(); },
  };
}
export type DraftSession = Pick<ReturnType<typeof draftSession>, 'id' | 'flush' | 'finish'>;
