import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { openAppDatabase } from '@/db/client';
import { useAuth, useAuthService } from '@/features/auth';
import { LoginScreen, SetupErrorScreen } from '@/features/auth/LoginScreen';
import { ProfilesScreen } from '@/features/auth/ProfilesScreen';
import { RecoveryScreen } from '@/features/backup/RecoveryScreen';
import { NotificationService } from '@/features/notifications/NotificationService';
import { DraftRecovery } from '@/features/products/DraftRecovery';
import { colors } from '@/theme';
import { FeedbackHost, Loading } from '@/ui';

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [status, setStatus] = useState<'loading' | 'ready' | { error: unknown }>('loading');
  const open = useCallback(() => openAppDatabase()
    .then(async (db) => {
      if (__DEV__ && Platform.OS === 'web' && window.location.search.includes('demo')) {
        await (await import('@/dev/demo')).seedDemo(db);
      }
    })
    .then(() => setStatus('ready'), (error: unknown) => {
      console.error(error);
      setStatus({ error });
      throw error;
    }), []);
  useEffect(() => void open().catch(() => undefined), [open]);
  useAuthService();
  const auth = useAuth();
  // Mağaza ekranları, bağlantı ve bildirim hedefleri dahil, yalnızca burada açılır; öbür durumlarda yönlendirici hiç çizilmez.
  const shop = auth.status === 'off' || (auth.status === 'in' && auth.profile.role === 'staff');
  const loading = auth.status === 'loading' || (shop && status === 'loading');
  useEffect(() => { if (!loading) void SplashScreen.hideAsync(); }, [loading]);

  if (auth.status === 'loading' || (auth.status === 'off' && loading)) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style="dark" />
        {auth.status === 'setup' ? <SetupErrorScreen message={auth.message} />
        : auth.status === 'out' ? <LoginScreen reason={auth.reason} />
        : auth.status === 'in' && auth.profile.role === 'admin' ? <ProfilesScreen me={auth.profile} />
        : status === 'ready' ? (
          <Stack screenOptions={{
            headerStyle: { backgroundColor: colors.background }, headerShadowVisible: false, headerTintColor: colors.text,
            headerTitleStyle: { fontWeight: '700', fontSize: 18 }, contentStyle: { backgroundColor: colors.background }, headerBackButtonDisplayMode: 'minimal',
          }}>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="scan" options={{ headerShown: false, presentation: 'fullScreenModal' }} />
          </Stack>
        ) : typeof status === 'object' ? <RecoveryScreen error={status.error} onRetry={open} /> : <Loading />}
        {/* Mağazada açılmış pencere giriş ya da yönetici ekranının üstünde kalmaz. */}
        <FeedbackHost key={shop ? 'shop' : auth.status} />
        {shop && status === 'ready' ? <><DraftRecovery /><NotificationService /></> : null}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
