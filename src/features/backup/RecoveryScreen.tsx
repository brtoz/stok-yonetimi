import * as DocumentPicker from 'expo-document-picker';
import { useRef, useState } from 'react';
import { Platform } from 'react-native';

import { openBackup, type BackupSource } from '@/lib/backup';
import { formatDateTime } from '@/lib/dates';
import { AppError, DISK_FULL_MESSAGE, isCorrupt, isDiskFull } from '@/lib/errors';
import { getSafetyCopy, shareRawDatabase } from '@/lib/safetyCopy';
import { Button, Card, confirm, Notice, Screen, toast, toastError, Txt } from '@/ui';

import { comparison, ProgressModal } from './restore';

const native = Platform.OS !== 'web';

function explain(error: unknown): string {
  if (isDiskFull(error)) return DISK_FULL_MESSAGE;
  if (error instanceof AppError) return error.message;
  if (isCorrupt(error)) return 'Kayıtların tutulduğu dosya bozulmuş. Önce ham veritabanını paylaşıp saklayın, sonra en son yedeğinizi geri yükleyin.';
  return 'Kayıtların tutulduğu dosya beklenmeyen bir nedenle açılamadı. Önce tekrar deneyin ya da telefonu yeniden başlatın. Sürerse ham veritabanını paylaşıp saklayın, sonra yedeğinizi geri yükleyin.';
}
/** Açılışta bir dosya hatası olmuş olabilir; kopyanın okunamaması ekranı engellemez. */
const findCopy = () => { try { return getSafetyCopy(); } catch { return null; } };

/**
 * Veritabanı açılamayınca yönlendiricinin yerine çizilir. Veritabanı olmadığı için `useQuery` ve `useAction` burada kullanılamaz.
 * `onRetry` açılışı yeniden dener; açılamazsa hata fırlatır.
 */
export function RecoveryScreen({ error, onRetry }: { error: unknown; onRetry: () => Promise<void> }) {
  const [progress, setProgress] = useState<string | null>(null);
  const [copy] = useState(findCopy);
  const lock = useRef(false);

  const run = async (action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    try { await action(); } catch (e) { toastError(e); } finally { lock.current = false; setProgress(null); }
  };
  const retry = () => run(async () => {
    setProgress('Açılıyor…');
    await onRetry().then(() => toast('Kayıtlarınız açıldı.'), () => toast('Kayıtlar hâlâ açılamıyor.', 'danger'));
  });
  const share = () => run(async () => {
    setProgress('Dosya hazırlanıyor…');
    await shareRawDatabase();
  });
  const recover = async (asset: BackupSource, undo?: boolean) => {
    setProgress('Yedek denetleniyor…');
    const backup = await openBackup(asset);
    try {
      setProgress(null);
      if (!(await confirm({
        title: 'Bu yedekle devam edilsin mi?', confirmLabel: 'Geri yükle',
        message: `${comparison(backup, undo)}\n\nAçılamayan dosya silinmez; bu telefonda ayrıca saklanır ve Yedekleme sayfasında görünür. Bildirim ve Drive ayarlarını sonra yeniden açmanız gerekir.`,
      }))) return;
      setProgress('Geri yükleniyor, uygulamayı kapatmayın…');
      await backup.recover({ undo });
    } finally { await backup.close(); }
    await onRetry();
    toast('Yedek geri yüklendi.');
  };
  const fromFile = () => run(async () => {
    const picked = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, base64: false });
    if (!picked.canceled) await recover(picked.assets[0]);
  });

  return (
    <Screen topInset>
      <Txt variant="title" accessibilityRole="header">Kayıtlarınız açılamadı</Txt>
      <Txt>{explain(error)}</Txt>
      <Notice tone="danger" icon="warning-outline" text="Uygulamayı kaldırmayın ve “Verileri temizle”yi kullanmayın. İkisi de bu telefondaki bütün kayıtları, fotoğrafları ve kopyaları kalıcı olarak siler." />
      <Button title="Tekrar dene" icon="refresh" onPress={retry} />
      {native ? (
        <>
          <Card>
            <Txt variant="strong">Dosyayı saklayın</Txt>
            <Txt variant="small">Ham veritabanını tek zip olarak paylaşır. Son yedekten sonraki kayıtlar onarılabilirse bu dosyadan çıkarılır.</Txt>
            <Button kind="secondary" title="Ham veritabanını paylaş" icon="share-outline" onPress={share} />
          </Card>
          <Card>
            <Txt variant="strong">Yedekten geri yükleyin</Txt>
            <Txt variant="small">Yedekten sonra girilen kayıtlar geri gelmez. Yedeğiniz Google Drive’daysa “Stok Yönetimi Yedekleri” klasöründen telefona indirip burada seçin.</Txt>
            <Button kind="secondary" title="Yedek dosyası seç" icon="folder-open-outline" onPress={fromFile} />
            {copy ? (
              <>
                <Txt variant="small">Bu telefonda {formatDateTime(copy.createdAt)} tarihli, son geri yüklemeden önceki kayıtların kopyası da var.</Txt>
                <Button kind="secondary" title="Telefondaki kopyayı kullan" icon="arrow-undo-outline" onPress={() => run(() => recover({ uri: copy.uri, keep: true }, true))} />
              </>
            ) : null}
          </Card>
        </>
      ) : null}
      <Txt variant="small" selectable>Teknik ayrıntı: {error instanceof Error ? error.message : String(error)}</Txt>
      <ProgressModal text={progress} />
    </Screen>
  );
}
