import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { FlatList, ScrollView, StyleSheet, View } from 'react-native';

import { BalanceValue } from '@/features/customers/BalanceHeader';
import { ageText, CustomerBadges } from '@/features/customers/CustomerCard';
import { call, sendSms, sendWhatsapp } from '@/features/customers/contact';
import { EntrySheet } from '@/features/customers/EntrySheet';
import { LedgerItem } from '@/features/customers/LedgerItem';
import { balanceMessage, whatsappNumber } from '@/features/customers/messages';
import { PromiseSheet } from '@/features/customers/PromiseSheet';
import { ListFooter } from '@/features/stock/ListFooter';
import { usePaged } from '@/features/stock/usePaged';
import { formatDay, toDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { anonymizeCustomer, archiveCustomer, getCustomer, listLedger, unarchiveCustomer, type CustomerDetail, type LedgerRow } from '@/services/customers';
import { getSettings } from '@/services/settings';
import { spacing } from '@/theme';
import { Button, Card, confirm, EmptyState, ErrorState, InfoRow, ListRow, Loading, Notice, Screen, Sheet, toast, Txt, useAction, useBranches, useQuery, type IconName } from '@/ui';

export default function CustomerScreen() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  return <CustomerPage key={id} id={id} />;
}

function CustomerPage({ id }: { id: number }) {
  const multi = useBranches()?.multi ?? false;
  const [sheet, setSheet] = useState<'actions' | 'promise' | null>(null);
  const [entry, setEntry] = useState<LedgerRow | null>(null);
  const { data, error, refresh } = useQuery(async (db) => ({ customer: await getCustomer(db, id), businessName: (await getSettings(db)).businessName }), [id]);
  const ledger = usePaged((db, limit) => listLedger(db, id, { limit }), [id]);
  const title = <Stack.Screen options={{ title: 'Müşteri' }} />;
  const problem = error ?? ledger.error;
  if (!data || !ledger.items) return <Screen>{title}{problem ? <ErrorState message={problem} onRetry={() => { void refresh(); void ledger.refresh(); }} /> : <Loading />}</Screen>;
  const { customer: c, businessName } = data;
  if (!c) return <Screen>{title}<EmptyState title="Müşteri bulunamadı" action={{ label: 'Veresiye defteri', onPress: () => router.replace('/customers') }} /></Screen>;

  const params = { id: String(id) };
  const active = !!c.is_active;
  const collect = () => router.push({ pathname: '/customer/collect/[id]', params });
  const openRow = (row: LedgerRow) => (row.sale_id ? router.push({ pathname: '/sale/[id]', params: { id: String(row.sale_id) } }) : setEntry(row));
  const footer = !active ? undefined : c.balance < 0 ? (
    <View style={styles.buttons}>
      <Button kind="secondary" title="Tahsilat al" icon="cash-outline" style={styles.flex} onPress={collect} />
      <Button title="Para iadesi" icon="arrow-undo-outline" style={styles.flex} onPress={() => router.push({ pathname: '/customer/payback/[id]', params })} />
    </View>
  ) : <Button title="Tahsilat al" icon="cash-outline" onPress={collect} />;

  return (
    <Screen scroll={false} footer={footer}>
      {title}
      <FlatList data={ledger.items} keyExtractor={(r) => `${r.kind}${r.ref_id}`} contentContainerStyle={styles.list} onEndReached={ledger.loadMore}
        ListHeaderComponent={(
          <View style={styles.header}>
            {active ? null : <Notice tone="warning" icon="archive-outline" text={c.anonymized_at ? 'Bu müşterinin kişisel bilgileri silindi. Hareketleri görüntülüyorsunuz.' : 'Bu müşteri arşivde. Hareketleri görüntülüyorsunuz.'} />}
            <Summary customer={c} businessName={businessName} onPromise={active ? () => setSheet('promise') : undefined} />
            <View style={styles.buttons}>
              <Button kind="secondary" icon="document-text-outline" title="Hesap özeti" style={styles.flex} onPress={() => router.push({ pathname: '/customer/statement/[id]', params })} />
              {c.anonymized_at ? null : <Button kind="secondary" icon="ellipsis-horizontal" title="Diğer işlemler" style={styles.flex} onPress={() => setSheet('actions')} />}
            </View>
            {ledger.items.length ? <Txt variant="heading" accessibilityRole="header">Hareketler</Txt> : null}
          </View>
        )}
        renderItem={({ item, index }) => <LedgerItem row={item} first={index === 0} last={index === ledger.items!.length - 1} multi={multi} onPress={() => openRow(item)} />}
        ListEmptyComponent={<EmptyState icon="book-outline" title="Henüz hareket yok" message={active ? 'Veresiye satış yapınca ya da defterdeki borcu aktarınca burada görünür.' : undefined}
          action={active ? { label: 'Defterden borç aktar', onPress: () => router.push({ pathname: '/customer/opening/[id]', params }) } : undefined} />}
        ListFooterComponent={ledger.hasMore ? <ListFooter hasMore /> : undefined} />
      <ActionsSheet customer={c} visible={sheet === 'actions'} onClose={() => setSheet(null)} onPromise={() => setSheet('promise')} />
      {sheet === 'promise' ? <PromiseSheet customerId={id} value={c.promised_day} onClose={() => setSheet(null)} /> : null}
      {entry ? <EntrySheet row={entry} name={c.name} businessName={businessName} multi={multi} canCancel={!c.anonymized_at} onClose={() => setEntry(null)} /> : null}
    </Screen>
  );
}

