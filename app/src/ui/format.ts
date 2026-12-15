/** Форматирование дат и статусов для экранов. Время MyDoc — по Алматы (UTC+5). */
import type { AppointmentStatus } from '../../../contracts/api';
import type { Key } from '../i18n/ru';
import type { Palette } from './theme';

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WEEKDAYS_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

/** Сегодня по Алматы, ГГГГ-ММ-ДД. */
export function todayAlmaty(): string {
  return new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
}

export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** «15 декабря» */
export function dayMonth(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

export function weekdayShort(iso: string): string {
  return WEEKDAYS_SHORT[new Date(`${iso}T00:00:00Z`).getUTCDay()];
}

export function dayNumber(iso: string): string {
  return String(new Date(`${iso}T00:00:00Z`).getUTCDate());
}

/** «Сегодня», «Завтра», «Вчера» или «15 декабря». */
export function relativeDay(iso: string): string {
  const t = todayAlmaty();
  if (iso === t) return 'Сегодня';
  if (iso === addDays(t, 1)) return 'Завтра';
  if (iso === addDays(t, -1)) return 'Вчера';
  return dayMonth(iso);
}

/** Дата и время из ISO-строки (createdAt) по Алматы: «11 декабря, 14:05». */
export function dateTimeAlmaty(isoStamp: string): string {
  const d = new Date(new Date(isoStamp).getTime() + 5 * 3600_000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm}`;
}

export const STATUS_LABEL: Record<AppointmentStatus, string> = {
  waiting: 'Ожидается',
  arrived: 'Пришёл',
  no_show: 'Не пришёл',
  confirmed: 'Подтвердил',
  prepaid: 'Предоплата',
  cancelled: 'Отменена',
};

/** Ключи словаря для статусов записи: `t(STATUS_KEY[status])` вместо STATUS_LABEL там, где экран переведён. */
export const STATUS_KEY: Record<AppointmentStatus, Key> = {
  waiting: 'common.status.waiting',
  arrived: 'common.status.arrived',
  no_show: 'common.status.no_show',
  confirmed: 'common.status.confirmed',
  prepaid: 'common.status.prepaid',
  cancelled: 'common.status.cancelled',
};

export function statusColors(colors: Palette): Record<AppointmentStatus, string> {
  return {
    waiting: colors.textMuted,
    arrived: colors.success,
    no_show: colors.danger,
    confirmed: colors.primary,
    prepaid: colors.primary,
    cancelled: colors.danger,
  };
}


export function money(n: number): string {
  return `${Math.round(n).toLocaleString('ru-RU').replace(/,/g, ' ')} ₸`;
}
