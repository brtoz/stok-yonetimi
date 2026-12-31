import Constants from 'expo-constants';
import { Stack, useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { IntegritySection } from '@/features/settings/IntegritySection';
import { saveNotificationSettings } from '@/services/notifications';
import { getSettings, updateSettings, type Settings } from '@/services/settings';
import { spacing } from '@/theme';
import { Button, Card, Chip, Divider, ErrorState, Field, FieldShell, ListRow, Loading, Screen, Section, Segmented, SwitchRow, toast, Txt, useAction, useQuery } from '@/ui';

const VAT_RATES = [0, 100, 1000, 2000];

export default function SettingsScreen() {
  const { data, error, refresh } = useQuery(getSettings);
  return (
    <Screen>
      <Stack.Screen options={{ title: 'Ayarlar' }} />
      {data ? <SettingsForm settings={data} /> : error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />}
      <IntegritySection />
      <Txt variant="small" style={{ textAlign: 'center' }}>Stok Yönetimi {Constants.expoConfig?.version ?? ''}</Txt>
    </Screen>
  );
}

function SettingsForm({ settings }: { settings: Settings }) {
  const [name, setName] = useState(settings.businessName);
  const router = useRouter();
  const [alertDays, setAlertDays] = useState(String(settings.expiryAlertDays));
  const { busy, run } = useAction();
  const save = (patch: Partial<Settings>, message = 'Ayar kaydedildi.') =>
    void run(async (db) => { await updateSettings(db, patch); toast(message); });
  const days = /^\d+$/.test(alertDays.trim()) && Number(alertDays) >= 1 && Number(alertDays) <= 365 ? Number(alertDays) : null;
  const saveDays = () => {
    if (days === null) return;
    setAlertDays(String(days));
    void run(async (db) => { await saveNotificationSettings(db, { expiryAlertDays: days }); toast('Uyarı süresi kaydedildi.'); });
  };
  const rates = VAT_RATES.includes(settings.defaultVatRate) ? VAT_RATES : [...VAT_RATES, settings.defaultVatRate].sort((a, b) => a - b);

  return (
    <>
      <Section title="İşletme">
        <Card>
          <Field label="İşletme adı" value={name} onChangeText={setName} placeholder="Raporların başlığında görünür" maxLength={80} />
          {name.trim() !== settings.businessName ? <Button title="Adı kaydet" loading={busy} onPress={() => { setName(name.trim()); save({ businessName: name.trim() }, 'İşletme adı kaydedildi.'); }} /> : null}
        </Card>
      </Section>
      <Section title="Kâr hesabı">
        <Card style={styles.group}>
          <FieldShell label="Maliyet yöntemi" hint={settings.costMethod === 'average'
            ? 'Farklı fiyatlardan aldığınız malın ortalaması maliyet sayılır. Çoğu market için uygundur.'
            : 'Son kullanma tarihi en yakın parti önce satılmış sayılır, tarih yoksa ilk alınan önce çıkar. Maliyet o partinin alış fiyatıdır.'}>
            <Segmented options={[{ value: 'average', label: 'Ağırlıklı ortalama' }, { value: 'fifo', label: 'Parti maliyeti' }]} value={settings.costMethod} onChange={(costMethod) => save({ costMethod })} />
          </FieldShell>
          <Txt variant="small">Değişiklik yalnızca bundan sonraki satışları etkiler; geçmiş kârlar aynı kalır.</Txt>
          <FieldShell label="Kâr hesabında KDV" hint={settings.profitVat === 'included'
            ? 'Kâr = KDV dahil satış − KDV dahil alış. Ödeyeceğiniz KDV düşülmediği için gerçek kazancınızdan yüksek görünebilir.'
            : 'Satış ve alıştan KDV ayrıştırılır; kâr KDV hariç tutarlarla gösterilir.'}>
            <Segmented options={[{ value: 'included', label: 'KDV dahil' }, { value: 'excluded', label: 'KDV hariç' }]} value={settings.profitVat} onChange={(profitVat) => save({ profitVat })} />
          </FieldShell>
          <Txt variant="small">Yalnızca raporların gösterimini değiştirir; geçmiş dönemler de seçtiğiniz yöntemle gösterilir. Kapatılmış gün sonları değişmez.</Txt>
        </Card>
      </Section>
      <Section title="Stok ve ürün">
        <Card style={styles.group}>
          <SwitchRow label="Stok eksiye düşebilsin" value={settings.allowNegativeStock} onChange={(allowNegativeStock) => save({ allowNegativeStock })}
            description={settings.allowNegativeStock ? 'Stokta görünmeyen ürün de satılabilir. Eksiye düşen ürünlerin maliyeti tahminidir; alışları girmeyi unutmayın.' : 'Stokta olmayan ürünün satışı engellenir.'} />
          <View style={styles.field}>
            <Field label="SKT uyarı süresi" value={alertDays} onChangeText={setAlertDays} keyboardType="number-pad" suffix="gün önce" maxLength={3} selectTextOnFocus
              error={alertDays.trim() && days === null ? '1 ile 365 arasında bir gün sayısı yazın.' : null} hint="Kendi uyarı süresi olmayan bütün ürünlerde geçerlidir." />
            {alertDays.trim() !== String(settings.expiryAlertDays) ? <Button title="Süreyi kaydet" loading={busy} disabled={days === null} onPress={saveDays} /> : null}
          </View>
          <FieldShell label="Varsayılan KDV oranı" hint="Yeni ürün eklerken hazır gelir; mevcut ürünleri değiştirmez.">
            <View style={styles.chips}>
              {rates.map((rate) => <Chip key={rate} label={`%${String(rate / 100).replace('.', ',')}`} selected={rate === settings.defaultVatRate} onPress={() => save({ defaultVatRate: rate })} />)}
            </View>
          </FieldShell>
        </Card>
      </Section>
      <Section title="Bildirim ve yedek">
        <Card style={styles.links}>
          <ListRow icon="notifications-outline" title="Bildirimler" subtitle={settings.notificationsEnabled ? `Açık · SKT ${settings.notifyTime}, gün sonu ${settings.dayEndTime}` : 'Telefona bildirim gönderilmiyor'} chevron onPress={() => router.push('/settings/notifications')} />
          <Divider />
          <ListRow icon="cloud-upload-outline" title="Yedekleme" subtitle="Google Drive ve dosya yedeği" chevron onPress={() => router.push('/settings/backup')} />
        </Card>
      </Section>
    </>
  );
}

const styles = StyleSheet.create({
  group: { gap: spacing.lg },
  field: { gap: spacing.sm },
  links: { gap: 0, paddingVertical: spacing.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