function Summary({ customer: c, businessName, onPromise }: { customer: CustomerDetail; businessName: string; onPromise?: () => void }) {
  const phone = c.phone;
  const text = balanceMessage(c, businessName);
  const hasInfo = (c.balance > 0 && !!onPromise) || c.credit_limit !== null || !!(c.last_collection_at || phone || c.address || c.note);
  const room = c.credit_limit === null ? 0 : c.credit_limit - c.balance;
  return (
    <>
      <Card>
        <Txt variant="title" accessibilityRole="header">{c.name}</Txt>
        <BalanceValue balance={c.balance} />
        {c.oldest_debt_day ? <Txt variant="small">En eski borç {formatDay(c.oldest_debt_day)} ({ageText(c.oldest_debt_day)})</Txt> : null}
        <CustomerBadges customer={c} />
        {phone ? (
          <View style={styles.contact}>
            <Button kind="secondary" title="Ara" icon="call-outline" style={styles.contactButton} onPress={() => call(phone)} />
            {whatsappNumber(phone) ? <Button kind="secondary" title="WhatsApp" icon="logo-whatsapp" style={styles.contactButton} onPress={() => sendWhatsapp(phone, text)} /> : null}
            <Button kind="secondary" title="SMS" icon="chatbubble-outline" style={styles.contactButton} onPress={() => sendSms(phone, text)} />
          </View>
        ) : null}
      </Card>
      {hasInfo ? <Card style={styles.info}>
        {c.balance > 0 && onPromise ? (
          <ListRow icon="calendar-outline" iconTone={c.promised_day && c.promised_day < toDay() ? 'warning' : 'primary'} title={c.promised_day ? `Ödeme sözü: ${formatDay(c.promised_day)}` : 'Ödeme sözü ekle'}
            subtitle={c.promised_day ? (c.promised_day < toDay() ? 'Söz verilen gün geçti' : 'Günü geçerse hatırlatılır') : 'Söz verilen gün geçerse hatırlatılır'} chevron onPress={onPromise} />
        ) : null}
        <View>
          {c.credit_limit === null ? null : <InfoRow label={`Veresiye sınırı ${formatMoney(c.credit_limit)}`} value={room < 0 ? `${formatMoney(-room)} aşıldı` : `${formatMoney(room)} kaldı`} />}
          {c.last_collection_at ? <InfoRow label="Son tahsilat" value={formatDay(toDay(c.last_collection_at))} /> : null}
          {phone ? <InfoRow label="Telefon" value={phone} /> : null}
          {c.address ? <InfoRow label="Adres" value={c.address} /> : null}
          {c.note ? <InfoRow label="Not" value={c.note} /> : null}
        </View>
      </Card> : null}
    </>
  );
}

