import type { SessionStorage } from './session';

const KEY = 'oturum';
export const sessionStorage: SessionStorage = {
  get: async () => localStorage.getItem(KEY),
  set: async (value) => localStorage.setItem(KEY, value),
  remove: async () => localStorage.removeItem(KEY),
};
