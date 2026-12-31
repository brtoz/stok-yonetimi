import { formatDay } from '@/lib/dates';
import { daysUntil, expiryStatus, type Batch, type ExpiryStatus } from '@/services/batches';
import type { Tone } from '@/theme';
import { confirm } from '@/ui/feedback';

export const EXPIRY_TONES: Record<ExpiryStatus, Tone> = { expired: 'danger', today: 'warning', soon: 'warning', ok: 'success' };

export const daysLabel = (days: number): string =>
  days < 0 ? `${-days} gün geçti` : days === 0 ? 'Bugün son gün' : days === 1 ? 'Yarın son gün' : `${days} gün kaldı`;
export const expiryBadge = (expiry: string, alertDays: number): { label: string; tone: Tone } =>
  ({ label: daysLabel(daysUntil(expiry)), tone: EXPIRY_TONES[expiryStatus(expiry, alertDays)] });

export const batchTitle = (b: Pick<Batch, 'expiry_date'>): string => (b.expiry_date ? formatDay(b.expiry_date) : 'SKT girilmemiş');
export const hasBatchInfo = (b: Pick<Batch, 'expiry_date' | 'batch_number'>): boolean => !!(b.expiry_date || b.batch_number);

/** SKT takibi açık ürünler tarihsiz kaydedilecekse uyarır; kayda engel olmaz. */
export async function confirmMissingExpiry(names: string[]): Promise<boolean> {
  const list = [...new Set(names)];
  if (!list.length) return true;
  const shown = list.slice(0, 3).join(', ') + (list.length > 3 ? ` ve ${list.length - 3} ürün daha` : '');
  return confirm({
    title: 'Son kullanma tarihi girilmedi', message: `${shown} için tarih yok. Böyle kaydederseniz SKT uyarısı verilmez; tarihi sonra ürün detayından ekleyebilirsiniz.`,
    confirmLabel: 'Yine de kaydet', cancelLabel: 'Tarih gir',
  });
}
