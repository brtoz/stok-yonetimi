import { Stack } from 'expo-router';

import { DriveSection } from '@/features/backup/DriveSection';
import { FileBackupSection } from '@/features/backup/FileBackupSection';
import { LocalCopiesSection } from '@/features/backup/LocalCopiesSection';
import { ReminderSection } from '@/features/backup/ReminderSection';
import { Notice, Screen, Txt } from '@/ui';

export default function BackupScreen() {
  return (
    <Screen>
      <Stack.Screen options={{ title: 'Yedekleme' }} />
      <Txt variant="small">Kayıtlarınız yalnızca bu telefonda durur. Telefon kaybolur ya da bozulursa onları ancak yedekten geri getirebilirsiniz. Yedek; ürünleri, fotoğrafları, satışları, alışları, stok hareketlerini ve ayarları içerir.</Txt>
      <LocalCopiesSection />
      <DriveSection />
      <FileBackupSection />
      <ReminderSection />
      <Notice tone="warning" icon="lock-open-outline" text="Uygulama yedekleri şifrelemez: dosyayı ele geçiren kayıtlarınızı okuyabilir. Geri yükleme, bu telefondaki bütün kayıtların yerine yedektekileri koyar." />
    </Screen>
  );
}
