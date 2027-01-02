import { AppError } from './errors';

/** Uzun iş: ilerlemeyi 0–1 arası bildirir, arayüz çizilebilsin diye ara verir, `signal` ile durdurulur. */
export interface Job {
  onProgress?: (ratio: number) => void;
  signal?: { readonly aborted: boolean };
}
/** Her adımda 0–1 arası ilerleme veren hesap. Aynı kod hem beklemeden (`finish`) hem ara vererek (`runSteps`) yürütülür. */
export type Steps<T> = Generator<number, T, void>;

/** Bir kareden uzun süre aralıksız çalışılmaz. */
const BUDGET_MS = 24;

export function finish<T>(steps: Steps<T>): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

export interface Pacer {
  /** Ara verme zamanı geldi mi? Her satırda sorulabilecek kadar ucuzdur. */
  due(): boolean;
  rest(ratio: number): Promise<void>;
}
export function pacer({ onProgress, signal }: Job = {}): Pacer {
  let last = Date.now();
  return {
    due: () => Date.now() - last >= BUDGET_MS,
    rest: async (ratio) => {
      onProgress?.(Math.min(1, Math.max(0, ratio)));
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (signal?.aborted) throw new AppError('İşlem durduruldu.', 'cancelled');
      last = Date.now();
    },
  };
}

export async function runSteps<T>(steps: Steps<T>, job: Job = {}): Promise<T> {
  const pace = pacer(job);
  await pace.rest(0);
  for (;;) {
    const next = steps.next();
    if (next.done) {
      job.onProgress?.(1);
      return next.value;
    }
    if (pace.due()) await pace.rest(next.value);
  }
}
