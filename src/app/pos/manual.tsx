import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';

import type { ReportType } from '@/features/pos/parse';
import { saveManualReport } from '@/features/pos/service';
import { isDay, toDay } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/numbers';
import { BranchField, Button, Card, DateField, Field, MoneyField, Notice, Screen, Segmented, toast, useAction, useBranches } from '@/ui';

const TYPES: { value: ReportType; label: string }[] = [{ value: 'pos', label: 'POS (yalnız kart)' }, { value: 'register', label: 'Kasa (tüm ödemeler)' }];

export default function ManualReportScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ day?: string; branch?: string }>();
  const branches = useBranches();
  const [chosenBranch, setChosenBranch] = useState<number | null>(Number(params.branch) || null);
  const branchId = chosenBranch ?? branches?.activeId;
  const { busy, run } = useAction();
  const [type, setType] = useState<ReportType>('pos');
  const [day, setDay] = useState(params.day && isDay(params.day) && params.day <= toDay() ? params.day : toDay());
  const [form, setForm] = useState({ total: '', cash: '', card: '', other: '', credit: '', refund: '', count: '', notes: '' });
  const [tried, setTried] = useState(false);
  const set = (key: keyof typeof form) => (text: string) => setForm((f) => ({ ...f, [key]: text }));

  const money = (text: string) => (text.trim() ? parseMoney(text) : undefined);
  const invalid = (text: string) => (money(text) === null ? 'Geçerli bir tutar girin' : null);
  const split = [form.cash, form.card, form.other, form.credit];
  const splitSum = split.reduce((sum, text) => sum + (money(text) ?? 0), 0);
  const hasSplit = type === 'register' && split.some((text) => text.trim());
  // Yalnız dağılım yazıldıysa toplam ondan bulunur
  const total = money(form.total) ?? (hasSplit && !form.total.trim() ? splitSum : null);
  const count = form.count.trim() ? (/^\d{1,6}$/.test(form.count.trim()) ? Number(form.count) : null) : 0;
  const refund = money(form.refund);
  const errors = {
    total: invalid(form.total) ?? (total === null ? 'Rapor toplamını girin' : null),
    refund: invalid(form.refund) ?? (refund && refund < 0 ? 'Artı değer olarak girin' : null),
    count: count === null ? 'Tam sayı girin' : null,
    split: hasSplit && total !== null && splitSum !== total ? `Dağılımın toplamı ${formatMoney(splitSum)}; rapor toplamı ${formatMoney(total)}.` : null,
  };
  const valid = !Object.values(errors).some(Boolean) && !(type === 'register' && split.some(invalid));

  const save = async () => {
    setTried(true);
    if (!valid || total === null) return;
    const id = await run((db) => saveManualReport(db, {
      branchId, day, type, total, refund: refund ?? 0, count: count ?? 0, notes: form.notes,
      ...(hasSplit ? { cash: money(form.cash) ?? 0, card: money(form.card) ?? 0, other: money(form.other) ?? 0, credit: money(form.credit) ?? 0 } : {}),
    }));
    if (id === undefined) return;
    toast('Rapor kaydedildi');
    router.replace(branchId ? `/pos/${day}?branch=${branchId}` : `/pos/${day}`);
  };

  return (
    <Screen footer={<Button title="Kaydet ve karşılaştır" loading={busy} onPress={() => void save()} />}>
      <Stack.Screen options={{ title: 'Raporu elle gir' }} />
      <Segmented options={TYPES} value={type} onChange={setType} />
      <Card style={{ gap: 14 }}>
        <BranchField label="Raporun şubesi" value={branchId ?? null} onChange={setChosenBranch} />
        <DateField label="Rapor tarihi" value={day} max={toDay()} onChange={setDay} />
        <MoneyField label={type === 'pos' ? 'Kart toplamı' : 'Genel toplam'} required value={form.total} onChangeText={set('total')}
          error={tried || form.total ? errors.total : null} hint="İadeler düşülmüş net tutar" />
        {type === 'register' ? (
          <>
            <MoneyField label="Nakit" value={form.cash} onChangeText={set('cash')} error={invalid(form.cash)} />
            <MoneyField label="Kart" value={form.card} onChangeText={set('card')} error={invalid(form.card)} />
            <MoneyField label="Diğer" value={form.other} onChangeText={set('other')} error={invalid(form.other)} />
            <MoneyField label="Veresiye" value={form.credit} onChangeText={set('credit')} error={invalid(form.credit)} hint="Yalnızca raporda ayrı yazıyorsa. Dağılımı bilmiyorsanız dört alanı da boş bırakın" />
            {errors.split ? <Notice tone="danger" text={errors.split} /> : null}
          </>
        ) : null}
      </Card>
      <Card style={{ gap: 14 }}>
        <MoneyField label="İade tutarı" value={form.refund} onChangeText={set('refund')} error={errors.refund} hint="Yalnızca bilgi içindir, toplamdan ayrıca düşülmez" />
        <Field label="İşlem sayısı" keyboardType="number-pad" value={form.count} onChangeText={set('count')} error={errors.count} />
        <Field label="Not" multiline value={form.notes} onChangeText={set('notes')} />
      </Card>
      <Notice text="Elle girilen raporda tek tek işlem olmadığı için yalnızca toplamlar ve ödeme yöntemleri karşılaştırılır." />
    </Screen>
  );
}
