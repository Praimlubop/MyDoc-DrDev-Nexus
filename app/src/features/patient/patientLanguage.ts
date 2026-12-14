import { kk } from '../../i18n/kk.ts';
import { ru, type Key } from '../../i18n/ru.ts';

export type PatientLanguage = 'ru' | 'kk';

export const localeTag = { ru: 'ru-KZ', kk: 'kk-KZ' } satisfies Record<PatientLanguage, string>;
const kazakhMonths = ['қаңтар', 'ақпан', 'наурыз', 'сәуір', 'мамыр', 'маусым',
  'шілде', 'тамыз', 'қыркүйек', 'қазан', 'қараша', 'желтоқсан'] as const;

export function patientDate(day: string, locale: string) {
  const date = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return day;
  // Some mobile runtimes expose generic month codes instead of Kazakh month names.
  if (locale === localeTag.kk) {
    // Нормативный порядок: «2026 жылғы 15 желтоқсан».
    return date.getUTCFullYear() + ' жылғы ' + date.getUTCDate() + ' ' + kazakhMonths[date.getUTCMonth()];
  }
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
}

export function languageFromStored(value: unknown): PatientLanguage {
  return value === 'kk' ? 'kk' : 'ru';
}

/**
 * Тексты кабинета пациента живут в общей локализации (app/src/i18n, ключи patient.*): один словарь и один выбор языка
 * для всего приложения. Этот модуль — тонкая прослойка, чтобы экраны пациента не переписывать.
 */


export type PatientMessage = { [K in Key]: K extends `patient.${infer M}` ? M : never }[Key];

export function patientText(language: PatientLanguage, key: PatientMessage, vars?: Record<string, string | number>): string {
  const k = `patient.${key}` as Key;
  const s: string = (language === 'kk' ? (kk as Partial<Record<Key, string>>)[k] : undefined) ?? ru[k];
  return vars ? s.replace(/\{(\w+)\}/g, (m, v) => (v in vars ? String(vars[v]) : m)) : s;
}

