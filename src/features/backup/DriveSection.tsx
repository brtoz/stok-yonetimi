import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';

import { formatDateTime } from '@/lib/dates';
import { errorMessage } from '@/lib/errors';
import { getSettings, updateSettings, type Settings } from '@/services/settings';
import { colors, radius, spacing } from '@/theme';
import { Button, Card, Chip, confirm, Divider, ErrorState, FieldShell, IconButton, InfoRow, ListRow, Loading, Notice, Section, SwitchRow, toast, Txt, useAction, useQuery } from '@/ui';

import {
  backupToDrive, cancelDriveBackup, connectDrive, deleteDriveBackup, disconnectDrive, downloadDriveBackup, driveAccount, driveSupported,
  getDriveJob, listDriveBackups, subscribeDriveJob, type DriveBackup, type DriveJob,
} from './drive';
import { isDriveCode } from './driveErrors';
import { ProgressModal, restoreFrom } from './restore';

const KEEP = [3, 7, 14, 30];
const PAGE = 10;

export function DriveSection() {
  return (
    <Section title="Google Drive’a yedekle">
      {driveSupported ? <DriveAccount /> : (
        <Notice text="Google Drive yedeği yalnızca Android uygulamasında çalışır. Burada yedeği dosya olarak alabilirsiniz." />
      )}
    </Section>
  );
}

type Account = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; email: string | null };

function DriveAccount() {
  const { data: settings, error, refresh } = useQuery(getSettings);
  const [account, setAccount] = useState<Account>({ status: 'loading' });
  const { busy, run } = useAction();
  const load = useCallback(() => {
    driveAccount().then(
      (email) => setAccount({ status: 'ready', email }),
      (e: unknown) => setAccount({ status: 'error', message: errorMessage(e) }),
    );
  }, []);
  useEffect(load, [load]);
  const retry = () => { setAccount({ status: 'loading' }); load(); };

  const connect = () => run(async (db) => {
    const email = await connectDrive(db);
    if (!email) return;
    setAccount({ status: 'ready', email });
    toast('Google Drive bağlandı.');
  });
  const disconnect = () => run(async (db) => {
    if (!(await confirm({
      title: 'Google Drive bağlantısı kesilsin mi?', confirmLabel: 'Bağlantıyı kes', destructive: true,
      message: 'Otomatik yedekleme durur. Drive’daki yedekleriniz silinmez; yeniden bağlanınca burada görünür.',
    }))) return;
    await disconnectDrive(db);
    setAccount({ status: 'ready', email: null });
    toast('Google Drive bağlantısı kesildi.');
  });

  if (error) return <ErrorState message={error} onRetry={refresh} />;
  if (!settings || account.status === 'loading') return <Loading />;
  if (account.status === 'error') {
    return (
      <Card>
        <Notice tone="danger" icon="alert-circle-outline" text={account.message} />
        <Button kind="secondary" title="Tekrar dene" icon="refresh" onPress={retry} />
        <Button kind="ghost" title="Hesabı yeniden bağla" loading={busy} onPress={connect} />
      </Card>
    );
  }
  if (!account.email) {
    return (
      <Card>
        <Txt variant="small">Yedekler kendi Google hesabınızda “Stok Yönetimi Yedekleri” klasöründe durur. Uygulama yalnızca kendi oluşturduğu dosyaları görür; Drive’daki öteki dosyalarınıza erişemez.</Txt>
        {settings.driveAuto ? <Notice tone="warning" icon="alert-circle-outline" text="Google oturumu kapanmış; otomatik yedek alınmıyor. Hesabınızı yeniden bağlayın." /> : null}
        <Button title="Google hesabını bağla" icon="logo-google" loading={busy} onPress={connect} />
      </Card>
    );
  }
  return <DrivePanel key={account.email} email={account.email} settings={settings} onDisconnect={disconnect} />;
}

