import { StyleSheet, View } from 'react-native';

import { getBackupState } from '@/services/backupReminder';
import { saveNotificationSettings } from '@/services/notifications';
import { getSettings } from '@/services/settings';
import { spacing } from '@/theme';
import { Card, Chip, FieldShell, Notice, Section, toast, useAction, useQuery } from '@/ui';

const DAYS = [3, 7, 14, 30];

export function ReminderSection() {
  const { data } = useQuery(async (db) => {
    const settings = await getSettings(db);
    return { days: settings.backupReminderDays, alert: (await getBackupState(db, settings)).alert };
  });
  const { run } = useAction();
  if (!data) return null;
  const save = (backupReminderDays: number) => void run(async (db) => {
    await saveNotificationSettings(db, { backupReminderDays });
    toast(backupReminderDays ? 'Hatırlatma süresi kaydedildi.' : 'Hatırlatma kapatıldı.');
  });
  const days = !data.days || DAYS.includes(data.days) ? DAYS : [...DAYS, data.days].sort((a, b) => a - b);
  return (
    <Section title="Yedek hatırlatması">
      <Card>
        {data.alert?.kind === 'old' ? <Notice tone="warning" icon="cloud-offline-outline" text={`${data.alert.title}. ${data.alert.subtitle}`} /> : null}
        <FieldShell label="Son yedek kaç günden eskiyse hatırlatılsın?" hint={data.days
          ? 'Yeni kayıt girildiyse ana sayfada uyarı çıkar. Telefona da bildirim gelmesi için bildirimler açık olmalıdır.'
          : 'Yedek geciktiğinde uyarılmazsınız. Otomatik Drive yedeği alınamazsa yine uyarı çıkar.'}>
          <View style={styles.chips}>
            {days.map((n) => <Chip key={n} label={`${n} gün`} selected={n === data.days} onPress={() => save(n)} />)}
            <Chip label="Kapalı" selected={!data.days} onPress={() => save(0)} />
          </View>
        </FieldShell>
      </Card>
    </Section>
  );
}

const styles = StyleSheet.create({ chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm } });
