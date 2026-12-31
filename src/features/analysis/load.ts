import type { Db } from '@/db/types';
import { reportBuilder } from '@/features/reports/load';
import { getBranchLabel, unitTotals } from '@/features/reports/queries';
import { sumOf, table, type ReportResult, type ReportTable } from '@/features/reports/types';
import { addDays, formatDayShort, formatRange, toDay, type DayRange } from '@/lib/dates';
import { formatMoney, formatPercent, formatQty } from '@/lib/numbers';
import {
  changeOf, comparePeriods, comparisonRanges, dayCount, getAbc, getBusyTimes, getLosses, getPairs, getReorder, getSlowStock, getTurnover, listDatedBatches,
  LOSS_LABELS, MIN_EVIDENCE_DAYS, MIN_PAIR_COUNT, type AbcClass, type LossKind, type ProductChange, type ReorderRow,
} from '@/services/analysis';
import { getSalesSummary, type Scope } from '@/services/reports';

import { ANALYSES, type AnalysisType } from './catalog';

export interface AnalysisOptions {
  range: DayRange;
  branchId?: number;
  metric: 'revenue' | 'profit';
  /** Sipariş önerisinde satışın ölçüldüğü gün sayısı */
  window: number;
  targetDays: number;
  idleDays: number;
}
export interface AnalysisResult extends ReportResult {
  /** Ekranın başında duran tanım; dışa aktarımda notların ilk satırı */
  definition: string;
}

const NO_SALES = { title: 'Bu dönemde satış yok', message: 'Başka bir dönem seçin ya da yeni bir satış kaydedin.' };
const pad = (n: number) => String(n).padStart(2, '0');
const hourText = (hour: number) => `${pad(hour)}:00–${pad((hour + 1) % 24)}:00`;
const WEEKDAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const count = (n: number) => formatQty(n * 1000);
/** Bir ondalık basamağa yuvarlanmış sayı; `qty` hücresi olarak yazılır. */
const tenth = (value: number) => Math.round(value * 10) * 100;
const signed = (value: number) => `${value > 0 ? '+' : ''}${formatMoney(value)}`;
const signedPercent = (value: number | null) => (value === null ? '—' : `${value > 0 ? '+' : value < 0 ? '-' : ''}${formatPercent(Math.abs(value), Math.abs(value) < 100 ? 1 : 0)}`);
/** Kart etiketi: "Net ciro (+%12,5)"; oran hesaplanamıyorsa yalnız ad */
const withChange = (label: string, change: number | null) => (change === null ? label : `${label} (${signedPercent(change)})`);
const ABC_COLORS: Record<AbcClass, string> = { A: '#16A34A', B: '#315CEB', C: '#9CA3AF' };

