import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { deleteCategory, listCategories, type Category } from '@/services/categories';
import { countProducts } from '@/services/products';
import { colors, spacing } from '@/theme';
import { Button, ErrorState, Icon, Loading, Notice, Sheet, toast, Txt, useAction, useQuery } from '@/ui';

/** Silmeden önce içindeki ürünlerin nereye gideceğini sorar. */
export function DeleteCategorySheet({ category, onClose, onDeleted }: { category: Category | null; onClose: () => void; onDeleted: () => void }) {
  return (
    <Sheet visible={!!category} onClose={onClose} title={category ? `"${category.name}" silinsin mi?` : ''}>
      {category ? <Body key={category.id} category={category} onClose={onClose} onDeleted={onDeleted} /> : null}
    </Sheet>
  );
}

function Body({ category, onClose, onDeleted }: { category: Category; onClose: () => void; onDeleted: () => void }) {
  const isGroup = category.parent_id !== null;
  const noun = isGroup ? 'grup' : 'kategori';
  const none = isGroup ? 'Grupsuz bırak' : 'Kategorisiz bırak';
  const [target, setTarget] = useState<number | null | undefined>();
  const { busy, run } = useAction();
  const { data, error, refresh } = useQuery(async (db) => {
    const filter = isGroup ? { groupId: category.id } : { categoryId: category.id };
    return {
      active: await countProducts(db, filter),
      archived: await countProducts(db, { ...filter, archived: true }),
      targets: (await listCategories(db, category.parent_id)).filter((c) => c.id !== category.id),
    };
  }, [category.id]);
  if (!data) return error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />;

  const total = data.active + data.archived;
  const remove = async () => {
    const done = await run(async (db) => { await deleteCategory(db, category.id, total ? target ?? null : null); return true; });
    if (!done) return;
    toast(isGroup ? 'Grup silindi.' : 'Kategori silindi.');
    onDeleted();
  };
  const options: { id: number | null; name: string; icon: string; color: string }[] = [
    { id: null, name: none, icon: 'remove-circle-outline', color: colors.textMuted }, ...data.targets,
  ];
  return (
    <>
      {category.group_count ? <Notice tone="warning" icon="alert-circle-outline" text={`İçindeki ${category.group_count} ürün grubu da silinir.`} /> : null}
      <Txt color={colors.textMuted}>
        {total ? `Bu ${noun === 'grup' ? 'grupta' : 'kategoride'} ${total} ürün var${data.archived ? ` (${data.archived} tanesi pasif)` : ''}. Ürünler silinmez; nereye taşınacağını seçin.`
          : `Bu ${noun === 'grup' ? 'grupta' : 'kategoride'} ürün yok.`}
      </Txt>
      {total ? (
        <FlatList data={options} keyExtractor={(o) => String(o.id)} style={{ flexShrink: 1 }}
          renderItem={({ item }) => (
            <Pressable accessibilityRole="radio" accessibilityState={{ checked: item.id === target }} accessibilityLabel={item.name} onPress={() => setTarget(item.id)} style={styles.option}>
              <Icon name={item.icon} size={20} color={item.color} />
              <Txt variant={item.id === target ? 'strong' : 'body'} style={{ flex: 1 }}>{item.name}</Txt>
              <Icon name={item.id === target ? 'radio-button-on' : 'radio-button-off'} color={item.id === target ? colors.primary : colors.textMuted} />
            </Pressable>
          )} />
      ) : null}
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <Button kind="ghost" title="Vazgeç" onPress={onClose} style={{ flex: 1 }} />
        <Button kind="danger" title={total && target ? 'Taşı ve sil' : 'Sil'} loading={busy} disabled={total > 0 && target === undefined} onPress={remove} style={{ flex: 1 }} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  option: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderBottomWidth: 1, borderColor: colors.border },
});
