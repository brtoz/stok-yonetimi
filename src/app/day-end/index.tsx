import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import type { Db } from '@/db/types';
import { coverage, dayEndBranch, dayEndReport, differenceText } from '@/features/reports/dayEnd';
import { ExportButton } from '@/features/reports/ExportButton';
import { getBranchLabel, getClosingsOfDay } from '@/features/reports/queries';
import { ReportList } from '@/features/reports/ReportList';
import { addDays, formatDateTime, formatDay, isDay, toDay, type Day } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { buildDayEnd, closeDay, getClosing, type DayEndData } from '@/services/dayEnd';
import { getSettings } from '@/services/settings';
import { spacing } from '@/theme';
import {
  BranchFilter, Button, Card, confirm, DateField, ErrorState, Field, IconButton, InfoRow, ListRow, Loading, Notice, Screen, Section, toast, useAction, useQuery,
} from '@/ui';

const figures = (d: DayEndData) => JSON.stringify([d.summary, d.products.map((p) => [p.product_id, p.quantity, p.revenue]), d.pos]);

async function load(db: Db, day: Day, branchId?: number) {
  const createdAt = Date.now();
  const data = await buildDayEnd(db, day, branchId);
  const closings = await getClosingsOfDay(db, day, branchId);
  const multi = (await getBranchLabel(db)) !== undefined;
  const branch = dayEndBranch(data, multi);
  const last = closings.length ? await getClosing(db, closings[0].id) : null;
  return {
    data, closings, branch, today: toDay(),
    changed: !!last && figures(last.data) !== figures(data),
    result: dayEndReport(data, { branch, businessName: (await getSettings(db)).businessName, createdAt }),
  };
}

export default function DayEndScreen() {
  const params = useLocalSearchParams<{ day?: string; branch?: string }>();
  const router = useRouter();
  const [day, setDay] = useState<Day>(() => (params.day && isDay(params.day) && params.day <= toDay() ? params.day : toDay()));
  const [branch, setBranch] = useState<number | null>(() => Number(params.branch) || null);
  const [note, setNote] = useState('');
  const { data: view, error, refresh } = useQuery((db) => load(db, day, branch ?? undefined), [day, branch]);
  const { busy, run } = useAction();

  const change = (next: Day) => { setDay(next); setNote(''); };
  const archive = async () => {
    if (!view) return;
    const revision = (view.closings[0]?.revision ?? 0) + 1;
    const ok = await confirm({
      title: revision === 1 ? 'Gün sonu arşivlensin mi?' : `Revizyon ${revision} oluşturulsun mu?`,
      message: `${formatDay(day)}${view.branch ? ` · ${view.branch}` : ''} rakamlarının kopyası saklanır. Stok ve satış kayıtları değişmez.${revision > 1 ? ' Önceki arşiv kaydı silinmez.' : ''}${day === view.today ? ' Gün henüz bitmedi; sonraki satışlar için raporu yeniden almanız gerekir.' : ''}`,
      confirmLabel: 'Arşivle',
    });
    if (!ok) return;
    const id = await run((db) => closeDay(db, day, note, branch ?? undefined));
    if (id === undefined) return;
    setNote('');
    toast('Gün sonu raporu arşivlendi.');
    router.push(`/day-end/${id}`);
  };

  // Gün değişirken eski günün rakamları yeni tarihin altında görünmesin.
  const ready = view && view.data.day === day && (view.data.branchId ?? null) === branch;
  const picker = (
    <View style={{ gap: spacing.md }}>
    <BranchFilter value={branch} onChange={(next) => { setBranch(next); setNote(''); }} />
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing.xs }}>
      <IconButton name="chevron-back" label="Önceki gün" onPress={() => change(addDays(day, -1))} />
      <DateField value={day} max={view?.today ?? day} onChange={change} />
      {view && day < view.today ? <IconButton name="chevron-forward" label="Sonraki gün" onPress={() => change(addDays(day, 1))} /> : <View style={{ width: 44 }} />}
    </View>
    </View>
  );
  // Birden çok şubenin raporu varsa hangi şubeye bakılacağı POS ekranında seçilir.
  const posBranches = view?.data.posBranchIds ?? [];
  const posHref = !view?.data.pos ? '/pos/import' as const : branch ?? (posBranches.length === 1 ? posBranches[0] : null) ? `/pos/${day}?branch=${branch ?? posBranches[0]}` as const : '/pos' as const;
  return (
    <Screen scroll={false} footer={ready ? <Button icon="archive-outline" title={`${view.closings.length ? 'Yeniden arşivle' : 'Günü arşivle'}${view.branch ? ` · ${view.branch}` : ''}`} loading={busy} onPress={archive} /> : undefined}>
      <Stack.Screen options={{ title: 'Gün sonu' }} />
      {error ? <ErrorState message={error} onRetry={refresh} /> : !ready ? <View style={{ padding: spacing.lg }}>{picker}<Loading /></View> : (
        <ReportList
          result={view.result}
          top={(
            <>
              {picker}
              {view.closings.length === 0 ? null : view.changed
                ? <Notice tone="warning" icon="alert-circle-outline" text={`Son arşivden (${formatDateTime(view.closings[0].created_at)}) sonra bu günün rakamları değişti. Güncel hâlini saklamak için yeniden arşivleyin.`} />
                : <Notice tone="success" icon="checkmark-circle-outline" text={`Bu gün arşivlendi (${formatDateTime(view.closings[0].created_at)}). Rakamlar arşivle aynı.`} />}
              <Card style={{ gap: 0 }}>
                <InfoRow label="Kapsanan aralık" value={coverage(view.data)} />
                <InfoRow label="Saat dilimi" value={view.data.timeZone} />
                {view.data.cash ? <InfoRow label="Kasada olması gereken nakit" value={formatMoney(view.data.cash.expected)} /> : null}
                <InfoRow label="POS farkı" value={view.data.posDifference === null ? 'Rapor yüklenmemiş' : differenceText(view.data.posDifference)} />
              </Card>
              <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                <View style={{ flex: 1 }}><ExportButton doc={view.result.doc} /></View>
                <Button kind="secondary" icon="card-outline" title={view.data.pos ? 'Mutabakat' : 'POS yükle'} style={{ flex: 1 }} onPress={() => router.push(posHref)} />
              </View>
            </>
          )}
          bottom={(
            <View style={{ gap: spacing.lg }}>
              <Section title="Arşiv">
                <Notice text="Arşivlemek o anki rakamların kopyasını saklar; stok ve satışları değiştirmez. Aynı gün yeniden arşivlenirse önceki kayıt silinmez, yeni bir revizyon açılır." />
                {view.closings.length ? (
                  <Card style={{ gap: 0, paddingVertical: spacing.xs }}>
                    {view.closings.map((c) => (
                      <ListRow key={c.id} icon="archive-outline" title={`Revizyon ${c.revision}`} subtitle={[formatDateTime(c.created_at), c.note].filter(Boolean).join(' · ')} chevron onPress={() => router.push(`/day-end/${c.id}`)} />
                    ))}
                  </Card>
                ) : null}
              </Section>
              <Field label="Not (isteğe bağlı)" hint="Arşiv kaydına eklenir." value={note} onChangeText={setNote} multiline maxLength={500} placeholder="Örn. kasada 20 ₺ fazla çıktı" />
            </View>
          )}
        />
      )}
    </Screen>
  );
}
