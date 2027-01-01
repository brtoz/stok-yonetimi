import { useRouter, usePreventRemove } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { getDb } from '@/db/client';
import { checkDigitValid, normalizeBarcode } from '@/lib/barcode';
import { AppError } from '@/lib/errors';
import { formatMoney, formatPercent, formatQty } from '@/lib/numbers';
import { listCategories } from '@/services/categories';
import { UNITS } from '@/services/domain';
import { createProduct, findByBarcode, updateProduct, type Product } from '@/services/products';
import type { Settings } from '@/services/settings';
import { colors, radius, spacing, TOUCH } from '@/theme';
import {
  Button, Card, Chip, ChipRow, confirm, ExpiryField, Field, Icon, IconButton, InfoRow, MoneyField, ProductImage, QtyField, ScannerModal, Screen, Section,
  SelectField, Sheet, SwitchRow, toast, toastError, Txt, useAction, useBranches, useQuery, type IconName,
} from '@/ui';

import { confirmMissingExpiry } from '@/features/batches/labels';

import { asksInitialExpiry, costBasis, priceProfit, readForm, type FormErrors, type ProductForm as FormState } from './formModel';
import { usePhotoDraft } from './usePhotoDraft';

/** Uzun formda hatalı alan ekran dışında kalabildiği için uyarıda adıyla yazılır. */
const FIELD_LABELS: Partial<Record<keyof FormState, string>> = {
  name: 'ürün adı', purchase: 'alış fiyatı', sale: 'satış fiyatı', discount: 'indirimli fiyat', vat: 'KDV oranı', initial: 'başlangıç stoku', minimum: 'minimum stok', maximum: 'maksimum stok', alertDays: 'uyarı süresi', initialExpiry: 'son kullanma tarihi',
};
const VAT_PRESETS = ['0', '1', '10', '20'];

interface Props {
  initial: FormState;
  /** Fotoğraf seçerken kapanan uygulamadan geri gelen, kaydedilmemiş değerler */
  restored?: FormState;
  settings: Settings;
  /** Düzenlemede kayıtlı ürün */
  product?: Product;
  unitLocked?: boolean;
  fifoCost?: number | null;
  onSaved: (id: number) => void;
}

