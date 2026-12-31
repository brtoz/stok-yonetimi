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

export function errorMessage(error: unknown): string {
  if (error instanceof AppError) return error.message;
  console.error(error);
  return 'Beklenmeyen bir hata oluştu. Lütfen tekrar deneyin.';
}
