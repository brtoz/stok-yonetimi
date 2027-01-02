import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { toastError } from '@/ui';

import { readConfig } from './config';
import { createAuth } from './session';
import { sessionStorage } from './storage';

/** Adlar derlemede değerle değiştirildiği için `process.env.` ile tam yazılmalıdır. */
export const auth = createAuth({
  config: readConfig(process.env.EXPO_PUBLIC_SUPABASE_URL, process.env.EXPO_PUBLIC_SUPABASE_KEY),
  fetch: (url, init) => fetch(url, init),
  storage: sessionStorage,
});
export const useAuth = () => useSyncExternalStore(auth.subscribe, auth.getState, auth.getState);

const CHECK_MS = 5 * 60_000;
/** Kök düzende bir kez yer alır. Ne zaman sunucuya sorulacağına `auth.check` karar verir. */
export function useAuthService(): void {
  useEffect(() => {
    void auth.start();
    const check = () => { if (AppState.currentState === 'active') void auth.check(); };
    const subscription = AppState.addEventListener('change', check);
    // Tezgâhtaki telefon gün boyu açık kalabilir.
    const timer = setInterval(check, CHECK_MS);
    return () => { subscription.remove(); clearInterval(timer); };
  }, []);
}

/** `useAction` gibi, ama veritabanı gerektirmez. */
export function useAuthAction(onError: (error: unknown) => void = toastError) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const latest = useRef(onError);
  useEffect(() => { latest.current = onError; });
  const run = useCallback(async <T>(action: () => Promise<T>): Promise<T | undefined> => {
    if (lock.current) return undefined;
    lock.current = true;
    setBusy(true);
    try { return await action(); } catch (error) { latest.current(error); return undefined; } finally { lock.current = false; setBusy(false); }
  }, []);
  return { busy, run };
}
