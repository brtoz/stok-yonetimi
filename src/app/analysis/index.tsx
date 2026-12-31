import { Stack, useRouter } from 'expo-router';
import { Fragment } from 'react';

import { ANALYSES, ANALYSIS_GROUPS } from '@/features/analysis/catalog';
import { spacing } from '@/theme';
import { Card, Divider, ListRow, Screen, Section } from '@/ui';

export default function AnalysisListScreen() {
  const router = useRouter();
  return (
    <Screen>
      <Stack.Screen options={{ title: 'Gelişmiş analizler' }} />
      {ANALYSIS_GROUPS.map((group) => (
        <Section key={group.title} title={group.title}>
          <Card style={{ gap: 0, paddingVertical: spacing.xs }}>
            {group.types.map((type, i) => (
              <Fragment key={type}>
                {i ? <Divider /> : null}
                <ListRow title={ANALYSES[type].title} subtitle={ANALYSES[type].description} icon={ANALYSES[type].icon} iconTone={ANALYSES[type].tone} chevron onPress={() => router.push(`/analysis/${type}`)} />
              </Fragment>
            ))}
          </Card>
        </Section>
      ))}
    </Screen>
  );
}
