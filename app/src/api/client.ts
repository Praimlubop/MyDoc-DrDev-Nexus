/**
 * HTTP-клиент шлюза. Приложение ходит только в шлюз — никогда напрямую в MyDoc.
 * Токена подписчика здесь нет и быть не может.
 */
import Constants from 'expo-constants';
import type { ApiErrorBody, ApiErrorCode, Envelope, Session } from '../../../contracts/api';

function defaultGatewayUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_GATEWAY_URL;
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  // В разработке в одной Wi-Fi сети: IP компьютера, где запущен Expo, порт шлюза 8787.
  const host = Constants.expoConfig?.hostUri?.split(':')[0];
  return host ? `http://${host}:8787` : 'http://localhost:8787';
}

export const GATEWAY_URL = defaultGatewayUrl();

export class ApiError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly retryable: boolean,
    public readonly status: number,
  ) {
    super(message);
  }
}

type TokenProvider = () => string | null;
let getAccessToken: TokenProvider = () => null;
let refreshAccess: () => Promise<boolean> = async () => false;

/** Подключается из хранилища сессии (src/auth/session.ts). */
export function setAuthHooks(hooks: { getAccessToken: TokenProvider; refresh: () => Promise<boolean> }) {
  getAccessToken = hooks.getAccessToken;
  refreshAccess = hooks.refresh;
}

/** Совместимость: только токен, без обновления. */
export function setAccessTokenProvider(fn: TokenProvider) {
  getAccessToken = fn;
}

/** Новая пара токенов по refresh-токену. Без заголовка Authorization. */
export async function refreshSession(refreshToken: string): Promise<Session> {
  return (await send<Session>('POST', '/auth/refresh', { refreshToken }, null)).data;
}

export async function request<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<Envelope<T>> {
  const token = getAccessToken();
  try {
    return await send<T>(method, path, body, token);
  } catch (e) {
    // access-токен живёт 15 минут: при 401 один раз обновляем его и повторяем запрос.
    if (e instanceof ApiError && e.status === 401 && token && !path.startsWith('/auth/') && (await refreshAccess())) {
      return send<T>(method, path, body, getAccessToken());
    }
    throw e;
  }
}

async function send<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  token: string | null,
): Promise<Envelope<T>> {
  let res: Response;
  try {
    res = await fetch(`${GATEWAY_URL}/v1${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('OFFLINE', 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.', true, 0);
  }
  const json = (await res.json().catch(() => null)) as Envelope<T> | ApiErrorBody | null;
  if (!res.ok || !json || 'error' in json) {
    const err = json && 'error' in json ? json.error : null;
    throw new ApiError(
      err?.code ?? 'INTERNAL',
      err?.message ?? 'Что-то пошло не так. Попробуйте ещё раз.',
      err?.retryable ?? true,
      res.status,
    );
  }
  return json;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  del: <T>(path: string) => request<T>('DELETE', path),
};
