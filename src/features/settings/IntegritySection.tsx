import { router } from 'expo-router';
import { useState } from 'react';

import { formatQty } from '@/lib/numbers';
import { verifyStockIntegrity } from '@/services/stock';
import { Button, Card, ListRow, Notice, Section, Txt, useAction } from '@/ui';

export function IntegritySection() {
  const [result, setResult] = useState<Awaited<ReturnType<typeof verifyStockIntegrity>> | null>(null);
  const { busy, run } = useAction();
  const check = async () => {
    setResult(null);
    const rows = await run(verifyStockIntegrity);
    if (rows) setResult(rows);
  };
  return (
    <Section title="Stok denetimi">
      <Card>
        <Txt variant="small">Her ürünün stok miktarını, kayıtlı bütün giriş ve çıkışların toplamıyla karşılaştırır. Hiçbir şeyi değiştirmez.</Txt>
        <Button kind="secondary" title="Stokları denetle" icon="shield-checkmark-outline" loading={busy} onPress={check} />
        {result && !result.length ? <Notice tone="success" icon="checkmark-circle-outline" text="Bütün ürünlerin stoku hareket kayıtlarıyla uyumlu." /> : null}
        {result?.length ? (
          <>
            <Notice tone="danger" icon="alert-circle-outline" text={`${result.length} üründe stok ile hareketler uyuşmuyor. Ürünün hareketlerini inceleyin; gerekirse uyumlu bir yedeği geri yükleyin.`} />
            {result.map((r) => (
              <ListRow key={r.id} title={r.name} subtitle={`Stok ${formatQty(r.stock_quantity)} · hareket toplamı ${formatQty(r.movement_total)} · parti toplamı ${formatQty(r.batch_total)}`} chevron
                onPress={() => router.push({ pathname: '/stock/movements', params: { productId: String(r.id) } })} />
            ))}
          </>
        ) : null}
      </Card>
    </Section>
  );
}
