import { useRouter } from 'expo-router';
import { useRef } from 'react';

import { getDb } from '@/db/client';
import { findByBarcode } from '@/services/products';
import { Scanner, toastError } from '@/ui';

/** Barkodla ürün bulur; kayıtlı değilse barkodu doldurulmuş yeni ürün formunu açar. */
export default function ScanScreen() {
  const router = useRouter();
  const done = useRef(false);
  const onScan = async (barcode: string) => {
    if (done.current) return;
    done.current = true;
    try {
      const product = await findByBarcode(getDb(), barcode);
      if (product) router.replace({ pathname: '/product/[id]', params: { id: String(product.id) } });
      else router.replace({ pathname: '/product/new', params: { barcode } });
    } catch (error) {
      done.current = false;
      toastError(error);
    }
  };
  return <Scanner onScan={(code) => void onScan(code)} onClose={() => (router.canGoBack() ? router.back() : router.replace('/products'))} />;
}
