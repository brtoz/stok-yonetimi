import type { Db } from '@/db/types';
import { addDays, formatDay, fromDay, toDay, type Day } from '@/lib/dates';
import { formatMoney, formatQty } from '@/lib/numbers';

import { getBackupState } from './backupReminder';
import { daysUntil } from './batches';
import { getPromises, promiseMessage } from './customers';
import { IMPORTED_PRICE } from './products';
import { getSettings, updateSettings, type Settings } from './settings';

/*
 * Bildirim kaydı (uygulama içi liste) ile telefon bildirimi ayrıdır: kayıt her zaman tutulur,
 * telefon bildirimi yalnızca kullanıcı açtıysa gönderilir.
 *
 * Süren bir durumun (kritik stok, yaklaşan SKT…) anahtarı sabittir; bu yüzden bir kez kaydedilir.
 * Durum ortadan kalkınca anahtara '~id' eklenir: kayıt geçmişte kalır, anahtar boşalır ve
 * aynı durum yeniden oluşursa yeniden bildirilir.
 */

export type NotificationKind = 'critical' | 'out' | 'expiry_soon' | 'expiry_today' | 'day_end' | 'pos' | 'price' | 'backup' | 'promise';
export interface AppNotification {
  id: number;
  kind: NotificationKind;
  title: string;
  body: string;
  route: string | null;
  created_at: number;
  read_at: number | null;
}
interface Candidate { key: string; kind: NotificationKind; title: string; body: string; route: string }

/** Türün ayarlardaki açma/kapama anahtarı */
export const KIND_SETTING = {
  critical: 'notifyCritical', out: 'notifyOut', expiry_soon: 'notifyExpirySoon', expiry_today: 'notifyExpiryToday',
  day_end: 'notifyDayEnd', pos: 'notifyPos', price: 'notifyPrice', backup: 'notifyBackup', promise: 'notifyPromise',
} as const satisfies Record<NotificationKind, keyof Settings>;
/** Oluştuğu anda gönderilenler; diğerleri seçilen saatte gelir. */
const IMMEDIATE: NotificationKind[] = ['out', 'critical', 'price'];

const BACKUP_ROUTE = '/settings/backup';
/** Söz verenler uyarılar ekranında listelenir. */
const PROMISE_ROUTE = '/alerts';
const KEEP_DAYS = 90;
const PRICE_MARK = 'notify.price';
const FIRST_PRICE_SOURCE = 'İlk kayıt';

/* ---------- Saat ---------- */

