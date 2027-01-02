import { toDay } from '@/lib/dates';
import { shareXlsx } from '@/lib/export/share';
import { useAction } from '@/ui';

import { rejectedFile, templateFile } from './files';
import type { ImportPlan, ImportOptions } from './plan';
import type { Layout } from './read';
import { exportProductList } from './service';
import type { Table } from '@/lib/xlsxRead';

/** Ekranın bekleme göstergesi, tek parça süren dosya hazırlığından önce çizilsin. */
const paint = () => new Promise((resolve) => setTimeout(resolve, 50));

export function useProductFiles() {
  const { busy, run } = useAction();
  return {
    busy,
    shareList: () => void run(async (db) => {
      await paint();
      await shareXlsx(await exportProductList(db), `urun-listesi-${toDay()}`, 'Ürün listesi');
    }),
    shareTemplate: () => void run(() => shareXlsx(templateFile(), 'urun-aktarim-sablonu', 'Ürün aktarım şablonu')),
    shareRejected: (plan: ImportPlan, table: Table, layout: Layout, options: ImportOptions) => void run(async () => {
      await paint();
      const bytes = rejectedFile(plan, table, layout, options);
      if (bytes) await shareXlsx(bytes, `aktarilmayan-urunler-${toDay()}`, 'Aktarılmayan ürünler');
    }),
  };
}
