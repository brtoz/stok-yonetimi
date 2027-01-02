import { useEffect, useRef, useState } from 'react';

import type { Job } from '@/lib/steps';

/** Uzun işin ilerlemesi (0–1; iş yokken null). Yeni iş başlarken ya da ekrandan çıkılınca öncekini durdurur. */
export function useProgress() {
  const [ratio, setRatio] = useState<number | null>(null);
  const current = useRef<{ aborted: boolean } | null>(null);
  const stop = () => { if (current.current) current.current.aborted = true; };
  useEffect(() => () => { if (current.current) current.current.aborted = true; }, []);
  const track = async <T,>(action: (job: Job) => Promise<T>): Promise<T> => {
    stop();
    const signal = { aborted: false };
    current.current = signal;
    setRatio(0);
    try {
      // Yüzde değişmedikçe ekran yeniden çizilmez.
      return await action({ signal, onProgress: (r) => { if (current.current === signal) setRatio(Math.round(r * 100) / 100); } });
    } finally {
      if (current.current === signal) setRatio(null);
    }
  };
  return { ratio, track, stop };
}
