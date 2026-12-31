import type { PlannedNotification, PushMessage } from '@/services/notifications';

import type { Permission } from './system';

/** Tarayıcıda telefon bildirimi yoktur; uygulama içi liste çalışır. */
export const systemNotificationsAvailable = false;
export const getPermission = async (): Promise<Permission> => 'denied';
export const requestPermission = getPermission;
export const present = async (_message: PushMessage & { ids: number[] }): Promise<void> => {};
export const reconcile = async (_plan: PlannedNotification[]): Promise<void> => {};
export const onNotificationTap = (_listener: (url: string, ids: number[]) => void) => () => {};
export const onNotificationShown = (_listener: () => void) => () => {};
export const setForegroundBehavior = (): void => {};
