/**
 * Преобразование сырых ответов MyDoc в контракты приложения (`contracts/api.ts`).
 * Все даты — Asia/Almaty (UTC+5, без перехода на летнее время).
 */
import type {
  Appointment,
  AppointmentStatus,
  DaySlots,
  Doctor,
  HHMM,
  ISODate,
  Protocol,
  ProtocolField,
  ProtocolFieldType,
  ProtocolSection,
  Service,
  ServiceCategory,
} from '../../../contracts/api.ts';
import { tryPhpUnserialize, type PhpArray } from './phpSerialize.ts';

export const ALMATY_OFFSET_SEC = 5 * 3600;

/* ───────────── Сырые типы MyDoc (только используемые поля) ───────────── */

export interface RawBranch { id: number; name: string; short_name: string; director: string; bin: string }
export interface RawService {
  id: number; branch_id: number; cat_id: number; name: string; cost: string | number; duration: number;
  isonline: number; show_mydoc: number; status: number;
}
export interface RawBookingService {
  id: number; cat_id: number; branch_id: number; name: string; cost: number; minCost: number; maxCost: number;
  duration: number; isonline: number; status: number; slots_count: number; max_window: number; first_date: string | null;
}
export interface RawCategory { id: number; branch_id: number; name: string }
export interface RawBookingStaff {
  id: number; fullname: string; position: string; photo: string | null; reviews_count: number;
  rating: number | null; duration: number | null; cost: number | null; sort: string | null;
}
export interface RawAvailability {
  date: string | null; date_ts: number | null; master_id: number; service_ids: number[]; min_duration: number | null;
  slots: Array<{ from: number; to: number; from_time: string; to_time: string }>; available_dates: string[];
}
export interface RawJournal {
  id: number; patient_id: number; dateadd: number; day: number; timefrom: number; timeto: number; comment: string | null;
  master_id: number; status: number; rec_status: number; branch_id: number; last_update_time: string;
  details?: Array<{ detail_id: number; service_id: number; cost: number; serv_cost: number; duration: number; detail_status: number }>;
}
export interface RawSeeing {
  id: number; patient_id: number; user_id: number; create_date: number; status: number; branch_id: number;
  last_update_time: string; details?: Array<{ detail_id: number; group_num: number; group_name: string; data: string }>;
}
export interface RawPatient {
  id: number; branch_id: number; fio: string; dob: string | null; sex: number | null; phone: string | null;
  iin: string | null; online_access: number; last_update_time: string;
}
export interface RawUser { id: number; fullname: string; username: string }
export interface RawUserPosition { id: number; user_id: number; pos_id: string | number; branch_id: number }
export interface RawPosition { id: number; branch_id: number; name: string }

/* ───────────── Время ───────────── */

export function secToHHMM(sec: number): HHMM {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600) % 24;
  const m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function hhmmToSec(t: HHMM): number {
  const [h, m] = t.split(':').map(Number);
  return h * 3600 + m * 60;
}

/** Unix-время начала дня (MyDoc) → YYYY-MM-DD по Алматы. */
export function dayTsToISO(ts: number): ISODate {
  return new Date((ts + ALMATY_OFFSET_SEC) * 1000).toISOString().slice(0, 10);
}

/** Текущая дата по Алматы. */
export function todayAlmaty(nowMs = Date.now()): ISODate {
  return new Date(nowMs + ALMATY_OFFSET_SEC * 1000).toISOString().slice(0, 10);
}

/* ───────────── Справочники ───────────── */

export function mapBookingService(s: RawBookingService): Service {
  return {
    id: s.id,
    branchId: s.branch_id,
    categoryId: s.cat_id,
    name: s.name.trim(),
    price: Number(s.cost),
    priceMin: Number(s.minCost ?? s.cost),
    priceMax: Number(s.maxCost ?? s.cost),
    durationMin: Math.round(s.duration / 60),
    online: s.isonline === 1,
    firstDate: s.first_date,
    slotsCount: s.slots_count,
  };
}

export function mapService(s: RawService): Service {
  const price = Number(s.cost);
  return {
    id: s.id, branchId: s.branch_id, categoryId: s.cat_id, name: s.name.trim(), price, priceMin: price, priceMax: price,
    durationMin: Math.round(s.duration / 60), online: s.isonline === 1, firstDate: null, slotsCount: null,
  };
}

export function mapCategory(c: RawCategory): ServiceCategory {
  return { id: c.id, branchId: c.branch_id, name: c.name.trim() };
}

export function mapDoctor(d: RawBookingStaff): Doctor {
  return {
    id: d.id,
    fullName: d.fullname.trim(),
    position: d.position,
    photoUrl: d.photo,
    rating: d.rating,
    reviewsCount: d.reviews_count ?? 0,
    price: d.cost,
    durationMin: d.duration != null ? Math.round(d.duration / 60) : null,
  };
}

/**
 * Свободные окна → начала приёма. Шаг сетки 15 минут, приём должен целиком помещаться в окно.
 * В прошлом (для сегодняшнего дня) начала отбрасываются.
 */
export function sliceWindows(
  raw: RawAvailability,
  durationSec: number,
  opts: { stepSec?: number; nowMs?: number } = {},
): DaySlots {
  const step = opts.stepSec ?? 15 * 60;
  const dur = Math.max(durationSec || raw.min_duration || 900, 300);
  const today = todayAlmaty(opts.nowMs);
  const nowSecOfDay = ((Math.floor((opts.nowMs ?? Date.now()) / 1000) + ALMATY_OFFSET_SEC) % 86400);
  const starts: HHMM[] = [];
  for (const w of raw.slots ?? []) {
    let t = Math.ceil(w.from / step) * step;
    for (; t + dur <= w.to; t += step) {
      if (raw.date === today && t <= nowSecOfDay + 10 * 60) continue;
      starts.push(secToHHMM(t));
    }
  }
  return {
    date: raw.date,
    doctorId: raw.master_id,
    serviceIds: raw.service_ids ?? [],
    durationMin: Math.round(dur / 60),
    windows: (raw.slots ?? []).map((w) => ({ from: w.from_time, to: w.to_time })),
    starts: [...new Set(starts)],
    availableDates: raw.available_dates ?? [],
  };
}

