/**
 * Статус медицинского действия в тексте рекомендаций — по образцу NegEx / ConText (Chapman и соавт.).
 *
 * Слово «ЭКГ» в протоколе ещё не назначение. Его могли отменить («ЭКГ отменить»), уже сделать
 * («ОАК, УЗИ ОБП — выполнены»), упомянуть из анамнеза («МРТ в 2028 г.») или поставить условием
 * («если ТТГ выше нормы — консультация эндокринолога»: ТТГ здесь условие, консультация — условный шаг).
 *
 * Как устроено:
 * 1. Предложение делится на клаузы (точка, «;», «но», «однако», «затем», «далее»…), клауза — на сегменты по запятым вне скобок.
 * 2. Триггер статуса имеет направление: вперёд («отменить ЭКГ»), назад («ЭКГ отменить», «ОАК сдан») или в обе стороны.
 * 3. Область триггера — его сегмент и соседние сегменты той же клаузы, пока не встретится сегмент со своим действием
 *    («сдать», «рекомендована», срок «через месяц») или своим триггером. Так «ОАК, УЗИ ОБП — выполнены» гасит оба пункта,
 *    а «БХК сдать, ЭКГ отменить» — только ЭКГ.
 * 4. Псевдотриггеры вырезаются заранее: «для исключения ЖКБ», «после отмены метформина сдать…», «не ранее чем через»,
 *    «ранее назначенные анализы сдать» — это назначения, а не отмена, анамнез или отказ.
 * 5. Условие: всё, что после «если / при сохранении / по показаниям…» до конца клаузы, — условный шаг; сам предмет условия
 *    («если ТТГ выше нормы») — упоминание, а не назначение.
 *
 * Результат объясним: статус, дословный триггер и фраза для врача. Модуль ничего не назначает и не удаляет молча —
 * всё, что не стало шагом, движок возвращает врачу списком «не стало шагом» с причиной.
 */

export type ActionStatus = 'active' | 'conditional' | 'mention' | 'cancelled' | 'completed' | 'historical' | 'negated' | 'refused';

export interface Assessment {
  status: ActionStatus;
  /** Дословный триггер из текста врача («отменить», «сданы 03.01», «при сохранении болей»). */
  trigger?: string;
  /** Пояснение для врача. */
  reason: string;
}

type Dir = 'pre' | 'post' | 'both';
interface Trigger {
  status: Exclude<ActionStatus, 'active' | 'mention'>;
  re: RegExp;
  dir: Dir;
}

const W = '(?<!\\p{L})';
const E = '(?!\\p{L})';

/**
 * Триггеры. Порядок важен только для одинаковых позиций: отмена и отказ сильнее выполнения.
 * Формы подобраны так, чтобы не задеть повелительное и отглагольное: «выполнить», «выполнение», «проведение», «снять» — не триггеры.
 */
const TRIGGERS: Trigger[] = [
  { status: 'refused', dir: 'both', re: new RegExp(`${W}(отказал\\p{L}*|отказывается|отказ от)${E}`, 'u') },
  {
    status: 'cancelled',
    dir: 'both',
    re: new RegExp(`${W}(отменить|отменяется|отменен[аоы]?|отменён[аоы]?|отмена|не актуальн\\p{L}*|неактуальн\\p{L}*|более не (требуется|нужн\\p{L}*|показан\\p{L}*)|сня(т[аоы]?|ть) с (назначени|плана)\\p{L}*)${E}`, 'u'),
  },
  {
    status: 'completed',
    dir: 'both',
    re: new RegExp(
      `${W}(выполнен[аоы]?|проведен[аоы]?|сделан[аоы]?|сдан[аоы]?|пройден[аоы]?|получен[аоы]?|снят[аоы]?|сдал[аи]?|сделал[аи]?|прош(ел|ёл|ла|ли)|выполнил[аи]?|провел[аи]?|уже (есть|был\\p{L}*|имеется|сдал\\p{L}*|сделал\\p{L}*)|имеется заключени\\p{L}*|на руках|результат\\p{L}* (готов\\p{L}*|получен\\p{L}*|на руках)|без (отрицательной |положительной )?динамики|без патологи\\p{L}*|без изменени\\p{L}*|в норме|(иметь|взять|принести)( при себе| с собой)? (результат|заключени|выписк)\\p{L}*)${E}`,
      'u',
    ),
  },
  {
    status: 'historical',
    dir: 'both',
    re: new RegExp(`${W}(в анамнезе|анамнестически|(в|от) (19|20)\\d\\d\\s*(г|году|гг)?\\.?|от \\d{1,2}\\.(19|20)\\d\\d|от \\d{1,2}\\.\\d{1,2}\\.(19|20)?\\d\\d|\\d+\\s*(год|года|лет|мес\\p{L}*|недел\\p{L}*|дн\\p{L}*) назад|(год|месяц|неделю|полгода) назад|в прошлом( году)?|перенес\\p{L}*|перенёс\\p{L}*|наблюдал(ся|ась))(?![\\p{L}\\d])`, 'u'),
  },
  {
    status: 'negated',
    dir: 'both',
    re: new RegExp(`${W}(не (показан\\p{L}*|требуется|нуждается|нужн\\p{L}*|нужен|рекомендован\\p{L}*)|нет показаний|показаний (к [\\p{L} -]{1,40} )?нет|нет необходимости|необходимости (в [\\p{L} -]{1,40} )?нет|нецелесообраз\\p{L}*)${E}`, 'u'),
  },
];

