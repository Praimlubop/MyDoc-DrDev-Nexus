import { kk } from '../../i18n/kk.ts';
import { ru, type Key } from '../../i18n/ru.ts';
import { relativeDayL } from '../../i18n/dates.ts';

export type PatientLanguage = 'ru' | 'kk';

export const localeTag = { ru: 'ru-KZ', kk: 'kk-KZ' } satisfies Record<PatientLanguage, string>;
const kazakhMonths = ['қаңтар', 'ақпан', 'наурыз', 'сәуір', 'мамыр', 'маусым',
  'шілде', 'тамыз', 'қыркүйек', 'қазан', 'қараша', 'желтоқсан'] as const;

export function patientDate(day: string, locale: string, currentYear = new Date().getUTCFullYear()) {
  const date = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return day;
  const showYear = date.getUTCFullYear() !== currentYear;
  // Some mobile runtimes expose generic month codes instead of Kazakh month names.
  if (locale === localeTag.kk) {
    const dm = date.getUTCDate() + ' ' + kazakhMonths[date.getUTCMonth()];
    return showYear ? date.getUTCFullYear() + ' жылғы ' + dm : dm;
  }
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', ...(showYear ? { year: 'numeric' as const } : {}), timeZone: 'UTC' }).format(date);
}

/** «Сегодня» / «Завтра» или дата (без года, если год текущий); today — сегодня по Алматы (ГГГГ-ММ-ДД). */
export function patientRelativeDay(day: string, today: string, locale: string) {
  const lang = locale === localeTag.kk ? 'kk' : 'ru';
  const next = new Date(today + 'T00:00:00Z');
  next.setUTCDate(next.getUTCDate() + 1);
  if (day === today || day === next.toISOString().slice(0, 10)) return relativeDayL(day, today, lang);
  return patientDate(day, locale, Number(today.slice(0, 4)));
}

/** «12–19 декабря» при одном месяце и годе; иначе две полные даты через « — ». */
export function patientDateRange(from: string, to: string, locale: string) {
  if (from === to) return patientDate(from, locale);
  if (from.slice(0, 7) !== to.slice(0, 7) || from > to) return patientDate(from, locale) + ' — ' + patientDate(to, locale);
  const end = patientDate(to, locale);
  const d1 = String(Number(from.slice(8, 10))), d2 = String(Number(to.slice(8, 10)));
  return end.replace(new RegExp('(^|\\s)' + d2 + '(?=\\s)'), '$1' + d1 + '–' + d2);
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