export function ProductForm({ initial: loaded, restored, settings, product, unitLocked, fifoCost, onSaved }: Props) {
  const router = useRouter();
  // Veri arkada yenilense de karşılaştırma formun açıldığı andaki değerle yapılır.
  const [initial] = useState(loaded);
  const [form, setForm] = useState<FormState>(() => (restored ? { ...loaded, ...restored, image: loaded.image } : loaded));
  const [submitted, setSubmitted] = useState(false);
  const [saved, setSaved] = useState(false);
  const [scanIndex, setScanIndex] = useState<number | null>(null);
  const [photoMenu, setPhotoMenu] = useState(false);
  const photo = usePhotoDraft(initial.image, restored ? restored.image : initial.image);
  const { busy, run } = useAction();
  const branches = useBranches();

  const { data: categories } = useQuery((db) => listCategories(db));
  const { data: groups } = useQuery((db) => (form.categoryId === null ? Promise.resolve([]) : listCategories(db, form.categoryId)), [form.categoryId]);

  const selected = categories?.find((c) => c.id === form.categoryId);
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));
  const setBarcode = (index: number, value: string) => setForm((f) => ({ ...f, barcodes: f.barcodes.map((b, i) => (i === index ? value : b)) }));

  const { input, errors: allErrors } = readForm(form);
  const errors: FormErrors = submitted ? allErrors : {};
  const dirty = photo.image !== initial.image || JSON.stringify(form) !== JSON.stringify(initial);

  const allowLeave = usePreventRemove(dirty && !saved, ({ repeat }) => {
    void confirm({ title: 'Değişiklikler kaydedilmedi', message: 'Çıkarsanız girdiğiniz bilgiler silinir.', confirmLabel: 'Çık', destructive: true })
      .then((ok) => { if (ok) { setSaved(true); repeat(); } });
  });

  // Form alttaki ekranda açık kalır; geri dönünce girilenler kaybolmaz.
  const offerExisting = async (message: string, id: number) => {
    if (await confirm({ title: 'Barkod zaten kayıtlı', message, confirmLabel: 'Ürünü aç', cancelLabel: 'Forma dön' })) {
      router.push({ pathname: '/product/[id]', params: { id: String(id) } });
    }
  };

  const onScan = async (code: string) => {
    const index = scanIndex;
    setScanIndex(null);
    if (index === null) return;
    if (form.barcodes.some((b, i) => i !== index && normalizeBarcode(b) === code)) {
      toast('Bu barkod formda zaten var.', 'danger');
      return;
    }
    try {
      const owner = await findByBarcode(getDb(), code);
      if (owner && owner.id !== product?.id) {
        await offerExisting(`${code} barkodu "${owner.name}" ürününde kayıtlı.`, owner.id);
        return;
      }
      setBarcode(index, code);
    } catch (error) { toastError(error); }
  };

  const submit = async () => {
    setSubmitted(true);
    const invalid = Object.keys(allErrors) as (keyof FormState)[];
    if (invalid.length) {
      toast(`Kontrol edin: ${invalid.map((key) => FIELD_LABELS[key]).join(', ')}.`, 'danger');
      return;
    }
    if (asksInitialExpiry(form) && !input.initialExpiry && !(await confirmMissingExpiry([input.name.trim()]))) return;
    const result = await run(async (db) => {
      try {
        // Form açıkken silinen kategori
        const category = categories && !selected ? { categoryId: null, groupId: null } : null;
        const values = { ...input, ...category, imagePath: photo.image };
        return { id: await photo.commit(async () => (product ? (await updateProduct(db, product.id, values), product.id) : createProduct(db, values))) };
      } catch (error) {
        if (error instanceof AppError && error.code === 'duplicate_barcode') return { duplicate: error };
        throw error;
      }
    });
    if (!result) return;
    if (result.duplicate) {
      void offerExisting(result.duplicate.message, Number(result.duplicate.data?.productId));
      return;
    }
    setSaved(true);
    allowLeave();
    toast(product ? 'Değişiklikler kaydedildi.' : 'Ürün eklendi.');
    onSaved(result.id);
  };

  const categoryOptions = [
    { value: null, label: 'Kategorisiz' },
    ...(categories ?? []).filter((c) => c.is_active || c.id === form.categoryId).map((c) => ({ value: c.id, label: c.name, icon: c.icon, color: c.color })),
  ];
  const groupOptions = [
    { value: null, label: 'Grupsuz' },
    ...(groups ?? []).filter((g) => g.parent_id === form.categoryId && (g.is_active || g.id === form.groupId)).map((g) => ({ value: g.id, label: g.name })),
  ];

  const pickPhoto = (source: 'camera' | 'gallery') => {
    setPhotoMenu(false);
    void photo.pick(source, { productId: product?.id ?? null, original: initial.image, form: { ...form, image: photo.image } });
  };

  const barcodeField = (index: number) => {
    const value = form.barcodes[index];
    return (
      <Field key={index} label={index === 0 ? 'Barkod' : `Alternatif barkod ${index}`} value={value} onChangeText={(text) => setBarcode(index, text)}
        placeholder={index === 0 ? 'Tarayın veya yazın' : undefined} autoCapitalize="none" autoCorrect={false} maxLength={200}
        hint={checkDigitValid(normalizeBarcode(value)) === false ? 'Kontrol hanesi tutmuyor. Numarayı kontrol edin; yine de kaydedebilirsiniz.' : undefined}
        right={(
          <View style={styles.fieldActions}>
            <IconButton name="barcode-outline" label={index === 0 ? 'Barkod tara' : `Alternatif barkod ${index} tara`} color={colors.primary} onPress={() => setScanIndex(index)} />
            {index > 0 ? <IconButton name="trash-outline" label={`Alternatif barkod ${index} sil`} color={colors.danger} onPress={() => set({ barcodes: form.barcodes.filter((_, i) => i !== index) })} /> : null}
          </View>
        )} />
    );
  };

  return (
    <Screen footer={<Button title={product ? 'Kaydet' : 'Ürünü ekle'} icon="checkmark" loading={busy} disabled={photo.busy} onPress={() => void submit()} />}>
      <Section title="Ürün bilgileri">
        <Card style={styles.card}>
          <View style={styles.photoRow}>
            <Pressable accessibilityRole="button" accessibilityLabel={photo.image ? 'Fotoğrafı değiştir' : 'Fotoğraf ekle'} onPress={() => setPhotoMenu(true)}>
              <ProductImage size={84} product={{ image_path: photo.image, category_icon: photo.image ? null : 'camera-outline', category_color: selected?.color ?? null }} />
            </Pressable>
            <Button kind="secondary" title={photo.busy ? 'Hazırlanıyor…' : photo.image ? 'Fotoğrafı değiştir' : 'Fotoğraf ekle'} disabled={photo.busy} onPress={() => setPhotoMenu(true)} style={styles.flex} />
          </View>
          <Field label="Ürün adı" required value={form.name} onChangeText={(name) => set({ name })} error={errors.name} placeholder="Örn. Sütlü çikolata 80 g" maxLength={200} />
          {barcodeField(0)}
          <SelectField label="Kategori" value={form.categoryId} options={categoryOptions} searchable={categoryOptions.length > 8}
            onChange={(categoryId) => { if (categoryId !== form.categoryId) set({ categoryId, groupId: null }); }}
            action={{ label: 'Kategori ekle veya düzenle', onPress: () => router.push('/categories') }} />
          {form.categoryId !== null ? (
            <SelectField label="Ürün grubu" value={form.groupId} options={groupOptions} searchable={groupOptions.length > 8} onChange={(groupId) => set({ groupId })}
              action={{ label: 'Grup ekle veya düzenle', onPress: () => router.push({ pathname: '/category/[id]', params: { id: String(form.categoryId) } }) }} />
          ) : null}
          <SelectField label="Ölçü birimi" value={form.unit} options={UNITS.map((u) => ({ value: u.value, label: u.label }))} onChange={(unit) => set({ unit })} disabled={unitLocked}
            hint={unitLocked ? 'Stok hareketi olan ürünün birimi değiştirilemez.' : undefined} />
        </Card>
      </Section>

      <Section title="Fiyat (KDV dahil)">
        <Card style={styles.card}>
          <View style={styles.pair}>
            <View style={styles.flex}><MoneyField label="Alış fiyatı" value={form.purchase} onChangeText={(purchase) => set({ purchase })} error={errors.purchase} /></View>
            <View style={styles.flex}><MoneyField label="Satış fiyatı" required value={form.sale} onChangeText={(sale) => set({ sale })} error={errors.sale} /></View>
          </View>
          <ProfitSummary input={input} invalid={!!(allErrors.purchase || allErrors.sale || allErrors.discount || allErrors.vat)} product={product} settings={settings} fifoCost={fifoCost} />
          <MoneyField label="İndirimli satış fiyatı" value={form.discount} onChangeText={(discount) => set({ discount })} error={errors.discount} placeholder="İsteğe bağlı" hint="Doluysa satışta bu fiyat kullanılır." />
          <View style={styles.vat}>
            <Field label="KDV oranı" keyboardType="decimal-pad" value={form.vat} onChangeText={(vat) => set({ vat })} error={errors.vat} suffix="%" selectTextOnFocus hint="Fiyatlar KDV dahil kabul edilir." />
            <ChipRow>{VAT_PRESETS.map((vat) => <Chip key={vat} label={`%${vat}`} selected={form.vat.trim() === vat} onPress={() => set({ vat })} />)}</ChipRow>
          </View>
        </Card>
      </Section>

      <Section title="Stok">
        <Card style={styles.card}>
          {product ? (
            <InfoRow label="Mevcut stok" value={formatQty(product.stock_quantity, product.unit)} />
          ) : (
            <QtyField label="Başlangıç stoku" unit={form.unit} value={form.initial} onChangeText={(initialStock) => set({ initial: initialStock })} error={errors.initial} hint={branches?.multi && branches.active ? `Alış fiyatı üzerinden ${branches.active.name} stokuna girer.` : 'Alış fiyatı üzerinden stoka girer.'} />
          )}
          <QtyField label="Minimum stok" unit={form.unit} value={form.minimum} onChangeText={(minimum) => set({ minimum })} error={errors.minimum} hint="Stok bu miktara inince kritik sayılır. Boşsa uyarı verilmez." />
          <SwitchRow label="SKT takibi" description="Alış ve stok girişinde son kullanma tarihi sorulur, tarihi yaklaşınca uyarılır." value={form.trackExpiry} onChange={(trackExpiry) => set({ trackExpiry })} />
          {form.trackExpiry ? (
            <>
              {!product && asksInitialExpiry(form) ? (
                <View style={styles.pair}>
                  <View style={styles.flex}><ExpiryField value={form.initialExpiry} onChangeText={(initialExpiry) => set({ initialExpiry })} error={errors.initialExpiry} /></View>
                  <View style={styles.flex}><Field label="Parti no" value={form.initialBatch} onChangeText={(initialBatch) => set({ initialBatch })} autoCapitalize="characters" autoCorrect={false} maxLength={60} placeholder="İsteğe bağlı" /></View>
                </View>
              ) : null}
              <Field label="Uyarı süresi" keyboardType="number-pad" value={form.alertDays} onChangeText={(alertDays) => set({ alertDays })} error={errors.alertDays} suffix="gün önce" placeholder={String(settings.expiryAlertDays)} selectTextOnFocus maxLength={3}
                hint={`Boş bırakırsanız ayarlardaki genel süre (${settings.expiryAlertDays} gün) kullanılır.`} />
            </>
          ) : null}
        </Card>
      </Section>

      <Disclosure title="Diğer bilgiler" summary="Marka, açıklama, alternatif barkod, maksimum stok, konum" icon="options-outline"
        initiallyOpen={!!(initial.brand || initial.description || initial.maximum || initial.location || initial.barcodes.length > 1)} forceOpen={!!errors.maximum}>
        <Field label="Marka" value={form.brand} onChangeText={(brand) => set({ brand })} maxLength={100} />
        <Field label="Açıklama" value={form.description} onChangeText={(description) => set({ description })} multiline maxLength={1000} />
        {form.barcodes.slice(1).map((_, i) => barcodeField(i + 1))}
        <Button kind="secondary" icon="add" title="Alternatif barkod ekle" onPress={() => set({ barcodes: [...form.barcodes, ''] })} />
        <QtyField label="Maksimum stok" unit={form.unit} value={form.maximum} onChangeText={(maximum) => set({ maximum })} error={errors.maximum} placeholder="İsteğe bağlı" />
        <Field label="Depo / raf konumu" value={form.location} onChangeText={(location) => set({ location })} placeholder="Örn. Depo A, raf 3" maxLength={100} />
      </Disclosure>

      <Sheet visible={photoMenu} onClose={() => setPhotoMenu(false)} title="Ürün fotoğrafı">
        <Button kind="secondary" icon="camera-outline" title="Fotoğraf çek" onPress={() => pickPhoto('camera')} />
        <Button kind="secondary" icon="images-outline" title="Galeriden seç" onPress={() => pickPhoto('gallery')} />
        {photo.image ? <Button kind="danger" icon="trash-outline" title="Fotoğrafı kaldır" onPress={() => { setPhotoMenu(false); photo.remove(); }} /> : null}
      </Sheet>
      <ScannerModal visible={scanIndex !== null} onClose={() => setScanIndex(null)} onScan={(code) => void onScan(code)} />
    </Screen>
  );
}

