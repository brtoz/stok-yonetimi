import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState, type ReactNode } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';

import { getDb } from '@/db/client';
import { normalizeBarcode } from '@/lib/barcode';
import { findByBarcode, listProducts, type Product } from '@/services/products';
import { spacing } from '@/theme';
import { Button, Card, ErrorState, Loading, Notice, ProductRow, ScannerModal, SearchBar, toast, toastError, Txt, useDebounced, useQuery } from '@/ui';

import { findCreatedAfter, lastProductId } from './queries';

const SHOWN = 8;
const looksLikeBarcode = (text: string) => /^\d{6,}$/.test(normalizeBarcode(text));

/**
 * Satış ve alışta ortak ürün girişi: sürekli tarama, ad/barkod yazma, listeden seçme.
 * Kayıtsız barkodda ürün eklemeye götürür; dönüşte yeni ürün kendiliğinden eklenir.
 */
export function ProductEntry({ onAdd, price, scanStatus, branchId, canCreate = true, children }: {
  /** Eklenemiyorsa nedeni döner; tarama ekranında veya bildirimde gösterilir. */
  onAdd: (product: Product) => string | void; price: 'sale' | 'purchase';
  /** Tarama sırasında son eklenen ürün ve toplam */
  scanStatus?: string;
  /** Stoku gösterilecek şube; verilmezse etkin şube */
  branchId?: number;
  /** false: kayıtsız barkodda ürün ekleme önerilmez (transfer) */
  canCreate?: boolean;
  /** Arama boşken görünen içerik */
  children?: ReactNode;
}) {
  const [search, setSearch] = useState('');
  const [scanning, setScanning] = useState(false);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [awaiting, setAwaiting] = useState<{ barcode?: string; afterId: number; away?: boolean } | null>(null);
  const query = useDebounced(search.trim());
  const results = useQuery((db) => (query ? listProducts(db, { search: query, limit: SHOWN + 1, branchId }) : Promise.resolve([])), [query, branchId]);

  const add = (product: Product, fromScanner = false) => {
    const refused = onAdd(product);
    if (refused) return fromScanner ? setScanNote(refused) : toast(refused, 'danger');
    setSearch('');
    setUnknown(null);
    setScanNote(null);
  };

  // Ürün ekleme ekranına gidilince `away` olur; dönüşte yalnızca bir kez aranır.
  useFocusEffect(useCallback(() => {
    if (!awaiting) return;
    if (!awaiting.away) return () => setAwaiting((a) => (a === awaiting ? { ...a, away: true } : a));
    const find = async () => {
      const db = getDb();
      const product = (awaiting.barcode ? await findByBarcode(db, awaiting.barcode, branchId) : null) ?? (await findCreatedAfter(db, awaiting.afterId, branchId));
      setAwaiting(null);
      if (!product?.is_active) return;
      setUnknown(null);
      setSearch('');
      onAdd(product);
      toast(`${product.name} eklendi`);
    };
    find().catch(toastError);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaiting]));

  const lookup = async (code: string, fromScanner: boolean) => {
    try {
      const product = await findByBarcode(getDb(), code, branchId);
      if (product?.is_active) return add(product, fromScanner);
      if (product) {
        const text = `${product.name} pasif durumda, eklenemez.`;
        return fromScanner ? setScanNote(text) : toast(text, 'danger');
      }
      if (!canCreate) {
        const text = `${normalizeBarcode(code)} barkodu kayıtlı değil.`;
        return fromScanner ? setScanNote(text) : toast(text, 'danger');
      }
      setScanning(false);
      setSearch('');
      setUnknown(normalizeBarcode(code));
    } catch (error) {
      setScanning(false);
      toastError(error);
    }
  };
  /** Bluetooth/USB okuyucular barkodu yazıp Enter gönderir. */
  const submit = async (typed: string) => {
    // Okuyucu, ekran yenilenmeden Enter gönderebilir; bu yüzden metin state yerine olaydan alınır.
    const text = typed.trim();
    if (!text) return;
    if (looksLikeBarcode(text)) return lookup(text, false);
    try {
      const found = await listProducts(getDb(), { search: text, limit: 2, branchId });
      if (found.length === 1) add(found[0]);
      else Keyboard.dismiss();
    } catch (error) { toastError(error); }
  };
  const create = async (barcode?: string) => {
    try {
      setAwaiting({ barcode, afterId: await lastProductId(getDb()) });
      router.push({ pathname: '/product/new', params: barcode ? { barcode, back: '1' } : { back: '1' } });
    } catch (error) { toastError(error); }
  };

  const list = results.data ?? [];
  return (
    <View style={styles.root}>
      <SearchBar value={search} onChangeText={setSearch} placeholder="Ürün adı veya barkod" onSubmit={(text) => void submit(text)} onScan={() => { setScanNote(null); setScanning(true); }} />
      {unknown ? (
        <Card>
          <Notice tone="warning" icon="barcode-outline" text={`${unknown} barkodu kayıtlı değil.`} />
          <View style={styles.buttons}>
            <Button kind="ghost" title="Vazgeç" onPress={() => setUnknown(null)} style={styles.flex} />
            <Button title="Ürünü ekle" icon="add" onPress={() => void create(unknown)} style={styles.flex} />
          </View>
        </Card>
      ) : null}
      {search.trim() ? (
        <Card style={styles.results}>
          {results.error && !results.data ? <ErrorState message={results.error} onRetry={() => void results.refresh()} />
            : list.length > 0 ? (
              <>
                {list.slice(0, SHOWN).map((p) => <ProductRow key={p.id} product={p} price={price} onPress={() => add(p)} />)}
                {list.length > SHOWN ? <Txt variant="small" style={styles.more}>Daha fazla sonuç var; aramayı daraltın.</Txt> : null}
              </>
            ) : results.loading || query !== search.trim() ? <Loading /> : (
              <View style={styles.empty}>
                <Txt variant="strong">Ürün bulunamadı</Txt>
                {canCreate ? <Button kind="secondary" icon="add" title="Yeni ürün ekle" onPress={() => void create(looksLikeBarcode(search) ? normalizeBarcode(search) : undefined)} /> : null}
              </View>
            )}
        </Card>
      ) : children}
      <ScannerModal visible={scanning} continuous status={scanNote ?? scanStatus ?? 'Barkodu çerçeveye getirin'} onClose={() => setScanning(false)} onScan={(code) => void lookup(code, true)} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: spacing.md },
  flex: { flex: 1 },
  buttons: { flexDirection: 'row', gap: spacing.sm },
  results: { paddingVertical: spacing.xs, gap: 0 },
  more: { paddingVertical: spacing.sm, textAlign: 'center' },
  empty: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.lg },
});
