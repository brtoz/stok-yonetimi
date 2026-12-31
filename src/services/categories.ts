import type { Db } from '@/db/types';
import { AppError } from '@/lib/errors';
import { blankToNull, searchKey } from '@/lib/text';

export interface Category {
  id: number;
  name: string;
  icon: string;
  color: string;
  description: string | null;
  /** null: ana kategori; dolu: ürün grubu */
  parent_id: number | null;
  is_active: number;
  created_at: number;
  product_count: number;
  group_count: number;
}
export interface CategoryInput {
  name: string;
  icon?: string;
  color?: string;
  description?: string | null;
  parentId?: number | null;
  isActive?: boolean;
}

const SELECT = `SELECT c.*,
  (SELECT COUNT(*) FROM products p WHERE p.is_active = 1 AND (p.category_id = c.id OR p.group_id = c.id)) AS product_count,
  (SELECT COUNT(*) FROM categories g WHERE g.parent_id = c.id) AS group_count FROM categories c`;

/** parentId null: ana kategoriler; sayı: o kategorinin grupları. */
export async function listCategories(db: Db, parentId: number | null = null, onlyActive = false): Promise<Category[]> {
  const rows = await db.all<Category>(
    `${SELECT} WHERE c.parent_id IS ? ${onlyActive ? 'AND c.is_active = 1' : ''}`,
    [parentId],
  );
  return rows.sort((a, b) => searchKey(a.name).localeCompare(searchKey(b.name)));
}
export const getCategory = (db: Db, id: number) => db.get<Category>(`${SELECT} WHERE c.id = ?`, [id]);

export async function saveCategory(db: Db, input: CategoryInput, id?: number): Promise<number> {
  const name = input.name.trim();
  if (!name) throw new AppError('Ad boş bırakılamaz.');
  return db.tx(async (tx) => {
    const parentId = input.parentId ?? null;
    if (parentId !== null) {
      const parent = await tx.get<{ parent_id: number | null }>('SELECT parent_id FROM categories WHERE id = ?', [parentId]);
      if (!parent || parent.parent_id !== null || parentId === id) throw new AppError('Geçersiz ana kategori.');
    }
    const siblings = await tx.all<{ id: number; name: string }>('SELECT id, name FROM categories WHERE parent_id IS ?', [parentId]);
    if (siblings.some((s) => s.id !== id && searchKey(s.name) === searchKey(name))) {
      throw new AppError(`"${name}" zaten kayıtlı.`, 'duplicate');
    }
    const values = [name, input.icon ?? 'cube-outline', input.color ?? '#315CEB', blankToNull(input.description), input.isActive === false ? 0 : 1];
    if (id) {
      await tx.run('UPDATE categories SET name=?, icon=?, color=?, description=?, is_active=? WHERE id=?', [...values, id]);
      return id;
    }
    const result = await tx.run(
      'INSERT INTO categories (name, icon, color, description, is_active, parent_id, created_at) VALUES (?,?,?,?,?,?,?)',
      [...values, parentId, Date.now()],
    );
    return result.lastId;
  });
}

/**
 * Kategori ya da grup siler. İçinde ürün varsa ürünler `moveTo` kategorisine
 * (grup siliniyorsa aynı kategorinin başka grubuna) taşınır; null ise boş bırakılır.
 * Kullanıcı onayı ekranda alınır.
 */
export async function deleteCategory(db: Db, id: number, moveTo: number | null): Promise<void> {
  await db.tx(async (tx) => {
    const category = await tx.get<{ parent_id: number | null }>('SELECT parent_id FROM categories WHERE id = ?', [id]);
    if (!category) throw new AppError('Kategori bulunamadı.', 'not_found');
    if (moveTo !== null) {
      const target = await tx.get<{ parent_id: number | null }>('SELECT parent_id FROM categories WHERE id = ?', [moveTo]);
      if (!target || moveTo === id || target.parent_id !== category.parent_id) throw new AppError('Geçersiz hedef.');
    }
    const now = Date.now();
    if (category.parent_id === null) {
      await tx.run('UPDATE products SET category_id = ?, group_id = NULL, updated_at = ? WHERE category_id = ?', [moveTo, now, id]);
    } else {
      await tx.run('UPDATE products SET group_id = ?, updated_at = ? WHERE group_id = ?', [moveTo, now, id]);
    }
    await tx.run('DELETE FROM categories WHERE id = ?', [id]);
  });
}

const DEFAULTS: [string, string, string, string[]][] = [
  ['Gıda', 'fast-food-outline', '#E58A16', ['Bakliyat', 'Makarna', 'Konserve']],
  ['İçecek', 'wine-outline', '#315CEB', ['Gazlı İçecek', 'Meyve Suyu', 'Su', 'Enerji İçeceği']],
  ['Atıştırmalık', 'pizza-outline', '#D946EF', ['Cips', 'Çikolata', 'Bisküvi', 'Şekerleme']],
  ['Süt Ürünleri', 'nutrition-outline', '#0EA5E9', []],
  ['Şarküteri', 'restaurant-outline', '#DC2626', []],
  ['Temizlik', 'sparkles-outline', '#16A34A', []],
  ['Kişisel Bakım', 'body-outline', '#8B5CF6', []],
];
/** İlk kurulumda GDD'deki örnek kategorileri ekler. */
export async function seedCategories(tx: Db): Promise<void> {
  const now = Date.now();
  for (const [name, icon, color, groups] of DEFAULTS) {
    const { lastId } = await tx.run('INSERT INTO categories (name, icon, color, created_at) VALUES (?,?,?,?)', [name, icon, color, now]);
    for (const group of groups) {
      await tx.run('INSERT INTO categories (name, icon, color, parent_id, created_at) VALUES (?,?,?,?,?)', [group, icon, color, lastId, now]);
    }
  }
}
