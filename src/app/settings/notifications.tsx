import { Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, StyleSheet } from 'react-native';

import { getPermission, requestPermission, systemNotificationsAvailable, type Permission } from '@/features/notifications/system';
import { KIND_SETTING, maskTime, parseTimeText, saveNotificationSettings, type NotificationKind } from '@/services/notifications';
import { getSettings, type Settings } from '@/services/settings';
import { spacing } from '@/theme';
import { Button, Card, ErrorState, Field, Loading, Notice, Screen, Section, SwitchRow, toast, Txt, useAction, useQuery } from '@/ui';

const NOW_KINDS: [NotificationKind, string, string][] = [
  ['critical', 'Kritik stok', 'Ürün en az stok seviyesine inince'],
  ['out', 'Stok bitti', 'Ürünün stoku sıfırlanınca'],
  ['price', 'Fiyat değişikliği', 'Alış, satış veya indirimli fiyat değişince'],
];
const TIMED_KINDS: [NotificationKind, string, string][] = [
  ['expiry_soon', 'Yaklaşan SKT', 'Ürün uyarı süresine girdiği gün'],
  ['expiry_today', 'SKT bugün doluyor', 'Son kullanma tarihinin olduğu gün'],
  ['pos', 'Eşleşmeyen POS kaydı', 'Bildirimi açana kadar günde bir kez'],
  ['backup', 'Yedek hatırlatması', 'Yedek geciktiğinde ya da Drive yedeği alınamadığında'],
  ['promise', 'Geçen ödeme sözü', 'Veresiye müşterisinin söz verdiği günün ertesinde'],
];

export default function NotificationSettingsScreen() {
  const { data, error, refresh } = useQuery(getSettings);
  return (
    <Screen>
      <Stack.Screen options={{ title: 'Bildirim ayarları' }} />
      {data ? <Form settings={data} /> : error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />}
    </Screen>
  );
}

function Form({ settings }: { settings: Settings }) {
  const { busy, run } = useAction();
  const [permission, setPermission] = useState<Permission | null>(null);
  const [times, setTimes] = useState({ notifyTime: settings.notifyTime, dayEndTime: settings.dayEndTime });
  const check = useCallback(() => void getPermission().then(setPermission).catch(() => undefined), []);
  useEffect(() => {
    check();
    // İzin telefon ayarlarından verilip dönülünce uyarı kendiliğinden kalkar.
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') check(); });
    return () => subscription.remove();
  }, [check]);

  const save = (patch: Partial<Settings>, message = 'Ayar kaydedildi.') => run(async (db) => { await saveNotificationSettings(db, patch); toast(message); });
  const ask = () => run(async () => setPermission(await requestPermission()));
  const toggle = async (notificationsEnabled: boolean) => {
    // Ayar izin verilmese de açık kalır; izin sonradan verilince bildirimler başlar.
    if (notificationsEnabled) await ask();
    await save({ notificationsEnabled }, notificationsEnabled ? 'Bildirimler açıldı.' : 'Bildirimler kapatıldı.');
  };
  const kindRow = ([kind, label, description]: [NotificationKind, string, string]) => (
    <SwitchRow key={kind} label={label} description={description} value={settings[KIND_SETTING[kind]]} onChange={(value) => void save({ [KIND_SETTING[kind]]: value })} />
  );

  const parsed = { notifyTime: parseTimeText(times.notifyTime), dayEndTime: parseTimeText(times.dayEndTime) };
  const dirty = times.notifyTime !== settings.notifyTime || times.dayEndTime !== settings.dayEndTime;
  const saveTimes = () => {
    const { notifyTime, dayEndTime } = parsed;
    if (!notifyTime || !dayEndTime) return;
    setTimes({ notifyTime, dayEndTime });
    void save({ notifyTime, dayEndTime }, 'Saatler kaydedildi.');
  };
  const timeField = (key: keyof typeof times, label: string, hint: string) => (
    <Field label={label} value={times[key]} onChangeText={(text) => setTimes({ ...times, [key]: maskTime(text) })} placeholder="SS:DD" maxLength={5} keyboardType="number-pad" selectTextOnFocus
      error={times[key].length >= 4 && !parsed[key] ? 'Saati 09:00 gibi yazın.' : null} hint={hint} />
  );

  return (
    <>
      {systemNotificationsAvailable ? (
        <Card>
          <SwitchRow label="Telefona bildirim gönder" value={settings.notificationsEnabled} onChange={(value) => void toggle(value)}
            description="Kapalıyken de bildirimler uygulama içindeki listede görünür." />
          {settings.notificationsEnabled && permission && permission !== 'granted' ? (
            <>
              <Notice tone="warning" icon="alert-circle-outline" text={permission === 'ask'
                ? 'Telefon bu uygulamanın bildirim göstermesine henüz izin vermedi.'
                : 'Bildirim izni kapalı olduğu için telefona bildirim gelmez. İzni telefonun uygulama ayarlarından açabilirsiniz.'} />
              {permission === 'ask'
                ? <Button kind="secondary" title="İzin ver" loading={busy} onPress={() => void ask()} />
                : <Button kind="secondary" icon="settings-outline" title="Telefon ayarlarını aç" onPress={() => void Linking.openSettings()} />}
            </>
          ) : null}
        </Card>
      ) : <Notice text="Telefon bildirimleri yalnızca mobil uygulamada çalışır. Seçtiğiniz türler burada uygulama içi listede görünür." />}

      <Section title="Hemen bildirilenler"><Card>{NOW_KINDS.map(kindRow)}</Card></Section>
      <Section title="Seçtiğiniz saatte bildirilenler">
        <Card style={styles.group}>
          {TIMED_KINDS.map(kindRow)}
          {timeField('notifyTime', 'SKT, POS, yedek ve ödeme sözü saati', 'Aynı günün SKT ve POS uyarıları tek bildirimde toplanır.')}
          {kindRow(['day_end', 'Gün sonu hatırlatması', 'Gün sonu alındıysa o gün bildirim gelmez'])}
          {timeField('dayEndTime', 'Gün sonu saati', 'Genelde kapanışa yakın bir saat uygundur.')}
          {dirty ? <Button title="Saatleri kaydet" loading={busy} disabled={!parsed.notifyTime || !parsed.dayEndTime} onPress={saveTimes} /> : null}
          <Txt variant="small">Telefon pil tasarrufu yaparken bildirim seçtiğiniz saatten biraz geç gelebilir.</Txt>
        </Card>
      </Section>
    </>
  );
}

const styles = StyleSheet.create({ group: { gap: spacing.md } });
