/**
 * Демонстрационный приём Nexus для экспертов (только DEMO_MODE и тестовый стенд).
 *
 * Зачем: протоколы врача хранятся в шлюзе по записи, и общий демо-аккаунт врача один на всех экспертов.
 * Первый эксперт подписал бы протокол к единственному приёму дня, и остальные увидели бы «Протокол уже подписан».
 * Здесь каждый эксперт создаёт свой подписанный протокол с синтетическим текстом и проходит весь цикл:
 * разбор → проверка и правка врачом → подтверждение → маршрут пациента → запись.
 *
 * Данные: текст протокола синтетический, пишется только в хранилище шлюза (source: local) и в MyDoc не уходит.
 * Пациент — демо-аккаунт пациента тестового стенда, чтобы эксперт увидел результат во входе «как пациент».
 * Хранится не больше DEMO_KEEP последних случаев: старые удаляются вместе с их шагами.
 */
import type { Protocol, ProtocolSection } from '../../../contracts/api.ts';

export const DEMO_PROTOCOL_PREFIX = 'local:demo-';
export const DEMO_KEEP = 12;
/** Формат id демо-случая: проверяем до того, как положить его в сессию. */
export const DEMO_CASE_ID = /^local:demo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const DEMO_TITLE = 'Приём врача терапевта · демонстрационный случай';

/**
 * Синтетический текст. Каждая фраза показывает одну способность Nexus:
 * срок «через 2 недели», два анализа из одной фразы, подготовка «натощак», условие «если сохранятся»,
 * условие после назначения, несовместимый параметр (допплер при услуге без него) и назначение терапии,
 * которое Nexus не превращает в запись.
 */
export const DEMO_RECOMMENDATIONS = [
  'Повторный приём терапевта через 2 недели с результатами анализов.',
  'Сдать общий анализ крови и общий анализ мочи в течение 5 дней.',
  'УЗИ органов брюшной полости натощак в течение 10 дней.',
  'Если боли в правом подреберье сохранятся, консультация хирурга.',
  'Консультация кардиолога при повышении давления выше 140/90.',
  'УЗИ почек с допплерографией сосудов почек.',
  'Соблюдать диету, продолжить ранее назначенную терапию.',
].join(' ');

/** Текст рекомендаций, который эксперт правит сам: без управляющих символов, не длиннее DEMO_TEXT_MAX. Пустой или короткий — null. */
export const DEMO_TEXT_MAX = 2000;
export function cleanDemoText(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim();
  if (s.length < 5) return null;
  return [...s].slice(0, DEMO_TEXT_MAX).join('');
}

/**
 * Признаки персональных данных в тексте эксперта. Текст демо-приёма уходит в BGE-M3 (Workers AI),
 * поэтому с такими признаками он не принимается вовсе: ни в хранилище, ни в модель.
 */
const PERSONAL: Array<[RegExp, string]> = [
  [/(?:\+?7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/, 'номер телефона'],
  [/\b\d{12}\b/, 'ИИН'],
  [/\d(?:[\s-]?\d){9,}/, 'длинный номер'],
  [/[\w.+-]+@[\w-]+\.[\w.]+/, 'e-mail'],
  [/\b(?:0?[1-9]|[12]\d|3[01])[./](?:0?[1-9]|1[0-2])[./](?:19\d\d|20[0-2]\d)\b/, 'дата рождения'],
  [/[А-ЯЁ][а-яё]+(?:ов|ев|ёв|ин|ын|ова|ева|ёва|ина|ына|ский|ская|цкий|цкая|енко|ук|юк)\s+[А-ЯЁ][а-яё]{2,}/u, 'фамилия и имя'],
];
export function personalDataIn(text: string): string | null {
  for (const [re, what] of PERSONAL) if (re.test(text)) return what;
  return null;
}

export function demoSections(recommendations: string = DEMO_RECOMMENDATIONS): ProtocolSection[] {
  const field = (key: string, label: string, value: string) => ({ key, label, type: 'textarea' as const, required: false, value });
  return [
    {
      order: 1,
      title: 'Жалобы и анамнез',
      fields: [field('complaints', 'Жалобы', 'Синтетический пример для демонстрации. Периодическая тяжесть в правом подреберье после еды, эпизоды повышения давления.')],
    },
    { order: 2, title: 'Рекомендации', fields: [field('recommendations', '', recommendations)] },
  ];
}

export function demoProtocol(input: {
  uuid: string;
  tenantId: string;
  branchId: number;
  patientId: number;
  doctorId: number;
  doctorName: string;
  stamp: string;
  /** Свой текст рекомендаций от эксперта; без него — пример DEMO_RECOMMENDATIONS. */
  recommendations?: string;
}): Protocol & { templateId: string; updatedAt: string; demo: true } {
  return {
    id: `${DEMO_PROTOCOL_PREFIX}${input.uuid}`,
    tenantId: input.tenantId,
    branchId: input.branchId,
    patientId: input.patientId,
    doctorId: input.doctorId,
    doctorName: input.doctorName,
    appointmentId: null,
    appointmentLink: null,
    title: DEMO_TITLE,
    createdAt: input.stamp,
    final: true,
    sections: demoSections(input.recommendations),
    source: 'local',
    syncedToMis: false,
    demo: true,
    templateId: 'demo',
    updatedAt: input.stamp,
  };
}

export const isDemoProtocolId = (id: string) => id.startsWith(DEMO_PROTOCOL_PREFIX);

/**
 * Какой демонстрационный случай показывать демо-пациенту: тот, где врач последним подтвердил шаг
 * (эксперт только что прошёл цикл и вошёл как пациент), иначе самый новый. Остальные случаи пациенту не видны,
 * чтобы маршрут и медкарта не заполнялись копиями от разных экспертов.
 */
export function activeDemoProtocolId(
  protocols: Array<{ id: string; createdAt: string }>,
  steps: Array<{ protocolId: string; status: string; decidedAt?: string }>,
  /** Случай, с которого эксперт перешёл в кабинет пациента (из сессии). Берём его, если он есть у этого пациента. */
  preferred?: string,
): string | null {
  const demos = protocols.filter((p) => isDemoProtocolId(p.id));
  if (demos.length === 0) return null;
  if (preferred && demos.some((p) => p.id === preferred)) return preferred;
  const ids = new Set(demos.map((p) => p.id));
  const decided = steps.filter((s) => ids.has(s.protocolId) && s.status === 'confirmed' && s.decidedAt).sort((a, b) => (a.decidedAt! < b.decidedAt! ? 1 : -1));
  if (decided[0]) return decided[0].protocolId;
  return demos.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0].id;
}
