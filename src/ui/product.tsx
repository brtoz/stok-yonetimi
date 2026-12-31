import { Image } from 'expo-image';
import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { formatMoney, formatQty } from '@/lib/numbers';
import { imageUri } from '@/lib/images';
import { STOCK_STATUS_LABELS, stockStatus } from '@/services/domain';
import { effectivePrice, findByBarcode, listProducts, type Product } from '@/services/products';
import { colors, radius, spacing, type Tone } from '@/theme';

import { Badge, EmptyState, Icon, Txt } from './base';
import { SearchBar, Sheet } from './form';
import { useDebounced, useQuery } from './hooks';
import { ScannerModal } from './Scanner';
import { getDb } from '@/db/client';
import { toast, toastError } from './feedback';

export function ProductImage({ product, size = 56 }: { product: Pick<Product, 'image_path' | 'category_icon' | 'category_color'>; size?: number }) {
  const uri = imageUri(product.image_path);
  const color = product.category_color ?? colors.primary;
  const box = { width: size, height: size, borderRadius: size / 4 };
  if (uri) return <Image source={{ uri }} style={box} contentFit="cover" transition={150} accessibilityIgnoresInvertColors />;
  return <View style={[box, styles.placeholder, { backgroundColor: `${color}1A` }]}><Icon name={product.category_icon ?? 'cube-outline'} size={size * 0.45} color={color} /></View>;
}

const TONES: Record<ReturnType<typeof stockStatus>, Tone> = { ok: 'success', critical: 'warning', out: 'danger' };
export function StockBadge({ product }: { product: Pick<Product, 'stock_quantity' | 'minimum_stock'> }) {
  const status = stockStatus(product.stock_quantity, product.minimum_stock);
  return <Badge label={STOCK_STATUS_LABELS[status]} tone={TONES[status]} />;
}

/** Seçici ve işlem ekranlarında kullanılan kısa ürün satırı */
export function ProductRow({ product, onPress, price = 'sale' }: { product: Product; onPress?: () => void; price?: 'sale' | 'purchase' }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={product.name} onPress={onPress} disabled={!onPress} style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}>
      <ProductImage product={product} size={48} />
      <View style={{ flex: 1 }}>
        <Txt variant="strong" numberOfLines={1}>{product.name}</Txt>
        <Txt variant="small" numberOfLines={1}>Stok {formatQty(product.branch_stock, product.unit)}{product.branch_stock !== product.stock_quantity ? ` (toplam ${formatQty(product.stock_quantity, product.unit)})` : ''} · {product.barcode ?? 'Barkodsuz'}</Txt>
      </View>
      <Txt variant="strong" color={colors.primary}>{formatMoney(price === 'sale' ? effectivePrice(product) : product.purchase_price)}</Txt>
    </Pressable>
  );
}

/** Ada/barkoda göre arayıp ürün seçtiren panel; barkod da taranabilir. */
export function ProductPicker({ visible, onClose, onSelect, price, keepOpen, onCreate, branchId }: {
  visible: boolean; onClose: () => void; onSelect: (product: Product) => void; price?: 'sale' | 'purchase'; keepOpen?: boolean;
  /** Kayıtlı olmayan barkod taranınca / sonuç yoksa yeni ürün önerilir. */
  onCreate?: (barcode?: string) => void;
  /** Stoku gösterilecek şube; verilmezse etkin şube */
  branchId?: number;
}) {
  const [search, setSearch] = useState('');
  const [scanning, setScanning] = useState(false);
  const query = useDebounced(search);
  const { data } = useQuery((db) => (visible ? listProducts(db, { search: query, limit: 50, branchId }) : Promise.resolve([])), [query, visible, branchId]);
  const select = (product: Product) => { onSelect(product); if (!keepOpen) { setSearch(''); onClose(); } };
  const onScan = async (code: string) => {
    setScanning(false);
    try {
      const product = await findByBarcode(getDb(), code, branchId);
      if (product?.is_active) select(product);
      else if (product) toast(`${product.name} pasif durumda.`, 'danger');
      else if (onCreate) { onClose(); onCreate(code); } else { setSearch(code); toast('Bu barkod kayıtlı değil.', 'danger'); }
    } catch (error) { toastError(error); }
  };
  return (
    <>
      <Sheet visible={visible && !scanning} onClose={onClose} title="Ürün seç" full>
        <SearchBar value={search} onChangeText={setSearch} placeholder="Ürün adı veya barkod" onScan={() => setScanning(true)} />
        <FlatList data={data ?? []} keyExtractor={(p) => String(p.id)} keyboardShouldPersistTaps="handled" style={{ flex: 1 }}
          renderItem={({ item }) => <ProductRow product={item} price={price} onPress={() => select(item)} />}
          ListEmptyComponent={data ? <EmptyState icon="search-outline" title="Ürün bulunamadı" action={onCreate ? { label: 'Yeni ürün ekle', onPress: () => { onClose(); onCreate(/^\d{6,}$/.test(search.trim()) ? search.trim() : undefined); } } : undefined} /> : undefined} />
      </Sheet>
      <ScannerModal visible={scanning} onClose={() => setScanning(false)} onScan={onScan} />
    </>
  );
}

const styles = StyleSheet.create({
  placeholder: { alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 64, paddingVertical: spacing.sm, borderRadius: radius.md },
});
