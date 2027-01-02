import type { RawDriver } from './types';

/*
 * Birimler (bkz. docs/MIMARI.md):
 *   para            -> tam sayı kuruş
 *   miktar          -> tam sayı binde bir birim (1 adet = 1000, 1,250 kg = 1250)
 *   *_cost_x100     -> kuruşun yüzde biri (ağırlıklı ortalama hassasiyeti)
 *   vat_rate        -> baz puan (%20 = 2000)
 *   *_at            -> epoch milisaniye
 *   *_day           -> kaydın yapıldığı andaki yerel gün, 'YYYY-MM-DD'
 */
const V1 = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE counters (key TEXT PRIMARY KEY, value INTEGER NOT NULL);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT 'cube-outline',
  color TEXT NOT NULL DEFAULT '#315CEB',
  description TEXT,
  parent_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_categories_parent ON categories(parent_id);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  search_name TEXT NOT NULL,
  description TEXT,
  brand TEXT,
  image_path TEXT,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  group_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  unit TEXT NOT NULL DEFAULT 'adet',
  purchase_price INTEGER NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),
  sale_price INTEGER NOT NULL DEFAULT 0 CHECK (sale_price >= 0),
  discount_price INTEGER CHECK (discount_price IS NULL OR discount_price >= 0),
  vat_rate INTEGER NOT NULL DEFAULT 2000 CHECK (vat_rate >= 0),
  minimum_stock INTEGER NOT NULL DEFAULT 0,
  maximum_stock INTEGER,
  location TEXT,
  stock_quantity INTEGER NOT NULL DEFAULT 0,
  avg_cost_x100 INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_products_category ON products(category_id);
CREATE INDEX idx_products_group ON products(group_id);
CREATE INDEX idx_products_search ON products(search_name);

CREATE TABLE product_barcodes (
  barcode TEXT PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  is_primary INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_barcodes_product ON product_barcodes(product_id);
CREATE UNIQUE INDEX idx_barcodes_primary ON product_barcodes(product_id) WHERE is_primary = 1;

CREATE TABLE price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('purchase','sale','discount')),
  old_price INTEGER,
  new_price INTEGER,
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_price_history_product ON price_history(product_id, created_at);

CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  contact_person TEXT, phone TEXT, email TEXT, address TEXT, tax_number TEXT, description TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN
    ('purchase','sale','sale_cancel','return_in','return_out','manual_in','manual_out',
     'count_surplus','count_shortage','waste','transfer_in','transfer_out')),
  quantity INTEGER NOT NULL CHECK (quantity <> 0),
  unit_cost_x100 INTEGER NOT NULL,
  cost_total INTEGER NOT NULL,
  stock_after INTEGER NOT NULL,
  reference_type TEXT,
  reference_id INTEGER,
  description TEXT,
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_movements_product ON stock_movements(product_id, id);
CREATE INDEX idx_movements_day ON stock_movements(day);
CREATE INDEX idx_movements_ref ON stock_movements(reference_type, reference_id);
CREATE TRIGGER stock_movements_no_update BEFORE UPDATE ON stock_movements
  BEGIN SELECT RAISE(ABORT, 'Stok hareketi değiştirilemez'); END;
CREATE TRIGGER stock_movements_no_delete BEFORE DELETE ON stock_movements
  BEGIN SELECT RAISE(ABORT, 'Stok hareketi silinemez'); END;

CREATE TABLE product_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  movement_id INTEGER REFERENCES stock_movements(id),
  batch_number TEXT,
  expiry_date TEXT,
  quantity INTEGER NOT NULL,
  remaining INTEGER NOT NULL CHECK (remaining >= 0 AND remaining <= quantity),
  unit_cost_x100 INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_batches_open ON product_batches(product_id, id) WHERE remaining > 0;

CREATE TABLE purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  invoice_number TEXT,
  total_amount INTEGER NOT NULL,
  paid_amount INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount >= 0 AND paid_amount <= total_amount),
  payment_method TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','cancelled')),
  purchase_day TEXT NOT NULL,
  cancelled_day TEXT,
  cancelled_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_purchases_day ON purchases(purchase_day);
