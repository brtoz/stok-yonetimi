import { StyleSheet, View } from 'react-native';

import { formatMoney, formatQty } from '@/lib/numbers';
import type { Product } from '@/services/products';
import { colors, spacing } from '@/theme';
import { Badge, Card, fitFont, ProductImage, StockBadge, Txt } from '@/ui';

const Cell = ({ label, value, old }: { label: string; value: string; old?: string }) => (
  <View style={styles.cell}>
    <Txt variant="small">{label}</Txt>
    <Txt variant="strong" numberOfLines={1} adjustsFontSizeToFit style={[styles.value, fitFont(value, 15, 69)]}>{value}</Txt>
    {old ? <Txt variant="small" style={styles.old}>{old}</Txt> : null}
  </View>
);

/** `byBranch`: liste bir şubeye süzülmüşse toplam yerine o şubenin stoku yazılır. */
export function ProductCard({ product: p, byBranch, onPress }: { product: Product; byBranch?: boolean; onPress: () => void }) {
  const stock = byBranch ? p.branch_stock : p.stock_quantity;
  const category = p.category_name ? `${p.category_name}${p.group_name ? ` › ${p.group_name}` : ''}` : 'Kategorisiz';
  return (
    <Card onPress={onPress} accessibilityLabel={`${p.name}, stok ${formatQty(stock, p.unit)}`} style={styles.card}>
      <View style={styles.top}>
        <ProductImage product={p} size={60} />
        <View style={styles.flex}>
          <Txt variant="strong" numberOfLines={2}>{p.name}</Txt>
          <Txt variant="small" numberOfLines={1}>{p.barcode ?? 'Barkodsuz'}</Txt>
          <Txt variant="small" numberOfLines={1}>{category}</Txt>
        </View>
        <View style={styles.badges}>
          {byBranch && p.branch_stock <= 0 && p.stock_quantity > 0 ? <Badge label="Bu şubede yok" tone="danger" /> : <StockBadge product={p} />}
          {p.is_active ? null : <Badge label="Pasif" />}
        </View>
      </View>
      <View style={styles.cells}>
        <Cell label="Alış" value={formatMoney(p.purchase_price)} />
        <Cell label="Satış" value={formatMoney(p.discount_price ?? p.sale_price)} old={p.discount_price !== null ? formatMoney(p.sale_price) : undefined} />
        <Cell label="Stok" value={formatQty(stock, p.unit)} />
        <Cell label="Minimum" value={p.minimum_stock ? formatQty(p.minimum_stock, p.unit) : '—'} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: { gap: spacing.md, padding: 14 },
  top: { flexDirection: 'row', gap: spacing.md },
  badges: { alignItems: 'flex-end', gap: 4 },
  cells: { flexDirection: 'row', gap: spacing.sm, borderTopWidth: 1, borderColor: colors.border, paddingTop: spacing.sm },
  cell: { flex: 1, minWidth: 0 },
  value: { fontVariant: ['tabular-nums'] },
  old: { textDecorationLine: 'line-through' },
});