function ProfitSummary({ input, invalid, product, settings, fifoCost }: {
  input: ReturnType<typeof readForm>['input']; invalid: boolean; product?: Product; settings: Settings; fifoCost?: number | null;
}) {
  if (invalid) return null;
  const basis = costBasis(product, input.purchasePrice, settings.costMethod, fifoCost);
  if (basis.unitCost === 0 && input.purchasePrice === 0) return <Txt variant="small">Kârı görmek için alış fiyatını girin.</Txt>;
  const { profit, margin } = priceProfit({ sale: input.salePrice, discount: input.discountPrice ?? null, vatRate: input.vatRate }, basis.unitCost, settings.profitVat);
  const loss = profit < 0;
  return (
    <View style={[styles.profit, loss && { backgroundColor: colors.dangerSoft }]} accessibilityLiveRegion="polite">
      <View style={styles.profitRow}>
        <Txt variant="strong" style={styles.flex}>{loss ? 'Birim zarar' : 'Birim kâr'}</Txt>
        <Txt variant="heading" color={loss ? colors.danger : colors.success}>{formatMoney(Math.abs(profit))}</Txt>
        {margin !== null ? <Txt variant="strong" color={colors.textMuted}>{`Marj ${margin < 0 ? '-' : ''}${formatPercent(Math.abs(margin))}`}</Txt> : null}
      </View>
      <Txt variant="small">
        {`Maliyet ${formatMoney(basis.unitCost)} (${basis.label}). ${input.discountPrice != null ? 'İndirimli fiyata göre, ' : ''}KDV ${settings.profitVat === 'included' ? 'dahil' : 'hariç'}${input.discountPrice != null ? '' : ' hesaplanır'}.`}
      </Txt>
    </View>
  );
}

function Disclosure({ title, summary, icon, initiallyOpen, forceOpen, children }: {
  title: string; summary: string; icon: IconName; initiallyOpen: boolean; forceOpen: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const shown = open || forceOpen;
  return (
    <Card style={styles.card}>
      <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ expanded: shown }} onPress={() => setOpen(!shown)} style={styles.disclosure}>
        <Icon name={icon} color={colors.primary} />
        <View style={styles.flex}>
          <Txt variant="strong">{title}</Txt>
          {shown ? null : <Txt variant="small">{summary}</Txt>}
        </View>
        <Icon name={shown ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} />
      </Pressable>
      {shown ? children : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: { gap: spacing.lg },
  photoRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  pair: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  fieldActions: { flexDirection: 'row', marginRight: -spacing.sm },
  vat: { gap: spacing.sm },
  profit: { backgroundColor: colors.successSoft, borderRadius: radius.md, padding: spacing.md, gap: 4 },
  profitRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm },
  disclosure: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: TOUCH },
});
