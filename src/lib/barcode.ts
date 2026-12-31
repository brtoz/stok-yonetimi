/**
 * UPC-A, bazı okuyucularda başına 0 eklenmiş EAN-13 olarak döner. İki yazım
 * aynı ürünü göstersin diye 0 ile başlayan 13 hane 12 haneye indirilir.
 */
export function normalizeBarcode(input: string): string {
  const text = input.trim().replace(/[\u0000-\u001f]/g, '');
  const compact = /^[\d\s-]+$/.test(text) ? text.replace(/[\s-]/g, '') : text;
  return /^0\d{12}$/.test(compact) ? compact.slice(1) : compact;
}

/** EAN-8 / UPC-A / EAN-13 kontrol hanesi. Diğer uzunluklar için null. */
export function checkDigitValid(code: string): boolean | null {
  if (!/^(\d{8}|\d{12}|\d{13})$/.test(code)) return null;
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}
