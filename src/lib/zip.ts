import { inflateSync, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

import { AppError } from './errors';

/*
 * Yüzlerce ürün fotoğrafı içeren arşivi belleğe bütünüyle almamak için dosya
 * parça parça yazılır ve dizinden (central directory) konumla okunur.
 */

const CHUNK = 512 * 1024;

export function zipWriter(write: (bytes: Uint8Array) => Promise<void>) {
  const pending: Uint8Array[] = [];
  let failure: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    else if (chunk.length) pending.push(chunk);
  });
  const flush = async () => {
    if (failure) throw failure;
    for (const chunk of pending.splice(0)) await write(chunk);
  };
  return {
    async add(name: string, bytes: Uint8Array, compress = false) {
      const entry = compress ? new ZipDeflate(name, { level: 4 }) : new ZipPassThrough(name);
      zip.add(entry);
      let offset = 0;
      do {
        entry.push(bytes.slice(offset, offset + CHUNK), offset + CHUNK >= bytes.length);
        offset += CHUNK;
        await flush();
      } while (offset < bytes.length);
    },
    async finish() {
      zip.end();
      await flush();
    },
  };
}

export type ReadAt = (offset: number, length: number) => Promise<Uint8Array>;
export interface ZipEntry { name: string; method: number; crc: number; compressedSize: number; size: number; offset: number }

const damaged = () => new AppError('Dosya bozuk ya da eksik.', 'bad_zip');
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

async function readExactly(read: ReadAt, offset: number, length: number): Promise<Uint8Array> {
  const bytes = await read(offset, length);
  if (bytes.length !== length) throw damaged();
  return bytes;
}

export async function readZipEntries(read: ReadAt, fileSize: number): Promise<ZipEntry[]> {
  const tailLength = Math.min(fileSize, 65_557);
  if (tailLength < 22) throw new AppError('Seçilen dosya bir zip dosyası değil.', 'bad_zip');
  const tail = await readExactly(read, fileSize - tailLength, tailLength);
  const tailView = viewOf(tail);
  let end = tailLength - 22;
  while (end >= 0 && tailView.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new AppError('Seçilen dosya bir zip dosyası değil.', 'bad_zip');

  const count = tailView.getUint16(end + 10, true);
  const length = tailView.getUint32(end + 12, true);
  const start = tailView.getUint32(end + 16, true);
  if (start + length > fileSize) throw damaged();
  const directory = await readExactly(read, start, length);
  const view = viewOf(directory);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > length || view.getUint32(at, true) !== 0x02014b50) throw damaged();
    const nameLength = view.getUint16(at + 28, true);
    entries.push({
      name: decoder.decode(directory.subarray(at + 46, at + 46 + nameLength)),
      method: view.getUint16(at + 10, true),
      crc: view.getUint32(at + 16, true),
      compressedSize: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

export async function readZipEntry(read: ReadAt, entry: ZipEntry): Promise<Uint8Array> {
  const header = viewOf(await readExactly(read, entry.offset, 30));
  if (header.getUint32(0, true) !== 0x04034b50) throw damaged();
  const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const data = await readExactly(read, start, entry.compressedSize);
  let bytes: Uint8Array;
  if (entry.method === 0) bytes = data;
  else if (entry.method === 8) {
    try {
      bytes = inflateSync(data, { out: new Uint8Array(entry.size) });
    } catch {
      throw damaged();
    }
  } else throw new AppError('Zip dosyasının sıkıştırma yöntemi desteklenmiyor.', 'bad_zip');
  if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw damaged();
  return bytes;
}

const CRC_TABLE = Int32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  return c;
});
function crc32(bytes: Uint8Array): number {
  let c = -1;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
