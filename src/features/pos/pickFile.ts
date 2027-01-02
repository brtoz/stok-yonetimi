import { pickFile } from '@/lib/pickFile';
import { readTables, type TableFile } from '@/lib/tableFile';

export interface PickedFile extends TableFile { name: string }

/** Dosya seçtirir ve okur; vazgeçilirse null. */
export async function pickReportFile(): Promise<PickedFile | null> {
  const file = await pickFile();
  return file && { name: file.name, ...readTables(file.bytes) };
}
