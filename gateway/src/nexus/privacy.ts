/**
 * Трасса Nexus не должна нести персональных данных: ни ФИО, ни телефона, ни ИИН, ни e-mail, ни даты рождения.
 * Агенты пишут в трассу только счётчики, названия услуг и причины, а перед выдачей врачу все строки трассы
 * проходят эту очистку — на случай, если название шага, собранное из текста протокола, что-то такое содержит.
 * Признаки те же, что у проверки текста демонстрационного приёма (`care/demo-case.ts` → personalDataIn).
 */
const PERSONAL: RegExp[] = [
  /(?:\+?7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/g,
  /\b\d{12}\b/g,
  /\d(?:[\s-]?\d){9,}/g,
  /[\w.+-]+@[\w-]+\.[\w.]+/g,
  /\b(?:0?[1-9]|[12]\d|3[01])[./](?:0?[1-9]|1[0-2])[./](?:19\d\d|20[0-2]\d)\b/g,
  /[А-ЯЁ][а-яё]+(?:ов|ев|ёв|ин|ын|ова|ева|ёва|ина|ына|ский|ская|цкий|цкая|енко|ук|юк)\s+[А-ЯЁ][а-яё]{2,}/gu,
];

export const REDACTED = '[скрыто]';

/** Строка без персональных данных и число замен. */
export function redact(text: string): { text: string; hits: number } {
  let hits = 0;
  let out = text;
  for (const re of PERSONAL) {
    out = out.replace(re, () => {
      hits++;
      return REDACTED;
    });
  }
  return { text: out, hits };
}

/**
 * Глубокая очистка всех строк объекта (трасса — простые данные: объекты, массивы, строки, числа).
 * Служебные поля (`stepId` — случайный UUID шага, время) не трогаем: в UUID бывают длинные серии цифр.
 */
const SERVICE_KEYS = new Set(['stepId', 'startedAt', 'version', 'id']);
export function redactDeep<T>(value: T): { value: T; hits: number } {
  let hits = 0;
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === 'string') {
      if (key && SERVICE_KEYS.has(key)) return v;
      const r = redact(v);
      hits += r.hits;
      return r.text;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return { value: walk(value) as T, hits };
}
