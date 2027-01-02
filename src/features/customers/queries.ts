import type { Db } from '@/db/types';
import { addDays, toDay } from '@/lib/dates';
import { getCustomer, listCustomers, type CustomerRow } from '@/services/customers';

const RECENT = 5;
/** Seçici listesi: aranmıyorsa son işlem görenler başta, gerisi ada göre. */
export async function listForPicker(db: Db, search: string, limit = 100): Promise<{ recent: CustomerRow[]; others: CustomerRow[]; hasMore: boolean }> {
  const rows = await listCustomers(db, { search, sort: 'name', limit: limit + 1 });
  const others = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  if (search.trim()) return { recent: [], others, hasMore };
  const last = await db.all<{ id: number }>(
    `SELECT f.customer_id AS id FROM customer_facts f JOIN customers c ON c.id = f.customer_id AND c.is_active = 1
      WHERE f.day >= ? GROUP BY f.customer_id ORDER BY MAX(f.at) DESC LIMIT ?`, [addDays(toDay(), -30), RECENT]);
  // Borcu kapanmış müşteri uzun listede ilk sayfaya girmeyebilir.
  const recent: CustomerRow[] = [];
  for (const { id } of last) recent.push(others.find((c) => c.id === id) ?? (await getCustomer(db, id))!);
  const shown = new Set(recent.map((c) => c.id));
  return { recent, others: others.filter((c) => !shown.has(c.id)), hasMore };
}
