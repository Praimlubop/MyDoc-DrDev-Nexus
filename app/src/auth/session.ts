/**
 * Сессия пользователя в приложении.
 * access-токен — только в памяти (живёт 15 минут); refresh-токен — в защищённом хранилище.
 * Права на данные проверяет шлюз; приложение только хранит токены и показывает роль.
 */
import { create } from 'zustand';
import type { Role, Session } from '../../../contracts/api';
import { ApiError, refreshSession, setAuthHooks } from '../api/client';
import { loadRefreshToken, saveRefreshToken } from './storage';

interface SessionState {
  session: Session | null;
  /** Хранилище прочитано, можно решать, показывать ли вход. */
  ready: boolean;
  setSession: (s: Session) => Promise<void>;
  clear: () => Promise<void>;
  hydrate: () => Promise<void>;
}

export const useSession = create<SessionState>((set, get) => ({
  session: null,
  ready: false,
  setSession: async (s) => {
    await saveRefreshToken(s.refreshToken);
    set({ session: s });
  },
  clear: async () => {
    await saveRefreshToken(null);
    set({ session: null });
  },
  hydrate: async () => {
    if (get().ready) return;
    const refreshToken = await loadRefreshToken();
    if (refreshToken && !get().session) {
      // Нет сети или шлюз недоступен — токен не стираем: войдём при следующем запуске. Стираем только отказ шлюза.
      const s = await refreshSession(refreshToken).catch((e: unknown) => (transient(e) ? undefined : null));
      // Пока шёл запрос, человек мог войти сам (гостем после тайм-аута Keychain — через «Войти»).
      // Тогда старый токен не восстанавливаем и не стираем: в хранилище уже новый токен этой сессии.
      if (!get().session) {
        if (s) await get().setSession(s);
        else if (s === null) await saveRefreshToken(null);
      }
    }
    set({ ready: true });
  },
}));

export const activeRole = (): Role | null => useSession.getState().session?.activeRole ?? null;

/** Сбой связи или шлюза (не отказ в доступе): сессию в таком случае не сбрасываем. */
function transient(e: unknown) {
  return e instanceof ApiError && (e.code === 'OFFLINE' || e.status === 0 || e.status >= 500);
}

// Клиент шлюза берёт токен из сессии и сам обновляет его при 401.
let refreshing: Promise<boolean> | null = null;
setAuthHooks({
  getAccessToken: () => useSession.getState().session?.accessToken ?? null,
  refresh: () => {
    refreshing ??= (async () => {
      const current = useSession.getState().session;
      if (!current) return false;
      const s = await refreshSession(current.refreshToken).catch((e: unknown) => (transient(e) ? undefined : null));
      if (s) await useSession.getState().setSession(s);
      else if (s === null) await useSession.getState().clear();
      return !!s;
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  },
});
