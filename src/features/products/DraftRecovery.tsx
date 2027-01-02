import { useRouter } from 'expo-router';
import { useEffect } from 'react';

import { confirm, toastError } from '@/ui';

import { discardDraftImage, recoverDraft, storeDraft, takeStoredDraft } from './formDraft';

/** Fotoğraf seçilirken kapanan uygulamada yarım kalan ürün formunu geri açar. Kök düzende bir kez yer alır. */
export function DraftRecovery() {
  const router = useRouter();
  useEffect(() => {
    const draft = takeStoredDraft();
    if (!draft) return;
    let asking = true;
    const resume = async () => {
      const ok = await confirm({
        title: 'Yarım kalan ürün formu var', message: `${draft.form.name.trim() ? `"${draft.form.name.trim()}" için girdiğiniz` : 'Girdiğiniz'} bilgiler, fotoğraf seçerken uygulama kapandığı için kaydedilmedi.`,
        confirmLabel: 'Devam et', cancelLabel: 'Sil',
      });
      if (!asking) return;
      asking = false;
      if (!ok) return discardDraftImage(draft);
      // Fotoğraf okunamasa da yazılan bilgiler geri gelmeli.
      await recoverDraft(draft).catch(toastError);
      if (draft.productId === null) router.push({ pathname: '/product/new', params: { draft: '1' } });
      else router.push({ pathname: '/product/edit/[id]', params: { id: String(draft.productId), draft: '1' } });
    };
    void resume();
    // Yanıt verilmeden oturum kapandıysa sonraki girişte yeniden sorulur.
    return () => { if (asking) { asking = false; storeDraft(draft); } };
  }, [router]);
  return null;
}
