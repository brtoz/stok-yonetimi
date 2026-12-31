import { router, Stack, usePreventRemove } from 'expo-router';
import { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';

import { getDb } from '@/db/client';
import { getStockLevels } from '@/features/stock/queries';
import { QtyStepper } from '@/features/transactions/parts';
import { ProductEntry } from '@/features/transactions/ProductEntry';
import { formatQty, qtyToInput } from '@/lib/numbers';
import { transferStock, type Branch } from '@/services/branches';
import type { Product } from '@/services/products';
import { colors, spacing } from '@/theme';
import { BranchField, Button, Card, confirm, EmptyState, Field, IconButton, Notice, Screen, toast, Txt, useAction, useQuery } from '@/ui';

import { listTransferable } from './queries';
import { addToTransfer, readTransferLine, type TransferLine } from './transferModel';

export function TransferForm({ branches, initialFrom, initialTo, initialProduct }: { branches: Branch[]; initialFrom: number; initialTo?: number; initialProduct?: Product }) {
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState<number | null>(() => initialTo ?? (branches.length === 2 ? branches.find((b) => b.id !== initialFrom)!.id : null));
  const [initial] = useState(() => (initialProduct ? addToTransfer([], initialProduct, initialProduct.branch_stock) : { lines: [] as TransferLine[] }));
  const [lines, setLines] = useState(initial.lines);
  const [note, setNote] = useState('');
  const [step, setStep] = useState<'edit' | 'review'>('edit');
  const [tried, setTried] = useState(false);
  const [saved, setSaved] = useState(false);
  const { busy, run } = useAction();
  const nameOf = (id: number | null) => branches.find((b) => b.id === id)?.name ?? '';

  const ids = lines.map((l) => l.productId);
  // Varış stoku da özet adımında önce/sonra göstermek için okunur
  const levels = useQuery(async (db) => ({ from, source: await getStockLevels(db, ids, from), target: to ? await getStockLevels(db, ids, to) : new Map<number, number>() }), [ids.join(), from, to]).data;
  const available = useQuery((db) => listTransferable(db, from), [from]).data;
  const fresh = levels?.from === from && ids.every((id) => levels.source.has(id)) ? levels : undefined;
  const rows = lines.map((line) => {
    const stock = fresh?.source.get(line.productId);
    return { line, stock, ...(stock === undefined ? { quantity: 0, error: null } : readTransferLine(line, stock)) };
  });
  const invalid = rows.some((r) => r.error);
  const last = lines[0];

  const allowLeave = usePreventRemove(lines.length > 0 && !saved, async ({ repeat }) => {
    if (step === 'review') return setStep('edit');
    if (!(await confirm({ title: 'Transferden çıkılsın mı?', message: 'Eklediğiniz ürünler kaydedilmedi ve silinecek.', confirmLabel: 'Çık', cancelLabel: 'Transfere dön', destructive: true }))) return;
    setLines([]);
    repeat();
  });

  const add = (product: Product) => {
    const result = addToTransfer(lines, product, product.branch_stock);
    if (result.refused) return result.refused;
    // Art arda okutmada henüz işlenmemiş ekleme kaybolmasın
    setLines((all) => addToTransfer(all, product, product.branch_stock).lines);
  };
  const addAll = () => void run(async () => {
    const products = await listTransferable(getDb(), from);
    setLines(products.map((p) => ({ productId: p.id, name: p.name, unit: p.unit, qty: qtyToInput(p.stock) })));
  });
  const patch = (id: number, qty: string) => setLines((all) => all.map((l) => (l.productId === id ? { ...l, qty } : l)));
  const changeFrom = (id: number) => { if (id === to) setTo(from); setFrom(id); };
  const swap = () => { if (to) { setFrom(to); setTo(from); } };
  const review = () => {
    setTried(true);
    if (!to) return toast('Varış şubesini seçin.', 'danger');
    if (invalid) return toast('Kırmızı işaretli miktarları düzeltin.', 'danger');
    setStep('review');
  };
  const save = async () => {
    const id = await run((db) => transferStock(db, { fromBranchId: from, toBranchId: to!, note, items: rows.map((r) => ({ productId: r.line.productId, quantity: r.quantity })) }));
    // Bu arada stok azaldıysa hatalı satır düzenleme adımında görünür
    if (id === undefined) return setStep('edit');
    toast('Transfer kaydedildi');
    setSaved(true);
    allowLeave();
    router.replace({ pathname: '/transfer/[id]', params: { id: String(id) } });
  };

  if (step === 'review') {
    return (
      <Screen scroll={false} footer={
        <View style={styles.row}>
          <Button kind="ghost" title="Düzenle" onPress={() => setStep('edit')} style={styles.flex} />
          <Button title="Transferi onayla" icon="checkmark" loading={busy} disabled={!fresh || invalid} onPress={() => void save()} style={{ flex: 2 }} />
        </View>
      }>
        <Stack.Screen options={{ title: 'Transferi onayla' }} />
        <FlatList data={rows} keyExtractor={(r) => String(r.line.productId)} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View style={styles.header}>
              <Card>
                <Txt variant="heading">{nameOf(from)} → {nameOf(to)}</Txt>
                <Txt variant="small">{rows.length} çeşit ürün aktarılacak. Toplam stok ve maliyet değişmez.</Txt>
              </Card>
              <Field label="Not" value={note} onChangeText={setNote} placeholder="İsteğe bağlı" />
            </View>
          }
          renderItem={({ item: { line, stock = 0, quantity } }) => {
            const target = fresh?.target.get(line.productId) ?? 0;
            return (
              <Card style={styles.line}>
                <View style={styles.row}><Txt variant="strong" style={styles.flex}>{line.name}</Txt><Txt variant="value">{formatQty(quantity, line.unit)}</Txt></View>
                <Txt variant="small">{nameOf(from)}: {formatQty(stock)} → {formatQty(stock - quantity)}</Txt>
                <Txt variant="small">{nameOf(to)}: {formatQty(target)} → {formatQty(target + quantity)}</Txt>
              </Card>
            );
          }} />
      </Screen>
    );
  }
  return (
    <Screen scroll={false} footer={lines.length ? <Button title={`Gözden geçir (${lines.length} ürün)`} disabled={!fresh} onPress={review} /> : undefined}>
      <Stack.Screen options={{ title: 'Yeni transfer' }} />
      <FlatList data={rows} keyExtractor={(r) => String(r.line.productId)} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={styles.header}>
            <Card>
              <View style={styles.row}>
                <View style={styles.fields}>
                  <BranchField label="Çıkış" value={from} onChange={changeFrom} />
                  <BranchField label="Varış" value={to} onChange={setTo} exclude={from} error={tried && !to ? 'Ürünlerin gideceği yeri seçin.' : null} />
                </View>
                <IconButton name="swap-vertical-outline" label="Çıkış ve varışı değiştir" color={to ? colors.primary : colors.textMuted} onPress={swap} />
              </View>
            </Card>
            {initial.refused && !lines.length ? <Notice tone="warning" text={`${initial.refused} Çıkış şubesini değiştirin veya başka ürün ekleyin.`} /> : null}
            <ProductEntry price="purchase" branchId={from} canCreate={false} onAdd={add} scanStatus={last ? `${last.name} · ${last.qty} ${last.unit}` : undefined}>
              {lines.length === 0 ? (
                <>
                  <EmptyState icon="swap-horizontal-outline" title="Aktarılacak ürünleri ekleyin" message="Barkod simgesiyle okutun veya ürün adını yazın." />
                  {available?.length ? <Button kind="secondary" icon="layers-outline" title={`${nameOf(from)} stokunun tamamını ekle (${available.length} çeşit)`} loading={busy} onPress={addAll} /> : null}
                  {available && !available.length ? <Notice tone="warning" text={`${nameOf(from)} stokunda aktarılacak ürün yok.`} /> : null}
                </>
              ) : null}
            </ProductEntry>
          </View>
        }
        renderItem={({ item: { line, stock, error } }) => (
          <Card style={styles.line}>
            <View style={styles.row}>
              <View style={styles.flex}>
                <Txt variant="strong" numberOfLines={2}>{line.name}</Txt>
                <Txt variant="small">{stock === undefined ? ' ' : `${nameOf(from)} stoku ${formatQty(stock, line.unit)}`}</Txt>
              </View>
              <IconButton name="close" label={`${line.name}: listeden çıkar`} color={colors.textMuted} onPress={() => setLines((all) => all.filter((l) => l.productId !== line.productId))} />
            </View>
            <View style={styles.row}>
              <QtyStepper label={line.name} value={line.qty} unit={line.unit} invalid={!!error} max={stock} onChange={(qty) => patch(line.productId, qty)} />
              <View style={styles.flex} />
              {stock !== undefined && stock > 0 ? <Button kind="ghost" title="Tamamı" onPress={() => patch(line.productId, qtyToInput(stock))} /> : null}
            </View>
            {error ? <Txt variant="small" color={colors.danger}>{error}</Txt> : null}
          </Card>
        )} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  fields: { flex: 1, gap: spacing.md },
  list: { padding: spacing.lg, gap: spacing.sm },
  header: { gap: spacing.md, paddingBottom: spacing.xs },
  line: { padding: 14 },
});
