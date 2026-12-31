import * as DocumentPicker from 'expo-document-picker';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, View } from 'react-native';

import { openBackup, shareBackup } from '@/lib/backup';
import { formatDateTime } from '@/lib/dates';
import { colors, radius, spacing } from '@/theme';
import { Button, Card, confirm, Section, toast, Txt, useAction } from '@/ui';

export function BackupSection() {
  const [progress, setProgress] = useState<string | null>(null);
  const { busy, run } = useAction();

  const exportBackup = () => run(async () => {
    setProgress('Yedek hazırlanıyor…');
    try { await shareBackup(); } finally { setProgress(null); }
  });

  const importBackup = () => run(async () => {
    // Bazı dosya uygulamaları zip türünü farklı bildirir; tür yerine içerik denetlenir.
    const picked = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, base64: false });
    if (picked.canceled) return;
    setProgress('Yedek denetleniyor…');
    try {
      const backup = await openBackup(picked.assets[0]);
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
    } finally { setProgress(null); }
  });

  return (
    <Section title="Yedekleme">
      <Card>
        <Txt variant="small">Verileriniz yalnızca bu cihazda durur. Telefon kaybolur veya bozulursa kayıtlarınızı ancak yedekten geri getirebilirsiniz. Yedeği Drive, e-posta gibi cihaz dışındaki bir yere gönderin.</Txt>
        <Button title="Yedek al" icon="cloud-upload-outline" disabled={busy} onPress={exportBackup} />
        <Button kind="secondary" title="Yedekten geri yükle" icon="cloud-download-outline" disabled={busy} onPress={importBackup} />
        <Txt variant="small">Yedek; ürünleri, görselleri, satışları, alışları, stok hareketlerini ve ayarları tek dosyada toplar. Dosya şifreli değildir.</Txt>
      </Card>
      <Modal visible={!!progress} transparent animationType="fade" onRequestClose={() => {}} statusBarTranslucent navigationBarTranslucent>
        <View style={styles.backdrop}>
          <View style={styles.box} accessibilityLiveRegion="polite"><ActivityIndicator size="large" color={colors.primary} /><Txt variant="strong" style={{ textAlign: 'center' }}>{progress}</Txt></View>
        </View>
      </Modal>
    </Section>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(17,24,39,0.45)', alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  box: { backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing.xl, gap: spacing.md, minWidth: 240 },
});
