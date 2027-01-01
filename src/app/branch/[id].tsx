import { router, Stack, useLocalSearchParams } from 'expo-router';

import { BranchForm } from '@/features/branches/BranchForm';
import { getBranchBlockers } from '@/features/branches/queries';
import { formatMoney } from '@/lib/numbers';
import { listBranches, setActiveBranch, setBranchActive } from '@/services/branches';
import { getSettings } from '@/services/settings';
import { spacing } from '@/theme';
import { Badge, Button, Card, confirm, EmptyState, ErrorState, InfoRow, ListRow, Loading, Notice, Screen, Section, toast, useAction, useQuery } from '@/ui';

export default function BranchScreen() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const { busy, run } = useAction();
  const { data, error, refresh } = useQuery(async (db) => {
    const all = await listBranches(db, true);
    return { branch: all.find((b) => b.id === id), others: all.filter((b) => b.id !== id && b.is_active).length, blockers: await getBranchBlockers(db, id), activeId: (await getSettings(db)).activeBranchId };
  }, [id]);
  const title = <Stack.Screen options={{ title: data?.branch?.name ?? 'Şube' }} />;
  if (!data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  const { branch, others, blockers, activeId } = data;
  if (!branch) return <Screen>{title}<EmptyState icon="storefront-outline" title="Şube bulunamadı" action={{ label: 'Şubeler', onPress: () => router.replace('/branches') }} /></Screen>;
  const current = activeId === id;
  const params = { branch: String(id) };

  const activate = async () => {
    if (await run(async (db) => { await setActiveBranch(db, id); return true; })) toast(`${branch.name} etkin şube oldu`);
  };
  const setOpen = async (open: boolean) => {
    if (!open && !(await confirm({ title: `${branch.name} kapatılsın mı?`, message: 'Seçim listelerinde görünmez, yeni işlem yazılamaz. Geçmiş kayıtları kalır; istediğinizde yeniden açabilirsiniz.', confirmLabel: 'Kapat', destructive: true }))) return;
    if (await run(async (db) => { await setBranchActive(db, id, open); return true; })) toast(open ? `${branch.name} açıldı` : `${branch.name} kapatıldı`);
  };
  return (
    <>
      {title}
      <BranchForm key={id} branch={branch} onSaved={() => toast('Değişiklikler kaydedildi')}>
        <Section title="Stok">
          <Card>
            <InfoRow label="Stoktaki ürün çeşidi" value={String(branch.product_count)} />
            <InfoRow label="Stok değeri (maliyet)" value={formatMoney(branch.cost_value)} />
            {branch.passive_count ? <InfoRow label="Değere dahil pasif ürün" value={String(branch.passive_count)} /> : null}
            {branch.is_active && others > 0 ? (
              <>
                <ListRow icon="cube-outline" title="Stok durumu" chevron onPress={() => router.push({ pathname: '/stock', params })} />
                <ListRow icon="swap-vertical-outline" title="Stok hareketleri" chevron onPress={() => router.push({ pathname: '/stock/movements', params })} />
                <ListRow icon="swap-horizontal-outline" title="Bu şubeden transfer yap" chevron onPress={() => router.push({ pathname: '/transfer/new', params: { from: String(id) } })} />
              </>
            ) : null}
          </Card>
        </Section>
        <Section title="Durum">
          <Card style={{ gap: spacing.md }}>
            {!branch.is_active ? (
              <>
                <Badge label="Pasif" />
                <Notice text={`Bu ${branch.kind === 'warehouse' ? 'depo' : 'şube'} kapalı. Yeni işlem yazmak için yeniden açın.`} />
                <Button title="Yeniden aç" icon="lock-open-outline" loading={busy} onPress={() => void setOpen(true)} />
              </>
            ) : current ? (
              <>
                <Badge label="Etkin şube" tone="primary" />
                <Notice text={others > 0 ? 'Satış, alış ve sayımlar buraya yazılıyor. Kapatmak için önce başka bir şubeye geçin.' : 'Tek açık şubeniz bu olduğu için kapatılamaz.'} />
                {others > 0 ? <Button kind="secondary" title="Başka şubeye geç" icon="storefront-outline" onPress={() => router.push('/branches')} /> : null}
              </>
            ) : (
              <>
                <Button title="Etkin şube yap" icon="checkmark-circle-outline" loading={busy} onPress={() => void activate()} />
                {blockers.positive > 0 ? (
                  <>
                    <Notice tone="warning" text={`Stokta ${blockers.positive} çeşit ürün olduğu için kapatılamaz. Önce ürünleri başka bir şubeye aktarın.`} />
                    <Button kind="secondary" title="Ürünleri aktar" icon="swap-horizontal-outline" onPress={() => router.push({ pathname: '/transfer/new', params: { from: String(id) } })} />
                  </>
                ) : blockers.negative > 0 ? (
                  <Notice tone="warning" text={`${blockers.negative} üründe stok eksiye düştüğü için kapatılamaz. Bu şubeyi etkin yapıp sayımla stokları düzeltin.`} />
                ) : <Button kind="danger" title={branch.kind === 'warehouse' ? 'Depoyu kapat' : 'Şubeyi kapat'} icon="lock-closed-outline" loading={busy} onPress={() => void setOpen(false)} />}
              </>
            )}
          </Card>
        </Section>
      </BranchForm>
    </>
  );
}
