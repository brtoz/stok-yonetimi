import { router, Stack, usePreventRemove } from 'expo-router';
import { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';

import { ActiveBranchBar } from '@/features/branches/ActiveBranchBar';
import { CountDifference } from '@/features/stock/CountDifference';
import { addPicked, addScanned, difference, lineError, moveLines, refreshLines, toCountLines, type DraftLine } from '@/features/stock/countModel';
import { getStockLevels } from '@/features/stock/queries';
import { AppError, errorMessage } from '@/lib/errors';
import { formatQty, parseQty } from '@/lib/numbers';
import { getDb } from '@/db/client';
import { isFractional } from '@/services/domain';
import { findByBarcode, type Product } from '@/services/products';
import { saveStockCount } from '@/services/stock';
import { getSettings } from '@/services/settings';
import { colors, spacing } from '@/theme';
import {
  Button, Card, confirm, EmptyState, ErrorState, Field, IconButton, Loading, Notice, ProductImage, ProductPicker, QtyField, ScannerModal, Screen, toast, Txt, useAction, useBranches, useQuery,
} from '@/ui';

export default function CountScreen() {
  const { data, error, refresh } = useQuery(getSettings);
  if (!data) return <Screen><Stack.Screen options={{ title: 'Stok sayımı' }} />{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  return <CountForm initialBranchId={data.activeBranchId} />;
}

function CountForm({ initialBranchId }: { initialBranchId: number }) {
  const [branchId, setBranchId] = useState(initialBranchId);
  const branches = useBranches();
  const branchName = branches?.multi ? branches.branches.find((b) => b.id === branchId)?.name : undefined;
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [note, setNote] = useState('');
  const [step, setStep] = useState<'edit' | 'review'>('edit');
  const [checked, setChecked] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [picking, setPicking] = useState(false);
  const [scan, setScan] = useState<{ productId?: number; message?: string }>({});
  const [saved, setSaved] = useState(false);
  const [focusId, setFocusId] = useState<number | null>(null);
  const { busy, run } = useAction();

  const allowLeave = usePreventRemove(lines.length > 0 && !saved, async ({ repeat }) => {
    if (step === 'review') return setStep('edit');
    const leave = await confirm({
      title: 'Sayımdan çıkılsın mı?', message: `Saydığınız ${lines.length} ürün kaydedilmedi. Çıkarsanız bu sayım silinir.`,
      confirmLabel: 'Sayımı sil', cancelLabel: 'Devam et', destructive: true,
    });
    if (!leave) return;
    setLines([]);
    repeat();
  });

  const update = (id: number, counted: string) => setLines((all) => all.map((l) => (l.product.id === id ? { ...l, counted, notice: undefined } : l)));
  const remove = async (line: DraftLine) => {
    if (line.counted.trim() && !(await confirm({ title: 'Ürün sayımdan çıkarılsın mı?', message: line.product.name, confirmLabel: 'Çıkar', destructive: true }))) return;
    setLines((all) => all.filter((l) => l.product.id !== line.product.id));
  };
  const onPick = (product: Product) => { setLines((all) => addPicked(all, product)); setFocusId(product.id); };
  const onScan = async (code: string) => {
    try {
      const product = await findByBarcode(getDb(), code, branchId);
      if (!product) return setScan({ message: `${code}: kayıtlı ürün yok` });
      if (!product.is_active) return setScan({ message: `${product.name}: ürün pasif, sayıma eklenmedi` });
      setLines((all) => addScanned(all, product));
      setScan({ productId: product.id });
    } catch (error) { setScan({ message: errorMessage(error) }); }
  };

  const scanned = lines.find((l) => l.product.id === scan.productId);
  const scanStatus = scanned
    ? `${scanned.product.name}: ${isFractional(scanned.product.unit) ? 'eklendi, miktarı listede girin' : `${scanned.counted} ${scanned.product.unit}`}`
    : scan.message ?? 'Okutulan her adet sayımı 1 artırır';

  const confirmBranch = async (target: { name: string }) => lines.length === 0 || confirm({
    title: `Sayım ${target.name} için mi yapılıyor?`, message: `Girdiğiniz miktarlar kalır, sistem stokları ${target.name} stokuna göre yenilenir.`, confirmLabel: 'Şubeyi değiştir',
  });
  const changeBranch = (id: number) => void run(async (db) => {
    const levels = await getStockLevels(db, lines.map((l) => l.product.id), id);
    setLines(moveLines(lines, levels));
    setBranchId(id);
  });
  const syncStock = async (): Promise<number> => {
    const levels = await getStockLevels(getDb(), lines.map((l) => l.product.id), branchId);
    const result = refreshLines(lines, levels);
    if (result.changed) { setLines(result.lines); setChecked(true); setStep('edit'); }
    return result.changed;
  };
  const review = async () => {
    setChecked(true);
    const changed = await run(syncStock);
    if (changed === undefined) return;
    if (changed) return toast(`${changed} ürünün stoku sayım sırasında değişti. Yeniden sayın.`, 'danger');
    const missing = lines.filter(lineError).length;
    if (missing) return toast(`${missing} üründe sayılan miktar eksik veya hatalı.`, 'danger');
    setStep('review');
  };
  const save = async () => {
    const id = await run(async (db) => {
      try {
        return await saveStockCount(db, { branchId, lines: toCountLines(lines), note });
      } catch (error) {
        if (error instanceof AppError && error.code === 'stale_count') await syncStock();
        throw error;
      }
    });
    if (id === undefined) return;
    toast('Sayım kaydedildi, stoklar güncellendi.');
    setSaved(true);
    allowLeave();
    router.replace({ pathname: '/stock/counts/[id]', params: { id: String(id) } });
  };

  if (step === 'review') {
    const sorted = [...lines].sort((a, b) => Math.abs(difference(b) ?? 0) - Math.abs(difference(a) ?? 0));
    const changed = lines.filter((l) => difference(l) !== 0).length;
    return (
      <Screen scroll={false} footer={
        <View style={styles.row}>
          <Button kind="ghost" title="Düzenle" onPress={() => setStep('edit')} style={{ flex: 1 }} />
          <Button title="Sayımı onayla" icon="checkmark" loading={busy} onPress={save} style={{ flex: 2 }} />
        </View>
      }>
        <Stack.Screen options={{ title: 'Sayımı onayla' }} />
        <FlatList data={sorted} keyExtractor={(l) => String(l.product.id)} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View style={styles.header}>
              {branchName ? <Txt variant="heading">{branchName} sayımı</Txt> : null}
              <Notice tone={changed ? 'warning' : 'success'} icon={changed ? 'alert-circle-outline' : 'checkmark-circle-outline'}
                text={changed ? `${lines.length} üründen ${changed} tanesinde fark var. Onayladığınızda stoklar sayılan miktara eşitlenir.` : `${lines.length} ürünün hepsi sistemle aynı. Onayladığınızda sayım kaydı saklanır.`} />
              <Field label="Not" value={note} onChangeText={setNote} placeholder="İsteğe bağlı" />
            </View>
          }
          renderItem={({ item }) => (
            <Card>
              <Txt variant="strong">{item.product.name}</Txt>
              <CountDifference system={item.system} counted={parseQty(item.counted)} unit={item.product.unit} />
            </Card>
          )} />
      </Screen>
    );
  }

  return (
    <Screen scroll={false} footer={lines.length ? <Button title={`Gözden geçir (${lines.length} ürün)`} loading={busy} onPress={review} /> : undefined}>
      <Stack.Screen options={{ title: 'Stok sayımı' }} />
      <FlatList data={lines} keyExtractor={(l) => String(l.product.id)} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={styles.header}>
            <ActiveBranchBar label="Sayılan şube" value={branchId} beforeChange={confirmBranch} onChange={changeBranch} />
            <View style={styles.row}>
            <Button title="Barkod tara" icon="barcode-outline" onPress={() => { setScan({}); setScanning(true); }} style={{ flex: 1 }} />
            <Button kind="secondary" title="Ürün seç" icon="search" onPress={() => setPicking(true)} style={{ flex: 1 }} />
            </View>
          </View>
        }
        renderItem={({ item }) => (
          <CountRow line={item} showError={checked} focus={focusId === item.product.id} onChange={(text) => { setFocusId(null); update(item.product.id, text); }} onRemove={() => void remove(item)} />
        )}
        ListEmptyComponent={<EmptyState icon="clipboard-outline" title="Saymaya başlayın" message="Raftaki her adedi okutun ya da ürünü seçip saydığınız miktarı yazın. Farklar, siz onaylayana kadar stoka yansımaz." />} />
      <ScannerModal visible={scanning} continuous status={scanStatus} onScan={onScan} onClose={() => setScanning(false)} />
      <ProductPicker visible={picking} onClose={() => setPicking(false)} onSelect={onPick} branchId={branchId} />
    </Screen>
  );
}

