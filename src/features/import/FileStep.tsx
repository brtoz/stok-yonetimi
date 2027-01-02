import { View } from 'react-native';

import { spacing } from '@/theme';
import { Button, Card, EmptyState, ListRow, Notice, Screen, Section, Txt } from '@/ui';

import { Progress, StepBar } from './parts';
import { useProductFiles } from './useProductFiles';

const TIPS = [
  'Kasa ya da muhasebe programınızdan ürün listesini Excel (.xlsx) veya CSV olarak alın. Her ürün ayrı satırda olsun.',
  'Başlıkların adı ve sırası önemli değil. Tanınmayan sütunları sonraki adımda siz seçersiniz.',
  'Yalnızca ürün adı ve satış fiyatı şarttır. Barkod, kategori, alış fiyatı, KDV ve stok da aktarılır.',
  'Listeniz yoksa boş şablonu doldurun.',
];

export function FileStep({ file, reading, error, onPick, onContinue }: {
  file: { name: string; rows: number } | null; /** Okuma ilerlemesi; okunmuyorsa null */ reading: number | null; error: string | null; onPick: () => void; onContinue: () => void;
}) {
  const { busy, shareTemplate } = useProductFiles();
  const pick = <Button kind={file ? 'secondary' : 'primary'} icon="folder-open-outline" title={file ? 'Başka dosya seç' : 'Dosya seç'} loading={reading !== null} onPress={onPick} />;
  return (
    <Screen>
      <StepBar current={0} />
      {file ? (
        <Card>
          <ListRow icon="document-text-outline" title={file.name} subtitle={`${file.rows} satır`} />
          <Button title="Devam et" disabled={reading !== null} onPress={onContinue} />
          {pick}
        </Card>
      ) : (
        <View>
          <EmptyState icon="document-text-outline" title="Ürün listenizi seçin" message="Excel (.xlsx) ya da CSV dosyası. Kaydetmeden önce bütün ürünleri görürsünüz." />
          {pick}
        </View>
      )}
      {reading ? <Progress label="Dosya okunuyor" ratio={reading} /> : null}
      {error ? <Notice tone="danger" icon="alert-circle-outline" text={error} /> : null}
      <Section title="Dosya nasıl hazırlanır">
        <Card style={{ gap: spacing.md }}>
          {TIPS.map((tip, i) => (
            <View key={tip} style={{ flexDirection: 'row', gap: spacing.sm }}>
              <Txt variant="strong">{i + 1}.</Txt>
              <Txt style={{ flex: 1 }}>{tip}</Txt>
            </View>
          ))}
          <Button kind="secondary" icon="download-outline" title="Boş şablonu al" loading={busy} onPress={shareTemplate} />
        </Card>
      </Section>
      <Notice text="Aynı dosyayı ikinci kez aktarmak ürünleri çoğaltmaz, stoku artırmaz." />
    </Screen>
  );
}
