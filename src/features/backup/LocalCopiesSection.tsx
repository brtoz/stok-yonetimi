import { useState } from 'react';
import { Platform } from 'react-native';

import { deleteBrokenDatabase, getBrokenDatabase } from '@/db/files';
import { formatDateTime } from '@/lib/dates';
import { deleteSafetyCopy, getSafetyCopy, shareBrokenDatabase } from '@/lib/safetyCopy';
import { Button, Card, confirm, InfoRow, Section, toast, Txt, useAction, useQuery } from '@/ui';

import { formatSize, ProgressModal, restoreFrom } from './restore';

/** Geri yüklemeden önceki kayıtlar ve kurtarma sırasında ayrılan veritabanı; yoksa hiçbir şey çizmez. */
export function LocalCopiesSection() {
  const [progress, setProgress] = useState<string | null>(null);
  const { busy, run } = useAction();
  const { data, refresh } = useQuery(async () => (Platform.OS === 'web' ? null : { copy: getSafetyCopy(), broken: getBrokenDatabase() }));
  const copy = data?.copy;
  const broken = data?.broken;

  const undo = () => run(async () => {
    if (!copy) return;
    try { await restoreFrom({ uri: copy.uri, keep: true }, setProgress, { undo: true }); } finally { setProgress(null); }
  });
  const removeCopy = () => run(async () => {
    if (!copy || !(await confirm({
      title: 'Kopya silinsin mi?', confirmLabel: 'Sil', destructive: true,
      message: 'Geri yüklemeyi artık geri alamazsınız. Uygulamadaki kayıtlarınız etkilenmez.',
    }))) return;
    deleteSafetyCopy();
    await refresh();
    toast('Kopya silindi.');
  });
  const share = () => run(async () => {
    if (!broken) return;
    setProgress('Dosya hazırlanıyor…');
    try { await shareBrokenDatabase(broken); } finally { setProgress(null); }
  });
  const removeBroken = () => run(async () => {
    if (!(await confirm({
      title: 'Bozuk veritabanı silinsin mi?', confirmLabel: 'Sil', destructive: true,
      message: 'İçindeki kayıtları onarma şansı kalmaz. Önce dosyayı paylaşıp saklamanız önerilir. Uygulamadaki kayıtlarınız etkilenmez.',
    }))) return;
    deleteBrokenDatabase();
    await refresh();
    toast('Dosya silindi.');
  });

  if (!copy && !broken) return null;
  return (
    <>
      {copy ? (
        <Section title="Geri yüklemeden önceki kayıtlar">
          <Card>
            <Txt variant="small">Son geri yüklemeden önce bu telefonda olan kayıtlar ve fotoğraflar. Yanlış yedeği yüklediyseniz onlara dönebilirsiniz.</Txt>
            <InfoRow label="Saklandı" value={formatDateTime(copy.createdAt)} />
            <InfoRow label="Kapladığı yer" value={formatSize(copy.size)} />
            <Button kind="secondary" title="Geri yüklemeyi geri al" icon="arrow-undo-outline" disabled={busy} onPress={undo} />
            <Button kind="ghost" title="Kopyayı sil" disabled={busy} onPress={removeCopy} />
          </Card>
        </Section>
      ) : null}
      {broken ? (
        <Section title="Açılamayan eski veritabanı">
          <Card>
            <Txt variant="small">Kurtarma sırasında ayrılan dosya. Yedekte olmayan kayıtları bir uzman bu dosyadan çıkarabilir.</Txt>
            <InfoRow label="Ayrıldı" value={formatDateTime(broken.at)} />
            <InfoRow label="Kapladığı yer" value={formatSize(broken.size)} />
            <Button kind="secondary" title="Dosyayı paylaş" icon="share-outline" disabled={busy} onPress={share} />
            <Button kind="ghost" title="Dosyayı sil" disabled={busy} onPress={removeBroken} />
          </Card>
        </Section>
      ) : null}
      <ProgressModal text={progress} />
    </>
  );
}