function CountRow({ line, showError, focus, onChange, onRemove }: { line: DraftLine; showError: boolean; focus: boolean; onChange: (text: string) => void; onRemove: () => void }) {
  const { product } = line;
  const diff = difference(line);
  return (
    <Card style={{ padding: spacing.md }}>
      <View style={styles.product}>
        <ProductImage product={product} size={44} />
        <View style={{ flex: 1 }}>
          <Txt variant="strong" numberOfLines={2}>{product.name}</Txt>
          <Txt variant="small">Sistemde {formatQty(line.system, product.unit)}</Txt>
        </View>
        <IconButton name="close" label={`${product.name} ürününü sayımdan çıkar`} color={colors.textMuted} onPress={onRemove} />
      </View>
      <View style={styles.product}>
        <View style={{ flex: 1 }}>
          <QtyField accessibilityLabel={`${product.name} sayılan miktar`} placeholder="Sayılan" unit={product.unit} value={line.counted} autoFocus={focus} onChangeText={onChange}
            error={showError && !line.notice ? lineError(line) : null} />
        </View>
        <View style={styles.diff}>
          <Txt variant="small">Fark</Txt>
          <Txt variant="strong" color={!diff ? colors.textMuted : diff > 0 ? '#12803B' : colors.danger} style={{ fontVariant: ['tabular-nums'] }}>
            {diff === null ? '—' : diff === 0 ? 'Yok' : `${diff > 0 ? '+' : ''}${formatQty(diff)}`}
          </Txt>
        </View>
      </View>
      {line.notice ? <Notice tone="warning" icon="refresh-outline" text={line.notice} /> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  list: { padding: spacing.lg, gap: spacing.sm },
  header: { gap: spacing.md, paddingBottom: spacing.xs },
  row: { flexDirection: 'row', gap: spacing.sm },
  product: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  diff: { width: 76, alignItems: 'flex-end' },
});
