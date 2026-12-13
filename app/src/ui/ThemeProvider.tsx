import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { resolveTheme, ThemeContext, type Theme } from './theme';

const key = 'mydoc.appearance.v1';
const Settings = createContext<{ choose: (id: string) => void; failed: boolean }>({ choose: () => {}, failed: false });
export function useAppearance() { return useContext(Settings); }

async function read() {
  return Platform.OS === 'web' ? window.localStorage.getItem(key) : SecureStore.getItemAsync(key);
}
async function write(id: string) {
  if (Platform.OS === 'web') window.localStorage.setItem(key, id);
  else await SecureStore.setItemAsync(key, id);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>();
  const [failed, setFailed] = useState(false);
  const queue = useRef(Promise.resolve());
  const version = useRef(0);
  useEffect(() => {
    let alive = true;
    // Хранилище ключей может не ответить (Keychain после обновления, Expo Go). Без ответа за 1,5 с — тема по умолчанию,
    // иначе приложение остаётся белым экраном. Ответ, пришедший позже, тему не меняет.
    const fallback = setTimeout(() => { if (alive) setTheme(t => t ?? resolveTheme()); }, 1500);
    read().then(id => { if (alive) setTheme(t => t ?? resolveTheme(id)); })
      .catch(() => { if (alive) { setTheme(t => t ?? resolveTheme()); setFailed(true); } })
      .finally(() => clearTimeout(fallback));
    return () => { alive = false; clearTimeout(fallback); };
  }, []);
  const choose = useCallback((id: string) => {
    const next = resolveTheme(id);
    const seq = ++version.current;
    setTheme(next);
    setFailed(false);
    queue.current = queue.current.then(() => write(next.id)).catch(() => {
      if (seq === version.current) setFailed(true);
    });
  }, []);
  const settings = useMemo(() => ({ choose, failed }), [choose, failed]);
  if (!theme) return null;
  return <Settings.Provider value={settings}><ThemeContext.Provider value={theme}>
    {children}
  </ThemeContext.Provider></Settings.Provider>;
}
