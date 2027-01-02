import { periodRange, type DayRange, type Period } from '@/lib/dates';
import type { Tone } from '@/theme';
import type { IconName } from '@/ui';

export const REPORT_TYPES = ['daily', 'weekly', 'monthly', 'yearly', 'products', 'categories', 'profit', 'purchases', 'stock', 'returns', 'pos', 'branches', 'expiry', 'receivables'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];
export const isReportType = (value: unknown): value is ReportType => REPORT_TYPES.includes(value as ReportType);

export const REPORTS: Record<ReportType, { title: string; description: string; icon: IconName; tone?: Tone; period: Period }> = {
  daily: { title: 'Günlük satış raporu', description: 'Seçilen günün cirosu, ödemeleri ve ürünleri', icon: 'today-outline', period: 'day' },
  weekly: { title: 'Haftalık satış raporu', description: 'Pazartesiden pazara, gün gün', icon: 'calendar-outline', period: 'week' },
  monthly: { title: 'Aylık satış raporu', description: 'Ay içindeki günlük ciro', icon: 'calendar-number-outline', period: 'month' },
  yearly: { title: 'Yıllık satış raporu', description: 'Aylara göre ciro ve kâr', icon: 'bar-chart-outline', period: 'year' },
  products: { title: 'Ürün bazlı satış raporu', description: 'En çok ve en az satılan ürünler', icon: 'pricetags-outline', period: 'month' },
  categories: { title: 'Kategori bazlı satış raporu', description: 'Satışın kategori ve gruplara dağılımı', icon: 'pie-chart-outline', period: 'month' },
  profit: { title: 'Kâr analizi', description: 'Brüt kâr, marj ve kâr değişimi', icon: 'trending-up-outline', tone: 'success', period: 'month' },
  purchases: { title: 'Alış raporu', description: 'Alışlar, tedarikçiler ve kalan borç', icon: 'cart-outline', period: 'month' },
  stock: { title: 'Stok raporu', description: 'Stok değeri ve stok değişimi', icon: 'cube-outline', period: 'month' },
  returns: { title: 'İade raporu', description: 'İadeler, nedenleri ve iptaller', icon: 'return-down-back-outline', tone: 'warning', period: 'month' },
  pos: { title: 'POS eşleştirme raporu', description: 'Uygulama ve POS toplamları, farklar', icon: 'card-outline', period: 'month' },
  branches: { title: 'Şube karşılaştırma raporu', description: 'Şubelerin cirosu, kârı ve stok değeri yan yana', icon: 'git-compare-outline', period: 'month' },
  expiry: { title: 'Son kullanma tarihi raporu', description: 'Tarihi geçen ve yaklaşan partiler, risk altındaki maliyet', icon: 'hourglass-outline', tone: 'warning', period: 'day' },
  receivables: { title: 'Veresiye alacak raporu', description: 'Müşterilerin borcu ve borcun yaşı', icon: 'book-outline', period: 'day' },
};
export const REPORT_GROUPS: { title: string; types: ReportType[] }[] = [
  { title: 'Satış', types: ['daily', 'weekly', 'monthly', 'yearly'] },
  { title: 'Analiz', types: ['products', 'categories', 'profit', 'branches'] },
  { title: 'Alış ve stok', types: ['purchases', 'stock', 'expiry'] },
  { title: 'Veresiye', types: ['receivables'] },
  { title: 'Kontrol', types: ['returns', 'pos'] },
];

const SALES: [Period, ReportType][] = [['day', 'daily'], ['week', 'weekly'], ['month', 'monthly'], ['year', 'yearly']];
/** Satış raporunda dönem ekranda değişebildiği için başlık seçilen aralığa göre belirlenir. */
export function reportTitle(type: ReportType, range: DayRange): string {
  if (!SALES.some(([, t]) => t === type)) return REPORTS[type].title;
  const match = SALES.find(([period]) => {
    const full = periodRange(period, range.from);
    return full.from === range.from && full.to === range.to;
  });
  return match ? REPORTS[match[1]].title : 'Satış raporu';
}
