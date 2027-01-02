import { useState } from 'react';
import { Pressable, SectionList, StyleSheet, View } from 'react-native';

import { findSimilarCustomers, getCustomer, saveCustomer } from '@/services/customers';
import { colors, radius, spacing, TOUCH } from '@/theme';
import { Button, EmptyState, ErrorState, Field, FieldShell, Icon, IconButton, ListRow, Loading, Notice, SearchBar, Sheet, toast, Txt, useAction, useDebounced, useQuery } from '@/ui';

import { balanceText } from './labels';
import { listForPicker } from './queries';

type Picked = { id: number; name: string };

/** Müşteri alanı: dokununca arama ve hızlı ekleme paneli açılır. `askFirst`: müşteri seçili değilse panel kendiliğinden açılır. */
export function CustomerPicker({ value, onChange, error, askFirst = false }: { value: number | null; onChange: (customer: Picked | null) => void; error?: string; askFirst?: boolean }) {
  const [open, setOpen] = useState(askFirst && value === null);
  const { data } = useQuery(async (db) => (value === null ? null : getCustomer(db, value)), [value]);
  const selected = value !== null && data?.id === value ? data : null;
  const problem = error ?? (selected && !selected.is_active ? 'Bu müşteri arşivde. Başka bir müşteri seçin.' : null);
  return (
    <FieldShell label="Müşteri" error={problem}>
      <View style={[styles.box, !!problem && { borderColor: colors.danger }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Müşteri: ${selected?.name ?? 'seçilmedi'}`} onPress={() => setOpen(true)} style={styles.main}>
          <Icon name="person-outline" size={20} color={colors.textMuted} />
          <View style={styles.flex}>
            <Txt color={selected ? colors.text : colors.textMuted} numberOfLines={1}>{selected?.name ?? 'Müşteri seçin'}</Txt>
            {selected ? <Txt variant="small" numberOfLines={1}>{balanceText(selected.balance)}</Txt> : null}
          </View>
          {selected ? null : <Icon name="chevron-down" size={18} color={colors.textMuted} />}
        </Pressable>
        {selected ? <IconButton name="close-circle" label="Müşteriyi kaldır" color={colors.textMuted} onPress={() => onChange(null)} /> : null}
      </View>
      <PickerSheet visible={open} value={value} onClose={() => setOpen(false)} onPick={(c) => { onChange(c); setOpen(false); }} />
    </FieldShell>
  );
}

function PickerSheet({ visible, value, onClose, onPick }: { visible: boolean; value: number | null; onClose: () => void; onPick: (customer: Picked) => void }) {
  const [search, setSearch] = useState('');
  /** null: liste; metin: yeni müşteri adı */
  const [name, setName] = useState<string | null>(null);
  const query = useDebounced(search);
  const similarTo = useDebounced(name?.trim() ?? '');
  const { busy, run } = useAction();
  const { data, error, refresh } = useQuery(async (db) => (visible ? listForPicker(db, query) : null), [query, visible]);
  const similar = useQuery(async (db) => (similarTo ? findSimilarCustomers(db, { name: similarTo }) : []), [similarTo]).data;
  const reset = () => { setSearch(''); setName(null); };
  const close = () => { reset(); onClose(); };
  const pick = ({ id, name: picked }: Picked) => { reset(); onPick({ id, name: picked }); };
  const add = async () => {
    const clean = (name ?? '').replace(/\s+/g, ' ').trim();
    if (!clean) return toast('Müşteri adını yazın.', 'danger');
    const id = await run((db) => saveCustomer(db, { name: clean }));
    if (id === undefined) return;
    toast('Müşteri eklendi.');
    pick({ id, name: clean });
  };
  // Arama telefon numarasıysa ad alanına taşınmaz.
  const startNew = () => setName(/\d{3}/.test(search) ? '' : search.trim());

  const sections = data ? [
    { title: 'Son işlem görenler', data: data.recent },
    { title: data.recent.length ? 'Diğer müşteriler' : '', data: data.others },
  ].filter((s) => s.data.length) : [];

  return (
    <Sheet visible={visible} onClose={close} title={name === null ? 'Müşteri seç' : 'Yeni müşteri'} full>
      {name === null ? (
        <>
          <SearchBar value={search} onChangeText={setSearch} placeholder="Ad veya telefon" />
          <Button kind="secondary" icon="person-add-outline" title={search.trim() && !/\d{3}/.test(search) ? `Yeni müşteri: ${search.trim()}` : 'Yeni müşteri'} onPress={startNew} />
          <SectionList sections={sections} keyExtractor={(c) => String(c.id)} keyboardShouldPersistTaps="handled" style={styles.flex} stickySectionHeadersEnabled={false}
            renderSectionHeader={({ section }) => (section.title ? <Txt variant="small" accessibilityRole="header" style={styles.heading}>{section.title}</Txt> : null)}
            // Liste tezgâhta müşterinin önünde açılır; başkalarının borcu yazılmaz.
            renderItem={({ item }) => (
              <ListRow icon="person-outline" title={item.name} subtitle={item.phone ?? item.address ?? undefined} onPress={() => pick(item)}
                right={item.id === value ? <Icon name="checkmark" color={colors.primary} /> : undefined} />
            )}
            ListFooterComponent={data?.hasMore ? <Txt variant="small" style={styles.more}>Devamı için ad veya telefonla arayın.</Txt> : undefined}
            ListEmptyComponent={error ? <ErrorState message={error} onRetry={refresh} /> : !data ? <Loading />
              : query ? <EmptyState icon="search-outline" title="Müşteri bulunamadı" message="Yukarıdaki düğmeyle yeni müşteri ekleyebilirsiniz." />
              : <EmptyState icon="people-outline" title="Henüz müşteri yok" message="Yeni müşteri için yalnızca ad yeterli." />} />
        </>
      ) : (
        <View style={{ gap: spacing.md }}>
          <Field label="Müşteri adı" required value={name} onChangeText={setName} autoFocus autoCapitalize="words" autoComplete="off" maxLength={80} onSubmitEditing={add} returnKeyType="done"
            hint="Telefon ve veresiye sınırını sonra müşteri sayfasından ekleyebilirsiniz." />
          {similar?.length && name.trim() ? (
            <>
              <Notice tone="warning" text="Aynı adla kayıtlı müşteri var. O kişiyse aşağıdan seçin; değilse ayırt edici bir ek yazın." />
              {similar.slice(0, 3).map((c) => <ListRow key={c.id} icon="person-outline" title={c.name} subtitle={c.phone ?? 'Telefon yok'} chevron onPress={() => pick(c)} />)}
            </>
          ) : null}
          <Button title="Ekle ve seç" loading={busy} onPress={add} />
          <Button kind="ghost" title="Listeye dön" onPress={() => setName(null)} />
        </View>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  box: { minHeight: TOUCH + 2, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md },
  main: { flex: 1, minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: 14, paddingVertical: 6 },
  heading: { paddingTop: spacing.sm },
  more: { paddingVertical: spacing.md, textAlign: 'center' },
});
