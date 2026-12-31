import { useState } from 'react';

import { formatQty } from '@/lib/numbers';
import { expiryStatus, type Batch } from '@/services/batches';
import { adjustStock } from '@/services/stock';
import { confirm, toast, useAction } from '@/ui';

export const EXPIRED_NOTE = 'Son kullanma tarihi geçti';

/** Partinin kalanını onay alıp fireye ayırır. `busyId`: işlemi süren parti */
export function useWasteBatch() {
  const { run } = useAction();
  const [busyId, setBusyId] = useState<number | null>(null);
  const waste = async (batch: Batch) => {
    const quantity = formatQty(batch.remaining, batch.unit);
    if (!(await confirm({
      title: 'Fireye ayrılsın mı?', message: `${batch.product_name}: bu partideki ${quantity} stoktan düşer ve maliyeti fire olarak kaydedilir.`, confirmLabel: 'Fireye ayır', destructive: true,
    }))) return;
    setBusyId(batch.id);
    const done = await run(async (db) => {
      await adjustStock(db, {
        productId: batch.product_id, type: 'waste', quantity: batch.remaining, branchId: batch.branch_id, batchId: batch.id,
        description: batch.expiry_date && expiryStatus(batch.expiry_date, 0) === 'expired' ? EXPIRED_NOTE : undefined,
      });
      return true;
    });
    setBusyId(null);
    if (done) toast(`${batch.product_name}: ${quantity} fireye ayrıldı.`);
  };
  return { busyId, waste };
}
