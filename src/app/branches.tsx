import { router, Stack } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { branchIcon } from '@/features/branches/ActiveBranchBar';
import { formatMoney } from '@/lib/numbers';
import { BRANCH_KIND_LABELS, listBranches, setActiveBranch, type Branch } from '@/services/branches';
import { getSettings } from '@/services/settings';
import { colors, radius, spacing, toneColors } from '@/theme';
import { Badge, Button, Card, ErrorState, Icon, Loading, Notice, Screen, toast, Txt, useAction, useQuery } from '@/ui';

export default function BranchesScreen() {
  const { busy, run } = useAction();
  const { data, error, refresh } = useQuery(async (db) => ({ branches: await listBranches(db, true), activeId: (await getSettings(db)).activeBranchId }));
  const title = <Stack.Screen options={{ title: 'Şubeler ve depolar' }} />;
  if (!data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  const open = data.branches.filter((b) => b.is_active);
  const activate = async (branch: Branch) => {
    if (await run(async (db) => { await setActiveBranch(db, branch.id); return true; })) toast(`${branch.name} etkin şube oldu`);
  };
  return (
    <Screen footer={
      <View style={styles.row}>
        {open.length > 1 ? <Button kind="secondary" title="Transfer yap" icon="swap-horizontal-outline" onPress={() => router.push('/transfer/new')} style={styles.flex} /> : null}
        <Button title="Şube ekle" icon="add" onPress={() => router.push('/branch/new')} style={styles.flex} />
      </View>
    }>
      {title}
      <Notice text={open.length > 1 ? 'Yeni satış, alış, sayım ve stok düzeltmeleri etkin şubeye yazılır.' : 'İkinci bir şube veya depo eklerseniz stoklar ayrı ayrı izlenir ve aralarında ürün aktarabilirsiniz.'} />
      {data.branches.map((b) => {
        const current = b.id === data.activeId;
        return (
          <Card key={b.id} style={current && open.length > 1 ? styles.current : undefined}>
            <Pressable accessibilityRole="button" accessibilityLabel={`${b.name}, ${BRANCH_KIND_LABELS[b.kind]}${current ? ', etkin şube' : ''}. Düzenle`} style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
              onPress={() => router.push({ pathname: '/branch/[id]', params: { id: String(b.id) } })}>
              <View style={[styles.icon, !b.is_active && { backgroundColor: toneColors.neutral.bg }]}><Icon name={branchIcon(b.kind)} color={b.is_active ? colors.primary : colors.textMuted} /></View>
              <View style={styles.flex}>
                <Txt variant="heading" numberOfLines={2}>{b.name}</Txt>
                <Txt variant="small" numberOfLines={2}>{BRANCH_KIND_LABELS[b.kind]}{b.address ? ` · ${b.address}` : ''}</Txt>
              </View>
              {!b.is_active ? <Badge label="Pasif" /> : current && open.length > 1 ? <Badge label="Etkin" tone="primary" /> : null}
              <Icon name="chevron-forward" size={18} color={colors.textMuted} />
            </Pressable>
            <View style={[styles.row, { alignItems: 'flex-start' }]}>
              <View style={styles.flex}><Txt variant="small">Stok değeri</Txt><Txt variant="strong">{formatMoney(b.cost_value)}</Txt>{b.passive_count ? <Txt variant="small">{b.passive_count} pasif ürün dahil</Txt> : null}</View>
              <View style={styles.flex}><Txt variant="small">Stoktaki ürün</Txt><Txt variant="strong">{b.product_count} çeşit</Txt></View>
            </View>
            {b.is_active && !current ? <Button kind="secondary" title="Etkin şube yap" loading={busy} onPress={() => void activate(b)} /> : null}
          </Card>
        );
      })}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  icon: { width: 44, height: 44, borderRadius: radius.sm + 2, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  current: { borderColor: colors.primary, borderWidth: 1.5 },
});
