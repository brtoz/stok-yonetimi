import * as SecureStore from 'expo-secure-store';

import type { SessionStorage } from './session';

/** Oturum veritabanında durmaz; yedek dosyasına girmez. Web karşılığı storage.web.ts dosyasındadır. */
const KEY = 'oturum';
export const sessionStorage: SessionStorage = {
  get: () => SecureStore.getItemAsync(KEY),
  set: (value) => SecureStore.setItemAsync(KEY, value),
  remove: () => SecureStore.deleteItemAsync(KEY),
};
