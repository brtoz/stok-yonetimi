import { router } from 'expo-router';
import { ActivityIndicator, Modal, Platform, StyleSheet, View } from 'react-native';

import { openBackup, type BackupSource, type OpenedBackup } from '@/lib/backup';
import type { DataSummary } from '@/lib/backupCheck';
import { formatDateTime } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { restoreBackup } from '@/lib/safetyCopy';
import { colors, radius, spacing } from '@/theme';
import { confirm, toast, Txt } from '@/ui';

export const formatSize = (bytes: number) => bytes < 1_048_576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1_048_576).toFixed(1).replace('.', ',')} MB`;

const describe = (d: DataSummary) => `${d.products} ürün, ${d.sales} satış${d.customers ? `, ${d.customers} müşteri` : ''}${d.lastSaleAt ? `\nSon satış: ${formatDateTime(d.lastSaleAt)}` : ''}${d.lastRecordAt ? `\nSon kayıt: ${formatDateTime(d.lastRecordAt)}` : ''}`;

/** Yedekteki ve telefondaki kayıtları yan yana anlatır; telefonda daha yeni kayıt varsa açıkça söyler. */
export function comparison({ createdAt, summary, live }: Pick<OpenedBackup, 'createdAt' | 'summary' | 'live'>, undo?: boolean): string {
  const parts = [`${undo ? 'Saklanan kayıtlar' : 'Yedek'}${createdAt ? ` (${formatDateTime(createdAt)})` : ''}:\n${describe(summary)}`];
  if (!live) parts.push('Bu telefondaki kayıtlar okunamadı.');
  else if (!live.records) parts.push('Bu telefonda henüz kayıt yok.');
  else {
    parts.push(`Bu telefon şimdi:\n${describe(live)}`);
    if ((live.lastRecordAt ?? 0) > (summary.lastRecordAt ?? 0)) {
      parts.push(`DİKKAT: Telefondaki kayıtlar daha yeni.${live.newSales ? ` Sonradan girilen ${live.newSales} satış` : ' Sonradan girdikleriniz'} uygulamadan kalkar.`);
    }
  }
  return parts.join('\n\n');
}

/** Yedeği denetler, onay alır ve geri yükler. Dosyadan, Drive'dan ve telefondaki kopyadan geri yüklemenin ortak yolu. */
export async function restoreFrom(asset: BackupSource, setProgress: (text: string | null) => void, { undo }: { undo?: boolean } = {}): Promise<void> {
  setProgress(undo ? 'Kopya denetleniyor…' : 'Yedek denetleniyor…');
  const backup = await openBackup(asset);
  try {
    setProgress(null);
    const replaces = backup.live?.records !== 0;
    const ok = await confirm({
      title: undo ? 'Geri yükleme geri alınsın mı?' : 'Yedek geri yüklensin mi?', confirmLabel: undo ? 'Geri al' : 'Geri yükle', destructive: true,
      message: `${comparison(backup, undo)}${!replaces ? '' : Platform.OS === 'web' ? `\n\nTelefondaki bütün kayıtların yerine ${undo ? 'saklananlar' : 'yedektekiler'} gelir. Web önizlemesinde geri alınamaz.`
        : `\n\nTelefondaki bütün kayıtların yerine ${undo ? 'saklananlar' : 'yedektekiler'} gelir. Şimdiki kayıtların bir kopyası önce bu telefonda saklanır; isterseniz geri dönebilirsiniz.`}`,
    });
    if (!ok) return;
    setProgress('Geri yükleniyor, uygulamayı kapatmayın…');
    try {
      await restoreBackup(backup, { undo });
    } catch (error) {
      if (!(error instanceof AppError) || (error.code !== 'copy_space' && error.code !== 'copy_failed')) throw error;
      setProgress(null);
      if (!(await confirm({
        title: 'Kopyasız devam edilsin mi?', confirmLabel: 'Kopyasız yükle', destructive: true,
        message: `${error.message}\n\nHiçbir şey değişmedi. ${error.code === 'copy_space' ? 'Vazgeçip telefonda yer açabilir' : 'Vazgeçip önce yedek alabilir'} ya da kopya almadan devam edebilirsiniz. Kopyasız geri yükleme geri alınamaz.`,
      }))) return;
      setProgress('Geri yükleniyor, uygulamayı kapatmayın…');
      await restoreBackup(backup, { undo, copy: false });
    }
  } finally { await backup.close(); }
  toast(undo ? 'Önceki kayıtlarınıza dönüldü.' : 'Yedek geri yüklendi.');
  // Açık ekranlar artık var olmayan kayıtları gösteriyor olabilir.
  if (router.canDismiss()) router.dismissAll();
  router.replace('/');
}

export function ProgressModal({ text }: { text: string | null }) {
  return (
    <Modal visible={!!text} transparent animationType="fade" onRequestClose={() => {}} statusBarTranslucent navigationBarTranslucent>
      <View style={styles.backdrop}>
        <View style={styles.box} accessibilityLiveRegion="polite"><ActivityIndicator size="large" color={colors.primary} /><Txt variant="strong" style={{ textAlign: 'center' }}>{text}</Txt></View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(17,24,39,0.45)', alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  box: { backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing.xl, gap: spacing.md, minWidth: 240 },
});
