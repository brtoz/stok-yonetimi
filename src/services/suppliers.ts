import type { Db } from '@/db/types';
import { AppError } from '@/lib/errors';
import { blankToNull, searchKey } from '@/lib/text';

export interface Supplier {
  id: number;
  name: string;
  contact_person: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  tax_number: string | null;
  description: string | null;
  is_active: number;
  created_at: number;
  purchase_total: number;
  unpaid_total: number;
  last_purchase_day: string | null;
}
export interface SupplierInput {
  name: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  address?: string;
  taxNumber?: string;
  description?: string;
}

const SELECT = `SELECT s.*, COALESCE(SUM(p.total_amount),0) AS purchase_total,
    COALESCE(SUM(p.total_amount - p.paid_amount),0) AS unpaid_total, MAX(p.purchase_day) AS last_purchase_day
  FROM suppliers s LEFT JOIN purchases p ON p.supplier_id = s.id AND p.status = 'completed'`;

export async function listSuppliers(db: Db, search = ''): Promise<Supplier[]> {
  const rows = await db.all<Supplier>(`${SELECT} WHERE s.is_active = 1 GROUP BY s.id`);
  const key = searchKey(search);
  return rows
    .filter((s) => !key || searchKey(`${s.name} ${s.contact_person ?? ''}`).includes(key))
    .sort((a, b) => searchKey(a.name).localeCompare(searchKey(b.name)));
}
export const getSupplier = (db: Db, id: number) => db.get<Supplier>(`${SELECT} WHERE s.id = ? GROUP BY s.id`, [id]);

export async function saveSupplier(db: Db, input: SupplierInput, id?: number): Promise<number> {
  if (!input.name.trim()) throw new AppError('Firma adı boş bırakılamaz.');
  const tax = blankToNull(input.taxNumber);
  if (tax && !/^\d{10,11}$/.test(tax)) throw new AppError('Vergi/T.C. kimlik numarası 10 veya 11 haneli olmalıdır.');
  const values = [input.name.trim(), blankToNull(input.contactPerson), blankToNull(input.phone), blankToNull(input.email),
    blankToNull(input.address), tax, blankToNull(input.description)];
  if (id) {
    await db.run('UPDATE suppliers SET name=?, contact_person=?, phone=?, email=?, address=?, tax_number=?, description=? WHERE id=?', [...values, id]);
    return id;
  }
  const { lastId } = await db.run(
    'INSERT INTO suppliers (name, contact_person, phone, email, address, tax_number, description, created_at) VALUES (?,?,?,?,?,?,?,?)',
    [...values, Date.now()],
  );
  return lastId;
}
/** Alış geçmişi korunur, firma listeden kalkar. */
export async function archiveSupplier(db: Db, id: number): Promise<void> {
  await db.run('UPDATE suppliers SET is_active = 0 WHERE id = ?', [id]);
}
export const listSupplierProducts = (db: Db, id: number) =>
  db.all<{ product_id: number; product_name: string; unit: string; quantity: number; total: number; last_day: string }>(
    `SELECT i.product_id, pr.name AS product_name, pr.unit, SUM(i.quantity) AS quantity, SUM(i.total_price) AS total, MAX(p.purchase_day) AS last_day
       FROM purchase_items i JOIN purchases p ON p.id = i.purchase_id JOIN products pr ON pr.id = i.product_id
      WHERE p.supplier_id = ? AND p.status = 'completed' GROUP BY i.product_id ORDER BY total DESC`,
    [id],
  );