/** Начало условия: «если», «в случае», «при сохранении болей», «по показаниям», «по результатам … решить». */
const CONDITION_PRE = new RegExp(
  `${W}(если|в случае|при (сохранени|повторени|возврат|возвращени|отсутстви|неэффективн|появлени|повышени|понижени|снижени|усилени|возобновлени|наличи|недостаточн|выявлени|подтверждени|обнаружени|положительн|отрицательн|нарастани|рецидив|болях|боли|болевом|жалоб|температур|лихорадк|кровотечени|отклонени|изменени|неудовлетворительн|сомнительн|нарушени)\\p{L}*|по результатам(?=[^.;]{0,60}(решить|определ|рассмотр|при необходимост))|при [\\p{L}\\d]+(?: [\\p{L}\\d]+)? (более|менее|выше|ниже|свыше|больше|меньше)|в зависимости от)${E}`,
  'u',
);
/** Условие после действия или перед ним: «ФГДС по показаниям», «при необходимости — ТРУЗИ». */
const CONDITION_POST = new RegExp(`${W}(по показаниям|при показаниях|при необходимости)${E}`, 'u');

/** Слова-ловушки: похожи на триггер, но назначения не отменяют. Вырезаются до поиска триггеров. */
const PSEUDO = new RegExp(
  `${W}(после отмен\\p{L}*|на фоне отмен\\p{L}*|без отмен\\p{L}*|до отмен\\p{L}*|для исключени\\p{L}*|с целью исключени\\p{L}*|не ранее|ранее назначенн\\p{L}*|ранее сдан\\p{L}* с нарушени\\p{L}*|т\\.?\\s?к\\.? ранее\\p{L}*|при себе|при выписке|при наличии направлени\\p{L}*|при записи|при повторном|при обращении|при приеме|при приёме)${E}`,
  'gu',
);

/** Сегмент со своим действием или сроком: область чужого триггера на нём заканчивается. */
const OWN_ACTION = new RegExp(
  `${W}(сдать|пересдать|пройти|сделать|выполнить|провести|повторить|повторно|снять|записаться|явиться|явка|прийти|вместо|взамен|только|лишь|достаточно|рекомендова(н|на|но|ны|ть)|рекомендуется|назначить|назначается|назначен[аоы]?|направ(ить|ление|лен[аоы]?)|показан[аоы]?|контрол\\p{L}*|нужен|нужна|нужно|необходим[аоы]?|требуется)${E}|через \\d|через (неделю|месяц|полгода|год|\\p{L}+ (недел|месяц|дн))|в течение|до \\d`,
  'u',
);
/** Повтор после выполненного: «ОАК сдан — повторить через месяц» — действие активно. */
const REPEAT = new RegExp(`${W}(повтор\\p{L}*|пересдать|контрол\\p{L}* через|сдать|пройти|сделать|выполнить|провести)${E}|через \\d|через (неделю|месяц|полгода)`, 'u');

const CLAUSE_BREAK = /[.;!?\n]|(?<!\p{L})(но|однако|затем|далее|потом|после чего|в дальнейшем|а также)(?!\p{L})/gu;

