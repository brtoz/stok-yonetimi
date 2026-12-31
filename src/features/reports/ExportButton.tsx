import { useState } from 'react';
import { Platform, View } from 'react-native';

import { exportReport, type ExportFormat } from '@/lib/export/share';
import type { ExportDoc } from '@/lib/export/types';
import { spacing } from '@/theme';
import { Button, ListRow, Sheet, useAction, type IconName } from '@/ui';

const FORMATS: { value: ExportFormat; title: string; subtitle: string; icon: IconName }[] = [
  { value: 'pdf', title: 'PDF', subtitle: Platform.OS === 'web' ? 'Yazdırma penceresinden PDF olarak kaydedilir' : 'Yazdırmak ve paylaşmak için', icon: 'document-text-outline' },
  { value: 'xlsx', title: 'Excel (.xlsx)', subtitle: 'Her tablo ayrı sayfada, sayılar hesaplanabilir', icon: 'grid-outline' },
  { value: 'csv', title: 'CSV', subtitle: 'Muhasebe ve diğer programlar için', icon: 'list-outline' },
];

export function ExportButton({ doc }: { doc: ExportDoc }) {
  const [open, setOpen] = useState(false);
  const { busy, run } = useAction();
  const start = (format: ExportFormat) => {
    setOpen(false);
    void run(() => exportReport(doc, format));
  };
  return (
    <View>
      <Button kind="secondary" icon="share-outline" title="Dışa aktar" loading={busy} onPress={() => setOpen(true)} />
      <Sheet visible={open} onClose={() => setOpen(false)} title="Dışa aktar">
        <View style={{ gap: spacing.xs }}>
          {FORMATS.map((f) => <ListRow key={f.value} title={f.title} subtitle={f.subtitle} icon={f.icon} chevron onPress={() => start(f.value)} />)}
        </View>
      </Sheet>
    </View>
  );
}
