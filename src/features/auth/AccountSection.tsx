import { spacing } from '@/theme';
import { Card, ListRow, Section } from '@/ui';

import { useAuth, useAuthAction } from './index';
import { confirmSignOut } from './signOut';

/** Giriş yapan kişi ve çıkış. Giriş kurulmamışsa hiç görünmez. */
export function AccountSection() {
  const state = useAuth();
  const { run } = useAuthAction();
  if (state.status !== 'in') return null;
  return (
    <Section title="Hesap">
      <Card style={{ paddingVertical: spacing.xs, gap: 0 }}>
        <ListRow title={state.profile.name} subtitle={`Kullanıcı adı: ${state.profile.username}`} icon="person-outline" />
        <ListRow title="Çıkış yap" subtitle="Kayıtlar bu telefonda kalır" icon="log-out-outline" iconTone="danger" onPress={() => void run(confirmSignOut)} />
      </Card>
    </Section>
  );
}
