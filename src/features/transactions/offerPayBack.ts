import { router } from 'expo-router';

import { formatMoney } from '@/lib/numbers';
import { confirm } from '@/ui';

/** İptal ya da iade müşteriyi alacaklı bıraktıysa parasını geri vermeyi önerir. */
export async function offerPayBack(customerId: number, name: string, balance: number): Promise<void> {
  if (balance >= 0) return;
  const pay = await confirm({
    title: 'Müşteri alacaklı', confirmLabel: 'Para iadesi', cancelLabel: 'Alacak kalsın',
    message: `${name} ${formatMoney(-balance)} alacaklı. Parasını şimdi geri verebilir ya da sonraki alışverişine bırakabilirsiniz.`,
  });
  if (pay) router.push(`/customer/payback/${customerId}`);
}
