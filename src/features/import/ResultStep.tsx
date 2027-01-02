import { useRouter } from 'expo-router';

import { colors, spacing } from '@/theme';
import { Button, Card, InfoRow, ListRow, Screen, Section, Txt } from '@/ui';

import { StepBar } from './parts';
import type { ImportOutcome, ImportSession } from './session';
import { useProductFiles } from './useProductFiles';

export function ResultStep({ session, outcome: { result, plan }, onMore, onDone }: { session: ImportSession; outcome: ImportOutcome; onMore: () => void; onDone: () => void }) {
  const router = useRouter();
  const { busy, shareRejected } = useProductFiles();
  const { file, sheet, layout, options } = session;
  const existing = result.updated + result.unchanged;
  return (
    <Screen footer={(
      <>
        <Button title="Ürünlere git" onPress={onDone} />
        <Button kind="secondary" title="Başka dosya aktar" onPress={onMore} />
      </>
    )}>
      <StepBar current={3} />
      <Card>
        <InfoRow label="Eklenen ürün" value={String(result.created)} strong color={result.created ? colors.success : undefined} />
        {result.withStock ? <InfoRow label="Başlangıç stoku yazılan" value={String(result.withStock)} /> : null}
        {options.mode === 'update' ? <InfoRow label="Güncellenen ürün" value={String(result.updated)} strong /> : null}
        {result.unchanged ? <InfoRow label="Zaten kayıtlı, değişmeyen" value={String(result.unchanged)} /> : null}
        {result.merged ? <InfoRow label="Dosyada tekrarlanan satır" value={String(result.merged)} /> : null}
        {result.categories ? <InfoRow label="Oluşturulan kategori ve grup" value={String(result.categories)} /> : null}
        <InfoRow label="Aktarılmayan satır" value={String(result.rejected)} color={result.rejected ? colors.danger : undefined} />
      </Card>
      {result.rejected ? (
        <Section title="Aktarılmayan satırlar">
          <Card style={{ gap: spacing.md }}>
            <Txt>Bu {result.rejected} satırı nedenleriyle birlikte Excel dosyası olarak alın. Dosyada düzeltip yeniden aktarabilirsiniz.</Txt>
            <Button kind="secondary" icon="download-outline" title="Excel dosyasını al" loading={busy} onPress={() => shareRejected(plan, file.tables[sheet], layout, options)} />
          </Card>
        </Section>
      ) : null}
      {existing && layout.mapping.stock ? (
        <Card>
          <ListRow icon="clipboard-outline" title="Kayıtlı ürünlerin stoku değişmedi" subtitle="Stoku düzeltmek için stok sayımı yapın." chevron onPress={() => router.push('/stock/count')} />
        </Card>
      ) : null}
    </Screen>
  );
}
