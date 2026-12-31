import { Stack, useRouter } from 'expo-router';

import { EmptyState, Screen } from '@/ui';

export default function NotFound() {
  const router = useRouter();
  return (
    <Screen>
      <Stack.Screen options={{ title: 'Sayfa bulunamadı' }} />
      <EmptyState icon="help-circle-outline" title="Sayfa bulunamadı" message="Bağlantı geçersiz ya da kayıt taşınmış." action={{ label: 'Ana sayfaya dön', onPress: () => router.replace('/') }} />
    </Screen>
  );
}
