import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ScrollView } from 'react-native';

import { formatDayShort } from '@/lib/dates';
import { formatQty, parseQty, qtyToInput } from '@/lib/numbers';
import { updateBatch, type Batch } from '@/services/batches';
import { isFractional } from '@/services/domain';
import { spacing } from '@/theme';
import { Button, ExpiryField, Field, QtyField, Sheet, toast, useAction } from '@/ui';

import { readExpiry } from './purchaseLines';

/** Partinin SKT ve parti numarasını düzeltme, fireye ayırma */
export function BatchSheet({ batch, onClose }: { batch: Batch | null; onClose: () => void }) {
  return (
    <Sheet visible={!!batch} onClose={onClose} title="Parti bilgileri">
      {batch ? <BatchEditor key={batch.id} batch={batch} onClose={onClose} /> : null}
    </Sheet>
  );
}

function BatchEditor({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const router = useRouter();
  const { busy, run } = useAction();
  const [expiry, setExpiry] = useState(batch.expiry_date ? formatDayShort(batch.expiry_date) : '');
  const [number, setNumber] = useState(batch.batch_number ?? '');
  const [quantity, setQuantity] = useState(qtyToInput(batch.remaining));
  const { day, error } = readExpiry(expiry);
  const qty = parseQty(quantity, batch.unit);
  const qtyError = qty === null || qty <= 0 ? 'Sıfırdan büyük bir miktar girin.'
    : !isFractional(batch.unit) && qty % 1000 ? `${batch.unit} birimi için tam sayı girin.`
    : qty > batch.remaining ? `Bu partide ${formatQty(batch.remaining, batch.unit)} var.` : null;
  const part = !qtyError && qty! < batch.remaining;

  const save = async () => {
    if (error || qtyError) return;
    if (!(await run(async (db) => { await updateBatch(db, batch.id, { expiryDate: day, batchNumber: number, quantity: qty! }); return true; }))) return;
    toast(part ? 'Parti ikiye ayrıldı.' : 'Parti bilgileri kaydedildi.');
    onClose();
  };
  const toWaste = () => {
    onClose();
    router.push({ pathname: '/stock/adjust', params: { type: 'waste', productId: String(batch.product_id), batchId: String(batch.id) } });
  };
  return (
    <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: spacing.lg }} keyboardShouldPersistTaps="handled">
      <ExpiryField value={expiry} onChangeText={setExpiry} error={expiry.length >= 6 ? error : null} />
      <Field label="Parti no" value={number} onChangeText={setNumber} autoCapitalize="characters" autoCorrect={false} maxLength={60} placeholder="İsteğe bağlı" />
      <QtyField label="Geçerli olduğu miktar" unit={batch.unit} value={quantity} onChangeText={setQuantity} error={qtyError}
        hint={part ? `Kalan ${formatQty(batch.remaining - qty!, batch.unit)} eski bilgisiyle ayrı parti olur.` : 'Yalnızca bir kısmının tarihi farklıysa o miktarı yazın.'} />
      <Button title="Kaydet" icon="checkmark" loading={busy} disabled={!!error || !!qtyError} onPress={() => void save()} />
      <Button kind="danger" title="Fireye ayır" icon="trash-outline" disabled={busy} onPress={toWaste} />
    </ScrollView>
  );
}
