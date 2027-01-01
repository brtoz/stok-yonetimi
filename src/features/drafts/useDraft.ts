import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { getDb } from '@/db/client';
import type { Db } from '@/db/types';
import { draftSession, type DraftSession, type DraftType } from '@/lib/drafts';
import { choose, toast, toastError } from '@/ui';

/** Formun içeriğini açık kaldığı sürece diske yazar; `content` null ise saklanacak bir şey yoktur. */
export function useDraft<T>(type: DraftType<T>, scope: string, resumedId: string | undefined, content: T | null): DraftSession {
  const [session] = useState(() => draftSession(type, scope, resumedId));
  useEffect(() => {
    session.open();
    const subscription = AppState.addEventListener('change', (state) => { if (state !== 'active') session.flush(); });
    return () => { subscription.remove(); session.close(); };
  }, [session]);
  useEffect(() => session.update(content), [session, content]);
  return session;
}

/** Çıkarken saklama ya da silme sorulur; true dönerse ekrandan çıkılabilir. */
export async function confirmLeave(session: DraftSession, { title, message, stay }: { title: string; message: string; stay: string }): Promise<boolean> {
  const answer = await choose({
    title, message: `${message} Saklarsanız sonra kaldığınız yerden devam edersiniz.`,
    choices: [{ value: 'keep', label: 'Sakla ve çık' }, { value: 'discard', label: 'Sil ve çık', kind: 'danger' }, { value: 'stay', label: stay, kind: 'ghost' }],
  });
  if (answer === 'discard') session.finish();
  if (answer === 'keep' && !session.flush()) {
    toast('Saklanamadı. Telefonda boş yer olduğundan emin olup yeniden deneyin.', 'danger');
    return false;
  }
  return answer === 'keep' || answer === 'discard';
}

/** Ekranın başlangıcı: boş form ya da yarım kalan iş. `round` formu yeniden kurmak için anahtardır; `param` taslakla açılan ekranın bağlantısıdır. */
export function useResume<T>(param: string | undefined, load: (db: Db, id: string) => Promise<T | null>) {
  const [start, setStart] = useState<{ round: number; resumed?: T } | null>(param ? null : { round: 0 });
  const next = useCallback((resumed?: T) => setStart((s) => ({ round: (s?.round ?? 0) + 1, resumed })), []);
  const open = (id: string) => void load(getDb(), id).then((resumed) => {
    if (!resumed) toast('Bu iş artık açılamıyor; kaydedilmiş ya da silinmiş.', 'danger');
    next(resumed ?? undefined);
  }, (error: unknown) => { toastError(error); next(); });
  // Bağlantıdaki taslak yalnızca ekran açılırken bir kez okunur.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (param) open(param); }, []);
  return { start, resume: open, restart: () => next() };
}
