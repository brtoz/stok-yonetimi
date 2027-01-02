import { useState } from 'react';
import { View } from 'react-native';

import { addDays, endOfMonth, formatDay, toDay, type Day } from '@/lib/dates';
import { setPromisedDay } from '@/services/customers';
import { spacing } from '@/theme';
import { Button, Chip, DateField, Sheet, toast, Txt, useAction } from '@/ui';

/** Ödeme sözü günü. Açılışta kurulduğu için kayıtlı gün hazır gelir. */
export function PromiseSheet({ customerId, value, onClose }: { customerId: number; value: Day | null; onClose: () => void }) {
  const today = toDay();
  const [day, setDay] = useState<Day>(value && value >= today ? value : addDays(today, 7));
  const { busy, run } = useAction();
  const save = async (next: Day | null) => {
    if (!(await run(async (db) => { await setPromisedDay(db, customerId, next); return true; }))) return;
    toast(next ? 'Ödeme sözü kaydedildi.' : 'Ödeme sözü kaldırıldı.');
    onClose();
  };
  const options = [
    { label: 'Yarın', day: addDays(today, 1) }, { label: '1 hafta', day: addDays(today, 7) }, { label: '15 gün', day: addDays(today, 15) }, { label: 'Ay sonu', day: endOfMonth(today) },
  ];
  return (
    <Sheet visible onClose={onClose} title="Ödeme sözü">
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>{options.map((o) => <Chip key={o.label} label={o.label} selected={o.day === day} onPress={() => setDay(o.day)} />)}</View>
      <DateField label="Söz verilen gün" value={day} min={today} onChange={setDay} />
      <Txt variant="small">{formatDay(day)} geçer ve borç sürerse hatırlatılır. Borç kapanınca söz kendiliğinden silinir.</Txt>
      <Button title="Kaydet" loading={busy} onPress={() => void save(day)} />
      {value ? <Button kind="danger" title="Sözü kaldır" disabled={busy} onPress={() => void save(null)} /> : null}
    </Sheet>
  );
}
