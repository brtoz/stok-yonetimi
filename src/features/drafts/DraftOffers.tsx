import { useRouter, type Href } from 'expo-router';
import { useState, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';

import type { ExpectedSale } from '@/features/transactions/moment';
import { addDays, formatDayShort, formatTime, toDay } from '@/lib/dates';
import { getDraftVersion, removeDraft, subscribeDrafts } from '@/lib/drafts';
import { colors, spacing } from '@/theme';
import { Button, Card, confirm, Icon, IconButton, Txt, useQuery, type IconName } from '@/ui';

import { listOpenDrafts, type OpenDraft } from './resume';
import type { DraftKind } from './types';

const KINDS: Record<DraftKind, { name: string; icon: IconName; path: Href & string }> = {
  count: { name: 'sayım', icon: 'clipboard-outline', path: '/stock/count' },
  sale: { name: 'satış', icon: 'cart-outline', path: '/sale/new' },
  purchase: { name: 'alış', icon: 'bag-outline', path: '/purchase/new' },
};
const when = (at: number) => {
  const day = toDay(at);
  return `${day === toDay() ? 'bugün' : day === addDays(toDay(), -1) ? 'dün' : formatDayShort(day)} ${formatTime(at)}`;
};
const sameRow = (a: ExpectedSale | undefined, b: ExpectedSale) => !!a && a.day === b.day && a.branchId === b.branchId && a.amount === b.amount && a.reference === b.reference;

/** Biriken sepetler ana sayfanın düğmelerini aşağı itmesin. */
const SHOWN = 2;

/**
 * Yarım kalan işler. Form ekranında `kind` ve `onResume` verilir; ana ekranda hepsi listelenir ve kendi ekranını açar.
 * `expected`: mutabakattan açılan satışta yalnızca aynı POS satırının taslağı önerilir.
 */
export function DraftOffers({ kind, expected, onResume }: { kind?: DraftKind; expected?: ExpectedSale; onResume?: (id: string) => void }) {
  const router = useRouter();
  const [all, setAll] = useState(false);
  const version = useSyncExternalStore(subscribeDrafts, getDraftVersion, getDraftVersion);
  const drafts = useQuery((db) => listOpenDrafts(db, kind), [kind, version]).data?.filter((d) => !expected || sameRow(d.expected, expected));
  if (!drafts?.length) return null;

  const resume = (d: OpenDraft) => (onResume ? onResume(d.id) : router.push({ pathname: KINDS[d.kind].path as '/sale/new', params: { draft: d.id } }));
  const remove = async (d: OpenDraft) => {
    const { name } = KINDS[d.kind];
    if (await confirm({ title: `Yarım kalan ${name} silinsin mi?`, message: `${d.summary}, ${when(d.savedAt)}. Silinen ${name} geri getirilemez.`, confirmLabel: 'Sil', destructive: true })) removeDraft(d.kind, d.id);
  };
  return (
    <View style={styles.list}>
      {(all ? drafts : drafts.slice(0, SHOWN)).map((d) => {
        const { name, icon } = KINDS[d.kind];
        const label = `Yarım kalan ${name}, ${d.summary}, ${when(d.savedAt)}`;
        return (
          <Card key={d.id} style={styles.card}>
            <View style={styles.row}>
              <Icon name={icon} color={colors.warningText} />
              <View style={styles.flex}>
                <Txt variant="strong">Yarım kalan {name}</Txt>
                <Txt variant="small">{d.summary}, {when(d.savedAt)}</Txt>
              </View>
              <IconButton name="trash-outline" label={`${label}: sil`} color={colors.textMuted} onPress={() => void remove(d)} />
              <Button title="Devam et" onPress={() => resume(d)} />
            </View>
          </Card>
        );
      })}
      {drafts.length > SHOWN ? <Button kind="ghost" title={all ? 'Daha az göster' : `${drafts.length - SHOWN} yarım kalan iş daha`} onPress={() => setAll(!all)} /> : null}
    </View>
  );
}

/** Ara verildiğinden beri değişenler; okununca kapatılabilir. */
export function ResumeNotes({ notes }: { notes: string[] }) {
  const [open, setOpen] = useState(notes.length > 0);
  if (!open) return null;
  return (
    <Card style={styles.card}>
      <View style={styles.title}>
        <Icon name="refresh-outline" color={colors.warningText} />
        <Txt variant="strong" style={styles.flex}>Siz yokken değişenler</Txt>
        <IconButton name="close" label="Değişiklik bilgisini kapat" color={colors.textMuted} onPress={() => setOpen(false)} />
      </View>
      {notes.map((note) => <Txt key={note}>{note}</Txt>)}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { gap: spacing.sm },
  card: { backgroundColor: colors.warningSoft, borderColor: colors.warningText, padding: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
