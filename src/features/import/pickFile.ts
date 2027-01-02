import { pickFile } from '@/lib/pickFile';
import type { Job } from '@/lib/steps';

import { readProductFile, type ImportFile } from './read';

export interface PickedImport extends ImportFile { name: string }

/** Dosya seçtirir ve okur; vazgeçilirse null. */
export async function pickProductFile(job?: Job): Promise<PickedImport | null> {
  const file = await pickFile();
  return file && { name: file.name, ...(await readProductFile(file.bytes, job)) };
}
