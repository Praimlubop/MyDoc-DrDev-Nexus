/** Чистая логика экрана Nexus Smart Schedule: сводка варианта, группировка по дням, подписи дат, опрос частичного плана. */
import type { CareScheduleVariant, CareScheduleVisit } from '../../../../contracts/api';

export type PriceRange = { min: number; max: number };

export interface VariantSummary {
  visits: number;
  trips: number;
  firstDay: string;
  lastDay: string;
  /** Сумма длительностей визитов, мин (время приёма, без дороги и ожидания). */
  totalMin: number;
  /** Стоимость — только если цена известна у каждого визита; иначе null (неполную сумму не показываем). */
  price: { amount: number; from: boolean } | null;
}

export function summarize(variant: CareScheduleVariant, prices: ReadonlyMap<number, PriceRange>): VariantSummary {
  const days = [...new Set(variant.visits.map(v => v.day))].sort();
  const known = variant.visits.map(v => prices.get(v.serviceId));
  const priced = variant.visits.length > 0 && known.every(p => p !== undefined);
  return {
    visits: variant.visits.length,
    trips: days.length,
    firstDay: days[0] ?? variant.firstDay,
    lastDay: days[days.length - 1] ?? variant.lastDay,
    totalMin: variant.visits.reduce((sum, v) => sum + (Number.isFinite(v.durationMin) ? v.durationMin : 0), 0),
    price: priced ? {
      amount: known.reduce((sum, p) => sum + p!.min, 0),
      from: known.some(p => p!.min !== p!.max),
    } : null,
  };
}

export interface DayGroup { day: string; visits: CareScheduleVisit[] }

export function groupByDay(visits: readonly CareScheduleVisit[]): DayGroup[] {
  const sorted = [...visits].sort((a, b) => a.day.localeCompare(b.day) || a.timeFrom.localeCompare(b.timeFrom));
  const groups: DayGroup[] = [];
  for (const visit of sorted) {
    const last = groups[groups.length - 1];
    if (last && last.day === visit.day) last.visits.push(visit);
    else groups.push({ day: visit.day, visits: [visit] });
  }
  return groups;
}

export function splitMinutes(total: number): { hours: number; minutes: number } {
  const safe = Math.max(0, Math.round(total));
  return { hours: Math.floor(safe / 60), minutes: safe % 60 };
}

const kazakhMonthsGenitive = ['қаңтар', 'ақпан', 'наурыз', 'сәуір', 'мамыр', 'маусым',
  'шілде', 'тамыз', 'қыркүйек', 'қазан', 'қараша', 'желтоқсан'] as const;
const kazakhWeekdays = ['жексенбі', 'дүйсенбі', 'сейсенбі', 'сәрсенбі', 'бейсенбі', 'жұма', 'сенбі'] as const;

function parseDay(day: string): Date | null {
  const date = new Date(day + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day ? date : null;
}

/** «вторник, 16 декабря» / «сейсенбі, 16 желтоқсан». Нет даты — возвращаем исходную строку. */
export function dayHeading(day: string, language: 'ru' | 'kk'): string {
  const date = parseDay(day);
  if (!date) return day;
  if (language === 'kk') return kazakhWeekdays[date.getUTCDay()] + ', ' + date.getUTCDate() + ' ' + kazakhMonthsGenitive[date.getUTCMonth()];
  return new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(date);
}

/** Короткая дата для сводки: «16 дек.» / «16 жел.». */
export function dayShort(day: string, language: 'ru' | 'kk'): string {
  const date = parseDay(day);
  if (!date) return day;
  if (language === 'kk') return date.getUTCDate() + ' ' + kazakhMonthsGenitive[date.getUTCMonth()];
  return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(date);
}

export const MAX_PARTIAL_POLLS = 6;
export const PARTIAL_POLL_MS = 4000;

/** Повторять запрос, пока план частичный; не больше MAX_PARTIAL_POLLS повторов (первый запрос — не повтор). */
export function partialPollDelay(partial: boolean | undefined, updates: number): number | false {
  return partial === true && updates >= 1 && updates <= MAX_PARTIAL_POLLS ? PARTIAL_POLL_MS : false;
}

export type SkipReason = 'clinical_condition' | 'everyday_condition' | 'no_service' | 'no_slots' | 'dependency' | 'limit' | 'budget';
const reasons: readonly string[] = ['clinical_condition', 'everyday_condition', 'no_service', 'no_slots', 'dependency', 'limit', 'budget'];
/** Неизвестную причину (новый шлюз) не теряем: показываем как «no_slots»-подобное общее объяснение через текст шлюза. */
export function knownReason(reason: string): reason is SkipReason {
  return reasons.includes(reason);
}

/** Время расчёта плана по Петропавловску/Астане (UTC+5, без перехода на летнее время): «14:05». */
export function almatyTime(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms + 5 * 3600_000).toISOString().slice(11, 16) : '';
}
