import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { getDb, getVersion, subscribe } from '@/db/client';
import type { Db } from '@/db/types';
import { errorMessage } from '@/lib/errors';

import { toastError } from './feedback';

/**
 * Veritabanı sorgusu. Ekran odaktayken her yazmadan sonra ve `deps` değişince
 * yenilenir; yenilenirken eski veri ekranda kalır.
 * `deps` yalnızca ilkel değerler içermelidir (JSON ile karşılaştırılır).
 */
export function useQuery<T>(query: (db: Db) => Promise<T>, deps: unknown[] = []) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  const key = JSON.stringify(deps);
  const latest = useRef(query);
  const run = useRef(0);
  useEffect(() => { latest.current = query; });

  const refresh = useCallback(async () => {
    const id = ++run.current;
    try {
      const data = await latest.current(getDb());
      if (id === run.current) setState({ data, loading: false });
    } catch (error) {
      if (id === run.current) setState((s) => ({ ...s, error: errorMessage(error), loading: false }));
    }
  }, []);
  useFocusEffect(useCallback(() => {
    void refresh();
    // version ve key değiştiğinde yeniden çalıştırmak için bağımlılıkta tutulur
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh, version, key]));
  return { ...state, refresh };
}

/** Kaydet düğmesi: çift dokunmayı engeller, hatayı gösterir. Başarılıysa sonucu, değilse undefined döner. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const run = useCallback(async <T>(action: (db: Db) => Promise<T>): Promise<T | undefined> => {
    if (lock.current) return undefined;
    lock.current = true;
    setBusy(true);
    try {
      return await action(getDb());
    } catch (error) {
      toastError(error);
      return undefined;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, run };
}

export function useDebounced<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
