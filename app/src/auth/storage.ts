/**
 * Хранилище refresh-токена.
 * На iOS и Android — SecureStore (Keychain / Keystore). На вебе (только для визуального контроля)
 * токен держим в памяти: в localStorage его могла бы прочитать любая страница с XSS.
 */
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const KEY = 'mydoc.refreshToken';
let memory: string | null = null;
const isWeb = Platform.OS === 'web';

export async function loadRefreshToken(): Promise<string | null> {
  if (isWeb) return memory;
  try {
    // Без ответа Keychain за 3 с запускаемся гостем: иначе приложение зависает на загрузке. Токен не стираем.
    return await Promise.race([SecureStore.getItemAsync(KEY), new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000))]);
  } catch {
    return null;
  }
}

export async function saveRefreshToken(token: string | null): Promise<void> {
  if (isWeb) {
    memory = token;
    return;
  }
  if (token) await SecureStore.setItemAsync(KEY, token, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  else await SecureStore.deleteItemAsync(KEY);
}
