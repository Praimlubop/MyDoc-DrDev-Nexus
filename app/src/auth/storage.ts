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
    return await SecureStore.getItemAsync(KEY);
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
