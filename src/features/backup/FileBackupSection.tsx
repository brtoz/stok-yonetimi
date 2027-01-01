import * as DocumentPicker from 'expo-document-picker';
import { useState } from 'react';
import { View } from 'react-native';

import { shareBackup } from '@/lib/backup';
import { formatDateTime } from '@/lib/dates';
import { getSettings } from '@/services/settings';
import { Button, Card, InfoRow, Section, Txt, useAction, useQuery } from '@/ui';

import { ProgressModal, restoreFrom } from './restore';

export function FileBackupSection() {
  const [progress, setProgress] = useState<string | null>(null);
  const { busy, run } = useAction();
  const { data: settings } = useQuery(getSettings);

  const exportBackup = () => run(async () => {
    setProgress('Yedek hazırlanıyor…');
    try { await shareBackup(); } finally { setProgress(null); }
  });
  const importBackup = () => run(async () => {
    // Bazı dosya uygulamaları zip türünü farklı bildirir; tür yerine içerik denetlenir.
    const picked = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, base64: false });
    if (picked.canceled) return;
    try { await restoreFrom(picked.assets[0], setProgress); } finally { setProgress(null); }
  });

  return (
    <Section title="Dosyaya yedekle">
      <Card>
        <Txt variant="small">Yedeği tek bir zip dosyası olarak e-posta, mesaj ya da dosya uygulamasıyla gönderir. Dosyayı telefonun dışında bir yerde saklayın.</Txt>
        {settings?.fileBackupAt ? (
          <View>
            <InfoRow label="Son hazırlanan yedek" value={formatDateTime(settings.fileBackupAt)} />
            <Txt variant="small">Dosyanın gönderdiğiniz yerde kaydedildiğini uygulama göremez; oradan kontrol edin.</Txt>
          </View>
        ) : null}
        <Button title="Yedek al" icon="share-outline" disabled={busy} onPress={exportBackup} />
        <Button kind="secondary" title="Dosyadan geri yükle" icon="folder-open-outline" disabled={busy} onPress={importBackup} />
      </Card>
      <ProgressModal text={progress} />
    </Section>
  );
}