CREATE INDEX idx_purchases_supplier ON purchases(supplier_id);

CREATE TABLE purchase_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  total_price INTEGER NOT NULL
);
CREATE INDEX idx_purchase_items_purchase ON purchase_items(purchase_id);
CREATE INDEX idx_purchase_items_product ON purchase_items(product_id);

CREATE TABLE sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_number TEXT NOT NULL UNIQUE,
  subtotal INTEGER NOT NULL,
  discount_amount INTEGER NOT NULL DEFAULT 0,
  total_amount INTEGER NOT NULL CHECK (total_amount >= 0),
  status TEXT NOT NULL DEFAULT 'completed'
    CHECK (status IN ('completed','partially_returned','returned','cancelled')),
  note TEXT,
  sale_day TEXT NOT NULL,
  sale_at INTEGER NOT NULL,
  cancel_reason TEXT,
  cancelled_day TEXT,
  cancelled_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_sales_day ON sales(sale_day);
CREATE INDEX idx_sales_cancelled_day ON sales(cancelled_day);

CREATE TABLE sale_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  discount_amount INTEGER NOT NULL DEFAULT 0,
  total_price INTEGER NOT NULL CHECK (total_price >= 0),
  vat_rate INTEGER NOT NULL,
  unit_cost_snapshot_x100 INTEGER NOT NULL,
  cost_total INTEGER NOT NULL,
  returned_quantity INTEGER NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0 AND returned_quantity <= quantity)
);
CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
CREATE INDEX idx_sale_items_product ON sale_items(product_id);

CREATE TABLE sale_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','credit_card','debit_card','transfer','other')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  payment_reference TEXT
);
CREATE INDEX idx_sale_payments_sale ON sale_payments(sale_id);

CREATE TABLE sale_returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  reason TEXT,
  refund_method TEXT NOT NULL CHECK (refund_method IN ('cash','credit_card','debit_card','transfer','other')),
  total_amount INTEGER NOT NULL,
  return_day TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_returns_day ON sale_returns(return_day);
CREATE INDEX idx_returns_sale ON sale_returns(sale_id);

CREATE TABLE sale_return_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id INTEGER NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
  sale_item_id INTEGER NOT NULL REFERENCES sale_items(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  amount INTEGER NOT NULL,
  discount_amount INTEGER NOT NULL,
  cost_total INTEGER NOT NULL,
  restockable INTEGER NOT NULL
);
CREATE INDEX idx_return_items_return ON sale_return_items(return_id);

CREATE TABLE stock_counts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note TEXT,
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE stock_count_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  count_id INTEGER NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  system_quantity INTEGER NOT NULL,
  counted_quantity INTEGER NOT NULL CHECK (counted_quantity >= 0),
  movement_id INTEGER REFERENCES stock_movements(id)
);
CREATE INDEX idx_count_items_count ON stock_count_items(count_id);

CREATE TABLE day_closings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  revision INTEGER NOT NULL,
  time_zone TEXT NOT NULL,
  range_start INTEGER NOT NULL,
  range_end INTEGER NOT NULL,
  payload TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (day, revision)
);

-- POS / kasa mutabakatı. Bir rapor tek güne aittir; çok günlü dosya günlere bölünür.
CREATE TABLE pos_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_day TEXT NOT NULL,
  report_type TEXT NOT NULL CHECK (report_type IN ('pos','register')), -- pos: yalnız kart; register: tüm ödemeler
  source TEXT NOT NULL CHECK (source IN ('xlsx','csv','manual')),
  total_amount INTEGER NOT NULL,           -- net (iadeler düşülmüş)
  cash_amount INTEGER NOT NULL DEFAULT 0,
  card_amount INTEGER NOT NULL DEFAULT 0,
  other_amount INTEGER NOT NULL DEFAULT 0,
  refund_amount INTEGER NOT NULL DEFAULT 0, -- pozitif tutar
  transaction_count INTEGER NOT NULL DEFAULT 0,
  has_transactions INTEGER NOT NULL DEFAULT 0,
  imported_file TEXT,
  notes TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_pos_reports_day ON pos_reports(report_day);

