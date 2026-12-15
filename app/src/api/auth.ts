/** Вход, профиль и роли. Вход выполняет шлюз (в API MyDoc его нет), профиль — данные MyDoc. */
import { useQuery } from '@tanstack/react-query';
import type {
  HealthResponse,
  MeResponse,
  OtpRequestResponse,
  OtpVerifyRequest,
  Role,
  Session,
} from '../../../contracts/api';
import { useSession } from '../auth/session';
import { clearPatientLocalData } from '../features/patient/localData';
import { api } from './client';

export const authKeys = { health: ['health'] as const, me: (sid: string) => ['me', sid] as const };

export function useHealth() {
  return useQuery({ queryKey: authKeys.health, queryFn: () => api.get<HealthResponse>('/health'), staleTime: 5 * 60_000 });
}

export function useMe() {
  const session = useSession((s) => s.session);
  return useQuery({
    queryKey: authKeys.me(`${session?.refreshToken.split('.')[0] ?? ''}:${session?.activeRole ?? ''}`),
    queryFn: () => api.get<MeResponse>('/me'),
    enabled: !!session,
    staleTime: 60_000,
  });
}

const start = (s: Session) => useSession.getState().setSession(s);

export async function loginWithPassword(role: Role, phone: string, password: string) {
  await start((await api.post<Session>('/auth/login', { role, phone, password })).data);
}

export async function requestCode(role: Role, phone: string, purpose: 'login' | 'booking' = 'login') {
  return (await api.post<OtpRequestResponse>('/auth/otp', { role, phone, purpose })).data;
}

export async function verifyCode(body: OtpVerifyRequest) {
  await start((await api.post<Session>('/auth/otp/verify', body)).data);
}

export async function demoLogin(role: Role, demoCase?: string) {
  await start((await api.post<Session>('/auth/demo', demoCase ? { role, demoCase } : { role })).data);
}

/** Свой пароль (SetPasswordRequest). Без текущего — только в первые 15 минут после входа по коду. */
export async function setPassword(newPassword: string, currentPassword?: string) {
  await api.post<{ ok: true }>('/auth/password', currentPassword ? { newPassword, currentPassword } : { newPassword });
}

export async function switchRole(role: Role) {
  await start((await api.post<Session>('/auth/role', { role })).data);
}

export async function logout() {
  await api.post('/auth/logout').catch(() => undefined);
  await clearPatientLocalData().catch(() => undefined);
  await useSession.getState().clear();
}

/** Телефон в цифрах с кодом страны: «8 777 123-45-67» → «77771234567». */
export function normalizePhone(raw: string): string {
  let d = raw.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('8')) d = `7${d.slice(1)}`;
  if (d.length === 10) d = `7${d}`;
  return d;
}

/**
 * Цифры номера из поля ввода с маской «+7 …». Код страны 7 ставится один раз:
 * ведущая 8 меняется на 7, номер без кода (10 цифр, вставлен без «+») получает 7.
 * Лишние цифры отбрасываются. Не путать с normalizePhone: та для готового номера.
 */
export function phoneInputDigits(text: string): string {
  let d = text.replace(/\D/g, '');
  if (!d) return '';
  if (!text.includes('+') && d.length === 10) d = `7${d}`;
  else if (d.startsWith('8')) d = `7${d.slice(1)}`;
  else if (!d.startsWith('7')) d = `7${d}`;
  return d.slice(0, 11);
}

/** Цифры из phoneInputDigits → «+7 777 123 45 67» без догадок о коде страны. */
export function formatPhoneDigits(d: string): string {
  if (!d) return '';
  const p = [d.slice(0, 1), d.slice(1, 4), d.slice(4, 7), d.slice(7, 9), d.slice(9, 11)].filter(Boolean);
  return `+${p.join(' ')}`;
}

/** «77771234567» → «+7 777 123 45 67» по мере ввода. */
export function formatPhone(raw: string): string {
  const d = normalizePhone(raw).slice(0, 11);
  if (!d) return '';
  const p = [d.slice(0, 1), d.slice(1, 4), d.slice(4, 7), d.slice(7, 9), d.slice(9, 11)].filter(Boolean);
  return `+${p.join(' ')}`;
}
