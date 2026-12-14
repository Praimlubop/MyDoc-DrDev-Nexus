import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { languageFromStored, localeTag, patientText, type PatientLanguage, type PatientMessage } from './patientLanguage';

const settingsKey = 'mydoc.patient-display.v1';
const memory = new Map<string, string>();
const writes = new Map<string, Promise<void>>();
type Settings = { language: PatientLanguage; simple: boolean };
const defaults: Settings = { language: 'ru', simple: false };

async function read(key: string, persistent: boolean): Promise<string | null> {
  await writes.get(key);
  if (!persistent) return memory.get(key) ?? null;
  return Platform.OS === 'web' ? window.localStorage.getItem(key) : SecureStore.getItemAsync(key);
}

async function write(key: string, value: string, persistent: boolean) {
  if (!persistent) {
    if (memory.size >= 64 && !memory.has(key)) {
      const first = memory.keys().next().value;
      if (first) memory.delete(first);
    }
    memory.set(key, value);
  } else if (Platform.OS === 'web') {
    window.localStorage.setItem(key, value);
  } else {
    await SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  }
}

function useStored<T>(key: string, decode: (raw: string | null) => T, persistent: boolean) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [value, setValue] = useState(() => decode(null));
  const current = useRef(value);
  const version = useRef(0);
  useEffect(() => {
    let active = true;
    const fallback = setTimeout(() => { if (active) { setLoaded(true); setFailed(true); } }, 1500);
    void read(key, persistent).then(raw => {
      if (!active || version.current !== 0) return;
      current.current = decode(raw);
      setValue(current.current);
      setFailed(false);
    }).catch(() => { if (active && version.current === 0) setFailed(true); }).finally(() => {
      clearTimeout(fallback);
      if (active) setLoaded(true);
    });
    return () => { active = false; clearTimeout(fallback); };
  }, [key, decode, persistent]);
  const update = useCallback((change: (prev: T) => T) => {
    const next = change(current.current);
    const revision = ++version.current;
    current.current = next;
    setValue(next);
    setFailed(false);
    const pending = (writes.get(key) ?? Promise.resolve()).then(() => write(key, JSON.stringify(next), persistent)).catch(() => {
      if (revision === version.current) setFailed(true);
    });
    writes.set(key, pending);
    void pending.finally(() => { if (writes.get(key) === pending) writes.delete(key); });
  }, [key, persistent]);
  return { value, update, loaded, failed };
}

function decodeSettings(raw: string | null): Settings {
  try {
    const stored = JSON.parse(raw ?? 'null');
    return { language: languageFromStored(stored?.language), simple: stored?.simple === true };
  } catch {
    return defaults;
  }
}

const PatientPreferences = createContext({
  ...defaults, locale: localeTag.ru as string, t: (key: PatientMessage) => patientText('ru', key),
  setLanguage: (_language: PatientLanguage): void => {}, toggleSimple: (): void => {}, failed: false, loaded: true,
});

export function PatientPreferencesProvider({ children }: { children: ReactNode }) {
  const { value, update, failed, loaded } = useStored(settingsKey, decodeSettings, true);
  return <PatientPreferences.Provider value={{
    ...value, locale: localeTag[value.language], t: key => patientText(value.language, key), failed, loaded,
    setLanguage: language => update(previous => ({ ...previous, language })),
    toggleSimple: () => update(previous => ({ ...previous, simple: !previous.simple })),
  }}>{children}</PatientPreferences.Provider>;
}

export const usePatientPreferences = () => useContext(PatientPreferences);

export function usePatientLocalList<T>(key: string, decode: (raw: string | null) => T[], persistent: boolean) {
  return useStored(key, decode, persistent);
}