CREATE TABLE pos_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pos_report_id INTEGER NOT NULL REFERENCES pos_reports(id) ON DELETE CASCADE,
  transaction_number TEXT,
  day TEXT NOT NULL,
  time_minutes INTEGER,                    -- gün içi dakika; dosyada saat yoksa NULL
  amount INTEGER NOT NULL,                 -- iade ise negatif
  method_group TEXT CHECK (method_group IN ('cash','card','other')),
  raw_method TEXT,
  fingerprint TEXT NOT NULL UNIQUE         -- mükerrer içe aktarmayı engeller
);
CREATE INDEX idx_pos_tx_day ON pos_transactions(day);
CREATE INDEX idx_pos_tx_report ON pos_transactions(pos_report_id);

CREATE TABLE reconciliation_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  pos_transaction_id INTEGER UNIQUE REFERENCES pos_transactions(id) ON DELETE CASCADE,
  unit_key TEXT UNIQUE,                    -- uygulama tarafı: 'sale:12:card' | 'sale:12:card#2' | 'sale:12:all' | 'return:3:cash' | 'cancel:5:card'
  sale_id INTEGER REFERENCES sales(id),
  match_status TEXT NOT NULL CHECK (match_status IN
    ('matched','amount_diff','missing_in_app','missing_in_pos','manual_review')),
  amount_difference INTEGER NOT NULL DEFAULT 0, -- POS - uygulama
  is_confirmed INTEGER NOT NULL DEFAULT 0,
  candidates TEXT,                         -- önerilen unit_key listesi (JSON)
  reason TEXT,
  notes TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_reconciliation_day ON reconciliation_records(day);

CREATE TABLE reconciliation_days (
  day TEXT PRIMARY KEY,
  difference_reason TEXT,
  notes TEXT,
  updated_at INTEGER NOT NULL
);

-- Bütün finansal raporlar bu iki görünümden hesaplanır. İptal ve iade, asıl
-- satışı değiştirmez; gerçekleştiği güne ters işaretli satır olarak yazılır.
CREATE VIEW sale_facts AS
  SELECT 'sale' AS kind, s.sale_day AS day, s.sale_at AS at, s.id AS sale_id, s.id AS ref_id,
         i.product_id, i.quantity, i.total_price AS revenue, i.discount_amount AS discount,
         i.cost_total AS cost, i.vat_rate
    FROM sale_items i JOIN sales s ON s.id = i.sale_id
  UNION ALL
  SELECT 'cancel', s.cancelled_day, s.cancelled_at, s.id, s.id,
         i.product_id, -i.quantity, -i.total_price, -i.discount_amount, -i.cost_total, i.vat_rate
    FROM sale_items i JOIN sales s ON s.id = i.sale_id
   WHERE s.status = 'cancelled'
  UNION ALL
  SELECT 'return', r.return_day, r.created_at, r.sale_id, r.id,
         i.product_id, -ri.quantity, -ri.amount, -ri.discount_amount,
         CASE WHEN ri.restockable = 1 THEN -ri.cost_total ELSE 0 END, i.vat_rate
    FROM sale_return_items ri
    JOIN sale_returns r ON r.id = ri.return_id
    JOIN sale_items i ON i.id = ri.sale_item_id;

CREATE VIEW payment_facts AS
  SELECT 'sale' AS kind, s.sale_day AS day, s.sale_at AS at, s.id AS sale_id, s.id AS ref_id,
         p.payment_method, p.amount, p.payment_reference
    FROM sale_payments p JOIN sales s ON s.id = p.sale_id
  UNION ALL
  SELECT 'cancel', s.cancelled_day, s.cancelled_at, s.id, s.id, p.payment_method, -p.amount, p.payment_reference
    FROM sale_payments p JOIN sales s ON s.id = p.sale_id
   WHERE s.status = 'cancelled'
  UNION ALL
  SELECT 'return', r.return_day, r.created_at, r.sale_id, r.id, r.refund_method, -r.total_amount, NULL
    FROM sale_returns r WHERE r.total_amount > 0;
