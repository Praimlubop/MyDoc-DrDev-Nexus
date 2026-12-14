import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * Учёт ключей с личными списками пациента на устройстве (избранные врачи, чек-листы подготовки).
 * SecureStore не умеет перечислять ключи, поэтому ведём их список и удаляем всё при выходе из аккаунта.
 * Язык и упрощённый вид — настройки устройства, а не данные пациента: их не трогаем.
 */
const INDEX = 'mydoc.patient-local-keys.v1';
const MAX = 200;

const get = (k: string) => (Platform.OS === 'web' ? Promise.resolve(window.localStorage.getItem(k)) : SecureStore.getItemAsync(k));
const set = (k: string, v: string) =>
  Platform.OS === 'web' ? Promise.resolve(window.localStorage.setItem(k, v)) : SecureStore.setItemAsync(k, v, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
const del = (k: string) => (Platform.OS === 'web' ? Promise.resolve(window.localStorage.removeItem(k)) : SecureStore.deleteItemAsync(k));

async function keys(): Promise<string[]> {
  try {
    const list: unknown = JSON.parse((await get(INDEX)) ?? '[]');
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function rememberLocalKey(key: string) {
  const list = await keys();
  if (list.includes(key)) return;
  const next = [...list, key];
  // Старые ключи сверх лимита удаляем сразу, чтобы чек-листы прошлых визитов не копились.
  for (const old of next.splice(0, Math.max(0, next.length - MAX))) await del(old).catch(() => undefined);
  await set(INDEX, JSON.stringify(next));
}

export async function clearPatientLocalData() {
  for (const k of await keys()) await del(k).catch(() => undefined);
  await del(INDEX).catch(() => undefined);
}