function DrivePanel({ email, settings, onDisconnect }: { email: string; settings: Settings; onDisconnect: () => void }) {
  const job = useSyncExternalStore(subscribeDriveJob, getDriveJob, getDriveJob);
  const [files, setFiles] = useState<{ data?: DriveBackup[]; error?: string }>({});
  const [progress, setProgress] = useState<string | null>(null);
  const { busy, run } = useAction();
  const load = useCallback(() => {
    listDriveBackups().then((data) => setFiles({ data }), (e: unknown) => setFiles({ error: errorMessage(e) }));
  }, []);
  // Yedekleme bitince (otomatik olan dahil) son yedek zamanı değişir ve liste yenilenir.
  useEffect(load, [load, settings.driveLastAt]);

  const save = (patch: Partial<Settings>) => void run(async (db) => { await updateSettings(db, patch); toast('Ayar kaydedildi.'); });
  const backup = () => run(async (db) => {
    try {
      await backupToDrive(db);
    } catch (error) {
      if (isDriveCode(error, 'drive_cancelled')) { toast('Yedekleme durduruldu.'); return; }
      throw error;
    }
    toast('Yedek Google Drive’a kaydedildi.');
  });
  const restore = (file: DriveBackup) => run(async () => {
    setProgress('Yedek indiriliyor…');
    try {
      const local = await downloadDriveBackup(file.id, (ratio) => setProgress(`Yedek indiriliyor… %${Math.round(ratio * 100)}`));
      await restoreFrom(local, setProgress);
    } finally { setProgress(null); }
  });
  const remove = (file: DriveBackup) => run(async (db) => {
    if (!(await confirm({
      title: 'Yedek silinsin mi?', confirmLabel: 'Sil', destructive: true,
      message: `${formatDateTime(file.createdAt)} tarihli yedek Google Drive’dan kalıcı olarak silinir. Bu işlem geri alınamaz.`,
    }))) return;
    await deleteDriveBackup(db, file.id);
    setFiles((f) => ({ data: f.data?.filter((b) => b.id !== file.id) }));
    toast('Yedek silindi.');
  });

  return (
    <>
      <DriveStatus email={email} settings={settings} job={job} busy={busy} onSave={save} onBackup={backup} onCancel={cancelDriveBackup} onDisconnect={onDisconnect} />
      <DriveFiles files={files} busy={busy || !!job} onRetry={() => { setFiles({}); load(); }} onRestore={restore} onDelete={remove} />
      <ProgressModal text={progress} />
    </>
  );
}

const PHASES: Record<DriveJob['phase'], string> = { preparing: 'Yedek hazırlanıyor…', uploading: 'Yükleniyor…', finishing: 'Denetleniyor…' };