`;


/*
 * Faz 5: şubeler, parti/SKT izlenebilirliği, bildirim kaydı.
 * Şubeler silinmez, pasife alınır; bu yüzden ALTER ile eklenen branch_id alanlarında yabancı anahtar yoktur
 * (SQLite, sıfırdan farklı varsayılanla REFERENCES eklemeye izin vermez).
 */
const V2 = `
CREATE TABLE branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'branch' CHECK (kind IN ('branch','warehouse')),
  address TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
INSERT INTO branches (id, name, created_at) VALUES (1, 'Merkez', CAST(strftime('%s','now') AS INTEGER) * 1000);

-- Şube stoku. products.stock_quantity bütün şubelerin toplamıdır.
CREATE TABLE product_stock (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  quantity INTEGER NOT NULL,
  PRIMARY KEY (product_id, branch_id)
) WITHOUT ROWID;
CREATE INDEX idx_product_stock_branch ON product_stock(branch_id);
-- Hiç stok görmemiş ürüne satır açılmaz: sıfır satırı "bu şubede vardı, bitti" demektir.
INSERT INTO product_stock (product_id, branch_id, quantity) SELECT id, 1, stock_quantity FROM products p
  WHERE EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = p.id);

ALTER TABLE products ADD COLUMN track_expiry INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN expiry_alert_days INTEGER;   -- NULL: ayarlardaki genel süre

DROP TRIGGER stock_movements_no_update;
ALTER TABLE stock_movements ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE stock_movements ADD COLUMN branch_stock_after INTEGER NOT NULL DEFAULT 0;
UPDATE stock_movements SET branch_stock_after = stock_after;
CREATE TRIGGER stock_movements_no_update BEFORE UPDATE ON stock_movements
  BEGIN SELECT RAISE(ABORT, 'Stok hareketi değiştirilemez'); END;
CREATE INDEX idx_movements_branch ON stock_movements(branch_id, day);

ALTER TABLE product_batches ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE product_batches ADD COLUMN origin_id INTEGER;    -- transfer/bölme/iade: ilk partinin kimliği (FIFO sırası)
CREATE INDEX idx_batches_expiry ON product_batches(expiry_date) WHERE remaining > 0 AND expiry_date IS NOT NULL;
-- Hangi çıkış hangi partiden karşılandı (iade ve iptalde SKT/lot geri gelir)
CREATE TABLE movement_batches (
  movement_id INTEGER NOT NULL REFERENCES stock_movements(id),
  batch_id INTEGER NOT NULL REFERENCES product_batches(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (movement_id, batch_id)
) WITHOUT ROWID;

CREATE TABLE stock_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_branch_id INTEGER NOT NULL REFERENCES branches(id),
  to_branch_id INTEGER NOT NULL REFERENCES branches(id),
  note TEXT,
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (from_branch_id <> to_branch_id)
);
CREATE TABLE stock_transfer_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transfer_id INTEGER NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  cost_total INTEGER NOT NULL
);
CREATE INDEX idx_transfer_items_transfer ON stock_transfer_items(transfer_id);

ALTER TABLE purchases ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE purchase_items ADD COLUMN batch_number TEXT;
ALTER TABLE purchase_items ADD COLUMN expiry_date TEXT;
ALTER TABLE sales ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE sale_returns ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE stock_counts ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1;
CREATE INDEX idx_sales_branch_day ON sales(branch_id, sale_day);

ALTER TABLE day_closings RENAME TO day_closings_v1;
CREATE TABLE day_closings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  branch_id INTEGER NOT NULL DEFAULT 0,    -- 0: bütün şubeler
  revision INTEGER NOT NULL,
  time_zone TEXT NOT NULL,
  range_start INTEGER NOT NULL,
  range_end INTEGER NOT NULL,
  payload TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (day, branch_id, revision)
);
INSERT INTO day_closings (id, day, branch_id, revision, time_zone, range_start, range_end, payload, note, created_at)
  SELECT id, day, 0, revision, time_zone, range_start, range_end, payload, note, created_at FROM day_closings_v1;
DROP TABLE day_closings_v1;

