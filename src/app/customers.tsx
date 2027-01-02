import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';

import { CustomerCard } from '@/features/customers/CustomerCard';
import { ListFooter } from '@/features/stock/ListFooter';
import { usePaged } from '@/features/stock/usePaged';
import { formatMoney } from '@/lib/numbers';
import { getReceivables, listCustomers, type CustomerFilter, type CustomerSort } from '@/services/customers';
import { colors, spacing } from '@/theme';
import { Button, Card, Chip, ChipRow, EmptyState, ErrorState, fitFont, Loading, Notice, Screen, SearchBar, Segmented, Txt, useDebounced, useQuery } from '@/ui';

type ListView = 'all' | CustomerFilter | 'archived';
const SORTS: { value: CustomerSort; label: string }[] = [{ value: 'balance', label: 'Borç' }, { value: 'oldest', label: 'En eski borç' }, { value: 'name', label: 'Ad' }];
const EMPTY: Record<ListView, string> = {
  all: 'Müşteri bulunamadı', debt: 'Borçlu müşteri yok', promise: 'Günü geçen ödeme sözü yok', limit: 'Sınırını aşan müşteri yok', credit: 'Alacaklı müşteri yok', archived: 'Arşivde müşteri yok',
};
const open = (id: number) => router.push({ pathname: '/customer/[id]', params: { id: String(id) } });

export default function CustomersScreen() {
  const params = useLocalSearchParams<{ filter?: string }>();
  const [view, setView] = useState<ListView>(params.filter && params.filter in EMPTY ? params.filter as ListView : 'all');
  const [sort, setSort] = useState<CustomerSort>('balance');
  const [search, setSearch] = useState('');
  const query = useDebounced(search.trim());
  const totals = useQuery(async (db) => ({
    ...(await getReceivables(db)),
    active: (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM customers WHERE is_active = 1'))!.n,
    archived: (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM customers WHERE is_active = 0'))!.n,
  }));
  const { items, error, refresh, hasMore, loadMore } = usePaged((db, limit) => listCustomers(db, {
    search: query, sort, limit, archived: view === 'archived', filter: view === 'all' || view === 'archived' ? undefined : view,
  }), [query, sort, view]);
  const title = <Stack.Screen options={{ title: 'Veresiye defteri' }} />;
  const t = totals.data;

  if (!t || !items) return <Screen>{title}{error ?? totals.error ? <ErrorState message={(error ?? totals.error)!} onRetry={() => { void refresh(); void totals.refresh(); }} /> : <Loading />}</Screen>;
  if (!t.active && !t.archived) {
    return (
      <Screen>
        {title}
        <Card>
          <EmptyState icon="book-outline" title="Veresiye defteriniz boş" message="Kâğıt defterdeki müşterileri borçlarıyla birlikte aktarın ya da yalnızca müşteri ekleyin. Sonraki veresiyeleri satış ekranından yazarsınız." />
          <Button icon="book-outline" title="Defterden borç aktar" onPress={() => router.push('/customer/new?opening=1')} />
          <Button kind="secondary" icon="person-add-outline" title="Müşteri ekle" onPress={() => router.push('/customer/new')} />
        </Card>
        <Steps />
      </Screen>
    );
  }
  const chips: { value: ListView; label: string; count: number }[] = [
    { value: 'debt', label: 'Borçlu', count: t.debtors }, { value: 'promise', label: 'Söz günü geçen', count: t.promisePassed }, { value: 'limit', label: 'Sınırı aşan', count: t.overLimit },
    { value: 'credit', label: 'Alacaklı', count: t.creditors }, { value: 'archived', label: 'Arşiv', count: t.archived },
  ];
  const debt = formatMoney(t.debt);
  const header = (
    <View style={styles.header}>
      <Card style={styles.total}>
        <Txt color={colors.textMuted}>Toplam veresiye alacağınız</Txt>
        <Txt style={[styles.totalValue, fitFont(debt, 34, 290)]}>{debt}</Txt>
        <Txt variant="small">{t.debtors ? `${t.debtors} borçlu müşteri` : 'Borçlu müşteri yok'}{t.creditors ? ` · ${t.creditors} müşterinin ${formatMoney(t.credit)} alacağı var` : ''}</Txt>
      </Card>
      <SearchBar value={search} onChangeText={setSearch} placeholder="Ad veya telefon" />
      <ChipRow>
        <Chip label="Tümü" selected={view === 'all'} onPress={() => setView('all')} />
        {chips.filter((c) => c.count || c.value === view).map((c) => <Chip key={c.value} label={`${c.label} (${c.count})`} selected={c.value === view} onPress={() => setView(c.value)} />)}
      </ChipRow>
      <Segmented options={SORTS} value={sort} onChange={setSort} />
      {error ? <Notice tone="danger" text={error} /> : null}
    </View>
  );
  return (
    <Screen scroll={false} footer={(
      <View style={styles.buttons}>
        <Button kind="secondary" title="Defterden aktar" style={styles.flex} onPress={() => router.push('/customer/new?opening=1')} />
        <Button title="Müşteri ekle" style={styles.flex} onPress={() => router.push('/customer/new')} />
      </View>
    )}>
      {title}
      <FlatList data={items} keyExtractor={(c) => String(c.id)} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.list} onEndReached={loadMore}
        ListHeaderComponent={header}
        renderItem={({ item }) => <CustomerCard customer={item} onPress={() => open(item.id)} />}
        ListEmptyComponent={<EmptyState icon={query ? 'search-outline' : 'people-outline'} title={query ? 'Müşteri bulunamadı' : EMPTY[view]}
          action={query ? { label: 'Aramayı temizle', onPress: () => setSearch('') } : view !== 'all' ? { label: 'Tüm müşteriler', onPress: () => setView('all') } : undefined} />}
        ListFooterComponent={hasMore ? <ListFooter hasMore /> : undefined} />
    </Screen>
  );
}

const STEPS = [
  ['Müşteriyi ekleyin', 'Ad yeterli; telefon ve veresiye sınırı isteğe bağlıdır.'],
  ['Veresiyeyi satışta yazın', 'Ödeme adımında Veresiye seçin. Bir kısmı peşin alınabilir.'],
  ['Tahsilatı müşteri sayfasından girin', 'Kalan borç ve hareketler kendiliğinden güncellenir.'],
];
const Steps = () => (
  <Card style={{ gap: spacing.md }}>
    {STEPS.map(([title, text], i) => (
      <View key={title} style={styles.step}>
        <Txt variant="strong" color={colors.primary}>{i + 1}.</Txt>
        <View style={{ flex: 1 }}><Txt variant="strong">{title}</Txt><Txt variant="small">{text}</Txt></View>
      </View>
    ))}
  </Card>
);

const styles = StyleSheet.create({
  flex: { flex: 1 },
  buttons: { flexDirection: 'row', gap: spacing.sm },
  list: { padding: spacing.lg, gap: spacing.sm, flexGrow: 1 },
  header: { gap: spacing.md, marginBottom: spacing.xs },
  total: { gap: 2 },
  totalValue: { fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
  step: { flexDirection: 'row', gap: spacing.sm },
});
