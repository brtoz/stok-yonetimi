import { useRouter } from 'expo-router';
import { Fragment } from 'react';

import { REPORT_GROUPS, REPORTS } from '@/features/reports/catalog';
import { spacing } from '@/theme';
import { Card, Divider, ListRow, Screen, Section, Txt, useBranches } from '@/ui';

const cardStyle = { gap: 0, paddingVertical: spacing.xs } as const;

export default function ReportsTab() {
  const router = useRouter();
  const multi = useBranches()?.multi;
  const groups = REPORT_GROUPS.map((g) => ({ ...g, types: g.types.filter((type) => multi || type !== 'branches') }));
  return (
    <Screen topInset>
      <Txt variant="title" accessibilityRole="header">Raporlar</Txt>
      <Section title="Gün sonu">
        <Card style={cardStyle}>
          <ListRow title="Gün sonu raporu" subtitle="Günü özetleyin, POS ile karşılaştırın, arşivleyin" icon="moon-outline" chevron onPress={() => router.push('/day-end')} />
          <Divider />
          <ListRow title="Gün sonu arşivi" subtitle="Daha önce alınan raporlar" icon="archive-outline" chevron onPress={() => router.push('/day-end/archive')} />
        </Card>
      </Section>
      <Section title="Gelişmiş analizler">
        <Card style={cardStyle}>
          <ListRow title="Analizler" subtitle="Dönem karşılaştırması, sipariş önerisi, hareketsiz stok, kayıplar" icon="analytics-outline" chevron onPress={() => router.push('/analysis')} />
        </Card>
      </Section>
      {groups.map((group) => (
        <Section key={group.title} title={group.title}>
          <Card style={cardStyle}>
            {group.types.map((type, i) => (
              <Fragment key={type}>
                {i ? <Divider /> : null}
                <ListRow title={REPORTS[type].title} subtitle={REPORTS[type].description} icon={REPORTS[type].icon} iconTone={REPORTS[type].tone} chevron onPress={() => router.push(`/reports/${type}`)} />
              </Fragment>
            ))}
          </Card>
        </Section>
      ))}
    </Screen>
  );
}