-- Mutabakat gün + şube bazındadır: her şubenin kendi POS cihazı/kasası vardır.
ALTER TABLE pos_reports ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE pos_transactions ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE reconciliation_records ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE reconciliation_days RENAME TO reconciliation_days_v1;
CREATE TABLE reconciliation_days (
  day TEXT NOT NULL,
  branch_id INTEGER NOT NULL DEFAULT 1,
  difference_reason TEXT,
  notes TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, branch_id)
);
INSERT INTO reconciliation_days (day, branch_id, difference_reason, notes, updated_at)
  SELECT day, 1, difference_reason, notes, updated_at FROM reconciliation_days_v1;
DROP TABLE reconciliation_days_v1;

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,         -- aynı olay ikinci kez bildirilmez
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  route TEXT,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  cleared_at INTEGER                       -- listeden kaldırıldı; satır, durum sürerken yeniden bildirilmesin diye kalır
);

DROP VIEW sale_facts;
DROP VIEW payment_facts;
CREATE VIEW sale_facts AS
  SELECT 'sale' AS kind, s.sale_day AS day, s.sale_at AS at, s.id AS sale_id, s.id AS ref_id,
         i.product_id, i.quantity, i.total_price AS revenue, i.discount_amount AS discount,
         i.cost_total AS cost, i.vat_rate, s.branch_id
    FROM sale_items i JOIN sales s ON s.id = i.sale_id
  UNION ALL
  SELECT 'cancel', s.cancelled_day, s.cancelled_at, s.id, s.id,
         i.product_id, -i.quantity, -i.total_price, -i.discount_amount, -i.cost_total, i.vat_rate, s.branch_id
    FROM sale_items i JOIN sales s ON s.id = i.sale_id
   WHERE s.status = 'cancelled'
  UNION ALL
  SELECT 'return', r.return_day, r.created_at, r.sale_id, r.id,
         i.product_id, -ri.quantity, -ri.amount, -ri.discount_amount,
         CASE WHEN ri.restockable = 1 THEN -ri.cost_total ELSE 0 END, i.vat_rate, r.branch_id
    FROM sale_return_items ri
    JOIN sale_returns r ON r.id = ri.return_id
    JOIN sale_items i ON i.id = ri.sale_item_id;

CREATE VIEW payment_facts AS
  SELECT 'sale' AS kind, s.sale_day AS day, s.sale_at AS at, s.id AS sale_id, s.id AS ref_id,
         p.payment_method, p.amount, p.payment_reference, s.branch_id
    FROM sale_payments p JOIN sales s ON s.id = p.sale_id
  UNION ALL
  SELECT 'cancel', s.cancelled_day, s.cancelled_at, s.id, s.id, p.payment_method, -p.amount, p.payment_reference, s.branch_id
    FROM sale_payments p JOIN sales s ON s.id = p.sale_id
   WHERE s.status = 'cancelled'
  UNION ALL
  SELECT 'return', r.return_day, r.created_at, r.sale_id, r.id, r.refund_method, -r.total_amount, NULL, r.branch_id
    FROM sale_returns r WHERE r.total_amount > 0;
`;

/*
 * Veresiye defteri. Veresiye satış ayrı bir kayıt değildir: satışın 'credit' yöntemli ödeme satırıdır.
 * Başka tabloların bağlı olduğu tablolar yeniden kurulmaz; yabancı anahtar açıkken eskisini kaldırmak bağlı satırları da siler.
 */
const V3 = `
CREATE TABLE customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  search_name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  note TEXT,
  credit_limit INTEGER CHECK (credit_limit IS NULL OR credit_limit >= 0),
  promised_day TEXT,                       -- ödeme sözü
  is_active INTEGER NOT NULL DEFAULT 1,
  anonymized_at INTEGER,                   -- kişisel bilgileri silindi
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

ALTER TABLE sales ADD COLUMN customer_id INTEGER REFERENCES customers(id);
CREATE INDEX idx_sales_customer ON sales(customer_id) WHERE customer_id IS NOT NULL;
-- İadenin borçtan düşülen kısmı; kalanı refund_method ile geri verilmiştir.
ALTER TABLE sale_returns ADD COLUMN credit_amount INTEGER NOT NULL DEFAULT 0 CHECK (credit_amount >= 0 AND credit_amount <= total_amount);

