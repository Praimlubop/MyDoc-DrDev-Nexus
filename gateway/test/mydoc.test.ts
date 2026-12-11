import { describe, expect, it } from 'vitest';
import { MyDocClient, MyDocError, classifyMyDocError } from '../src/mydoc/client.ts';
import {
  dayTsToISO,
  mapProtocolSections,
  maskIin,
  maskPhone,
  normalizePhone,
  sliceWindows,
} from '../src/mydoc/mappers.ts';
import { phpUnserialize } from '../src/mydoc/phpSerialize.ts';

/** Сериализация в формат PHP для синтетических тестов (длины — в байтах UTF-8). */
function phpS(s: string) {
  return `s:${new TextEncoder().encode(s).length}:"${s}";`;
}
function phpField(label: string, type: string, tpl: string, value: string) {
  return `a:6:{i:0;${phpS(label)}i:1;${phpS(type)}i:2;${phpS(tpl)}i:3;${phpS('1778849575')}i:4;${phpS('1,1')}i:5;${phpS(value)}}`;
}

describe('phpUnserialize', () => {
  it('разбирает кириллицу по длине в байтах', () => {
    const v = phpUnserialize(`a:1:{i:0;${phpS('Рекомендации ')}}`) as Record<string, unknown>;
    expect(v['0']).toBe('Рекомендации ');
  });

  it('разбирает вложенные массивы, числа, null и bool', () => {
    const v = phpUnserialize('a:3:{i:0;i:42;s:1:"x";N;i:2;a:1:{i:0;b:1;}}') as Record<string, unknown>;
    expect(v['0']).toBe(42);
    expect(v['x']).toBe(null);
    expect((v['2'] as Record<string, unknown>)['0']).toBe(true);
  });

  it('падает на повреждённых данных', () => {
    expect(() => phpUnserialize('a:2:{i:0;s:5:"ab";}')).toThrow();
  });
});

describe('mapProtocolSections', () => {
  it('превращает детали осмотра MyDoc в секции с типизированными полями', () => {
    const rec = phpField(' ', 'textarea', ' Рекомендации ', ' кон-ция гинеколога,&nbsp;УЗИ ');
    const sel = phpField('Количество плодов ', 'select2', '1 живой плод. |2 живых плода. ', '1 живой плод. ');
    const num = phpField('Толщина хориона ', 'numbers', 'мм', '12');
    const sections = mapProtocolSections([
      { detail_id: 2, group_num: 2, group_name: 'Рекомендации', data: `a:1:{i:0;${rec}}` },
      { detail_id: 1, group_num: 1, group_name: 'Скрининг', data: `a:2:{i:0;${sel}i:1;${num}}` },
      { detail_id: 3, group_num: 3, group_name: 'Пусто', data: 'a:0:{}' },
    ]);
    expect(sections.map((s) => s.title)).toEqual(['Скрининг', 'Рекомендации', 'Пусто']);
    expect(sections[0].fields[0]).toMatchObject({ type: 'select2', options: ['1 живой плод.', '2 живых плода.'] });
    expect(sections[0].fields[1]).toMatchObject({ type: 'numbers', unit: 'мм', value: '12' });
    expect(sections[1].fields[0].value).toBe('кон-ция гинеколога, УЗИ');
    expect(sections[2].fields).toEqual([]);
  });

  it('не падает на нераспознаваемом data', () => {
    const s = mapProtocolSections([{ detail_id: 1, group_num: 1, group_name: 'X', data: 'мусор' }]);
    expect(s[0].fields).toEqual([]);
  });
});

describe('время и слоты', () => {
  it('день MyDoc (unix начала суток по Алматы) → ISO-дата', () => {
    expect(dayTsToISO(1778612400)).toBe('2026-05-13');
  });

  it('нарезает окна по длительности, приём целиком внутри окна', () => {
    const s = sliceWindows(
      {
        date: '2030-01-10', date_ts: 0, master_id: 7, service_ids: [1], min_duration: 1800,
        slots: [{ from: 30600, to: 34200, from_time: '08:30', to_time: '09:30' }],
        available_dates: ['2030-01-10'],
      },
      1800,
    );
    expect(s.starts).toEqual(['08:30', '08:45', '09:00']);
    expect(s.durationMin).toBe(30);
  });

  it('для сегодняшнего дня не предлагает прошедшее время', () => {
    const now = Date.UTC(2030, 0, 10, 4, 0); // 09:00 по Алматы
    const s = sliceWindows(
      {
        date: '2030-01-10', date_ts: 0, master_id: 7, service_ids: [1], min_duration: 900,
        slots: [{ from: 28800, to: 36000, from_time: '08:00', to_time: '10:00' }], available_dates: [],
      },
      900,
      { nowMs: now },
    );
    expect(s.starts[0]).toBe('09:15');
  });
});

