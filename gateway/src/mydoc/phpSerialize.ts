/**
 * Разбор PHP serialize(), в котором MyDoc хранит поля протоколов (`details[].data`).
 * Длины строк в формате PHP — в байтах UTF-8, поэтому разбираем буфер, а не JS-строку.
 * Поддерживаются: a (массив), s (строка), i (целое), d (дробное), b (булево), N (null).
 */

export type PhpValue = string | number | boolean | null | PhpArray;
export interface PhpArray {
  [key: string]: PhpValue;
}

export class PhpParseError extends Error {}

export function phpUnserialize(input: string): PhpValue {
  const buf = new TextEncoder().encode(input);
  const dec = new TextDecoder();
  let pos = 0;

  const readUntil = (ch: string): string => {
    const code = ch.charCodeAt(0);
    const start = pos;
    while (pos < buf.length && buf[pos] !== code) pos++;
    if (pos >= buf.length) throw new PhpParseError(`Ожидался '${ch}' на позиции ${start}`);
    const s = dec.decode(buf.subarray(start, pos));
    pos++; // пропускаем разделитель
    return s;
  };
  const expect = (ch: string) => {
    if (buf[pos] !== ch.charCodeAt(0)) throw new PhpParseError(`Ожидался '${ch}' на позиции ${pos}`);
    pos++;
  };

  const parse = (): PhpValue => {
    const type = String.fromCharCode(buf[pos]);
    pos++;
    switch (type) {
      case 'N':
        expect(';');
        return null;
      case 'b':
        expect(':');
        return readUntil(';') === '1';
      case 'i':
        expect(':');
        return parseInt(readUntil(';'), 10);
      case 'd':
        expect(':');
        return parseFloat(readUntil(';'));
      case 's': {
        expect(':');
        const len = parseInt(readUntil(':'), 10);
        expect('"');
        const s = dec.decode(buf.subarray(pos, pos + len));
        pos += len;
        expect('"');
        expect(';');
        return s;
      }
      case 'a': {
        expect(':');
        const n = parseInt(readUntil(':'), 10);
        expect('{');
        const out: PhpArray = {};
        for (let i = 0; i < n; i++) {
          const k = parse();
          const v = parse();
          out[String(k)] = v;
        }
        expect('}');
        return out;
      }
      default:
        throw new PhpParseError(`Неизвестный тип '${type}' на позиции ${pos - 1}`);
    }
  };

  const value = parse();
  return value;
}

/** Безопасная версия: при ошибке возвращает null вместо исключения. */
export function tryPhpUnserialize(input: unknown): PhpValue {
  if (typeof input !== 'string' || input.length === 0) return null;
  try {
    return phpUnserialize(input);
  } catch {
    return null;
  }
}
