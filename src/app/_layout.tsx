import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { openAppDatabase } from '@/db/client';
import { NotificationService } from '@/features/notifications/NotificationService';
import { DraftRecovery } from '@/features/products/DraftRecovery';
import { colors } from '@/theme';
import { ErrorState, FeedbackHost } from '@/ui';

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [status, setStatus] = useState<'loading' | 'ready' | string>('loading');
  const open = useCallback(() => {
    openAppDatabase()
      .then(async (db) => {
        if (__DEV__ && Platform.OS === 'web' && window.location.search.includes('demo')) {
          await (await import('@/dev/demo')).seedDemo(db);
        }
      })
      .then(() => setStatus('ready'))
      .catch((error: unknown) => setStatus(`Veritabanı açılamadı. ${error instanceof Error ? error.message : ''}`))
      .finally(() => void SplashScreen.hideAsync());
  }, []);
  useEffect(open, [open]);

  if (status === 'loading') return null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style="dark" />
        {status === 'ready' ? (
          <Stack screenOptions={{
            headerStyle: { backgroundColor: colors.background }, headerShadowVisible: false, headerTintColor: colors.text,
            headerTitleStyle: { fontWeight: '700', fontSize: 18 }, contentStyle: { backgroundColor: colors.background }, headerBackButtonDisplayMode: 'minimal',
          }}>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="scan" options={{ headerShown: false, presentation: 'fullScreenModal' }} />
          </Stack>
        ) : <ErrorState message={status} onRetry={() => { setStatus('loading'); open(); }} />}
        <FeedbackHost />
        {status === 'ready' ? <><DraftRecovery /><NotificationService /></> : null}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
