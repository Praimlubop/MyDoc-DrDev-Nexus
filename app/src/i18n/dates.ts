/**
 * Даты и время для RU/KK. Названия месяцев и дней заданы таблицами, а не Intl: на части мобильных сред
 * (Hermes без полного ICU) вместо казахских названий приходят общие коды. Время клиники — Алматы (UTC+5).
 * Казахская дата — по норме «2026 жылғы 15 желтоқсан».
 */
type Lang = 'ru' | 'kk';

const MONTHS: Record<Lang, readonly string[]> = {
  ru: ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'],
  kk: ['қаңтар', 'ақпан', 'наурыз', 'сәуір', 'мамыр', 'маусым', 'шілде', 'тамыз', 'қыркүйек', 'қазан', 'қараша', 'желтоқсан'],
};
/** Месяц без склонения: заголовок календаря «Декабрь 2026». */
const MONTHS_NOMINATIVE_RU = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
// Индекс = getUTCDay(): 0 — воскресенье.
const WEEKDAYS_SHORT: Record<Lang, readonly string[]> = {
  ru: ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'],
  kk: ['жс', 'дс', 'сс', 'ср', 'бс', 'жм', 'сб'],
};
const WEEKDAYS_LONG: Record<Lang, readonly string[]> = {
  ru: ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'],
  kk: ['жексенбі', 'дүйсенбі', 'сейсенбі', 'сәрсенбі', 'бейсенбі', 'жұма', 'сенбі'],
};
const RELATIVE: Record<Lang, { today: string; tomorrow: string; yesterday: string }> = {
  ru: { today: 'Сегодня', tomorrow: 'Завтра', yesterday: 'Вчера' },
  kk: { today: 'Бүгін', tomorrow: 'Ертең', yesterday: 'Кеше' },
};

const utc = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const pad = (n: number) => String(n).padStart(2, '0');

/** «15 декабря» / «15 желтоқсан». */
export function dayMonthL(iso: string, lang: Lang): string {
  const d = utc(iso);
  return `${d.getUTCDate()} ${MONTHS[lang][d.getUTCMonth()]}`;
}

/** Короткий день недели: «пн» / «дс». */
export function weekdayShortL(iso: string, lang: Lang): string {
  return WEEKDAYS_SHORT[lang][utc(iso).getUTCDay()];
}

/** Короткие названия Пн–Вс для шапки календаря, неделя с понедельника. */
export function weekdayHeads(lang: Lang): string[] {
  const s = WEEKDAYS_SHORT[lang];
  return [1, 2, 3, 4, 5, 6, 0].map((i) => s[i].charAt(0).toUpperCase() + s[i].slice(1));
}

/** Полная дата: «понедельник, 15 декабря 2026 г.» / «2026 жылғы 15 желтоқсан, дүйсенбі». */
export function fullDateL(iso: string, lang: Lang): string {
  const d = utc(iso);
  const wd = WEEKDAYS_LONG[lang][d.getUTCDay()];
  const dm = dayMonthL(iso, lang);
  return lang === 'kk' ? `${d.getUTCFullYear()} жылғы ${dm}, ${wd}` : `${wd}, ${dm} ${d.getUTCFullYear()} г.`;
}

/** Дата с годом: «15 декабря 2026 г.» / «2026 жылғы 15 желтоқсан». */
export function dateYearL(iso: string, lang: Lang): string {
  const d = utc(iso);
  const dm = dayMonthL(iso, lang);
  return lang === 'kk' ? `${d.getUTCFullYear()} жылғы ${dm}` : `${dm} ${d.getUTCFullYear()} г.`;
}

/** Заголовок месяца по ключу «2026-12»: «декабрь 2026 г.» / «2026 жылғы желтоқсан». */
export function monthYearL(monthKey: string, lang: Lang): string {
  const d = utc(`${monthKey}-01`);
  const year = d.getUTCFullYear();
  return lang === 'kk' ? `${year} жылғы ${MONTHS.kk[d.getUTCMonth()]}` : `${MONTHS_NOMINATIVE_RU[d.getUTCMonth()]} ${year} г.`;
}

/** Метка дня в списке окон: «пн, 15 декабря» / «15 желтоқсан, дс». */
export function dayLabelL(iso: string, lang: Lang): string {
  return lang === 'kk' ? `${dayMonthL(iso, lang)}, ${weekdayShortL(iso, lang)}` : `${weekdayShortL(iso, lang)}, ${dayMonthL(iso, lang)}`;
}

/** Месяц для плитки дня: «дек» / «жел». */
export function monthShortL(iso: string, lang: Lang): string {
  return MONTHS[lang][utc(iso).getUTCMonth()].slice(0, 3);
}

/** «Сегодня», «Завтра», «Вчера» или «15 декабря»; today — «сегодня» по Алматы в формате ГГГГ-ММ-ДД. */
export function relativeDayL(iso: string, today: string, lang: Lang): string {
  const shift = (n: number) => {
    const d = utc(today);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  if (iso === today) return RELATIVE[lang].today;
  if (iso === shift(1)) return RELATIVE[lang].tomorrow;
  if (iso === shift(-1)) return RELATIVE[lang].yesterday;
  return dayMonthL(iso, lang);
}

/** Дата и время по Алматы из метки времени: «11 декабря 2026 г., 14:05» / «2026 жылғы 11 желтоқсан, 14:05». */
export function dateTimeAlmatyL(isoStamp: string, lang: Lang): string {
  const d = new Date(new Date(isoStamp).getTime() + 5 * 3600_000);
  const day = d.toISOString().slice(0, 10);
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  const dm = dayMonthL(day, lang);
  return lang === 'kk' ? `${d.getUTCFullYear()} жылғы ${dm}, ${time}` : `${dm} ${d.getUTCFullYear()}, ${time}`;
}

/** Метка времени по Алматы: сегодня «Сегодня, 09:09», вчера «Вчера, 22:25», этот год «14 декабря, 22:25», иначе с годом. */
export function stampAlmatyL(isoStamp: string, lang: Lang, now: number = Date.now()): string {
  const at = (ms: number) => new Date(ms + 5 * 3600_000);
  const d = at(new Date(isoStamp).getTime());
  const day = d.toISOString().slice(0, 10);
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  const today = at(now).toISOString().slice(0, 10);
  const prev = at(now - 86400_000).toISOString().slice(0, 10);
  if (day === today) return `${RELATIVE[lang].today}, ${time}`;
  if (day === prev) return `${RELATIVE[lang].yesterday}, ${time}`;
  if (d.getUTCFullYear() === at(now).getUTCFullYear()) return `${dayMonthL(day, lang)}, ${time}`;
  return dateTimeAlmatyL(isoStamp, lang);
}

/** Часы и минуты локального времени устройства: «14:05». Не зависит от языка и ICU. */
export function clockHm(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Часы, минуты и секунды локального времени устройства: «14:05:09». */
export function clockHms(d: Date): string {
  return `${clockHm(d)}:${pad(d.getSeconds())}`;
}

/** Форма числительного для русских слов: one — 1, few — 2–4, many — остальные. В казахском все формы одинаковы. */
export function pluralForm(n: number): 'one' | 'few' | 'many' {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'one';
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return 'few';
  return 'many';
}
