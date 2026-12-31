import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { openAppDatabase } from '@/db/client';
import { runDriveBackupIfDue } from '@/features/backup/drive';
import { runNotificationCheck } from '@/features/notifications/check';

const TASK = 'stok-arka-plan';
const INTERVAL_MINUTES = 6 * 60;

// Uygulama arka planda başlatıldığında ekran kurulmaz; görev bu yüzden modül düzeyinde tanımlanır.
TaskManager.defineTask(TASK, async () => {
  try {
    const db = await openAppDatabase();
    const notified = await runNotificationCheck(db).then(() => true, () => false);
    await runDriveBackupIfDue();
    return notified ? BackgroundTask.BackgroundTaskResult.Success : BackgroundTask.BackgroundTaskResult.Failed;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export const registerBackgroundWork = (): Promise<void> => BackgroundTask.registerTaskAsync(TASK, { minimumInterval: INTERVAL_MINUTES });
/** Uygulama öne gelince; arka plan görevi hiç çalışmamış olabilir. */
export const runForegroundWork = (): Promise<void> => runDriveBackupIfDue();