const lower = (s: string) => s.toLowerCase().replace(/ё/g, 'е');

const REASON: Record<Exclude<ActionStatus, 'active'>, (t: string) => string> = {
  conditional: (t) => `Условный шаг: «${t}». Пациент увидит его с этим условием, не как обязательное действие.`,
  mention: (t) => `Это условие («${t}…»), а не назначение.`,
  cancelled: (t) => `Не стало шагом: назначение отменено («${t}»).`,
  completed: (t) => `Не стало шагом: уже выполнено («${t}»).`,
  historical: (t) => `Не стало шагом: сведения из анамнеза («${t}»).`,
  negated: (t) => `Не стало шагом: врач указал, что не нужно («${t}»).`,
  refused: (t) => `Не стало шагом: отказ пациента («${t}»).`,
};

/** Заменяет совпадения пробелами той же длины: позиции символов сохраняются. */
function blank(s: string, re: RegExp): string {
  return s.replace(re, (m) => ' '.repeat(m.length));
}

interface Span {
  start: number;
  end: number;
}

/** Сегменты клаузы по запятым вне скобок (позиции — в исходной строке). */
function segmentsOf(text: string, clause: Span): Span[] {
  const out: Span[] = [];
  let depth = 0;
  let from = clause.start;
  for (let i = clause.start; i < clause.end; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0 && !(/\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? ''))) {
      out.push({ start: from, end: i });
      from = i + 1;
    }
  }
  out.push({ start: from, end: clause.end });
  return out;
}

function clausesOf(text: string): Span[] {
  const out: Span[] = [];
  let from = 0;
  CLAUSE_BREAK.lastIndex = 0;
  for (const m of text.matchAll(CLAUSE_BREAK)) {
    // «21.6», «03.01» — точка между цифрами не конец предложения.
    if (m[0] === '.' && /\d/.test(text[m.index - 1] ?? '') && /\d/.test(text[m.index + 1] ?? '')) continue;
    // «т.к.», «г.» — сокращения.
    if (m[0] === '.' && /(?<!\p{L})(т|к|г|гг|мес|нед|каб|п|см|напр)$/u.test(text.slice(Math.max(0, m.index - 4), m.index))) continue;
    out.push({ start: from, end: m.index });
    from = m.index + m[0].length;
  }
  out.push({ start: from, end: text.length });
  return out.filter((c) => c.end > c.start);
}

const inside = (pos: number, s: Span) => pos >= s.start && pos < s.end;
const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

/** Где цитата пункта лежит в предложении. Цитата может быть пересобрана движком — тогда ищем по первому значимому слову. */
function locate(sentence: string, quote: string): Span | null {
  const q = lower(quote).trim();
  const i = sentence.indexOf(q);
  if (i >= 0) return { start: i, end: i + q.length };
  const word = q.split(/[^\p{L}\d-]+/u).find((w) => w.length >= 3);
  if (!word) return null;
  const j = sentence.indexOf(word);
  return j >= 0 ? { start: j, end: j + word.length } : null;
}

/**
 * Статус пункта рекомендаций внутри предложения.
 * @param sentence предложение (как в протоколе)
 * @param quote дословная цитата пункта
 */
