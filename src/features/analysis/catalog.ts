import type { Tone } from '@/theme';
import type { IconName } from '@/ui';

export const ANALYSIS_TYPES = ['compare', 'abc', 'reorder', 'slow', 'turnover', 'losses', 'busy', 'pairs'] as const;
export type AnalysisType = (typeof ANALYSIS_TYPES)[number];
export const isAnalysisType = (value: unknown): value is AnalysisType => ANALYSIS_TYPES.includes(value as AnalysisType);

/** `ranged` değilse analiz tarih aralığı yerine kendi süre seçimini kullanır. */
export const ANALYSES: Record<AnalysisType, { title: string; description: string; icon: IconName; tone?: Tone; ranged?: boolean }> = {
  compare: { title: 'Dönem karşılaştırması', description: 'Bu dönem ve öncesi, yükselen ve düşen ürünler', icon: 'git-compare-outline', ranged: true },
  abc: { title: 'ABC analizi', description: 'Cironun veya kârın çoğunu getiren ürünler', icon: 'podium-outline', ranged: true },
  busy: { title: 'Yoğun saatler ve günler', description: 'Satışın hangi saat ve günlerde toplandığı', icon: 'time-outline', ranged: true },
  pairs: { title: 'Birlikte satılan ürünler', description: 'Aynı satışta sık görülen ürün çiftleri', icon: 'link-outline', ranged: true },
  reorder: { title: 'Sipariş önerisi', description: 'Stokun kaç gün yeteceği ve önerilen miktar', icon: 'cart-outline', tone: 'success' },
  slow: { title: 'Hareketsiz stok', description: 'Uzun süredir satılmayan ürünler ve bağlı para', icon: 'pause-circle-outline', tone: 'warning' },
  turnover: { title: 'Stok devir hızı', description: 'Stokun kaç kez döndüğü, rafta kalma süresi', icon: 'sync-outline', ranged: true },
  losses: { title: 'Kayıplar', description: 'Fire, sayım eksiği, satılamayan iade, tarihi geçen stok', icon: 'trending-down-outline', tone: 'danger', ranged: true },
};
export const ANALYSIS_GROUPS: { title: string; types: AnalysisType[] }[] = [
  { title: 'Satış', types: ['compare', 'abc', 'busy', 'pairs'] },
  { title: 'Stok', types: ['reorder', 'slow', 'turnover', 'losses'] },
];
