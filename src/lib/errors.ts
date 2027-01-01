/** Kullanıcıya olduğu gibi gösterilebilecek iş kuralı hatası. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly code: string = 'invalid',
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

const textOf = (error: unknown) => (error instanceof Error ? `${error.message} ${String(error.cause ?? '')}` : String(error));
/** SQLITE_FULL (13), Android'de ENOSPC ve dosya arayüzünün aynı anlama gelen iletileri */
export const isDiskFull = (error: unknown): boolean =>
  /SQLITE_FULL|Error code 13\b|database or disk is full|ENOSPC|No space left on device|out of space|not enough (?:disk |storage )?space/i.test(textOf(error));
/** SQLITE_CORRUPT (11) ve SQLITE_NOTADB (26) */
export const isCorrupt = (error: unknown): boolean => /SQLITE_(?:CORRUPT|NOTADB)|Error code (?:11|26)\b|malformed|not a database/i.test(textOf(error));

export const DISK_FULL_MESSAGE = 'Telefonun depolaması dolu, işlem tamamlanamadı. Fotoğraf, video ya da kullanmadığınız uygulamaları silip yer açın, sonra tekrar deneyin.';

export function errorMessage(error: unknown): string {
  if (error instanceof AppError) return error.message;
  if (isDiskFull(error)) return DISK_FULL_MESSAGE;
  console.error(error);
  return 'Beklenmeyen bir hata oluştu. Lütfen tekrar deneyin.';
}