describe('персональные данные', () => {
  it('маскирует телефон и ИИН', () => {
    expect(maskPhone('77771234567')).toBe('+7 777 *** ** 67');
    expect(maskIin('123456789012')).toBe('12********12');
    expect(maskIin('123')).toBe(null);
  });
  it('нормализует телефон', () => {
    expect(normalizePhone('8 (777) 123-45-67')).toBe('77771234567');
    expect(normalizePhone('+7 777 123 45 67')).toBe('77771234567');
  });
});

describe('MyDocClient', () => {
  const okJson = (data: unknown) => new Response(JSON.stringify({ IsSuccess: true, Error: null, Data: data }), { status: 200 });

  it('считает ошибкой IsSuccess:false при HTTP 200', async () => {
    const client = new MyDocClient({
      token: 't', minIntervalMs: 0,
      fetchImpl: async () => new Response(JSON.stringify({ IsSuccess: false, Error: 'Выбранное время уже занято. Выберите другое.', Data: null }), { status: 200 }),
    });
    await expect(client.get('x')).rejects.toMatchObject({ kind: 'slot_taken' });
  });

  it('передаёт токен без Bearer и не кладёт его в URL', async () => {
    let seen: { url: string; auth: string | null } | null = null;
    const client = new MyDocClient({
      token: 'secret-token', minIntervalMs: 0,
      fetchImpl: async (url, init) => {
        seen = { url: String(url), auth: new Headers(init?.headers).get('Authorization') };
        return okJson([]);
      },
    });
    await client.get('branches', { limit: 5 });
    expect(seen!.auth).toBe('secret-token');
    expect(seen!.url).not.toContain('secret-token');
  });

  it('выдерживает минимальный интервал между запросами', async () => {
    let clock = 0;
    const calls: number[] = [];
    const client = new MyDocClient({
      token: 't', minIntervalMs: 2000,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      fetchImpl: async () => { calls.push(clock); return okJson([]); },
    });
    await Promise.all([client.get('a'), client.get('b'), client.get('c')]);
    expect(calls).toEqual([0, 2000, 4000]);
  });

  it('кэширует справочники и не ходит повторно в MyDoc', async () => {
    let n = 0;
    const client = new MyDocClient({ token: 't', minIntervalMs: 0, fetchImpl: async () => { n++; return okJson([1]); } });
    await client.get('services', {}, 60_000);
    await client.get('services', {}, 60_000);
    expect(n).toBe(1);
    expect(client.stats.cacheHits).toBe(1);
  });

  it('ошибка одного запроса не ломает очередь', async () => {
    let i = 0;
    const client = new MyDocClient({
      token: 't', minIntervalMs: 0,
      fetchImpl: async () => (i++ === 0 ? new Response('oops', { status: 500 }) : okJson([])),
    });
    await expect(client.get('a')).rejects.toBeInstanceOf(MyDocError);
    await expect(client.get('b')).resolves.toMatchObject({ IsSuccess: true });
  });

  it('классифицирует тексты ошибок из документации', () => {
    expect(classifyMyDocError(200, 'Пациент в чёрном списке.')).toBe('blacklisted');
    expect(classifyMyDocError(200, 'У пациента нет доступа к онлайн-записи. Обратитесь к администратору.')).toBe('no_online_access');
    expect(classifyMyDocError(200, 'Сервис занят, попробуйте позже.')).toBe('busy');
    expect(classifyMyDocError(404, 'Данные по фильтру [1] не найдены или у вас нет прав на их просмотр.')).toBe('forbidden');
    expect(classifyMyDocError(401, 'x')).toBe('auth');
  });
});
