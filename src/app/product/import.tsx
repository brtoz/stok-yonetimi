import { Stack, usePreventRemove, useRouter } from 'expo-router';
import { useState } from 'react';

import { ColumnsStep } from '@/features/import/ColumnsStep';
import { FileStep } from '@/features/import/FileStep';
import { pickProductFile } from '@/features/import/pickFile';
import { PreviewStep } from '@/features/import/PreviewStep';
import { ResultStep } from '@/features/import/ResultStep';
import { loadSavedImports } from '@/features/import/service';
import { startSession, type ImportOutcome, type ImportSession } from '@/features/import/session';
import { useProgress } from '@/features/import/useProgress';
import { AppError, errorMessage } from '@/lib/errors';
import { confirm, useAction } from '@/ui';

type Step = 'file' | 'columns' | 'preview';
const TITLES: Record<Step, string> = { file: 'Excel’den ürün aktar', columns: 'Sütunları eşleştir', preview: 'Önizleme' };

export default function ProductImportScreen() {
  const router = useRouter();
  const { run } = useAction();
  const { ratio: reading, track } = useProgress();
  const [session, setSession] = useState<ImportSession | null>(null);
  const [step, setStep] = useState<Step>('file');
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);

  // Geri tuşu bir adım geri gider; seçimler durur. İlk adımda dosya seçiliyse çıkmadan sorulur.
  usePreventRemove(session !== null && !outcome && !leaving, async ({ repeat }) => {
    if (saving) return;
    if (step !== 'file') return setStep(step === 'preview' ? 'columns' : 'file');
    if (!(await confirm({
      title: 'Aktarımdan çıkılsın mı?', message: 'Hiçbir ürün kaydedilmedi. Seçtiğiniz dosya ve sütunlar silinecek.', confirmLabel: 'Çık', cancelLabel: 'Devam et', destructive: true,
    }))) return;
    setLeaving(true);
    repeat();
  });

  const pick = () => void run(async (db) => {
    try {
      const file = await track(pickProductFile);
      if (!file) return;
      setSession(startSession(file, await loadSavedImports(db), (session?.key ?? 0) + 1));
      setError(null);
      setStep('columns');
    } catch (e) {
      // Ne yapılacağını anlatan uzun ileti, kısa bildirimde okunamadığı için ekranda kalır.
      if (!(e instanceof AppError && e.code === 'cancelled')) setError(errorMessage(e));
    }
  });
  const restart = () => { setOutcome(null); setSession(null); setStep('file'); };

  return (
    <>
      <Stack.Screen options={{ title: outcome ? 'Aktarım tamamlandı' : TITLES[step] }} />
      {session && outcome ? (
        <ResultStep session={session} outcome={outcome} onMore={restart} onDone={() => router.dismissTo('/products')} />
      ) : session && step === 'columns' ? (
        <ColumnsStep key={`${session.key}-${session.sheet}`} session={session} onNext={() => setStep('preview')}
          onSheet={(sheet) => setSession(startSession(session.file, session.saved, session.key, sheet))} onChange={(patch) => setSession({ ...session, ...patch })} />
      ) : session && step === 'preview' ? (
        <PreviewStep session={session} onOptions={(options) => setSession({ ...session, options })} onSaving={setSaving} onDone={setOutcome} />
      ) : (
        <FileStep file={session && { name: session.file.name, rows: session.file.tables[session.sheet].rows.length }} reading={reading} error={error} onPick={pick} onContinue={() => setStep('columns')} />
      )}
    </>
  );
}
