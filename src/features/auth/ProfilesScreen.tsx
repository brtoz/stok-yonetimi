import { useCallback, useEffect, useState } from 'react';
import { BackHandler, View } from 'react-native';

import { errorMessage } from '@/lib/errors';
import { spacing } from '@/theme';
import { Badge, Button, Card, EmptyState, ErrorState, ListRow, Loading, Notice, Screen, Section, Txt } from '@/ui';

import type { Profile } from './api';
import { auth, useAuthAction } from './index';
import { ProfileForm } from './ProfileForm';
import { confirmSignOut } from './signOut';

type Page = { name: 'list' } | { name: 'form'; profile?: Profile } | { name: 'added'; profile: Profile };

/** Yöneticinin gördüğü tek ekran; yönlendiricinin yerine çizilir, mağaza ekranları hiç kurulmaz. */
export function ProfilesScreen({ me }: { me: Profile }) {
  const [view, setView] = useState<Page>({ name: 'list' });
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const { run } = useAuthAction();

  const load = useCallback(() => auth.listProfiles().then(
    (list) => { setProfiles(list); setError(null); },
    (e: unknown) => setError(errorMessage(e)),
  ), []);
  useEffect(() => { void load(); }, [load]);
  const refresh = () => { setRefreshing(true); void load().finally(() => setRefreshing(false)); };
  const back = useCallback(() => { setView({ name: 'list' }); void load(); }, [load]);
  const added = view.name === 'added';
  useEffect(() => {
    if (!added) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; });
    return () => subscription.remove();
  }, [added, back]);

  if (view.name === 'form') {
    return <ProfileForm profile={view.profile} own={view.profile?.id === me.id} onCancel={back}
      onSaved={(profile) => { if (view.profile) back(); else { setView({ name: 'added', profile }); void load(); } }} />;
  }
  if (view.name === 'added') {
    return (
      <Screen topInset footer={<><Button title="Listeye dön" onPress={back} /><Button kind="secondary" title="Bir profil daha ekle" icon="add" onPress={() => setView({ name: 'form' })} /></>}>
        <Txt variant="title" accessibilityRole="header">Profil eklendi</Txt>
        <Txt>{view.profile.name} uygulamaya bu kullanıcı adıyla girer:</Txt>
        <Card><Txt variant="small">Kullanıcı adı</Txt><Txt variant="value" selectable>{view.profile.username}</Txt></Card>
        <Notice text="Kullanıcı adını ve belirlediğiniz parolayı bu kişiye verin. Parola bir daha gösterilmez; unutulursa profili açıp yenisini yazın." />
      </Screen>
    );
  }

  const others = (profiles ?? []).filter((p) => p.id !== me.id).sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  const row = (profile: Profile) => (
    <ListRow key={profile.id} title={profile.name} subtitle={profile.username} icon="person-outline" chevron
      right={profile.role === 'admin' ? <View><Badge label="Yönetici" tone="primary" /></View> : undefined} onPress={() => setView({ name: 'form', profile })} />
  );
  const mine = profiles?.find((p) => p.id === me.id) ?? me;
  return (
    <Screen topInset onRefresh={refresh} refreshing={refreshing} footer={<Button title="Profil ekle" icon="person-add-outline" onPress={() => setView({ name: 'form' })} />}>
      <Txt variant="title" accessibilityRole="header">Profiller</Txt>
      <Txt variant="small">Buraya eklediğiniz kişiler kendi kullanıcı adı ve parolasıyla uygulamaya girer.</Txt>
      {error && profiles ? <Notice tone="danger" icon="alert-circle-outline" text={error} /> : null}
      <Section title="Kişiler" action={{ label: 'Yenile', onPress: refresh }}>
        {others.length ? <Card style={{ paddingVertical: spacing.xs, gap: 0 }}>{others.map(row)}</Card>
          : profiles ? <EmptyState icon="people-outline" title="Henüz profil yok" message="Uygulamayı kullanacak kişileri ekleyin. Yönetici hesabında satış ve stok ekranları açılmaz; siz de kullanacaksanız kendinize ayrı bir profil ekleyin." />
            : error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />}
      </Section>
      <Section title="Sizin hesabınız">
        <Card style={{ paddingVertical: spacing.xs, gap: 0 }}>
          {row(mine)}
          <ListRow title="Çıkış yap" icon="log-out-outline" iconTone="danger" onPress={() => void run(confirmSignOut)} />
        </Card>
      </Section>
    </Screen>
  );
}