export async function loadAnalysis(db: Db, type: AnalysisType, options: AnalysisOptions): Promise<AnalysisResult> {
  const { branchId } = options;
  const today = toDay();
  // Gelmemiş günler ortalamaları düşürmesin.
  const range: Scope = { from: options.range.from, to: options.range.to > today && options.range.from <= today ? today : options.range.to, branchId };
  const build = await reportBuilder(db, ANALYSES[type].title, ANALYSES[type].ranged ? range : { from: today, to: today, branchId });
  const multi = (await getBranchLabel(db)) !== undefined;
  const branchSales = branchId ? ['Yalnızca bu şubenin satışlarına bakılır. Şubeden satış yapılmıyorsa "Tüm şubeler"i seçin.'] : [];

  switch (type) {
    case 'abc': {
      const { metric } = options;
      const name = metric === 'revenue' ? 'ciro' : 'brüt kâr';
      const rows = await getAbc(db, range, metric);
      const classes = (['A', 'B', 'C'] as const).map((c) => {
        const items = rows.filter((r) => r.class === c);
        return { class: c, items, value: sumOf(items, (r) => r.value) };
      });
      const total = sumOf(rows, (r) => r.value);
      const positive = sumOf(rows, (r) => Math.max(0, r.value));
      return {
        definition: `Ürünler ${name === 'ciro' ? 'cirosuna' : 'brüt kârına'} göre büyükten küçüğe sıralanır. Toplamın ilk %80’ini getirenler A, sonraki %15’ini getirenler B, kalanlar C sınıfıdır.`,
        ...build({
          title: `ABC analizi (${name})`,
          stats: [
            { label: metric === 'revenue' ? 'Net ciro' : 'Brüt kâr', type: 'money', value: total, icon: metric === 'revenue' ? 'cash-outline' : 'trending-up-outline' },
            { label: 'A sınıfı ürün', type: 'int', value: classes[0].items.length, icon: 'podium-outline', tone: 'success' },
            { label: 'Satılan ürün çeşidi', type: 'int', value: rows.length },
          ],
          empty: rows.length ? undefined : NO_SALES,
          notes: ['Dönemde satışı olmayan ürünler listede yer almaz.', ...(rows.some((r) => r.value <= 0) ? [`Toplam ${name} katkısı sıfır veya eksi olan ürünler C sınıfına yazılır, paya katılmaz.`] : [])],
          charts: positive > 0 ? [{ kind: 'share', title: 'Sınıfların payı', items: classes.map((c) => ({ key: c.class, label: `${c.class} (${c.items.length} ürün)`, value: c.value, color: ABC_COLORS[c.class] })) }] : [],
          tables: [table({
            title: 'Ürünler',
            items: rows,
            columns: [
              { label: 'Sınıf', type: 'text', get: (r) => r.class, total: 'Toplam' },
              { label: 'Ürün', type: 'text', get: (r) => r.name },
              { label: 'Barkod', type: 'text', get: (r) => r.barcode },
              { label: 'Net satış', type: 'money', get: (r) => r.revenue, total: sumOf(rows, (r) => r.revenue) },
              { label: 'Brüt kâr', type: 'money', get: (r) => r.profit, total: sumOf(rows, (r) => r.profit) },
              { label: 'Pay', type: 'percent', get: (r) => r.share },
              { label: 'Birikimli pay', type: 'percent', get: (r) => r.cumulative },
            ],
            view: (r) => ({
              key: String(r.product_id), title: `${r.class} · ${r.name}`, value: formatMoney(r.value), href: `/product/${r.product_id}`, tone: r.value < 0 ? 'danger' : undefined,
              subtitle: r.share === null ? 'Paya katılmaz' : `Pay ${formatPercent(r.share)} · Birikimli ${formatPercent(r.cumulative)}`,
            }),
          })],
        }),
      };
    }

    case 'reorder': {
      const { window, targetDays } = options;
      const scope: Scope = { from: addDays(today, -window), to: addDays(today, -1), branchId };
      const rows = await getReorder(db, { window, targetDays, branchId });
      const urgency = (r: ReorderRow) => (r.stock <= 0 ? -1 : r.coverDays ?? Infinity);
      const order = rows.filter((r) => r.suggested > 0).sort((a, b) => urgency(a) - urgency(b) || b.cost - a.cost);
      const enough = rows.filter((r) => r.suggested === 0 && r.dailyRate).sort((a, b) => a.coverDays! - b.coverDays!);
      const silent = rows.length - order.length - enough.length;
      const cost = sumOf(order, (r) => r.cost);
      const flags = (r: ReorderRow) => [
        r.sold > 0 && r.availableDays < MIN_EVIDENCE_DAYS ? `yalnız ${r.availableDays} günlük veri` : r.availableDays < window && r.availableDays > 0 ? `${window} günün ${r.availableDays} gününde stokta` : null,
        r.expired ? `tarihi geçmiş ${formatQty(r.expired, r.unit)} sayılmadı` : null,
        r.capped ? 'maksimum stokla sınırlandı' : null,
        r.elsewhere > 0 ? `diğer şubelerde ${formatQty(r.elsewhere, r.unit)}` : null,
      ].filter(Boolean).join(', ');
      const cover = (r: ReorderRow) => (r.stock <= 0 ? 'Stok bitti' : r.coverDays === null ? 'Satış yok, minimumun altında' : r.coverDays === 0 ? '1 günden az yeter' : `Yaklaşık ${count(r.coverDays)} gün yeter`);
      const list = (title: string, items: ReorderRow[], emptyText: string): ReportTable => table({
        title,
        items,
        emptyText,
        columns: [
          { label: 'Ürün', type: 'text', get: (r) => r.name, total: 'Toplam' },
          { label: 'Barkod', type: 'text', get: (r) => r.barcode },
          { label: 'Birim', type: 'text', get: (r) => r.unit },
          { label: 'Satılabilir stok', type: 'qty', get: (r) => r.stock },
          { label: 'Dönemde satılan', type: 'qty', get: (r) => r.sold },
          { label: 'Stokta olduğu gün', type: 'int', get: (r) => r.availableDays },
          { label: 'Günlük satış', type: 'qty', get: (r) => (r.dailyRate === null ? null : Math.round(r.dailyRate / 10) * 10) },
          { label: 'Yeteceği gün', type: 'int', get: (r) => r.coverDays },
          { label: 'Önerilen', type: 'qty', get: (r) => r.suggested },
          { label: 'Tahmini tutar', type: 'money', get: (r) => r.cost, total: sumOf(items, (r) => r.cost) },
          { label: 'Açıklama', type: 'text', get: (r) => flags(r) || null },
        ],
        view: (r) => ({
          key: String(r.id), title: r.name, href: `/product/${r.id}`, value: r.suggested ? formatQty(r.suggested, r.unit) : `${count(r.coverDays ?? 0)} gün`, tone: r.suggested && r.stock <= 0 ? 'danger' : undefined,
          subtitle: `${cover(r)} · Stok ${formatQty(r.stock, r.unit)}${r.dailyRate ? ` · Günde ${formatQty(Math.round(r.dailyRate / 100) * 100) === '0' ? '0,1’den az' : formatQty(Math.round(r.dailyRate / 100) * 100)}` : ''}${flags(r) ? `\n${flags(r)}` : ''}`,
        }),
      });
      return {
        definition: `Son ${window} tam günün satışı, ürünün stokta olduğu gün sayısına bölünür. Öneri, stoku ${targetDays} günlük satışa${branchId ? '' : ' ve minimum stoka'} yetecek düzeye çıkaran miktardır.`,
        ...build({
          range: `Satış: ${formatRange(scope)} · Hedef: ${targetDays} gün`,
          stats: [
            { label: 'Sipariş önerilen ürün', type: 'int', value: order.length, icon: 'cart-outline' },
            { label: 'Tahmini tutar', type: 'money', value: cost, icon: 'cash-outline' },
          ],
          empty: order.length || enough.length ? undefined : { title: 'Öneri için yeterli kayıt yok', message: 'Bugün hesaba katılmaz. Satış yapıldıkça ertesi günden itibaren öneri oluşur.' },
          notes: [
            'Bugün henüz bitmediği için ortalamaya katılmaz. İptal ve iade edilen satışlar düşülür; mevsim, kampanya ve sipariş süresi hesaba katılmaz.',
            'Gün içinde tükenen ürünün gerçek talebi görünenden yüksek olabilir.',
            branchId ? 'Minimum ve maksimum stok işletmenin toplamı için tanımlı olduğundan şube önerisinde kullanılmaz.' : 'Maksimum stok tanımlıysa öneri onu aşmaz.',
            'Tutar, son alış fiyatıyla hesaplanır.',
            ...(silent ? [`${count(silent)} ürün için dönemde net satış olmadığından öneri üretilmedi.`] : []),
            ...branchSales,
          ],
          charts: [],
          tables: [list('Sipariş önerilenler', order, 'Bütün ürünlerin stoku hedef süreye yetiyor.'), list('Stoku yeten ürünler', enough, 'Kayıt yok.')],
        }),
      };
    }

    case 'slow': {
      const { idleDays } = options;
      const { rows, undecided, stockCost } = await getSlowStock(db, { days: idleDays, branchId });
      const cost = sumOf(rows, (r) => r.cost);
      return {
        definition: `Son ${idleDays} gün boyunca stokta olduğu hâlde hiç satılmayan ürünler. Bağlı para, eldeki miktarın ortalama maliyetidir.`,
        ...build({
          range: `Son ${idleDays} gün: ${formatRange({ from: addDays(today, 1 - idleDays), to: today })}`,
          stats: [
            { label: 'Bağlı para (maliyet)', type: 'money', value: cost, icon: 'lock-closed-outline', tone: 'warning' },
            { label: 'Hareketsiz ürün', type: 'int', value: rows.length, icon: 'pause-circle-outline' },
            { label: 'Toplam stok değerindeki payı', type: 'percent', value: stockCost > 0 ? (cost / stockCost) * 100 : null },
          ],
          empty: stockCost || rows.length || undecided ? undefined : { title: 'Stokta ürün yok', message: 'Stok girişi yaptıkça satılmayan ürünler burada görünür.' },
          notes: [
            'İptal edilen satış, satış sayılmaz.',
            ...(undecided ? [`${count(undecided)} ürün de satılmadı, ancak ${idleDays} günün tamamında stokta olmadığı için listeye alınmadı.`] : []),
            ...branchSales,
          ],
          charts: rows.length ? [{ kind: 'share', title: rows.length > 10 ? 'En çok para bağlayanlar (ilk 10)' : 'Bağlı paranın dağılımı', items: rows.slice(0, 10).map((r) => ({ key: String(r.id), label: r.name, value: r.cost, color: '#E58A16' })) }] : [],
          tables: [table({
            title: 'Hareketsiz ürünler',
            items: rows,
            columns: [
              { label: 'Ürün', type: 'text', get: (r) => r.name, total: 'Toplam' },
              { label: 'Barkod', type: 'text', get: (r) => r.barcode },
              { label: 'Stok', type: 'qty', get: (r) => r.stock },
              { label: 'Birim', type: 'text', get: (r) => r.unit },
              { label: 'Son satış', type: 'day', get: (r) => r.lastSale },
              { label: 'Satışsız gün', type: 'int', get: (r) => r.idleDays },
              { label: 'Bağlı para', type: 'money', get: (r) => r.cost, total: cost },
            ],
            emptyText: 'Bu sürede satılmadan kalan ürün yok.',
            view: (r) => ({
              key: String(r.id), title: r.name, value: formatMoney(r.cost), href: `/product/${r.id}`,
              subtitle: `${formatQty(r.stock, r.unit)} · ${r.lastSale ? `Son satış ${formatDayShort(r.lastSale)} (${count(r.idleDays!)} gün önce)` : 'Hiç satılmadı'}`,
            }),
          })],
        }),
      };
    }

    case 'turnover': {
      const days = dayCount(range);
      const { rows, total, averageCost } = await getTurnover(db, range);
      return {
        definition: 'Devir hızı, dönemde satılan miktarın gün sonu stoklarının ortalamasına oranıdır. Stokta kalma süresi, bu hızla bir ürünün rafta geçirdiği ortalama gündür.',
        ...build({
          stats: [
            { label: 'Stok devri (kez)', type: 'qty', value: total.turnover === null ? null : tenth(total.turnover), icon: 'sync-outline' },
            { label: 'Ortalama stokta kalma (gün)', type: 'int', value: total.daysInStock === null ? null : Math.round(total.daysInStock), icon: 'time-outline' },
            { label: 'Ortalama stok değeri', type: 'money', value: averageCost },
            { label: 'Dönem (gün)', type: 'int', value: days },
          ],
          empty: rows.length ? undefined : { title: 'Bu dönemde stok kaydı yok', message: 'Başka bir dönem seçin.' },
          notes: [
            'Geçmiş günlerin stoku, stok hareketleri geri alınarak bulunur. Toplam devir ürünleri güncel ortalama maliyetle ağırlıklandırır.',
            'Dönemde net satışı olmayan ürünün devri hesaplanmaz. Kısa dönemlerde sonuç tek bir büyük alıştan çok etkilenir.',
            ...branchSales,
          ],
          charts: [],
          tables: [table({
            title: 'Ürünlere göre (en yavaş dönen üstte)',
            items: rows,
            columns: [
              { label: 'Ürün', type: 'text', get: (r) => r.name, total: 'Toplam' },
              { label: 'Birim', type: 'text', get: (r) => r.unit },
              { label: 'Net satılan', type: 'qty', get: (r) => r.sold },
              { label: 'Ortalama stok', type: 'qty', get: (r) => r.averageStock },
              { label: 'Ort. stok değeri', type: 'money', get: (r) => r.averageCost },
              { label: 'Devir (kez)', type: 'qty', get: (r) => (r.turnover === null ? null : tenth(r.turnover)), total: total.turnover === null ? null : tenth(total.turnover) },
              { label: 'Stokta kalma (gün)', type: 'int', get: (r) => (r.daysInStock === null ? null : Math.round(r.daysInStock)), total: total.daysInStock === null ? null : Math.round(total.daysInStock) },
            ],
            view: (r) => ({
              key: String(r.id), title: r.name, href: `/product/${r.id}`, value: r.turnover === null ? '—' : `${formatQty(tenth(r.turnover))} kez`,
              subtitle: `Ortalama stok ${formatQty(Math.round(r.averageStock / 100) * 100, r.unit)} · ${r.sold > 0 ? `Satılan ${formatQty(r.sold, r.unit)}` : 'Net satış yok'}${r.daysInStock === null ? '' : `\nOrtalama ${r.daysInStock < 1 ? '1 günden az' : `${count(Math.round(r.daysInStock))} gün`} stokta`}`,
            }),
          })],
        }),
      };
    }

    case 'busy': {
      const busy = await getBusyTimes(db, range);
      const active = busy.hours.filter((h) => h.count > 0);
      const span = active.length ? busy.hours.slice(active[0].hour, active[active.length - 1].hour + 1) : [];
      const share = (n: number) => (busy.count ? (n / busy.count) * 100 : null);
      const perDay = (d: { count: number; days: number }) => (d.days ? d.count / d.days : null);
      const measured = busy.weekdays.filter((d) => d.days > 0);
      // Eşitlikte tek bir saati ya da günü öne çıkarmak yanıltıcı olur.
      const top = <T,>(items: T[], value: (item: T) => number, label: (item: T, tied: boolean) => string) => {
        const max = Math.max(0, ...items.map(value));
        const best = max > 0 ? items.filter((i) => value(i) === max) : [];
        return best.length === 0 ? null : best.length > 2 ? 'Belirgin değil' : best.map((i) => label(i, best.length > 1)).join(' ve ');
      };
      // Her haftanın gününden en az iki tane yoksa sıralama tek bir günün rastlantısı olabilir.
      const thin = busy.weekdays.some((d) => d.days < 2);
      return {
        definition: 'Saat, satışın kaydedildiği saattir. Haftanın günleri, dönemdeki o günlerin sayısına bölünerek gün başına ortalama satışla karşılaştırılır.',
        ...build({
          range: formatRange(busy),
          stats: [
            { label: 'En yoğun saat', type: 'text', value: top(active, (h) => h.count, (h, tied) => (tied ? `${pad(h.hour)}:00` : hourText(h.hour))), icon: 'time-outline' },
            { label: 'En yoğun gün', type: 'text', value: top(measured, (d) => perDay(d)!, (d) => WEEKDAYS[d.weekday]), icon: 'calendar-outline' },
            { label: 'Satış işlemi', type: 'int', value: busy.count },
            { label: 'Satış tutarı', type: 'money', value: busy.total },
          ],
          empty: busy.count ? undefined : NO_SALES,
          notes: [
            'İptal edilen satışlar sayılmaz; iadeler satış tutarından düşülmez. Satışsız ve kapalı günler ortalamaya katılır, ilk satıştan önceki günler katılmaz.',
            ...(busy.to === today ? ['Bugün henüz bitmediği için haftanın bu gününün ortalaması olduğundan düşük görünebilir.'] : []),
            ...(thin ? ['Haftanın bazı günleri dönemde iki kereden az geçtiği için gün karşılaştırması kesin sayılmamalıdır; daha uzun bir dönem seçin.'] : []),
          ],
          charts: [
            {
              kind: 'trend', type: 'bar', title: 'Saatlere göre satış sayısı', label: 'Satış', points: span.map((h) => ({ key: String(h.hour), label: pad(h.hour), value: h.count })),
              format: count, formatAxis: (v) => (Number.isInteger(v) ? count(v) : ''),
            },
            { kind: 'share', title: 'Haftanın günleri (gün başına satış)', format: (v) => formatQty(tenth(v)), items: measured.map((d) => ({ key: String(d.weekday), label: WEEKDAYS[d.weekday], value: perDay(d)!, hint: '' })) },
          ],
          tables: [
            table({
              title: 'Saatlere göre',
              items: span,
              columns: [
                { label: 'Saat', type: 'text', get: (h) => hourText(h.hour), total: 'Toplam' },
                { label: 'Satış', type: 'int', get: (h) => h.count, total: busy.count },
                { label: 'Satış payı', type: 'percent', get: (h) => share(h.count) },
                { label: 'Tutar', type: 'money', get: (h) => h.total, total: busy.total },
              ],
              view: (h) => ({ key: String(h.hour), title: hourText(h.hour), subtitle: `${count(h.count)} satış · ${formatPercent(share(h.count))}`, value: formatMoney(h.total) }),
            }),
            table({
              title: 'Haftanın günlerine göre',
              items: measured,
              columns: [
                { label: 'Gün', type: 'text', get: (d) => WEEKDAYS[d.weekday], total: 'Toplam' },
                { label: 'Dönemdeki sayısı', type: 'int', get: (d) => d.days, total: sumOf(measured, (d) => d.days) },
                { label: 'Satış', type: 'int', get: (d) => d.count, total: busy.count },
                { label: 'Gün başına satış', type: 'qty', get: (d) => tenth(perDay(d)!) },
                { label: 'Tutar', type: 'money', get: (d) => d.total, total: busy.total },
                { label: 'Gün başına tutar', type: 'money', get: (d) => Math.round(d.total / d.days) },
              ],
              view: (d) => ({ key: String(d.weekday), title: WEEKDAYS[d.weekday], subtitle: `${d.days} günde ${count(d.count)} satış`, value: `${formatMoney(Math.round(d.total / d.days))}/gün` }),
            }),
          ],
        }),
      };
    }

    case 'compare': {
      const { current, previous, partial } = comparisonRanges(options.range, today);
      const result = await comparePeriods(db, { ...current, branchId }, { ...previous, branchId });
      const { current: now, previous: before } = result;
      const money = [
        { label: 'Net ciro', now: now.revenue, before: before.revenue }, { label: 'Brüt kâr', now: now.profit, before: before.profit },
        { label: 'Ortalama sepet', now: now.basket, before: before.basket }, { label: 'İadeler', now: now.returns, before: before.returns }, { label: 'Alışlar', now: now.purchases, before: before.purchases },
      ];
      const counts = [{ label: 'Satış işlemi', now: now.count, before: before.count }, { label: 'Satılan ürün çeşidi', now: now.products, before: before.products }];
      const change = (m: { now: number | null; before: number | null }) => (m.now === null || m.before === null ? null : changeOf(m.now, m.before));
      const figures = (title: string, type: 'money' | 'int', items: { label: string; now: number | null; before: number | null }[]): ReportTable => {
        const text = (v: number | null) => (v === null ? '—' : type === 'money' ? formatMoney(v) : count(v));
        return table({
          title,
          items,
          columns: [
            { label: 'Gösterge', type: 'text', get: (m) => m.label }, { label: 'Bu dönem', type, get: (m) => m.now },
            { label: 'Önceki dönem', type, get: (m) => m.before }, { label: 'Değişim', type: 'percent', get: change },
          ],
          view: (m) => ({ key: m.label, title: m.label, subtitle: `Önceki ${text(m.before)} · Değişim ${signedPercent(change(m))}`, value: text(m.now) }),
        });
      };
      const TOP = 10;
      const products = (title: string, items: ProductChange[], emptyText: string): ReportTable => table({
        title,
        items: items.slice(0, TOP),
        emptyText,
        note: items.length > TOP ? `Farkı en büyük ${TOP} ürün gösterilir; toplam ${count(items.length)} ürün.` : undefined,
        columns: [
          { label: 'Ürün', type: 'text', get: (p) => p.name }, { label: 'Bu dönem', type: 'money', get: (p) => p.current }, { label: 'Önceki dönem', type: 'money', get: (p) => p.previous },
          { label: 'Fark', type: 'money', get: (p) => p.difference }, { label: 'Değişim', type: 'percent', get: (p) => changeOf(p.current, p.previous) },
        ],
        view: (p) => ({
          key: String(p.id), title: p.name, href: `/product/${p.id}`, value: signed(p.difference), tone: p.difference > 0 ? 'success' : 'danger',
          subtitle: `${formatMoney(p.previous)} → ${formatMoney(p.current)}${p.previous > 0 ? ` · ${signedPercent(changeOf(p.current, p.previous))}` : ' · önceki dönemde satış yok'}`,
        }),
      });
      return {
        definition: `${formatRange(current)} ile hemen önceki eşit dönem${partial ? 'in aynı uzunluktaki başlangıcı' : ''} (${formatRange(previous)}) karşılaştırılır.`,
        ...build({
          range: `${formatRange(current)} (önceki: ${formatRange(previous)})`,
          stats: [
            { label: withChange('Net ciro', changeOf(now.revenue, before.revenue)), type: 'money', value: now.revenue, icon: 'cash-outline' },
            { label: withChange('Brüt kâr', changeOf(now.profit, before.profit)), type: 'money', value: now.profit, icon: 'trending-up-outline', tone: now.profit < 0 ? 'danger' : 'success' },
            { label: withChange('Satış işlemi', changeOf(now.count, before.count)), type: 'int', value: now.count, icon: 'receipt-outline' },
            { label: withChange('Ortalama sepet', change(money[2])), type: 'money', value: now.basket, icon: 'basket-outline' },
          ],
          empty: now.count || before.count || now.revenue || before.revenue || now.purchases || before.purchases ? undefined : { title: 'İki dönemde de kayıt yok', message: 'Başka bir dönem seçin.' },
          notes: [
            ...(result.startedAt && (before.count || now.count) ? [`İlk satış kaydı ${formatDayShort(result.startedAt)} tarihli olduğu için önceki dönemin verisi eksiktir; artış oranları olduğundan yüksek görünür.`] : []),
            ...(partial || current.to === today ? ['Bugün henüz bitmediği için bu dönem eksik görünebilir.'] : []),
            'Ortalama sepet, iptal edilmemiş satışların tutarının satış sayısına bölümüdür; iadeler düşülmez. Satış sayısına iptal edilenler katılmaz.',
            'Önceki değer sıfır veya eksiyse yüzde değişim hesaplanmaz.',
          ],
          charts: [],
          tables: [
            figures('Tutarlar', 'money', money), figures('Adetler', 'int', counts),
            products('Cirosu en çok artan ürünler', result.risers, 'Cirosu artan ürün yok.'), products('Cirosu en çok azalan ürünler', result.fallers, 'Cirosu azalan ürün yok.'),
          ],
        }),
      };
    }

    case 'losses': {
      const { rows, surplus } = await getLosses(db, range);
      const summary = await getSalesSummary(db, range);
      const expired = (await listDatedBatches(db, branchId)).filter((b) => b.status === 'expired');
      const total = sumOf(rows, (r) => r.cost);
      const expiredCost = sumOf(expired, (b) => b.cost);
      const kinds = (Object.keys(LOSS_LABELS) as LossKind[]).map((kind) => {
        const items = rows.filter((r) => r.kind === kind);
        return { kind, records: sumOf(items, (r) => r.records), cost: sumOf(items, (r) => r.cost), quantity: unitTotals(items) };
      });
      return {
        definition: 'Fire, sayım eksiği ve tekrar satılamayan iadelerin maliyeti dönemin kaybıdır. Tarihi geçmiş stok bugün elde duran, henüz fireye yazılmamış maldır ve toplama katılmaz.',
        ...build({
          stats: [
            { label: 'Dönemin kaybı (maliyet)', type: 'money', value: total, icon: 'trending-down-outline', tone: 'danger' },
            { label: 'Eldeki tarihi geçmiş stok', type: 'money', value: expiredCost, icon: 'hourglass-outline', tone: 'warning' },
            { label: 'Kaybın net ciroya oranı', type: 'percent', value: summary.netSales > 0 ? (total / summary.netSales) * 100 : null },
            { label: 'Sayım fazlası (düşülmedi)', type: 'money', value: surplus },
          ],
          empty: rows.length || expired.length ? undefined : { title: 'Bu dönemde kayıp yok', message: 'Fire, sayım eksiği ve satılamayan iadeler burada toplanır.' },
          notes: [
            'Nedeni belirtilmeyen manuel stok çıkışları kayıp sayılmaz; bozulan malı fire olarak kaydedin.',
            'Tekrar satılamayan iadenin maliyeti brüt kârdan zaten düşülür; fire ve sayım eksiği brüt kârı etkilemez.',
          ],
          charts: total > 0 ? [{ kind: 'share', title: 'Kaybın dağılımı', items: kinds.map((k) => ({ key: k.kind, label: LOSS_LABELS[k.kind], value: k.cost, color: '#DC2626' })) }] : [],
          tables: [
            table({
              title: 'Kayıp türleri',
              items: kinds,
              columns: [
                { label: 'Tür', type: 'text', get: (k) => LOSS_LABELS[k.kind], total: 'Toplam' }, { label: 'Kayıt', type: 'int', get: (k) => k.records, total: sumOf(kinds, (k) => k.records) },
                { label: 'Miktar', type: 'text', get: (k) => k.quantity }, { label: 'Maliyet', type: 'money', get: (k) => k.cost, total },
              ],
              view: (k) => ({ key: k.kind, title: LOSS_LABELS[k.kind], subtitle: k.records ? `${count(k.records)} kayıt · ${k.quantity}` : 'Kayıt yok', value: formatMoney(k.cost) }),
            }),
            table({
              title: 'Ürünlere göre kayıp',
              items: rows,
              columns: [
                { label: 'Ürün', type: 'text', get: (r) => r.name, total: 'Toplam' }, { label: 'Tür', type: 'text', get: (r) => LOSS_LABELS[r.kind] },
                { label: 'Miktar', type: 'qty', get: (r) => r.quantity }, { label: 'Birim', type: 'text', get: (r) => r.unit }, { label: 'Maliyet', type: 'money', get: (r) => r.cost, total },
              ],
              emptyText: 'Bu dönemde kayıp kaydı yok.',
              view: (r) => ({ key: `${r.kind}-${r.id}`, title: r.name, subtitle: `${LOSS_LABELS[r.kind]} · ${formatQty(r.quantity, r.unit)}`, value: formatMoney(r.cost), href: `/product/${r.id}` }),
            }),
            table({
              title: 'Eldeki tarihi geçmiş stok',
              items: expired,
              columns: [
                { label: 'Ürün', type: 'text', get: (b) => b.product_name, total: 'Toplam' }, { label: 'Parti no', type: 'text', get: (b) => b.batch_number }, { label: 'SKT', type: 'day', get: (b) => b.expiry_date },
                ...(multi && !branchId ? [{ label: 'Şube', type: 'text' as const, get: (b: (typeof expired)[number]) => b.branch_name }] : []),
                { label: 'Miktar', type: 'qty', get: (b) => b.remaining }, { label: 'Birim', type: 'text', get: (b) => b.unit }, { label: 'Maliyet', type: 'money', get: (b) => b.cost, total: expiredCost },
              ],
              emptyText: 'Tarihi geçmiş stok yok.',
              view: (b) => ({
                key: String(b.id), title: b.product_name, value: formatMoney(b.cost), href: '/expiry?status=expired',
                subtitle: [`SKT ${formatDayShort(b.expiry_date!)}`, formatQty(b.remaining, b.unit), multi && !branchId && b.branch_name].filter(Boolean).join(' · '),
              }),
            }),
          ],
        }),
      };
    }

    case 'pairs': {
      const LIMIT = 100;
      const pairs = await getPairs(db, range, LIMIT);
      return {
        definition: `Aynı satışta en az ${MIN_PAIR_COUNT} kez birlikte görülen ürün çiftleri. "Beklenenin katı", ürünler birbirinden bağımsız satılsaydı beklenecek sayıya orandır; 1’in üzeri birlikte alındıklarına işaret eder.`,
        ...build({
          stats: [
            { label: 'Sık görülen çift', type: 'int', value: pairs.pairCount, icon: 'link-outline' },
            { label: 'Birden çok ürünlü satış', type: 'int', value: pairs.multi, icon: 'basket-outline' },
            { label: 'İncelenen satış', type: 'int', value: pairs.baskets },
          ],
          empty: pairs.rows.length ? undefined
            : pairs.baskets === 0 ? NO_SALES : { title: 'Yeterli kanıt yok', message: `Hiçbir ürün çifti en az ${MIN_PAIR_COUNT} satışta birlikte görülmedi. Daha uzun bir dönem seçin.` },
          notes: ['İptal edilen satışlar ve tamamı iade edilen ürünler sayılmaz.', 'Az sayıda satışa dayanan oranlar rastlantı olabilir; ortak satış sayısı arttıkça sonuç güvenilir olur.'],
          charts: [],
          tables: [table({
            title: 'Ürün çiftleri',
            items: pairs.rows,
            note: pairs.pairCount > LIMIT ? `En sık görülen ${LIMIT} çift gösterilir; toplam ${count(pairs.pairCount)} çift.` : undefined,
            columns: [
              { label: 'Ürün', type: 'text', get: (p) => p.a.name }, { label: 'Birlikte satılan', type: 'text', get: (p) => p.b.name },
              { label: 'Ortak satış', type: 'int', get: (p) => p.count }, { label: 'Bütün satışlardaki payı', type: 'percent', get: (p) => p.support },
              { label: 'İlk ürünün satışlarındaki payı', type: 'percent', get: (p) => p.confidence }, { label: 'Beklenenin katı', type: 'qty', get: (p) => tenth(p.lift) },
            ],
            view: (p) => ({
              key: `${p.a.id}-${p.b.id}`, title: `${p.a.name} + ${p.b.name}`, value: `${count(p.count)} satış`,
              subtitle: `İlk ürünü içeren ${count(p.a.baskets)} satıştan ${count(p.count)} tanesinde · Beklenenin ${formatQty(tenth(p.lift))} katı`,
            }),
          })],
        }),
      };
    }
  }
}
