import { router, type Href } from 'expo-router';

import { getSettings } from '@/services/settings';
import { spacing } from '@/theme';
import { Card, ListRow, Screen, Section, Txt, useQuery, type IconName } from '@/ui';

const SECTIONS: { title: string; items: { title: string; subtitle: string; icon: IconName; href: Href }[] }[] = [
  {
    title: 'Stok', items: [
      { title: 'Stok durumu', subtitle: 'Miktarlar, stok değeri, giriş ve çıkış', icon: 'cube-outline', href: '/stock' },
      { title: 'Stok hareketleri', subtitle: 'Bütün giriş ve çıkış kayıtları', icon: 'swap-vertical-outline', href: '/stock/movements' },
      { title: 'Stok sayımı', subtitle: 'Raftaki ürünü sayıp stoku düzeltin', icon: 'clipboard-outline', href: '/stock/count' },
      { title: 'Sayım geçmişi', subtitle: 'Önceki sayımlar ve farklar', icon: 'time-outline', href: '/stock/counts' },
    ],
  },
  {
    title: 'Katalog', items: [
      { title: 'Kategoriler', subtitle: 'Kategoriler ve ürün grupları', icon: 'folder-outline', href: '/categories' },
      { title: 'Tedarikçiler', subtitle: 'Firmalar ve alış geçmişleri', icon: 'business-outline', href: '/suppliers' },
    ],
  },
  {
    title: 'Kasa', items: [
      { title: 'Gün sonu', subtitle: 'Günü kapatın, özeti saklayın', icon: 'moon-outline', href: '/day-end' },
      { title: 'POS mutabakatı', subtitle: 'POS raporunu satışlarla karşılaştırın', icon: 'card-outline', href: '/pos' },
    ],
  },
  {
    title: 'Uygulama', items: [
      { title: 'Ayarlar ve yedekleme', subtitle: 'Maliyet, KDV, yedek alma ve geri yükleme', icon: 'settings-outline', href: '/settings' },
    ],
  },
];

export default function MoreScreen() {
  const { data } = useQuery(getSettings);
  return (
    <Screen topInset>
      <Txt variant="title" accessibilityRole="header">{data?.businessName || 'Diğer'}</Txt>
      {SECTIONS.map((section) => (
        <Section key={section.title} title={section.title}>
          <Card style={{ paddingVertical: spacing.xs, gap: 0 }}>
            {section.items.map((item) => (
              <ListRow key={item.title} title={item.title} subtitle={item.subtitle} icon={item.icon} chevron onPress={() => router.push(item.href)} />
            ))}
          </Card>
        </Section>
      ))}
    </Screen>
  );
}