-- Satış dışındaki veresiye kayıtları. Silinmez, iptal edilir; iptal kendi gününe ters kayıt olarak yansır.
CREATE TABLE customer_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  kind TEXT NOT NULL CHECK (kind IN ('collection','opening','correction','payback')),
  amount INTEGER NOT NULL,                 -- borca etkisi: tahsilat eksi; devir ve para iadesi artı
  payment_method TEXT CHECK (payment_method IN ('cash','credit_card','debit_card','transfer','other')),
  payment_reference TEXT,
  note TEXT,
  branch_id INTEGER NOT NULL DEFAULT 1,
  day TEXT NOT NULL,
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  cancelled_day TEXT,
  cancelled_at INTEGER,
  cancel_reason TEXT,
  CHECK (CASE kind WHEN 'collection' THEN amount < 0 WHEN 'correction' THEN amount <> 0 ELSE amount > 0 END),
  CHECK ((kind IN ('collection','payback')) = (payment_method IS NOT NULL)),
  CHECK ((cancelled_day IS NULL) = (cancelled_at IS NULL))
);
CREATE INDEX idx_customer_entries_customer ON customer_entries(customer_id);
CREATE INDEX idx_customer_entries_day ON customer_entries(day);
CREATE INDEX idx_customer_entries_cancelled ON customer_entries(cancelled_day) WHERE cancelled_day IS NOT NULL;
CREATE TRIGGER customer_entries_no_update BEFORE UPDATE OF customer_id, kind, amount, payment_method, branch_id, day, at, created_at ON customer_entries
  BEGIN SELECT RAISE(ABORT, 'Veresiye kaydı değiştirilemez'); END;
CREATE TRIGGER customer_entries_no_delete BEFORE DELETE ON customer_entries
  BEGIN SELECT RAISE(ABORT, 'Veresiye kaydı silinemez'); END;

DROP VIEW payment_facts;
ALTER TABLE sale_payments RENAME TO sale_payments_v2;
CREATE TABLE sale_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','credit_card','debit_card','transfer','other','credit')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  payment_reference TEXT
);
INSERT INTO sale_payments (id, sale_id, payment_method, amount, payment_reference)
  SELECT id, sale_id, payment_method, amount, payment_reference FROM sale_payments_v2;
DROP TABLE sale_payments_v2;
CREATE INDEX idx_sale_payments_sale ON sale_payments(sale_id);
CREATE UNIQUE INDEX idx_sale_payments_credit ON sale_payments(sale_id) WHERE payment_method = 'credit';

CREATE VIEW payment_facts AS
  SELECT 'sale' AS kind, s.sale_day AS day, s.sale_at AS at, s.id AS sale_id, s.id AS ref_id,
         p.payment_method, p.amount, p.payment_reference, s.branch_id
    FROM sale_payments p JOIN sales s ON s.id = p.sale_id
  UNION ALL
  SELECT 'cancel', s.cancelled_day, s.cancelled_at, s.id, s.id, p.payment_method, -p.amount, p.payment_reference, s.branch_id
    FROM sale_payments p JOIN sales s ON s.id = p.sale_id
   WHERE s.status = 'cancelled'
  UNION ALL
  SELECT 'return', r.return_day, r.created_at, r.sale_id, r.id, r.refund_method, r.credit_amount - r.total_amount, NULL, r.branch_id
    FROM sale_returns r WHERE r.total_amount > r.credit_amount
  UNION ALL
  SELECT 'return', r.return_day, r.created_at, r.sale_id, r.id, 'credit', -r.credit_amount, NULL, r.branch_id
    FROM sale_returns r WHERE r.credit_amount > 0;

