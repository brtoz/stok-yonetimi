import { router, type Href } from 'expo-router';
import { ActivityIndicator } from 'react-native';

import { AccountSection } from '@/features/auth/AccountSection';
import { useProductFiles } from '@/features/import/useProductFiles';
import { getSettings } from '@/services/settings';
import { colors, spacing } from '@/theme';
import { Card, ListRow, Screen, Section, Txt, useBranches, useQuery, type IconName } from '@/ui';

/** `multi`: yalnızca birden çok şube varken görünür; 'export': ürün listesini Excel olarak paylaşır */
const SECTIONS: { title: string; items: { title: string; subtitle: string; icon: IconName; href: Href | 'export'; multi?: boolean }[] }[] = [
  {
    title: 'Stok', items: [
      { title: 'Stok durumu', subtitle: 'Miktarlar, stok değeri, giriş ve çıkış', icon: 'cube-outline', href: '/stock' },
      { title: 'SKT takibi', subtitle: 'Tarihi geçen ve yaklaşan ürünler', icon: 'hourglass-outline', href: '/expiry' },
      { title: 'Stok hareketleri', subtitle: 'Bütün giriş ve çıkış kayıtları', icon: 'swap-vertical-outline', href: '/stock/movements' },
      { title: 'Stok sayımı', subtitle: 'Raftaki ürünü sayıp stoku düzeltin', icon: 'clipboard-outline', href: '/stock/count' },
      { title: 'Sayım geçmişi', subtitle: 'Önceki sayımlar ve farklar', icon: 'time-outline', href: '/stock/counts' },
    ],
  },
  {
    title: 'Şubeler', items: [
      { title: 'Şubeler ve depolar', subtitle: 'Birden çok şube veya depo tanımlayın', icon: 'storefront-outline', href: '/branches' },
      { title: 'Transferler', subtitle: 'Şubeler arasında taşınan ürünler', icon: 'swap-horizontal-outline', href: '/transfer', multi: true },
    ],
  },
  {
    title: 'Katalog', items: [
      { title: 'Kategoriler', subtitle: 'Kategoriler ve ürün grupları', icon: 'folder-outline', href: '/categories' },
      { title: 'Tedarikçiler', subtitle: 'Firmalar ve alış geçmişleri', icon: 'business-outline', href: '/suppliers' },
      { title: 'Excel’den ürün aktar', subtitle: 'Ürünleri dosyadan ekleyin ya da güncelleyin', icon: 'cloud-download-outline', href: '/product/import' },
      { title: 'Ürün listesini Excel’e aktar', subtitle: 'Düzenleyip geri aktarabileceğiniz liste', icon: 'share-outline', href: 'export' },
    ],
  },
  {
    title: 'Kasa', items: [
      { title: 'Veresiye defteri', subtitle: 'Müşteri borçları ve tahsilat', icon: 'book-outline', href: '/customers' },
      { title: 'Gün sonu', subtitle: 'Günü kapatın, özeti saklayın', icon: 'moon-outline', href: '/day-end' },
      { title: 'POS mutabakatı', subtitle: 'POS raporunu satışlarla karşılaştırın', icon: 'card-outline', href: '/pos' },
    ],
  },
  {
    title: 'Uygulama', items: [
      { title: 'Gelişmiş analizler', subtitle: 'Kârlılık, devir hızı ve karşılaştırmalar', icon: 'analytics-outline', href: '/analysis' },
      { title: 'Bildirimler', subtitle: 'Uyarılar ve hatırlatmalar', icon: 'notifications-outline', href: '/notifications' },
      { title: 'Yedekleme', subtitle: 'Google Drive ve dosya yedeği', icon: 'cloud-upload-outline', href: '/settings/backup' },
      { title: 'Ayarlar', subtitle: 'İşletme adı, maliyet, KDV ve bildirimler', icon: 'settings-outline', href: '/settings' },
    ],
  },
];

export default function MoreScreen() {
  const { data } = useQuery(getSettings);
  const multi = useBranches()?.multi;
  const files = useProductFiles();
  return (
    <Screen topInset>
      <Txt variant="title" accessibilityRole="header">{data?.businessName || 'Diğer'}</Txt>
      {SECTIONS.map((section) => (
        <Section key={section.title} title={section.title}>
          <Card style={{ paddingVertical: spacing.xs, gap: 0 }}>
            {section.items.filter((item) => multi || !item.multi).map((item) => (
              <ListRow key={item.title} title={item.title} subtitle={item.subtitle} icon={item.icon} chevron={item.href !== 'export'}
                right={item.href === 'export' && files.busy ? <ActivityIndicator color={colors.primary} /> : undefined}
                onPress={() => (item.href === 'export' ? files.shareList() : router.push(item.href))} />
            ))}
          </Card>
        </Section>
      ))}
      <AccountSection />
    </Screen>
  );
}