export function DriveStatus({ email, settings, job, busy, onSave, onBackup, onCancel, onDisconnect }: {
  email: string; settings: Settings; job: DriveJob | null; busy: boolean;
  onSave: (patch: Partial<Settings>) => void; onBackup: () => void; onCancel: () => void; onDisconnect: () => void;
}) {
  const keep = KEEP.includes(settings.driveKeep) ? KEEP : [...KEEP, settings.driveKeep].sort((a, b) => a - b);
  const percent = job ? Math.round(job.progress * 100) : 0;
  return (
    <Card style={styles.group}>
      <View>
        <InfoRow label="Hesap" value={email} />
        <InfoRow label="Son yedek" value={settings.driveLastAt ? formatDateTime(settings.driveLastAt) : 'Henüz yok'} />
      </View>
      {settings.driveLastError && !job ? <Notice tone="danger" icon="alert-circle-outline" text={`Son deneme başarısız: ${settings.driveLastError}`} /> : null}
      {job ? (
        <View style={styles.job} accessibilityLiveRegion="polite">
          <InfoRow label={PHASES[job.phase]} value={job.phase === 'uploading' ? `%${percent}` : ''} />
          <View style={styles.track} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: percent }}>
            <View style={[styles.bar, { width: `${percent}%` }]} />
          </View>
          <Txt variant="small">Bu ekrandan çıkabilirsiniz; uygulama açık kaldıkça yükleme sürer.</Txt>
          <Button kind="ghost" title="Durdur" onPress={onCancel} />
        </View>
      ) : <Button title="Şimdi yedekle" icon="cloud-upload-outline" disabled={busy} onPress={onBackup} />}
      <Divider />
      <SwitchRow label="Otomatik yedekle" value={settings.driveAuto} onChange={(driveAuto) => onSave({ driveAuto })}
        description="Kayıtlarda değişiklik varsa günde bir kez yedek alınır. Zamanı telefon belirler; uygulama uzun süre açılmazsa gecikebilir." />
      <SwitchRow label="Yalnızca Wi-Fi’da" value={settings.driveWifiOnly} onChange={(driveWifiOnly) => onSave({ driveWifiOnly })}
        description="Otomatik yedek mobil veriyle yüklenmez. “Şimdi yedekle” her bağlantıda çalışır." />
      <FieldShell label="Saklanacak yedek sayısı" hint="Yeni yedek yüklendikten sonra bu telefonun daha eski yedekleri Drive’dan silinir.">
        <View style={styles.chips}>
          {keep.map((n) => <Chip key={n} label={String(n)} selected={n === settings.driveKeep} onPress={() => onSave({ driveKeep: n })} />)}
        </View>
      </FieldShell>
      <Divider />
      <Button kind="ghost" title="Bağlantıyı kes" disabled={busy || !!job} onPress={onDisconnect} />
    </Card>
  );
}

const formatSize = (bytes: number) => bytes < 1_048_576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1_048_576).toFixed(1).replace('.', ',')} MB`;

export function DriveFiles({ files, busy, onRetry, onRestore, onDelete }: {
  files: { data?: DriveBackup[]; error?: string }; busy: boolean; onRetry: () => void; onRestore: (file: DriveBackup) => void; onDelete: (file: DriveBackup) => void;
}) {
  const [limit, setLimit] = useState(PAGE);
  const rest = (files.data?.length ?? 0) - limit;
  return (
    <Card>
      <Txt variant="strong" accessibilityRole="header">Drive’daki yedekler</Txt>
      {files.error ? (
        <>
          <Notice tone="danger" icon="alert-circle-outline" text={files.error} />
          <Button kind="secondary" title="Tekrar dene" icon="refresh" onPress={onRetry} />
        </>
      ) : !files.data ? <Loading /> : !files.data.length ? <Txt color={colors.textMuted}>Henüz yedek yok. İlk yedeği almak için “Şimdi yedekle”ye dokunun.</Txt> : (
        <View pointerEvents={busy ? 'none' : 'auto'} style={busy && styles.dim}>
          {files.data.slice(0, limit).map((file) => {
            const date = formatDateTime(file.createdAt);
            return (
              <ListRow key={file.id} title={date} subtitle={`${formatSize(file.size)} · ${file.mine ? 'Bu telefon' : 'Başka telefon ya da eski kurulum'}`} right={(
                <View style={styles.actions}>
                  <IconButton name="cloud-download-outline" label={`${date} yedeğini geri yükle`} color={colors.primary} onPress={() => onRestore(file)} />
                  <IconButton name="trash-outline" label={`${date} yedeğini sil`} color={colors.danger} onPress={() => onDelete(file)} />
                </View>
              )} />
            );
          })}
          {rest > 0 ? <Button kind="ghost" title={`Daha fazla göster (${rest})`} onPress={() => setLimit(limit + PAGE)} /> : null}
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  group: { gap: spacing.md },
  job: { gap: spacing.sm },
  track: { height: 8, borderRadius: radius.full, backgroundColor: colors.border, overflow: 'hidden' },
  bar: { height: 8, borderRadius: radius.full, backgroundColor: colors.primary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  actions: { flexDirection: 'row' },
  dim: { opacity: 0.45 },
});
