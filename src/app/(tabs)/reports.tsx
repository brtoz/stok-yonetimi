import { useRouter } from 'expo-router';
import { Fragment } from 'react';

import { REPORT_GROUPS, REPORTS } from '@/features/reports/catalog';
import { spacing } from '@/theme';
import { Card, Divider, ListRow, Screen, Section, Txt } from '@/ui';

const cardStyle = { gap: 0, paddingVertical: spacing.xs } as const;

export default function ReportsTab() {
  const router = useRouter();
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
      {REPORT_GROUPS.map((group) => (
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
