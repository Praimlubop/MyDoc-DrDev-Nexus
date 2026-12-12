/**
 * ИИН Казахстана: 12 цифр, первые шесть — дата рождения (ГГММДД), седьмая — век и пол,
 * двенадцатая — контрольная. Проверяем до записи: опечатка в ИИН в MyDoc создаёт
 * лишнюю карточку или находит чужую.
 */

const W1 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const W2 = [3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2];

/** Контрольная цифра по первым 11 цифрам или null, если ИИН с такими цифрами не выдаётся. */
export function iinCheckDigit(first11: string): number | null {
  const d = [...first11].map(Number);
  let s = d.reduce((acc, x, i) => acc + x * W1[i], 0) % 11;
  if (s === 10) s = d.reduce((acc, x, i) => acc + x * W2[i], 0) % 11;
  return s === 10 ? null : s;
}

export interface IinInfo {
  /** YYYY-MM-DD */
  birthDate: string;
  sex: 'male' | 'female';
}

/** Разбор ИИН. null — формат, дата или контрольная цифра неверны. */
export function parseIin(raw: string): IinInfo | null {
  if (!/^\d{12}$/.test(raw)) return null;
  const check = iinCheckDigit(raw.slice(0, 11));
  if (check === null || check !== Number(raw[11])) return null;
  const c = Number(raw[6]);
  const century = c === 1 || c === 2 ? 1800 : c === 3 || c === 4 ? 1900 : c === 5 || c === 6 ? 2000 : 0;
  if (!century) return null;
  const y = century + Number(raw.slice(0, 2));
  const m = Number(raw.slice(2, 4));
  const day = Number(raw.slice(4, 6));
  const dt = new Date(Date.UTC(y, m - 1, day));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== day) return null;
  return { birthDate: dt.toISOString().slice(0, 10), sex: c % 2 === 1 ? 'male' : 'female' };
}
