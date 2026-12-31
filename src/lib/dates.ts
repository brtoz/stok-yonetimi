/** Yerel gün: 'YYYY-MM-DD'. Alfabetik sıralama = tarih sıralaması. */
export type Day = string;
export interface DayRange {
  from: Day;
  to: Day;
}

const pad = (n: number) => String(n).padStart(2, '0');

export const toDay = (value: Date | number = Date.now()): Day => {
  const d = new Date(value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const fromDay = (day: Day): Date => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
};
export const isDay = (text: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(text) && toDay(fromDay(text)) === text;
export const addDays = (day: Day, count: number): Day => {
  const d = fromDay(day);
  d.setDate(d.getDate() + count);
  return toDay(d);
};
/** Yerel günün [başlangıç, bitiş) epoch sınırları. */
export const dayBounds = (day: Day) => ({ start: fromDay(day).getTime(), end: fromDay(addDays(day, 1)).getTime() });

export const startOfWeek = (day: Day): Day => addDays(day, -((fromDay(day).getDay() + 6) % 7));
export const startOfMonth = (day: Day): Day => `${day.slice(0, 7)}-01`;
export const endOfMonth = (day: Day): Day => {
  const d = fromDay(day);
  return toDay(new Date(d.getFullYear(), d.getMonth() + 1, 0));
};

export type Period = 'day' | 'week' | 'month' | 'year';
export function periodRange(period: Period, anchor: Day = toDay()): DayRange {
  if (period === 'day') return { from: anchor, to: anchor };
  if (period === 'week') return { from: startOfWeek(anchor), to: addDays(startOfWeek(anchor), 6) };
  if (period === 'month') return { from: startOfMonth(anchor), to: endOfMonth(anchor) };
  return { from: `${anchor.slice(0, 4)}-01-01`, to: `${anchor.slice(0, 4)}-12-31` };
}

const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
export const monthName = (index: number) => MONTHS[index];
export const formatDay = (day: Day): string => {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
export const formatDayShort = (day: Day): string => `${day.slice(8)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
export const formatRange = ({ from, to }: DayRange): string =>
  from === to ? formatDay(from) : `${formatDayShort(from)} – ${formatDayShort(to)}`;
export const formatTime = (at: number): string => {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const formatDateTime = (at: number): string => `${formatDayShort(toDay(at))} ${formatTime(at)}`;

export function timeZoneLabel(at: number = Date.now()): string {
  const minutes = -new Date(at).getTimezoneOffset();
  const offset = `UTC${minutes < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`;
  let zone: string | undefined;
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    // Intl desteklenmiyorsa ofset yeterli
  }
  return zone ? `${zone} (${offset})` : offset;
}
