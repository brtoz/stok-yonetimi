import { router } from 'expo-router';
import { ActivityIndicator, Modal, StyleSheet, View } from 'react-native';

import { openBackup } from '@/lib/backup';
import { formatDateTime } from '@/lib/dates';
import { colors, radius, spacing } from '@/theme';
import { confirm, toast, Txt } from '@/ui';

/** Yedeği denetler, onay alır ve geri yükler. Dosyadan ve Drive'dan geri yüklemenin ortak yolu. */
export async function restoreFrom(asset: { uri: string; file?: Blob }, setProgress: (text: string | null) => void): Promise<void> {
  setProgress('Yedek denetleniyor…');
  const backup = await openBackup(asset);
  try {
    setProgress(null);
    const ok = await confirm({
      title: 'Yedek geri yüklensin mi?', confirmLabel: 'Geri yükle', destructive: true,
      message: `${backup.createdAt ? `${formatDateTime(backup.createdAt)} tarihli yedek. ` : ''}İçinde ${backup.products} aktif ürün ve ${backup.sales} satış var.\n\nBu cihazdaki bütün mevcut kayıtlar silinip yedektekilerle değiştirilir. Bu işlem geri alınamaz.`,
    });
    if (!ok) return;
    setProgress('Geri yükleniyor, uygulamayı kapatmayın…');
    await backup.restore();
  } finally { await backup.close(); }
  toast('Yedek geri yüklendi.');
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
