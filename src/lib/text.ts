const MAP: Record<string, string> = { ı: 'i', İ: 'i', I: 'i', ş: 's', Ş: 's', ğ: 'g', Ğ: 'g', ü: 'u', Ü: 'u', ö: 'o', Ö: 'o', ç: 'c', Ç: 'c' };

/** Türkçe karakterden bağımsız arama anahtarı: "Çikolata IŞIL" -> "cikolata isil" */
export const searchKey = (text: string): string =>
  text
    .replace(/[ıİIşŞğĞüÜöÖçÇ]/g, (c) => MAP[c])
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

export const likePattern = (text: string): string => `%${text.replace(/[\\%_]/g, '\\$&')}%`;
export const blankToNull = (text?: string | null): string | null => text?.trim() || null;
