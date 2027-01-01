import type { Db } from '@/db/types';
import { syncBackdated } from '@/features/pos/service';
import { collectNotifications, planNotifications, summarize } from '@/services/notifications';
import { getSettings } from '@/services/settings';

import { getPermission, present, reconcile } from './system';

async function check(db: Db): Promise<void> {
  await syncBackdated(db);
  const events = await collectNotifications(db);
  const { notificationsEnabled } = await getSettings(db);
  const allowed = notificationsEnabled && (await getPermission()) === 'granted';
  const message = allowed ? summarize(events) : null;
  if (message) await present(message);
  await reconcile(allowed ? await planNotifications(db) : []);
}

let running: Promise<void> | null = null;
let again = false;
/** Denetimler üst üste binmez; sürerken gelen istek, bitince bir kez daha çalıştırır. */
export function runNotificationCheck(db: Db): Promise<void> {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      do { again = false; await check(db); } while (again);
    } finally { running = null; again = false; }
  })();
  return running;
}
