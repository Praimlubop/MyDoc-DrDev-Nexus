/**
 * Локализация интерфейса RU/KK. Без внешних библиотек: словарь, откат на русский, выбор хранится как тема.
 *
 * Переводим только интерфейс: кнопки, заголовки, статусы, ошибки. Медицинские тексты врача, названия услуг
 * и данные MyDoc не переводим — это официальные данные клиники. Термины, которые должен проверить носитель
 * языка, перечислены в docs/KK_TERMS_REVIEW.md.
 */
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { kk } from './kk';
import { ru, type Key } from './ru';

export type Locale = 'ru' | 'kk';
const KEY = 'mydoc.locale.v1';

async function read(): Promise<string | null> {
  return Platform.OS === 'web' ? window.localStorage.getItem(KEY) : SecureStore.getItemAsync(KEY);
}
async function write(l: Locale) {
  if (Platform.OS === 'web') window.localStorage.setItem(KEY, l);
  else await SecureStore.setItemAsync(KEY, l);
}

/** Подстановка {name} в строку. */
export function format(s: string, vars?: Record<string, string | number>): string {
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
}

export function translate(locale: Locale, key: Key, vars?: Record<string, string | number>): string {
  const dict: Partial<Record<Key, string>> = locale === 'kk' ? kk : ru;
  return format(dict[key] ?? ru[key], vars);
}

/**
 * Текст ошибки шлюза. Шлюз пишет сообщения по-русски и точнее, чем общий текст, поэтому в RU показываем его как есть.
 * В KK русский текст в казахском интерфейсе выглядел бы как ошибка перевода: берём казахский текст по коду ошибки.
 */
export function apiErrorText(locale: Locale, e: { code: string; message: string }, fallback: string): string {
  if (locale === 'ru') return e.message || fallback;
  const key = ('apiErr.' + e.code) as Key;
  return key in kk ? (kk as Partial<Record<Key, string>>)[key]! : fallback;
}

type Ctx = {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (key: Key, vars?: Record<string, string | number>) => string;
  /** Ошибка шлюза на языке интерфейса; fallback — для ошибок не из шлюза и неизвестных кодов. */
  errorText: (e: unknown, fallback: string) => string;
};
const isApiError = (e: unknown): e is { code: string; message: string } =>
  e instanceof Error && typeof (e as { code?: unknown }).code === 'string';
const errorTextFor = (locale: Locale) => (e: unknown, fallback: string) => (isApiError(e) ? apiErrorText(locale, e, fallback) : fallback);
const I18n = createContext<Ctx>({ locale: 'ru', setLocale: () => {}, t: (k, v) => translate('ru', k, v), errorText: errorTextFor('ru') });
export const useI18n = () => useContext(I18n);

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, set] = useState<Locale>('ru');
  useEffect(() => {
    let alive = true;
    // Хранилище может не ответить (Expo Go, Keychain): остаёмся на русском и экран не ждём.
    read()
      .then((v) => alive && (v === 'kk' || v === 'ru') && set(v))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const setLocale = useCallback((l: Locale) => {
    set(l);
    write(l).catch(() => undefined);
  }, []);
  const value = useMemo<Ctx>(() => ({ locale, setLocale, t: (k, v) => translate(locale, k, v), errorText: errorTextFor(locale) }), [locale, setLocale]);
  return <I18n.Provider value={value}>{children}</I18n.Provider>;
}
