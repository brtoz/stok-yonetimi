import { router, Stack, usePreventRemove } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { addOne, formatMoney, formatQty, moneyToInput } from '@/lib/numbers';
import { formatDay, formatDayShort, formatTime, toDay } from '@/lib/dates';
import { ActiveBranchBar } from '@/features/branches/ActiveBranchBar';
import { DraftOffers, ResumeNotes } from '@/features/drafts/DraftOffers';
import type { Resumed } from '@/features/drafts/resume';
import { SALE_DRAFT, type SaleDraft } from '@/features/drafts/types';
import { confirmLeave, useDraft } from '@/features/drafts/useDraft';
import { getExpiredQuantities } from '@/services/batches';
import { creditAfter, getCustomer } from '@/services/customers';
import { PAYMENT_LABELS } from '@/services/domain';
import { effectivePrice, type Product } from '@/services/products';
import { saveOnce } from '@/services/drafts';
import { createSale, getBackdateWarnings } from '@/services/sales';
import { getSettings } from '@/services/settings';
import { colors, spacing } from '@/theme';
import { Button, Card, Chip, confirm, EmptyState, IconButton, InfoRow, ListRow, MoneyField, Notice, ProductImage, Screen, Txt, useAction, useBranches, useQuery } from '@/ui';

import { readCart, type CartLine, type DiscountKind } from './cart';
import { BACKDATE_NOW, readMoment, referenceFor, type ExpectedSale, type MomentInput } from './moment';
import { MomentField } from './MomentField';
import { DiscountInput, Expander, QtyStepper, ResultView } from './parts';
import { initialPayment, withCredit, type PaymentDraft } from './payment';
import { PaymentStep, type PaymentResult } from './PaymentStep';
import { ProductEntry } from './ProductEntry';
import { getProducts, listFrequentProducts } from './queries';

const newLine = (p: Product): CartLine => ({
  productId: p.id, name: p.name, unit: p.unit, qty: '1', price: moneyToInput(effectivePrice(p)), discount: '', discountKind: 'amount', listPrice: effectivePrice(p),
});

