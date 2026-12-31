import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppError } from '@/lib/errors';
import { saveCategory, type Category } from '@/services/categories';
import { colors, radius, spacing } from '@/theme';
import { Button, Field, FieldShell, Icon, Sheet, SwitchRow, toast, useAction } from '@/ui';

const ICONS: [string, string][] = [
  ['cube-outline', 'Kutu'], ['basket-outline', 'Sepet'], ['fast-food-outline', 'Hazır gıda'], ['pizza-outline', 'Pizza'], ['nutrition-outline', 'Meyve'],
  ['restaurant-outline', 'Çatal bıçak'], ['fish-outline', 'Balık'], ['egg-outline', 'Yumurta'], ['ice-cream-outline', 'Dondurma'], ['cafe-outline', 'Fincan'],
  ['wine-outline', 'Kadeh'], ['beer-outline', 'Bardak'], ['water-outline', 'Su damlası'], ['leaf-outline', 'Yaprak'], ['flower-outline', 'Çiçek'],
  ['sparkles-outline', 'Parıltı'], ['body-outline', 'Kişi'], ['medkit-outline', 'Sağlık'], ['shirt-outline', 'Giysi'], ['home-outline', 'Ev'],
  ['paw-outline', 'Pati'], ['book-outline', 'Kitap'], ['pencil-outline', 'Kalem'], ['game-controller-outline', 'Oyun'], ['phone-portrait-outline', 'Telefon'],
  ['bulb-outline', 'Ampul'], ['hammer-outline', 'Çekiç'], ['car-outline', 'Araba'], ['gift-outline', 'Hediye'], ['pricetag-outline', 'Etiket'],
];
const COLORS: [string, string][] = [
  ['#315CEB', 'Mavi'], ['#0EA5E9', 'Açık mavi'], ['#0D9488', 'Turkuaz'], ['#16A34A', 'Yeşil'], ['#E58A16', 'Turuncu'],
  ['#DC2626', 'Kırmızı'], ['#DB2777', 'Pembe'], ['#D946EF', 'Eflatun'], ['#8B5CF6', 'Mor'], ['#64748B', 'Gri'],
];

interface Props {
  visible: boolean;
  onClose: () => void;
  /** Düzenlenen kayıt; yoksa yeni eklenir */
  category?: Category | null;
  /** Doluysa bu kategorinin altına ürün grubu eklenir */
  parent?: Category | null;
  onDelete?: () => void;
}
export function CategorySheet({ visible, onClose, category, parent, onDelete }: Props) {
  const kind = parent ? 'Grup' : 'Kategori';
  return (
    <Sheet visible={visible} onClose={onClose} title={category ? `${kind} düzenle` : parent ? 'Yeni ürün grubu' : 'Yeni kategori'} full>
      {visible ? <CategoryForm key={category?.id ?? 'new'} onClose={onClose} category={category} parent={parent} onDelete={onDelete} /> : null}
    </Sheet>
  );
}

function CategoryForm({ onClose, category, parent, onDelete }: Omit<Props, 'visible'>) {
  const base = category ?? parent;
  const [name, setName] = useState(category?.name ?? '');
  const [description, setDescription] = useState(category?.description ?? '');
  const [icon, setIcon] = useState(base?.icon ?? ICONS[0][0]);
  const [color, setColor] = useState<string>(base?.color ?? COLORS[0][0]);
  const [active, setActive] = useState(category ? !!category.is_active : true);
  const [submitted, setSubmitted] = useState(false);
  const [duplicate, setDuplicate] = useState('');
  const { busy, run } = useAction();
  const kind = parent ? 'Grup' : 'Kategori';

  const save = async () => {
    setSubmitted(true);
    if (!name.trim()) return;
    const id = await run(async (db) => {
      try {
        return await saveCategory(db, { name, icon, color, description, parentId: parent?.id ?? null, isActive: active }, category?.id);
      } catch (error) {
        // Ad çakışması, düzeltilecek alanın altında gösterilir.
        if (!(error instanceof AppError && error.code === 'duplicate')) throw error;
        setDuplicate(name);
        return null;
      }
    });
    if (id == null) return;
    toast(category ? `${kind} güncellendi.` : `${kind} eklendi.`);
    onClose();
  };

  return (
    <>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: spacing.lg, paddingBottom: spacing.sm }} keyboardShouldPersistTaps="handled">
        <Field label={`${kind} adı`} required value={name} onChangeText={setName} autoFocus={!category} error={submitted && !name.trim() ? 'Ad girin.' : duplicate && duplicate === name ? 'Bu ad zaten kayıtlı.' : null} placeholder={parent ? 'Örneğin: Çikolata' : 'Örneğin: Atıştırmalık'} />
        <Field label="Açıklama" value={description} onChangeText={setDescription} placeholder="İsteğe bağlı" />
        <FieldShell label="Renk">
          <View style={styles.grid}>
            {COLORS.map(([value, label]) => (
              <Pressable key={value} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: value === color }} onPress={() => setColor(value)} style={styles.cell}>
                <View style={[styles.swatch, { backgroundColor: value }]}>{value === color ? <Icon name="checkmark" color="#FFF" /> : null}</View>
              </Pressable>
            ))}
          </View>
        </FieldShell>
        <FieldShell label="Simge">
          <View style={styles.grid}>
            {ICONS.map(([value, label]) => (
              <Pressable key={value} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: value === icon }} onPress={() => setIcon(value)} style={styles.cell}>
                <View style={[styles.icon, value === icon && { backgroundColor: `${color}1F`, borderColor: color }]}><Icon name={value} color={value === icon ? color : colors.textMuted} /></View>
              </Pressable>
            ))}
          </View>
        </FieldShell>
        <SwitchRow label="Aktif" description={`Pasif ${kind.toLowerCase()} yeni ürün eklerken listelenmez; içindeki ürünler etkilenmez.`} value={active} onChange={setActive} />
      </ScrollView>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        {category && onDelete ? <Button kind="danger" title="Sil" icon="trash-outline" onPress={onDelete} style={{ flex: 1 }} /> : null}
        <Button title="Kaydet" loading={busy} onPress={save} style={{ flex: 2 }} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: '20%', minHeight: 52, alignItems: 'center', justifyContent: 'center' },
  swatch: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  icon: { width: 46, height: 46, borderRadius: radius.md, borderWidth: 1.5, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
});
