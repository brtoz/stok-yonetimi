import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { BRANCH_KIND_LABELS, setActiveBranch, type Branch } from '@/services/branches';
import { colors, radius, spacing, toneColors, TOUCH } from '@/theme';
import { Badge, Icon, Sheet, toast, Txt, useAction, useBranches } from '@/ui';

export const branchIcon = (kind: Branch['kind']) => (kind === 'warehouse' ? 'cube-outline' : 'storefront-outline');

/**
 * Etkin şubeyi gösterir ve değiştirir; tek şube varken görünmez.
 * Formlar kendi şubelerini `value` ile verir ve `onChange` ile izler; `beforeChange` false dönerse geçiş yapılmaz.
 */
export function ActiveBranchBar({ label = 'Etkin şube', value, beforeChange, onChange }: {
  label?: string; value?: number; beforeChange?: (target: Branch) => Promise<boolean>; onChange?: (id: number) => void;
}) {
  const state = useBranches();
  const { busy, run } = useAction();
  const [open, setOpen] = useState(false);
  if (!state?.multi) return null;
  const currentId = value ?? state.activeId;
  const current = state.branches.find((b) => b.id === currentId);
  const warehouse = current?.kind === 'warehouse';
  const tone = toneColors[warehouse ? 'warning' : 'primary'];

  const choose = async (target: Branch) => {
    setOpen(false);
    if (target.id === currentId) return;
    if (beforeChange && !(await beforeChange(target))) return;
    const done = await run(async (db) => { await setActiveBranch(db, target.id); return true; });
    if (!done) return;
    onChange?.(target.id);
    toast(`${target.name} seçildi`);
  };
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${current?.name ?? 'seçilmedi'}. Değiştir`} disabled={busy} onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.bar, { backgroundColor: tone.bg, borderColor: tone.fg }, pressed && { opacity: 0.65 }]}>
        <Icon name={branchIcon(current?.kind ?? 'branch')} color={tone.fg} />
        <View style={styles.flex}>
          <Txt variant="small" color={tone.fg}>{label}{warehouse ? ' · Depo' : ''}</Txt>
          <Txt variant="heading" numberOfLines={1}>{current?.name ?? 'Seçin'}</Txt>
        </View>
        <Txt variant="strong" color={tone.fg}>Değiştir</Txt>
      </Pressable>
      <Sheet visible={open} onClose={() => setOpen(false)} title={label}>
        <View>
          {state.branches.map((b) => (
            <Pressable key={b.id} accessibilityRole="radio" accessibilityLabel={b.name} accessibilityState={{ checked: b.id === currentId }} onPress={() => void choose(b)} style={styles.option}>
              <Icon name={branchIcon(b.kind)} color={colors.primary} />
              <View style={styles.flex}>
                <Txt variant={b.id === currentId ? 'strong' : 'body'}>{b.name}</Txt>
                <Txt variant="small">{BRANCH_KIND_LABELS[b.kind]} · {b.product_count} çeşit ürün</Txt>
              </View>
              {b.id === currentId ? <Badge label="Seçili" tone="primary" /> : null}
            </Pressable>
          ))}
        </View>
        <Txt variant="small">Satış, alış, sayım ve stok düzeltmeleri seçili şubeye yazılır.</Txt>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bar: { minHeight: TOUCH + 8, flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: 14, paddingVertical: spacing.sm, borderRadius: radius.md, borderWidth: 1 },
  option: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 6 },
});
