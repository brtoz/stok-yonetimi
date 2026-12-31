import { driveError } from './driveErrors';

const unavailable = async (): Promise<never> => {
  throw driveError('drive_setup', 'Google Drive yalnızca Android uygulamasında çalışır.');
};
export const connectAccount: () => Promise<string | null> = unavailable;
export const currentAccount = async (): Promise<string | null> => null;
export const getToken: () => Promise<string> = unavailable;
export const refreshToken: (expired: string) => Promise<string> = unavailable;
export const disconnectAccount = async (): Promise<void> => undefined;