export function assessAction(sentence: string, quote: string): Assessment {
  const raw = lower(sentence);
  const span = locate(raw, quote);
  if (!span) return { status: 'active', reason: '' };
  const text = blank(raw, PSEUDO);
  // Клаузу и сегмент ищем по середине цитаты: цитата может начинаться со слова-границы («затем повторный приём…»).
  const mid = Math.floor((span.start + span.end) / 2);
  const clause = clausesOf(text).find((c) => inside(mid, c)) ?? { start: 0, end: text.length };
  const segs = segmentsOf(text, clause);
  const mine = Math.max(0, segs.findIndex((s) => inside(Math.max(mid, clause.start), s)));
  const segText = (k: number) => text.slice(segs[k].start, segs[k].end);
  const quoteText = text.slice(span.start, span.end);

  // 1. Условие. Начало условия вперёд — до конца клаузы; предмет условия до «—», «,» или «то» — упоминание.
  let cond: Assessment | null = null;
  const conditional = (trig: string): Assessment => ({ status: 'conditional', trigger: trig, reason: REASON.conditional(trig) });
  for (const m of matchesIn(text, CONDITION_PRE, clause)) {
    if (cond) break;
    const at = m.index;
    const rest = text.slice(at, clause.end);
    // Конец предмета условия: тире, запятая, двоеточие, «то» или глагол решения («по результатам ОАК решить вопрос о…»).
    // …или глагол действия без знака препинания: «При сохранении слабости сдать ОАК» — условие «При сохранении слабости» (H7, № 2).
    // …или направление без глагола: «При повышении давления выше 140/90 консультация кардиолога» (h7.4).
    const cut = rest.search(/\s[—–-]\s|,|:|(?<!\p{L})(то|решить|определить|рассмотреть|сдать|пройти|выполнить|сделать|провести|повторить|записаться|обратиться|явиться|прийти|назначить|показан\p{L}*|рекомендован\p{L}*|необходим\p{L}*|нужн\p{L}*|следует|(?:(?:повторн|контрольн|первичн|очн|онлайн)\p{L}*\s+)?(?:консультаци|осмотр|прием|госпитализаци)\p{L}*)(?!\p{L})/u);
    const antecedent: Span = { start: at, end: cut >= 0 ? at + cut : clause.end };
    const trig = sentence.slice(at, antecedent.end).trim().replace(/[\s,—–:-]+$/u, '');
    if (span.start >= antecedent.start && span.end <= antecedent.end + 1) return { status: 'mention', trigger: trig, reason: REASON.mention(trig) };
    if (at >= span.end) {
      // Условие после действия: «консультация гематолога, если гемоглобин ниже 100», «МРТ — при сохранении болей».
      // Если у условия есть своё следствие («…, при болях — консультация кардиолога»), назад оно не действует.
      const hasConsequent = cut >= 0 && /^\s[—–-]\s|^:|^то/u.test(rest.slice(cut)) && /\p{L}{3,}/u.test(text.slice(antecedent.end, clause.end).replace(/^\s*[—–:-]?\s*то?/u, '').split(',')[0]);
      if (hasConsequent) continue;
      const seg = segs.findIndex((s) => inside(at, s));
      // Назад — только если у условия в его сегменте нет своего предмета: «…, повторное МРТ при нарастании» относится к МРТ.
      if (seg === mine || (seg > mine && emptyHead(text, segs[seg], at) && reachable(segs, mine, seg, segText, 'between'))) cond = conditional(trig);
      continue;
    }
    // Вперёд за свой сегмент условие идёт, только если начинает его: «При болях — МРТ, консультация невролога».
    // «…, повторное МРТ при нарастании, консультация окулиста» — условие только у МРТ.
    const condSeg = segs.findIndex((s) => inside(at, s));
    if (condSeg !== mine && !emptyHead(text, segs[condSeg], at)) continue;
    if (span.start >= at || overlaps(span, antecedent) || cut >= 0) cond = conditional(trig);
  }
  for (const m of matchesIn(text, CONDITION_POST, clause)) {
    if (cond) break;
    const seg = segs.findIndex((s) => inside(m.index, s));
    if (seg === mine || (seg > mine && emptyHead(text, segs[seg], m.index) && reachable(segs, mine, seg, segText, 'between'))) cond = conditional(sentence.slice(m.index, m.index + m[0].length));
  }

  // 2. Отмена, отказ, выполнение, анамнез, отрицание.
  let best: { t: Trigger; at: number; len: number; dist: number } | null = null;
  for (const t of TRIGGERS) {
    for (const m of matchesIn(text, new RegExp(t.re.source, 'gu'), clause)) {
      const seg = segs.findIndex((s) => inside(m.index, s));
      if (seg < 0) continue;
      const before = m.index < span.start;
      let applies = false;
      if (seg === mine) {
        applies = t.dir === 'both' || (t.dir === 'pre' ? before : !before);
        // «МРТ (контраст не требуется)», «ФГДС — седация не нужна»: отрицание касается уточнения, а не обследования.
        if (applies && t.status === 'negated' && qualifierOnly(text, span, m.index)) applies = false;
      } else if (seg < mine) applies = t.dir !== 'post' && reachable(segs, seg, mine, segText, 'pre');
      else applies = t.dir !== 'pre' && reachable(segs, mine, seg, segText, 'post') && shortHead(text, segs[seg], m.index) && sharedPredicate(t, m[0]);
      if (!applies) continue;
      // «ОАК сдан — повторить через месяц», «повторно сдать ОАМ»: повтор после выполненного — действие.
      if ((t.status === 'completed' || t.status === 'historical') && REPEAT.test(blank(quoteText, t.re))) continue;
      const dist = seg === mine ? 0 : Math.abs(seg - mine);
      if (!best || dist < best.dist) best = { t, at: m.index, len: m[0].length, dist };
    }
  }
  // Свой триггер пункта сильнее чужого условия: «МРТ сделана в 2029 г., повторное МРТ при нарастании…» — первая МРТ выполнена.
  if (best && (best.dist === 0 || !cond)) {
    const trig = sentence.slice(best.at, best.at + best.len);
    return { status: best.t.status, trigger: trig, reason: REASON[best.t.status](trig) };
  }
  return cond ?? { status: 'active', reason: '' };
}