function ActionsSheet({ customer: c, visible, onClose, onPromise }: { customer: CustomerDetail; visible: boolean; onClose: () => void; onPromise: () => void }) {
  const { run } = useAction();
  const params = { id: String(c.id) };
  const leave = (go: () => void) => () => { onClose(); go(); };
  /** Bakiye varken neden yapılamadığı söylenir. */
  const settled = async (action: string) => {
    if (c.balance === 0) return true;
    await confirm({
      title: 'Önce bakiye sıfırlanmalı', confirmLabel: 'Tamam', cancelLabel: null,
      message: `${action} için müşterinin borcu ya da alacağı olmamalı. ${c.balance > 0 ? `Kalan borç ${formatMoney(c.balance)}: tahsil edin ya da borcu silin.` : `Alacağı ${formatMoney(-c.balance)}: para iadesi yapın.`}`,
    });
    return false;
  };
  const archive = async () => {
    if (!(await settled('Arşivlemek'))) return;
    if (!(await confirm({ title: 'Müşteri arşivlensin mi?', message: `${c.name} listeden ve müşteri seçiminden kalkar. Hareketleri durur; istediğinizde arşivden çıkarabilirsiniz.`, confirmLabel: 'Arşivle' }))) return;
    if (!(await run(async (db) => { await archiveCustomer(db, c.id); return true; }))) return;
    toast('Müşteri arşivlendi.');
  };
  const anonymize = async () => {
    if (!(await settled('Kişisel bilgileri silmek'))) return;
    if (!(await confirm({
      title: 'Kişisel bilgiler silinsin mi?', confirmLabel: 'Sil', destructive: true,
      message: `${c.name} için ad, telefon, adres ve notlar kalıcı olarak silinir, müşteri arşive alınır. Satışlar ve tutarlar değişmez. Satış notlarına yazdıklarınız ve eski yedekler etkilenmez. Bu işlem geri alınamaz.`,
    }))) return;
    if (!(await run(async (db) => { await anonymizeCustomer(db, c.id); return true; }))) return;
    toast('Kişisel bilgiler silindi.');
  };
  const restore = async () => {
    if (await run(async (db) => { await unarchiveCustomer(db, c.id); return true; })) toast('Müşteri arşivden çıkarıldı.');
  };
  const rows: { title: string; subtitle: string; icon: IconName; danger?: boolean; onPress: () => void }[] = [
    ...(c.is_active ? [
      { title: 'Bilgileri düzenle', subtitle: 'Ad, telefon, veresiye sınırı, not', icon: 'create-outline' as const, onPress: () => router.push({ pathname: '/customer/edit/[id]', params }) },
      ...(c.balance > 0 ? [{ title: 'Ödeme sözü', subtitle: c.promised_day ? formatDay(c.promised_day) : 'Söz verilen günü yazın', icon: 'calendar-outline' as const, onPress: onPromise }] : []),
      { title: 'Defterden borç aktar', subtitle: 'Kâğıt defterde kalan borcu ekleyin', icon: 'book-outline' as const, onPress: () => router.push({ pathname: '/customer/opening/[id]', params }) },
      { title: 'Borç sil veya düzelt', subtitle: 'Kasaya girmeyen düzeltme', icon: 'remove-circle-outline' as const, onPress: () => router.push({ pathname: '/customer/correct/[id]', params }) },
      ...(c.balance < 0 ? [{ title: 'Para iadesi', subtitle: 'Alacağını geri verin', icon: 'arrow-undo-outline' as const, onPress: () => router.push({ pathname: '/customer/payback/[id]', params }) }] : []),
      { title: 'Arşivle', subtitle: 'Listeden kaldırın, hareketleri dursun', icon: 'archive-outline' as const, onPress: () => void archive() },
    ] : [{ title: 'Arşivden çıkar', subtitle: 'Yeniden veresiye yazabilirsiniz', icon: 'arrow-up-circle-outline' as const, onPress: () => void restore() }]),
    { title: 'Kişisel bilgileri sil', subtitle: 'Ad, telefon, adres ve notlar kalıcı silinir', icon: 'trash-outline', danger: true, onPress: () => void anonymize() },
  ];
  return (
    <Sheet visible={visible} onClose={onClose} title="Diğer işlemler">
      <ScrollView style={styles.actions}>{rows.map((r) => <ListRow key={r.title} title={r.title} subtitle={r.subtitle} icon={r.icon} iconTone={r.danger ? 'danger' : 'primary'} onPress={leave(r.onPress)} />)}</ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { padding: spacing.lg, flexGrow: 1 },
  header: { gap: spacing.md, marginBottom: spacing.sm },
  buttons: { flexDirection: 'row', gap: spacing.sm },
  contact: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
  contactButton: { flexGrow: 1, paddingHorizontal: 6 },
  info: { gap: 0, paddingVertical: spacing.sm },
  actions: { flexGrow: 0, flexShrink: 1 },
});