/* ───────────── Записи ───────────── */

const STATUS: Record<number, AppointmentStatus> = { 1: 'waiting', 2: 'arrived', 3: 'no_show', 4: 'confirmed', 5: 'prepaid' };

export function mapJournal(
  j: RawJournal,
  ctx: {
    tenantId: string;
    serviceName: (id: number) => string;
    doctorName: (id: number) => string;
    hasProtocol?: boolean;
    patientName?: string;
  },
): Appointment {
  const services = (j.details ?? [])
    .filter((d) => d.detail_status !== 0)
    .map((d) => ({ id: d.service_id, name: ctx.serviceName(d.service_id), price: Number(d.cost) }));
  const durationSec = (j.timeto ?? 0) - (j.timefrom ?? 0);
  return {
    id: j.id,
    tenantId: ctx.tenantId,
    branchId: j.branch_id,
    patientId: j.patient_id,
    patientName: ctx.patientName,
    doctorId: j.master_id,
    doctorName: ctx.doctorName(j.master_id),
    services,
    day: dayTsToISO(j.day),
    timeFrom: secToHHMM(j.timefrom),
    timeTo: secToHHMM(j.timeto),
    durationMin: Math.round(durationSec / 60),
    totalPrice: services.reduce((s, x) => s + x.price, 0),
    status: j.rec_status === 0 ? 'cancelled' : (STATUS[j.status] ?? 'waiting'),
    hasProtocol: ctx.hasProtocol ?? false,
    source: 'live',
  };
}

/* ───────────── Протоколы ───────────── */

const KNOWN_TYPES: ProtocolFieldType[] = ['textarea', 'input', 'numbers', 'select2', 'calc', 'mkb'];

/** Чистим HTML-разметку и неразрывные пробелы из значений протоколов MyDoc. */
export function cleanText(s: unknown): string {
  return String(s ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/**
 * Поле протокола MyDoc хранится как массив из 6 элементов:
 * [0] подпись, [1] тип, [2] шаблон (варианты через «|» для select2, единица для numbers, текст-заготовка для textarea),
 * [3] время изменения, [4] служебные флаги, [5] значение.
 */
export function mapProtocolField(raw: PhpArray, key: string): ProtocolField {
  const label = cleanText(raw['0']).replace(/[:\s]+$/, '');
  const t = String(raw['1'] ?? '');
  const type = (KNOWN_TYPES as string[]).includes(t) ? (t as ProtocolFieldType) : 'unknown';
  const template = String(raw['2'] ?? '');
  const value = cleanText(raw['5']);
  const field: ProtocolField = { key, label, type, required: false, value };
  // Варианты в конструкторе MyDoc часто с точкой на конце («антефлексио.») — для кнопок выбора убираем её.
  if (type === 'select2') field.options = [...new Set(template.split('|').map((o) => cleanText(o).replace(/\.+$/, '').trim()).filter(Boolean))];
  if (type === 'numbers') field.unit = cleanText(template);
  if (type === 'mkb') field.value = value.replace(/\|\d+\|?$/, '').trim();
  return field;
}

export function mapProtocolSections(details: RawSeeing['details']): ProtocolSection[] {
  return (details ?? [])
    .slice()
    .sort((a, b) => a.group_num - b.group_num)
    .map((d) => {
      const parsed = tryPhpUnserialize(d.data);
      const fields: ProtocolField[] = [];
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (v && typeof v === 'object') fields.push(mapProtocolField(v as PhpArray, `${d.detail_id}.${k}`));
        }
      }
      return { order: d.group_num, title: cleanText(d.group_name), fields };
    });
}

export function mapSeeing(
  s: RawSeeing,
  ctx: { tenantId: string; doctorName: (id: number) => string; appointmentId?: number | null },
): Protocol {
  const sections = mapProtocolSections(s.details);
  return {
    id: `mydoc:${s.id}`,
    tenantId: ctx.tenantId,
    branchId: s.branch_id,
    patientId: s.patient_id,
    doctorId: s.user_id,
    doctorName: ctx.doctorName(s.user_id),
    appointmentId: ctx.appointmentId ?? null,
    title: sections[0]?.title || 'Протокол приёма',
    createdAt: new Date(s.create_date * 1000).toISOString(),
    final: s.status === 1,
    sections,
    source: 'live',
    syncedToMis: true,
  };
}

/* ───────────── Персональные данные: маскирование ───────────── */

export function maskPhone(phone: string | null | undefined): string {
  const d = String(phone ?? '').replace(/\D/g, '');
  if (d.length < 6) return '';
  return `+${d.slice(0, 1)} ${d.slice(1, 4)} *** ** ${d.slice(-2)}`;
}

export function maskIin(iin: string | null | undefined): string | null {
  const d = String(iin ?? '').replace(/\D/g, '');
  if (d.length !== 12) return null;
  return `${d.slice(0, 2)}********${d.slice(-2)}`;
}

export function normalizePhone(phone: string): string {
  let d = phone.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('8')) d = `7${d.slice(1)}`;
  if (d.length === 10) d = `7${d}`;
  return d;
}
