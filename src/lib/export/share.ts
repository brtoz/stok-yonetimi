import { Directory, File, Paths } from 'expo-file-system';
import { printToFileAsync } from 'expo-print';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { Platform } from 'react-native';

import { AppError } from '@/lib/errors';

import { toCsv } from './csv';
import { toHtml } from './pdf';
import type { ExportDoc } from './types';
import { toXlsx } from './xlsxWrite';

export type ExportFormat = 'pdf' | 'xlsx' | 'csv';
const TYPES: Record<ExportFormat, { mimeType: string; UTI: string }> = {
  pdf: { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' },
  xlsx: { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', UTI: 'org.openxmlformats.spreadsheetml.sheet' },
  csv: { mimeType: 'text/csv', UTI: 'public.comma-separated-values-text' },
};

/** Raporu dosyaya yazıp paylaşım menüsünü açar. Webde dosya indirilir; PDF için yazdırma penceresi açılır. */
export async function exportReport(doc: ExportDoc, format: ExportFormat): Promise<void> {
  const name = `${doc.fileName}.${format}`;
  if (Platform.OS === 'web') {
    if (format === 'pdf') return printOnWeb(toHtml(doc));
    return downloadOnWeb(format === 'csv' ? toCsv(doc) : toXlsx(doc), name, TYPES[format].mimeType);
  }
  if (!(await isAvailableAsync())) throw new AppError('Bu cihazda dosya paylaşımı kullanılamıyor.');
  const directory = new Directory(Paths.cache, 'exports');
  if (!directory.exists) directory.create({ intermediates: true });
  removeOld(directory);
  const file = new File(directory, name);
  if (file.exists) file.delete();
  if (format === 'pdf') {
    const { uri } = await printToFileAsync({ html: toHtml(doc), width: 595, height: 842, margins: { top: 32, bottom: 32, left: 28, right: 28 } });
    await new File(uri).move(file);
  } else {
    file.create();
    await file.write(format === 'csv' ? toCsv(doc) : toXlsx(doc));
  }
  await shareAsync(file.uri, { ...TYPES[format], dialogTitle: doc.title });
}

/** Paylaşılan uygulama dosyayı hâlâ okuyor olabilir; yalnızca bir günden eskiler silinir. */
function removeOld(directory: Directory): void {
  for (const entry of directory.list()) {
    if (entry instanceof File && Date.now() - (entry.lastModified ?? Date.now()) > 864e5) entry.delete();
  }
}

function downloadOnWeb(content: string | Uint8Array, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content as BlobPart], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function printOnWeb(html: string): void {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
  frame.srcdoc = html;
  frame.onload = () => {
    const view = frame.contentWindow;
    if (!view) return;
    view.onafterprint = () => frame.remove();
    view.focus();
    view.print();
  };
  document.body.appendChild(frame);
}
