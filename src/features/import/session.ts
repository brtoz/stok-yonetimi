import type { SavedImport } from '@/services/settings';

import type { PickedImport } from './pickFile';
import { DEFAULT_OPTIONS, type ImportOptions, type ImportPlan } from './plan';
import { bestTable, setupFor, type Layout } from './read';
import type { ProductImportResult } from './service';

/** Sihirbazın adımları arasında taşınan seçimler */
export interface ImportSession {
  /** Her seçilen dosyada artar */
  key: number;
  file: PickedImport;
  sheet: number;
  layout: Layout;
  options: ImportOptions;
  /** Sütunlar önceki aktarımdan hatırlandı */
  remembered: boolean;
  saved: SavedImport[];
}
export interface ImportOutcome { result: ProductImportResult; plan: ImportPlan }

export function startSession(file: PickedImport, saved: SavedImport[], key: number, sheet = bestTable(file.tables)): ImportSession {
  const { layout, purchaseVat, saleVat, units, remembered } = setupFor(file.tables[sheet], saved);
  return { key, file, sheet, layout, saved, remembered, options: { ...DEFAULT_OPTIONS, purchaseVat, saleVat, units } };
}