/** 9:00, 09.00, 0900, 21 → 'SS:DD'; geçersizse null. */
export function parseTimeText(text: string): string | null {
  const match = /^(\d{1,2})(?:[:.\s]?(\d{2}))?$/.exec(text.trim());
  if (!match) return null;
  const [hour, minute] = [Number(match[1]), Number(match[2] ?? 0)];
  return hour < 24 && minute < 60 ? `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : null;
}
/** Yazarken iki noktayı koyar: 0900 → 09:00, 930 → 9:30 */
export const maskTime = (text: string): string => {
  if (/\D/.test(text)) return text.replace(/[^\d]+/g, ':').slice(0, 5);
  const split = text.length === 3 && text > '239' ? 1 : 2;
  return text.length <= 2 ? text : `${text.slice(0, split)}:${text.slice(split, split + 2)}`;
};
/** Günün o saatinin epoch değeri. */
export function timeOn(day: Day, time: string): number {
  const [hour, minute] = time.split(':').map(Number);
  const date = fromDay(day);
  date.setHours(hour, minute, 0, 0);
  return date.getTime();
}

/* ---------- Durumlar ---------- */

interface ExpiryGroup { product_id: number; name: string; unit: string; expiry_date: Day; alert_days: number; quantity: number; branches: string }
const expiryGroups = (db: Db, alertDays: number) =>
  db.all<ExpiryGroup>(
    `SELECT b.product_id, p.name, p.unit, b.expiry_date, COALESCE(p.expiry_alert_days, ?) AS alert_days, SUM(b.remaining) AS quantity, GROUP_CONCAT(DISTINCT br.name) AS branches
       FROM product_batches b JOIN products p ON p.id = b.product_id JOIN branches br ON br.id = b.branch_id
      WHERE b.remaining > 0 AND b.expiry_date IS NOT NULL GROUP BY b.product_id, b.expiry_date ORDER BY b.expiry_date, p.search_name`, [alertDays]);

const isMultiBranch = async (db: Db) => (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM branches WHERE is_active = 1'))!.n > 1;

/** Gün, işletme geneli için ya da o gün satış yapan her şube için kapatıldıysa kapalı sayılır. */
async function isDayClosed(db: Db, day: Day): Promise<boolean> {
  const row = await db.get<{ closings: number; whole: number; open: number }>(
    `SELECT (SELECT COUNT(*) FROM day_closings WHERE day = ?) AS closings,
            (SELECT COUNT(*) FROM day_closings WHERE day = ? AND branch_id = 0) AS whole,
            (SELECT COUNT(DISTINCT s.branch_id) FROM sales s WHERE s.sale_day = ?
                AND NOT EXISTS (SELECT 1 FROM day_closings c WHERE c.day = s.sale_day AND c.branch_id = s.branch_id)) AS open`, [day, day, day]);
  return row!.whole > 0 || (row!.closings > 0 && row!.open === 0);
}

async function currentStates(db: Db, settings: Settings, now: number): Promise<Candidate[]> {
  const today = toDay(now);
  const list: Candidate[] = [];
  const on = (kind: NotificationKind) => settings[KIND_SETTING[kind]];

  if (on('critical') || on('out')) {
    // Hiç stok girilmemiş yeni ürün "bitti" sayılmaz.
    const rows = await db.all<{ id: number; name: string; unit: string; stock_quantity: number; minimum_stock: number }>(
      `SELECT id, name, unit, stock_quantity, minimum_stock FROM products p
        WHERE is_active = 1 AND (stock_quantity <= 0 OR (minimum_stock > 0 AND stock_quantity <= minimum_stock))
          AND EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = p.id) ORDER BY search_name`);
    for (const p of rows) {
      const kind = p.stock_quantity <= 0 ? 'out' : 'critical';
      if (!on(kind)) continue;
      list.push({
        key: `${kind}:${p.id}`, kind, route: `/product/${p.id}`,
        title: kind === 'out' ? `${p.name} stokta bitti` : `${p.name} kritik seviyede`,
        body: kind === 'out' ? 'Stok kalmadı. Yeni alış gerekebilir.' : `Kalan ${formatQty(p.stock_quantity, p.unit)}, en az ${formatQty(p.minimum_stock, p.unit)} olmalı.`,
      });
    }
  }

  const multi = await isMultiBranch(db);
  if (on('expiry_soon') || on('expiry_today')) {
    for (const g of await expiryGroups(db, settings.expiryAlertDays)) {
      const days = daysUntil(g.expiry_date, today);
      const where = multi ? ` (${g.branches.split(',').join(', ')})` : '';
      const amount = `Elde ${formatQty(g.quantity, g.unit)} var${where}.`;
      if (days > 0 && days <= g.alert_days && on('expiry_soon')) {
        list.push({
          key: `soon:${g.product_id}:${g.expiry_date}`, kind: 'expiry_soon', route: '/expiry?status=soon',
          title: `${g.name}: SKT yaklaşıyor`, body: `Son kullanma tarihi ${formatDay(g.expiry_date)}, ${days} gün kaldı. ${amount}`,
        });
      } else if (days <= 0 && on('expiry_today')) {
        // Uygulama o gün hiç açılmadıysa kayıt sonradan, aynı anahtarla oluşur.
        list.push({
          key: `today:${g.product_id}:${g.expiry_date}`, kind: 'expiry_today', route: days === 0 ? '/expiry?status=today' : '/expiry?status=expired',
          title: days === 0 ? `${g.name}: SKT bugün doluyor` : `${g.name}: SKT geçti`,
          body: `${days === 0 ? 'Bugün satılabilir, yarın tarihi geçmiş olur.' : `Son kullanma tarihi ${formatDay(g.expiry_date)} idi.`} ${amount}`,
        });
      }
    }
  }

  if (on('pos')) {
    const rows = await db.all<{ day: Day; branch_id: number; name: string; n: number }>(
      `SELECT r.day, r.branch_id, b.name, COUNT(*) AS n FROM reconciliation_records r JOIN branches b ON b.id = r.branch_id
        WHERE r.is_confirmed = 0 AND r.match_status <> 'matched' GROUP BY r.day, r.branch_id ORDER BY r.day DESC, r.branch_id`);
    for (const r of rows) {
      list.push({
        key: `pos:${r.branch_id}:${r.day}`, kind: 'pos', route: `/pos/${r.day}?branch=${r.branch_id}`,
        title: `${r.n} POS kaydı eşleşmedi`, body: `${formatDay(r.day)}${multi ? `, ${r.name}` : ''}. Farkları kontrol edin.`,
      });
    }
  }

  if (on('day_end')) {
    // Saat gelmeden yalnızca dünden kalan gün sorulur; böylece listede en çok bir gün sonu kaydı bekler.
    const due = now >= timeOn(today, settings.dayEndTime);
    const day = due ? today : addDays(today, -1);
    const needed = due || !!(await db.get('SELECT 1 AS x FROM sales WHERE sale_day = ? LIMIT 1', [day]));
    if (needed && !(await isDayClosed(db, day))) {
      list.push({ key: `dayend:${day}`, kind: 'day_end', route: '/day-end', title: 'Gün sonu alınmadı', body: `${formatDay(day)} için satış ve kasa özetini kontrol edin.` });
    }
  }

  if (on('backup')) {
    const { alert, period } = await getBackupState(db, settings, now);
    if (alert) list.push({ key: `backup:${alert.kind}:${period}`, kind: 'backup', route: BACKUP_ROUTE, title: alert.title, body: alert.subtitle });
  }

  // Aynı güne söz veren müşteriler tek kayıttır.
  if (on('promise')) {
    for (const { day } of await getPromises(db)) if (day < today) list.push({ key: `promise:${day}`, kind: 'promise', route: PROMISE_ROUTE, ...promiseMessage(day) });
  }
  return list;
}

const PRICE_LABELS = { purchase: 'Alış fiyatı', sale: 'Satış fiyatı', discount: 'İndirimli fiyat' } as const;
async function priceChanges(db: Db, after: number): Promise<(Candidate & { historyId: number })[]> {
  const rows = await db.all<{ id: number; product_id: number; name: string; source: string; created_at: number; kind: keyof typeof PRICE_LABELS; old_price: number | null; new_price: number | null }>(
    `SELECT h.id, h.product_id, p.name, h.source, h.created_at, h.kind, h.old_price, h.new_price FROM price_history h JOIN products p ON p.id = h.product_id
      WHERE h.id > ? AND h.source <> ? ORDER BY h.id`, [after, FIRST_PRICE_SOURCE]);
  const money = (value: number | null) => (value === null ? 'yok' : formatMoney(value));
  // Excel aktarımı yüzlerce fiyatı aynı anda değiştirebilir; hepsi tek kayıtta toplanır.
  const imports = new Map<number, Set<number>>();
  for (const r of rows) if (r.source === IMPORTED_PRICE) imports.set(r.created_at, (imports.get(r.created_at) ?? new Set()).add(r.product_id));
  const list: (Candidate & { historyId: number })[] = [];
  for (const r of rows) {
    const products = r.source === IMPORTED_PRICE ? imports.get(r.created_at)! : null;
    if (products && products.size > 1) {
      const key = `price:import:${r.created_at}`;
      const same = list.find((c) => c.key === key);
      if (same) same.historyId = r.id;
      else list.push({ historyId: r.id, key, kind: 'price', route: '/products', title: `${products.size} ürünün fiyatı değişti`, body: 'Excel aktarımıyla güncellendi.' });
      continue;
    }
    list.push({
      historyId: r.id, key: `price:${r.id}`, kind: 'price', route: `/product/${r.product_id}`,
      title: `${r.name}: fiyat değişti`, body: `${PRICE_LABELS[r.kind]} ${money(r.old_price)} → ${money(r.new_price)}`,
    });
  }
  return list;
}
const lastPriceId = async (db: Db) => (await db.get<{ id: number }>('SELECT COALESCE(MAX(id), 0) AS id FROM price_history'))!.id;
const setPriceMark = (db: Db, id: number) => db.run('INSERT INTO counters (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [PRICE_MARK, id]);

interface Changes { added: Candidate[]; ended: number[]; priceMark: number | null }
async function findChanges(db: Db, now: number): Promise<Changes> {
  const settings = await getSettings(db);
  const states = await currentStates(db, settings, now);
  const open = await db.all<{ id: number; kind: NotificationKind; dedupe_key: string }>(
    "SELECT id, kind, dedupe_key FROM notifications WHERE kind <> 'price' AND instr(dedupe_key, '~') = 0");
  const known = new Set(open.map((r) => r.dedupe_key));
  const active = new Set(states.map((s) => s.key));
  const added = states.filter((s) => !known.has(s.key));
  // Kapalı türün kayıtlarına dokunulmaz; tür yeniden açılınca aynı durum ikinci kez bildirilmez.
  const ended = open.filter((r) => settings[KIND_SETTING[r.kind]] && !active.has(r.dedupe_key)).map((r) => r.id);
  let priceMark: number | null = null;
  if (settings.notifyPrice) {
    const mark = await db.get<{ value: number }>('SELECT value FROM counters WHERE key = ?', [PRICE_MARK]);
    if (!mark) priceMark = await lastPriceId(db);
    else {
      const changes = await priceChanges(db, mark.value);
      added.push(...changes);
      priceMark = changes.length ? Math.max(...changes.map((c) => c.historyId)) : null;
    }
  }
  return { added, ended, priceMark };
}
const isEmpty = (c: Changes) => !c.added.length && !c.ended.length && c.priceMark === null;

/**
 * Yeni durumları kaydeder, bitenleri kapatır ve yeni kayıtları döner.
 * Değişiklik yoksa hiç yazmaz; yazma dinleyicisinden çağrıldığında döngüye girmez.
 */
export async function collectNotifications(db: Db, now: number = Date.now()): Promise<AppNotification[]> {
  if (isEmpty(await findChanges(db, now))) return [];
  return db.tx(async (tx) => {
    const { added, ended, priceMark } = await findChanges(tx, now);
    for (const id of ended) await tx.run("UPDATE notifications SET dedupe_key = dedupe_key || '~' || id, read_at = COALESCE(read_at, ?) WHERE id = ?", [now, id]);
    if (priceMark !== null) await setPriceMark(tx, priceMark);
    const created: AppNotification[] = [];
    for (const { key, kind, title, body, route } of added) {
      const { lastId, changes } = await tx.run('INSERT OR IGNORE INTO notifications (kind, dedupe_key, title, body, route, created_at) VALUES (?,?,?,?,?,?)', [kind, key, title, body, route, now]);
      if (changes) created.push({ id: lastId, kind, title, body, route, created_at: now, read_at: null });
    }
    await tx.run("DELETE FROM notifications WHERE created_at < ? AND (kind = 'price' OR instr(dedupe_key, '~') > 0)", [now - KEEP_DAYS * 864e5]);
    return created;
  });
}

/**
 * Bildirimi etkileyen ayarı kaydeder. Bir tür açıldığında ya da uyarı süresi uzadığında o an zaten süren
 * durumlar yalnızca listeye yazılır; telefona toplu bildirim gitmez.
 */
export function saveNotificationSettings(db: Db, patch: Partial<Settings>, now: number = Date.now()): Promise<void> {
  return db.tx(async (tx) => {
    // Değişiklikten önce oluşan gerçek olaylar da burada yazılır; ayar ekranında ayrıca bildirilmez.
    if (patch.notifyPrice && !(await getSettings(tx)).notifyPrice) await setPriceMark(tx, await lastPriceId(tx));
    await updateSettings(tx, patch);
    await collectNotifications(tx, now);
  });
}

/* ---------- Telefon bildirimi metinleri ---------- */

export type Channel = 'stock' | 'expiry' | 'dayend' | 'pos' | 'price' | 'backup' | 'credit';
export interface PushMessage { title: string; body: string; route: string; channel: Channel }

const CHANNELS: Record<NotificationKind, Channel> = { critical: 'stock', out: 'stock', expiry_soon: 'expiry', expiry_today: 'expiry', day_end: 'dayend', pos: 'pos', price: 'price', backup: 'backup', promise: 'credit' };
const nameList = (names: string[], max = 4) => (names.length > max ? `${names.slice(0, max).join(', ')} ve ${names.length - max} ürün daha` : names.join(', '));

/** Aynı anda oluşan olayları tek bildirimde toplar; anında gönderilecek bir şey yoksa null. */
export function summarize(events: AppNotification[]): (PushMessage & { ids: number[] }) | null {
  const list = IMMEDIATE.flatMap((kind) => events.filter((e) => e.kind === kind));
  if (!list.length) return null;
  const ids = list.map((e) => e.id);
  const [first] = list;
  if (list.length === 1) return { title: first.title, body: first.body, route: first.route ?? '/notifications', channel: CHANNELS[first.kind], ids };
  const count = (kind: NotificationKind) => list.filter((e) => e.kind === kind).length;
  const [out, critical, price] = [count('out'), count('critical'), count('price')];
  const parts = [out && `${out} ürün stokta bitti`, critical && `${critical} ürün kritik seviyede`, price && `${price} fiyat değişti`].filter((p): p is string => !!p);
  if (parts.length > 1) return { title: `${list.length} yeni bildirim`, body: `${parts.join(', ')}.`, route: '/notifications', channel: out || critical ? 'stock' : 'price', ids };
  const names = [...new Set(list.map((e) => e.title.replace(/ (stokta bitti|kritik seviyede)$|: fiyat değişti$/, '')))];
  return {
    title: parts[0], body: nameList(names), ids, channel: CHANNELS[first.kind],
    route: first.kind === 'price' ? '/notifications' : `/products?stock=${first.kind}`,
  };
}

/* ---------- Önceden planlanan bildirimler ---------- */

export interface PlannedNotification extends PushMessage { /** Plan içinde sabit kimlik */ id: string; at: number }
/** iOS en çok 64 bekleyen bildirim tutar; hepsinin toplamı bunun altında kalır. */
export const MAX_DIGESTS = 30;
export const MAX_DAY_ENDS = 14;
export const MAX_PROMISES = 15;

/**
 * Bugünkü verilere göre ileri tarihli bildirimler. SKT ve POS günde tek özette toplanır.
 * Arka plan görevleri güvenilir olmadığı için telefona önceden bırakılır, veri değiştikçe yenilenir.
 */
export async function planNotifications(db: Db, now: number = Date.now()): Promise<PlannedNotification[]> {
  const settings = await getSettings(db);
  if (!settings.notificationsEnabled) return [];
  const today = toDay(now);
  const upcoming = (day: Day, time: string) => timeOn(day, time) > now;

  const digests = new Map<Day, { today: string[]; soon: string[]; pos: { route: string | null; body: string; title: string }[] }>();
  const digest = (day: Day) => {
    if (!digests.has(day)) digests.set(day, { today: [], soon: [], pos: [] });
    return digests.get(day)!;
  };
  if (settings.notifyExpirySoon || settings.notifyExpiryToday) {
    for (const g of await expiryGroups(db, settings.expiryAlertDays)) {
      if (settings.notifyExpiryToday && upcoming(g.expiry_date, settings.notifyTime)) digest(g.expiry_date).today.push(g.name);
      const start = addDays(g.expiry_date, -g.alert_days);
      if (settings.notifyExpirySoon && g.alert_days > 0 && upcoming(start, settings.notifyTime)) digest(start).soon.push(g.name);
    }
  }
  if (settings.notifyPos) {
    // Kullanıcı kaydı gördüyse yeniden hatırlatılmaz.
    const pos = await db.all<{ title: string; body: string; route: string | null }>(
      "SELECT title, body, route FROM notifications WHERE kind = 'pos' AND instr(dedupe_key, '~') = 0 AND read_at IS NULL AND cleared_at IS NULL ORDER BY id");
    if (pos.length) digest(upcoming(today, settings.notifyTime) ? today : addDays(today, 1)).pos.push(...pos);
  }

  const plan = [...digests].sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, MAX_DIGESTS).map(([day, d]): PlannedNotification => {
    const at = timeOn(day, settings.notifyTime);
    const id = `digest:${day}`;
    if (!d.today.length && !d.soon.length) {
      const [first] = d.pos;
      return d.pos.length === 1
        ? { id, at, channel: 'pos', title: first.title, body: first.body, route: first.route ?? '/pos' }
        : { id, at, channel: 'pos', title: `${d.pos.length} günün POS kayıtları eşleşmedi`, body: 'Farkları kontrol edin.', route: '/pos' };
    }
    const parts = [d.today.length && `Bugün dolan: ${nameList(d.today)}.`, d.soon.length && `Yaklaşan: ${nameList(d.soon)}.`, d.pos.length && 'Eşleşmeyen POS kayıtları da var.'].filter((p): p is string => !!p);
    const only = d.today.length + d.soon.length === 1 ? (d.today[0] ?? d.soon[0]) : null;
    return {
      id, at, channel: 'expiry', body: parts.join(' '),
      title: d.today.length ? (only ? `${only}: SKT bugün doluyor` : d.soon.length ? 'SKT hatırlatması' : `${d.today.length} ürünün SKT'si bugün doluyor`)
        : only ? `${only}: SKT yaklaşıyor` : `${d.soon.length} ürünün SKT'si yaklaşıyor`,
      route: d.pos.length ? '/notifications' : !d.soon.length ? '/expiry?status=today' : !d.today.length ? '/expiry?status=soon' : '/expiry',
    };
  });

  if (settings.notifyDayEnd) {
    for (let i = 0; i < MAX_DAY_ENDS; i++) {
      const day = addDays(today, i);
      if (!upcoming(day, settings.dayEndTime) || (i === 0 && (await isDayClosed(db, day)))) continue;
      plan.push({ id: `dayend:${day}`, at: timeOn(day, settings.dayEndTime), channel: 'dayend', route: '/day-end', title: 'Gün sonu raporunu alın', body: 'Günün satış ve kasa özetini kontrol edip kaydedin.' });
    }
  }
  if (settings.notifyBackup) {
    const { next } = await getBackupState(db, settings, now);
    const nextDay = (at: number) => (timeOn(toDay(at), settings.notifyTime) > at ? toDay(at) : addDays(toDay(at), 1));
    const backup = (day: Day, title: string, body: string) => {
      plan.push({ id: `backup:${day}`, at: timeOn(day, settings.notifyTime), channel: 'backup', route: BACKUP_ROUTE, title, body });
    };
    // POS gibi: süren uyarı, kullanıcı görene kadar günde bir hatırlatılır.
    const unread = await db.get<{ title: string; body: string }>(
      "SELECT title, body FROM notifications WHERE kind = 'backup' AND instr(dedupe_key, '~') = 0 AND read_at IS NULL AND cleared_at IS NULL ORDER BY id DESC");
    if (unread) backup(nextDay(now), unread.title, unread.body);
    else if (next) backup(nextDay(next.at), 'Yedek alma zamanı', next.text);
  }
  if (settings.notifyPromise) {
    const due = (await getPromises(db)).map(({ day }) => ({ day, at: timeOn(addDays(day, 1), settings.notifyTime) })).filter((p) => p.at > now);
    for (const { day, at } of due.slice(0, MAX_PROMISES)) plan.push({ id: `promise:${day}`, at, channel: 'credit', route: PROMISE_ROUTE, ...promiseMessage(day) });
  }
  return plan;
}

/* ---------- Uygulama içi liste ---------- */

export const listNotifications = (db: Db, limit: number) =>
  db.all<AppNotification>('SELECT id, kind, title, body, route, created_at, read_at FROM notifications WHERE cleared_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?', [limit]);
export const countUnread = async (db: Db): Promise<number> =>
  (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL AND cleared_at IS NULL'))!.n;
/** Kimlik verilmezse hepsi okundu sayılır. */
export async function markNotificationsRead(db: Db, ids?: number[], now: number = Date.now()): Promise<void> {
  if (ids && !ids.length) return;
  await db.run(`UPDATE notifications SET read_at = ? WHERE read_at IS NULL ${ids ? `AND id IN (${ids.map(() => '?').join(',')})` : ''}`, [now, ...(ids ?? [])]);
}
/** Listeyi boşaltır. Süren durumlar değişmedikçe yeniden listelenmez. */
export async function clearNotifications(db: Db, now: number = Date.now()): Promise<void> {
  await db.run('UPDATE notifications SET cleared_at = ?, read_at = COALESCE(read_at, ?) WHERE cleared_at IS NULL', [now, now]);
}