export function SaleForm({ initial, initialBranchId, initialMoment = BACKDATE_NOW, expected: linked, scope, resumed, onResume, onRestart }: {
  initial?: Product; initialBranchId: number; initialMoment?: MomentInput; /** Mutabakattaki karşılıksız POS satırı */ expected?: ExpectedSale;
  scope: string; resumed?: Resumed<SaleDraft>; onResume: (id: string) => void; onRestart: () => void;
}) {
  const draft = resumed?.content;
  const expected = draft ? draft.expected : linked;
  // Satış, açıldığı şubeye yazılır; etkin şube arkada değişse de sepet şube değiştirmez.
  const [branchId, setBranchId] = useState(draft?.branchId ?? initialBranchId);
  const [lines, setLines] = useState<CartLine[]>(() => draft?.lines ?? (initial ? [newLine(initial)] : []));
  const [lastAdded, setLastAdded] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [discount, setDiscount] = useState(draft?.discount ?? '');
  const [discountKind, setDiscountKind] = useState<DiscountKind>(draft?.discountKind ?? 'amount');
  const [payment, setPayment] = useState<PaymentDraft | null>(draft?.payment ?? null);
  const [step, setStep] = useState<'cart' | 'payment'>('cart');
  const [leaving, setLeaving] = useState(false);
  const [saved, setSaved] = useState<{ customer?: { id: number; name: string; credit: number; paid: number; balance: number }; id: number; total: number; change: number; at?: number; closed?: 'all' | 'branch' | null } | null>(null);
  const [customerId, setCustomerId] = useState(draft?.customerId ?? null);
  const [moment, setMoment] = useState(draft?.moment ?? initialMoment);
  const session = useDraft(SALE_DRAFT, scope, resumed?.id, lines.length > 0 ? { branchId, lines, discount, discountKind, moment, expected, payment, customerId } : null);
  const { busy, run } = useAction();
  const branches = useBranches();
  const branchName = branches?.multi ? branches.branches.find((b) => b.id === branchId)?.name : undefined;

  const ids = lines.map((l) => l.productId);
  // Stok, sepetteyken değişebilir (ör. stok girişi yapıp dönmek); fiyat ise eklendiği andaki hâliyle kalır.
  const live = useQuery(async (db) => ({
    products: await getProducts(db, ids, branchId), expired: await getExpiredQuantities(db, ids, branchId), allowNegative: (await getSettings(db)).allowNegativeStock,
  }), [ids.join(), branchId]);
  const { past, at, error: momentError } = readMoment(moment);
  const backdate = useQuery(async (db) => (at === undefined ? null : getBackdateWarnings(db, { at, branchId, productIds: ids })), [at, branchId, ids.join()]).data;
  const found = useQuery(async (db) => (customerId === null ? null : getCustomer(db, customerId)), [customerId]).data;
  const customer = found && found.id === customerId ? found : null;
  const frequent = useQuery((db) => listFrequentProducts(db));

  usePreventRemove(lines.length > 0 && !saved && !leaving, ({ repeat }) => {
    if (step === 'payment') { setPayment(null); return setStep('cart'); }
    void confirmLeave(session, { title: 'Satıştan çıkılsın mı?', message: 'Sepet henüz kaydedilmedi.', stay: 'Satışa dön' })
      .then((ok) => { if (ok) { setLeaving(true); repeat(); } });
  });

  const add = (product: Product) => {
    setLines((all) => all.some((l) => l.productId === product.id)
      ? all.map((l) => (l.productId === product.id ? { ...l, qty: addOne(l.qty, l.unit) } : l))
      : [...all, newLine(product)]);
    setLastAdded(product.id);
  };
  const patch = (id: number, change: Partial<CartLine>) => setLines((all) => all.map((l) => (l.productId === id ? { ...l, ...change } : l)));
  const remove = (id: number) => setLines((all) => all.filter((l) => l.productId !== id));

  const cart = readCart(lines, discount, discountKind);
  const { totals } = cart;
  const shortage = (id: number, quantity: number): string | null => {
    const product = live.data?.products.find((p) => p.id === id);
    if (!product || quantity <= product.branch_stock) return null;
    const elsewhere = branchName && product.stock_quantity > product.branch_stock ? `, diğer şubelerde ${formatQty(product.stock_quantity - Math.max(0, product.branch_stock), product.unit)}` : '';
    const where = branchName ? `${branchName} stokunda` : 'Stokta';
    return `${where} ${product.branch_stock > 0 ? `${formatQty(product.branch_stock, product.unit)} var` : 'yok'}${elsewhere}`;
  };
  // Mal başka şubede duruyorsa stok girişi onu iki kez saydırır; doğrusu transferdir.
  const isElsewhere = (id: number) => {
    const product = live.data?.products.find((p) => p.id === id);
    return !!branchName && !!product && product.stock_quantity > Math.max(0, product.branch_stock);
  };
  const expiredOf = (id: number) => live.data?.expired.get(id) ?? 0;
  const short = cart.items.filter((i) => shortage(i.productId, i.quantity));
  const blocked = short.length > 0 && !live.data?.allowNegative;
  const ready = cart.valid && !blocked && !momentError;
  const pastDay = at === undefined ? '' : formatDay(toDay(at));
  const pastNotes = at === undefined ? [] : [
    'Stok şimdi düşer, maliyet bugünkü maliyetle hesaplanır.',
    backdate?.closed && `${pastDay} gün sonu${backdate.closed === 'branch' && branchName ? ` (${branchName})` : ''} arşivlenmiş. Arşiv değişmez; kayıttan sonra yeni revizyon alabilirsiniz.`,
    backdate?.counted.length && `${backdate.counted.join(', ')} bu tarihten sonra eksik sayılmış. Eksik bu satıştan kaynaklandıysa stok ikinci kez düşer; kayıttan sonra stoku düzeltin.`,
  ].filter((note): note is string => !!note);
  const pastText = at === undefined ? '' : [`Satış ${pastDay} ${formatTime(at)} olarak kaydedilecek.`, ...pastNotes].join(' ');
  const elsewhere = !!expected && (expected.branchId !== branchId || (!momentError && expected.day !== toDay(at)));
  const gap = expected ? totals.total - expected.amount : 0;

  const save = async ({ payments, credit, note, change }: PaymentResult, buyer: number | null) => {
    // Sınır ve yeni borç, ekrandaki değil kayıt anındaki bakiyeyle hesaplanır.
    const current = await run(async (db) => ({ customer: buyer === null ? null : await getCustomer(db, buyer) }));
    if (!current) return;
    const after = current.customer && creditAfter(current.customer, credit);
    if (after?.overLimit && !(await confirm({
      title: 'Veresiye sınırı aşılsın mı?', confirmLabel: 'Yine de yaz',
      message: `${current.customer!.name} için sınır ${formatMoney(current.customer!.credit_limit!)}. Bu satışla borç ${formatMoney(after.balance)} olur.`,
    }))) return;
    const id = await run((db) => saveOnce(db, session.id, (tx) => createSale(tx, { branchId, at, customerId: buyer, items: cart.items, discount: cart.discount, payments, note })));
    if (id === undefined) return;
    session.finish();
    setSaved({
      id, total: totals.total, change, at, closed: backdate?.closed,
      customer: current.customer && after ? { id: current.customer.id, name: current.customer.name, credit, paid: totals.total - credit, balance: after.balance } : undefined,
    });
  };
  const openPayment = (next: PaymentDraft) => { setPayment(next); setStep('payment'); };
  const quickPay = async (method: 'cash' | 'credit_card') => {
    if (at !== undefined && !(await confirm({
      title: `${pastDay} ${formatTime(at)} tarihine yazılsın mı?`, confirmLabel: 'Kaydet',
      message: [`${formatMoney(totals.total)}, ${PAYMENT_LABELS[method].toLocaleLowerCase('tr')}.`, gap ? `POS tutarından ${formatMoney(Math.abs(gap))} ${gap > 0 ? 'fazla' : 'eksik'}.` : '', ...pastNotes].filter(Boolean).join('\n\n'),
    }))) return;
    await save({ payments: totals.total > 0 ? [{ method, amount: totals.total, reference: referenceFor(expected, method) }] : [], credit: 0, note: '', change: 0 }, null);
  };

  if (saved) {
    const savedDay = saved.at === undefined ? undefined : toDay(saved.at);
    const back = () => {
      if (router.canGoBack()) router.back();
      else router.replace({ pathname: '/pos/[day]', params: { day: expected!.day, branch: expected!.branchId } });
    };
    return (
      <>
        <Stack.Screen options={{ title: 'Satış tamamlandı' }} />
        <ResultView title="Satış kaydedildi" amount={saved.total} highlight={saved.change > 0 ? { label: 'Para üstü', value: formatMoney(saved.change) } : undefined} message={branchName ? `${branchName} stoku güncellendi.` : 'Stok güncellendi.'}
          details={saved.customer ? (
            <Card style={styles.customer}>
              <ListRow icon="person-outline" title={saved.customer.name} chevron onPress={() => router.push({ pathname: '/customer/[id]', params: { id: saved.customer!.id } })}
                subtitle={saved.customer.credit > 0 ? `Veresiye ${formatMoney(saved.customer.credit)}${saved.customer.paid > 0 ? `, alınan ${formatMoney(saved.customer.paid)}` : ''}` : 'Deftere borç yazılmadı'} />
              {saved.customer.credit > 0 ? <InfoRow label={saved.customer.balance < 0 ? 'Yeni alacağı' : 'Yeni borcu'} value={formatMoney(Math.abs(saved.customer.balance))} strong /> : null}
            </Card>
          ) : undefined}
          notice={saved.at === undefined ? undefined : `${formatDay(savedDay!)} ${formatTime(saved.at)} tarihine yazıldı.${saved.closed ? ' O günün gün sonu arşivi değişmedi.' : ''}`}
          extra={saved.closed ? { label: 'O günün gün sonunu yeniden al', onPress: () => router.replace({ pathname: '/day-end', params: { day: savedDay, ...(saved.closed === 'branch' ? { branch: branchId } : {}) } }) } : undefined}
          again={expected ? { label: 'Mutabakata dön', icon: 'arrow-back', onPress: back } : { label: 'Yeni satış', onPress: onRestart }} view={{ label: 'Satışı görüntüle', onPress: () => router.replace(`/sale/${saved.id}`) }} />
      </>
    );
  }
  if (step === 'payment' && payment) {
    return (
      <>
        <Stack.Screen options={{ title: 'Ödeme' }} />
        <PaymentStep value={payment} onChange={setPayment} total={totals.total} branchName={branchName} busy={busy} expected={expected} customerId={customerId} customer={customer} onCustomer={setCustomerId}
          past={at === undefined ? undefined : { day: formatDayShort(toDay(at)), text: pastText }} onSubmit={(result) => void save(result, customerId)} />
      </>
    );
  }

  const confirmBranch = async (target: { name: string }) => lines.length === 0 || confirm({
    title: `Satış şubesi ${target.name} olsun mu?`, message: `Sepetteki ${lines.length} ürün ${target.name} stokundan düşülür. Fiyatlar değişmez.`, confirmLabel: 'Şubeyi değiştir',
  });
  const last = lines.find((l) => l.productId === lastAdded);
  const warning = blocked ? 'Stoku yetersiz ürünün miktarını azaltın veya stoku tamamlayın.'
    : !cart.valid ? 'Kırmızı işaretli alanları düzeltin.'
      : momentError ? momentError
      : short.length > 0 ? 'Stok yetersiz; kaydederseniz stok eksiye düşer.'
        : ids.some(expiredOf) ? 'Sepette son kullanma tarihi geçmiş stoku olan ürün var.' : null;
  return (
    <Screen footer={lines.length > 0 ? (
      <>
        <View style={styles.footerTotal}>
          <View style={styles.flex}>
            <Txt variant="small">{branchName ? `${branchName} · ` : ''}{lines.length} ürün{totals.discountTotal > 0 ? ` · İndirim ${formatMoney(totals.discountTotal)}` : ''}</Txt>
            {at === undefined ? <Txt variant="strong">Genel toplam</Txt> : <Txt variant="strong" color={colors.warningText}>{formatDayShort(toDay(at))} {formatTime(at)}</Txt>}
          </View>
          <Txt style={styles.total}>{formatMoney(totals.total)}</Txt>
        </View>
        {warning ? <Txt variant="small" color={ready ? colors.warningText : colors.danger} accessibilityLiveRegion="polite">{warning}</Txt> : null}
        <View style={styles.row}>
          <Button kind={expected?.method && expected.method !== 'cash' ? 'secondary' : 'primary'} title="Nakit" icon="cash-outline" loading={busy} disabled={!ready} onPress={() => void quickPay('cash')} style={styles.flex} />
          <Button kind={expected?.method && expected.method !== 'credit_card' ? 'secondary' : 'primary'} title="Kredi kartı" icon="card-outline" loading={busy} disabled={!ready} onPress={() => void quickPay('credit_card')} style={styles.flex} />
        </View>
        <View style={styles.row}>
          <Button kind={expected?.method === 'credit' ? 'primary' : 'secondary'} title={customer ? `Veresiye · ${customer.name}` : 'Veresiye'} icon="book-outline" disabled={!ready || busy} onPress={() => openPayment(withCredit(payment ?? initialPayment(expected, totals.total)))} style={styles.flex} />
          <Button kind="secondary" title="Para üstü ve diğer" disabled={!ready || busy} onPress={() => openPayment(payment ?? initialPayment(expected, totals.total))} style={styles.flex} />
        </View>
      </>
    ) : undefined}>
      <Stack.Screen options={{ title: past ? 'Geçmiş tarihli satış' : 'Yeni satış' }} />
      <ActiveBranchBar label="Satışın yapıldığı şube" value={branchId} beforeChange={confirmBranch} onChange={setBranchId} />
      {resumed ? <ResumeNotes notes={resumed.notes} /> : null}
      {lines.length === 0 ? <DraftOffers kind="sale" expected={expected} onResume={onResume} /> : null}
      {past ? <Notice tone="warning" icon="calendar-outline" text={pastText || `Satış ${formatDay(moment.day || toDay())} gününe kaydedilecek. Saati aşağıdaki Tarih alanına yazın.`} /> : null}
      {expected ? (
        <Card>
          <InfoRow label="POS tutarı" value={formatMoney(expected.amount)} strong />
          <InfoRow label="Sepet" value={formatMoney(totals.total)} />
          {lines.length > 0 ? <InfoRow label="Fark" value={formatMoney(gap)} color={gap ? colors.danger : colors.success} /> : null}
          {elsewhere ? <Txt variant="small" color={colors.danger}>Tarih veya şube POS satırından farklı; bu hâliyle eşleşmez.</Txt> : null}
          {expected.timeMissing && past && momentError ? <Txt variant="small" color={colors.warningText}>POS raporunda saat yok. Satışın yaklaşık saatini aşağıya yazın.</Txt> : null}
        </Card>
      ) : null}
      <ProductEntry price="sale" branchId={branchId} onAdd={add}
        scanStatus={last ? `${last.name} · ${last.qty} ${last.unit}${expiredOf(last.productId) ? ' · SKT’si geçmiş stok var!' : ''} · Toplam ${formatMoney(totals.total)}` : undefined}>
        {lines.length === 0 ? (
          <>
            <EmptyState icon="cart-outline" title="Sepet boş" message="Barkod simgesiyle okutun veya ürün adını yazın." />
            {frequent.data?.length ? (
              <View style={styles.frequent}>
                <Txt variant="strong">Sık satılanlar</Txt>
                <View style={styles.chips}>{frequent.data.map((p) => <Chip key={p.id} label={p.name} icon="add" onPress={() => add(p)} />)}</View>
              </View>
            ) : null}
          </>
        ) : null}
      </ProductEntry>
      {[...lines].reverse().map((line) => {
        const index = lines.indexOf(line);
        const product = live.data?.products.find((p) => p.id === line.productId);
        const error = cart.errors[line.productId];
        const lack = shortage(line.productId, cart.items[index].quantity);
        const expired = expiredOf(line.productId);
        const open = editing === line.productId;
        const reduced = cart.items[index].discount > 0;
        return (
          <Card key={line.productId}>
            <View style={styles.row}>
              <ProductImage product={product ?? { image_path: null, category_icon: null, category_color: null }} size={44} />
              <View style={styles.flex}>
                <Txt variant="strong" numberOfLines={2}>{line.name}</Txt>
                <Txt variant="small">{formatMoney(cart.items[index].unitPrice)} / {line.unit}{reduced ? ` · İndirim ${formatMoney(cart.items[index].discount)}` : ''}</Txt>
              </View>
              <Txt variant="value">{formatMoney(totals.lineNet[index])}</Txt>
            </View>
            <View style={styles.row}>
              <QtyStepper label={line.name} value={line.qty} unit={line.unit} invalid={!!error || !!lack} onChange={(qty) => patch(line.productId, { qty })} onRemove={() => remove(line.productId)} />
              <View style={styles.flex} />
              <IconButton name={open ? 'chevron-up' : 'pricetag-outline'} label={`${line.name}: fiyat ve indirim`} color={colors.primary} onPress={() => setEditing(open ? null : line.productId)} />
              <IconButton name="close" label={`${line.name}: sepetten çıkar`} color={colors.textMuted} onPress={() => remove(line.productId)} />
            </View>
            {error ? <Txt variant="small" color={colors.danger}>{error}</Txt> : null}
            {lack ? (
              <View style={styles.row}>
                <Txt variant="small" color={live.data?.allowNegative ? colors.warningText : colors.danger} style={styles.flex}>{lack}</Txt>
                {isElsewhere(line.productId)
                  ? <Button kind="ghost" title="Transfer yap" onPress={() => router.push({ pathname: '/transfer/new', params: { productId: line.productId, to: branchId } })} />
                  : <Button kind="ghost" title="Stok girişi yap" onPress={() => router.push({ pathname: '/stock/adjust', params: { type: 'manual_in', productId: line.productId } })} />}
              </View>
            ) : null}
            {expired ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`${line.name}: tarihi geçmiş partileri göster`} onPress={() => router.push('/expiry?status=expired')} style={styles.expired}>
                <Notice tone="warning" icon="alert-circle-outline" text={`Tarihi geçmiş ${formatQty(expired, line.unit)} var, satışta önce o düşülür. Vereceğiniz ürünün SKT’sine bakın. Partiler için dokunun.`} />
              </Pressable>
            ) : null}
            {open ? (
              <View style={styles.edit}>
                <MoneyField label={`Birim fiyat (${line.unit})`} value={line.price} onChangeText={(price) => patch(line.productId, { price })} />
                <DiscountInput label="Satır indirimi" text={line.discount} kind={line.discountKind} onChange={(text, kind) => patch(line.productId, { discount: text, discountKind: kind })} />
              </View>
            ) : null}
          </Card>
        );
      })}
      {lines.length > 0 ? (
        <Card>
          <InfoRow label="Ara toplam" value={formatMoney(totals.subtotal)} />
          {totals.discountTotal > 0 ? <InfoRow label="Toplam indirim" value={formatMoney(-totals.discountTotal)} color={colors.success} /> : null}
          <Expander title="Sepete indirim uygula" value={cart.discount > 0 ? formatMoney(-cart.discount) : undefined} initiallyOpen={discount !== ''}>
            <DiscountInput label="Sepet indirimi" text={discount} kind={discountKind} error={cart.discountError} onChange={(text, kind) => { setDiscount(text); setDiscountKind(kind); }} />
          </Expander>
        </Card>
      ) : null}
      {lines.length > 0 || past ? (
        <Card>
          <Expander title="Tarih" value={at === undefined ? (past ? 'Saati yazın' : 'Bugün, şimdi') : `${formatDayShort(toDay(at))} ${formatTime(at)}`} initiallyOpen={past}>
            <MomentField value={moment} error={momentError} onChange={setMoment} />
          </Expander>
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  footerTotal: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  total: { fontSize: 26, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
  frequent: { gap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  expired: { minHeight: 44 },
  customer: { paddingVertical: spacing.sm },
  edit: { gap: spacing.md, borderTopWidth: 1, borderColor: colors.border, paddingTop: spacing.md },
});