-- Müşteri bakiyesinin tek kaynağı: artı tutar borcu büyütür. Yöntemi olan satırlarda kasaya giren para -amount'tur.
-- source + origin_id bir kaydı iptali ve iadesiyle birlikte toplar; seq aynı andaki kaydı iptalinden önce sıralar.
CREATE VIEW customer_facts AS
  SELECT s.customer_id, 'sale' AS kind, 'sale' AS source, s.id AS origin_id, s.id AS ref_id, s.sale_day AS day, s.sale_at AS at, 0 AS seq,
         p.amount, NULL AS payment_method, NULL AS payment_reference, s.branch_id
    FROM sale_payments p JOIN sales s ON s.id = p.sale_id WHERE p.payment_method = 'credit'
  UNION ALL
  SELECT s.customer_id, 'cancel', 'sale', s.id, s.id, s.cancelled_day, s.cancelled_at, 1, -p.amount, NULL, NULL, s.branch_id
    FROM sale_payments p JOIN sales s ON s.id = p.sale_id WHERE p.payment_method = 'credit' AND s.status = 'cancelled'
  UNION ALL
  SELECT s.customer_id, 'return', 'sale', s.id, r.id, r.return_day, r.created_at, 1, -r.credit_amount, NULL, NULL, r.branch_id
    FROM sale_returns r JOIN sales s ON s.id = r.sale_id WHERE r.credit_amount > 0
  UNION ALL
  SELECT e.customer_id, e.kind, 'entry', e.id, e.id, e.day, e.at, 0, e.amount, e.payment_method, e.payment_reference, e.branch_id
    FROM customer_entries e
  UNION ALL
  SELECT e.customer_id, e.kind || '_cancel', 'entry', e.id, e.id, e.cancelled_day, e.cancelled_at, 1, -e.amount, e.payment_method, e.payment_reference, e.branch_id
    FROM customer_entries e WHERE e.cancelled_day IS NOT NULL;

-- Kasaya ve POS'a giren çıkan her şey: satış ödemeleri, tahsilatlar ve müşteriye geri verilen para (artı tutar: para girişi).
-- 'credit' satırları para değildir; yalnızca veresiyeyi listeleyen kasa raporuyla karşılaştırılır.
CREATE VIEW till_facts AS
  SELECT kind, day, at, sale_id, ref_id, NULL AS customer_id, payment_method, amount, payment_reference, branch_id FROM payment_facts
  UNION ALL
  SELECT kind, day, at, NULL, id, customer_id, payment_method, -amount, payment_reference, branch_id
    FROM customer_entries WHERE payment_method IS NOT NULL
  UNION ALL
  SELECT kind || '_cancel', cancelled_day, cancelled_at, NULL, id, customer_id, payment_method, amount, payment_reference, branch_id
    FROM customer_entries WHERE payment_method IS NOT NULL AND cancelled_day IS NOT NULL;

-- Kasa raporunun 'veresiye' satırları: grubu 'other' kalır, rapor toplamında ayrı durur. Önceki raporlar 'other' içinde saymıştır.
ALTER TABLE pos_reports ADD COLUMN credit_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pos_transactions ADD COLUMN is_credit INTEGER NOT NULL DEFAULT 0;
`;

const MIGRATIONS = [V1, V2, V3];
export const SCHEMA_VERSION = MIGRATIONS.length;
/** Güncel şemadaki tablo ve görünümler. Bir sürüm tablo kaldırırsa burada ayıklanmalıdır. */
export const SCHEMA_OBJECTS = [...MIGRATIONS.join('\n').matchAll(/CREATE (?:TABLE|VIEW) (\w+)/g)].map((m) => m[1]);

/** `target` yalnızca eski sürümden yükseltmeyi sınayan testlerde verilir. */
export async function migrate(raw: RawDriver, target = SCHEMA_VERSION): Promise<void> {
  await raw.exec('PRAGMA foreign_keys = ON');
  const [{ user_version: current }] = await raw.all<{ user_version: number }>('PRAGMA user_version', []);
  if (current > SCHEMA_VERSION) {
    throw new Error('Veritabanı bu uygulamadan daha yeni bir sürüme ait. Lütfen uygulamayı güncelleyin.');
  }
  for (let v = current; v < target; v++) {
    await raw.exec('BEGIN IMMEDIATE');
    try {
      await raw.exec(MIGRATIONS[v]);
      await raw.exec(`PRAGMA user_version = ${v + 1}`);
      await raw.exec('COMMIT');
    } catch (error) {
      await raw.exec('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }
}