function* matchesIn(text: string, re: RegExp, clause: Span): Generator<RegExpMatchArray & { index: number }> {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  for (const m of text.slice(clause.start, clause.end).matchAll(g)) {
    yield Object.assign(m, { index: (m.index ?? 0) + clause.start });
  }
}

/**
 * Дойдёт ли область триггера от сегмента `from` до сегмента `to` (from < to).
 * pre: триггер в `from`, цель в `to` — сегменты между ними и сам `to` не должны иметь своего действия.
 * post: цель в `from`, триггер в `to` — сегменты от `from` до `to - 1` не должны иметь своего действия.
 */
function reachable(segs: Span[], from: number, to: number, segText: (k: number) => string, dir: 'pre' | 'post' | 'between'): boolean {
  // between: условие после действия («сдать ОАК, если…») относится к нему даже при своём глаголе — проверяем только сегменты между ними.
  const range = dir === 'pre' ? [from + 1, to] : dir === 'post' ? [from, to - 1] : [from + 1, to - 1];
  for (let k = range[0]; k <= range[1]; k++) {
    const t = segText(k);
    if (OWN_ACTION.test(t) || TRIGGERS.some((x) => x.re.test(t)) || (dir !== 'between' && (CONDITION_PRE.test(t) || CONDITION_POST.test(t)))) return false;
  }
  return true;
}

/**
 * Сказуемое на весь перечень — по согласованию в числе: «ОАК, ОАМ сданы», «КТ, МРТ не показаны» — да;
 * «…, консультация кардиолога не требуется», «…, УЗИ выполнено» — только свой пункт. Инфинитив («ЭКГ, ХМ-ЭКГ отменить») и
 * обстоятельства («в 2028 г.», «в анамнезе») числа не имеют — распространяются.
 */
function sharedPredicate(t: Trigger, trig: string): boolean {
  if (t.status === 'historical' || t.status === 'refused') return true;
  const last = trig.trim().split(/\s+/u).pop() ?? '';
  if (/(ть|ться)$/u.test(last)) return true;
  if (/(ы|и|ются|утся|ятся|ены|аны|ли)$/u.test(last)) return true;
  return !/(а|о|я|н|ен|ется|ится|ет)$/u.test(last);
}

/** В сегменте до триггера нет своего предмета: «если гемоглобин ниже 100», а не «повторное МРТ при нарастании». */
function emptyHead(text: string, seg: Span, at: number): boolean {
  return !/\p{L}{2,}/u.test(text.slice(seg.start, at));
}

/** Триггер в соседнем сегменте относится к перечню, только если стоит сразу за пунктом: «КТ, МРТ не показаны», но не «МРТ (контраст не нужен)». */
function shortHead(text: string, seg: Span, at: number): boolean {
  const head = text.slice(seg.start, at);
  if (head.includes('(')) return false;
  return head.trim().split(/\s+/u).filter(Boolean).length <= 4;
}

/** Отрицание после «—» или в скобках, где между разделителем и триггером есть своё слово, — про уточнение. */
function qualifierOnly(text: string, span: Span, at: number): boolean {
  if (at < span.start) return false;
  const between = text.slice(span.start, at);
  const sep = Math.max(between.lastIndexOf('('), between.search(/\s[—–-]\s/u));
  if (sep < 0) return false;
  const tail = between.slice(sep + 1);
  return /\p{L}{5,}/u.test(tail);
}
