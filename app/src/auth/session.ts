/**
 * Сессия пользователя в приложении.
 * access-токен — только в памяти (живёт 15 минут); refresh-токен — в защищённом хранилище.
 * Права на данные проверяет шлюз; приложение только хранит токены и показывает роль.
 */
import { create } from 'zustand';
import type { Role, Session } from '../../../contracts/api';
import { refreshSession, setAuthHooks } from '../api/client';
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
    if (refreshToken) {
      const s = await refreshSession(refreshToken).catch(() => null);
      if (s) await get().setSession(s);
      else await saveRefreshToken(null);
    }
    set({ ready: true });
  },
}));

export const activeRole = (): Role | null => useSession.getState().session?.activeRole ?? null;

// Клиент шлюза берёт токен из сессии и сам обновляет его при 401.
let refreshing: Promise<boolean> | null = null;
setAuthHooks({
  getAccessToken: () => useSession.getState().session?.accessToken ?? null,
  refresh: () => {
    refreshing ??= (async () => {
      const current = useSession.getState().session;
      if (!current) return false;
      const s = await refreshSession(current.refreshToken).catch(() => null);
      if (s) await useSession.getState().setSession(s);
      else await useSession.getState().clear();
      return !!s;
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  },
});
