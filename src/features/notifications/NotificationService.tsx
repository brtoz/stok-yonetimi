import { useRouter, type Href } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { getDb, subscribe } from '@/db/client';
import { registerBackgroundWork, runForegroundWork } from '@/lib/background';
import { markNotificationsRead } from '@/services/notifications';

import { runNotificationCheck } from './check';
import { onNotificationShown, onNotificationTap, setForegroundBehavior } from './system';

const DELAY_MS = 1500;
const report = (error: unknown) => console.warn('Bildirim denetimi tamamlanamadı', error);

setForegroundBehavior();

/** Kök düzende, veritabanı hazır olduktan sonra bir kez yer alır; ekranda bir şey çizmez. */
export function NotificationService() {
  const router = useRouter();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void runNotificationCheck(getDb()).catch(report), DELAY_MS);
    };
    const foreground = () => { check(); void runForegroundWork(); };
    foreground();
    void registerBackgroundWork().catch(report);
    const stops = [subscribe(check), onNotificationShown(check)];
    const appState = AppState.addEventListener('change', (state) => { if (state === 'active') foreground(); });
    return () => { clearTimeout(timer); stops.forEach((stop) => stop()); appState.remove(); };
  }, []);
  useEffect(() => onNotificationTap((url, ids) => {
    router.push(url as Href);
    void markNotificationsRead(getDb(), ids).catch(report);
  }), [router]);
  return null;
}
