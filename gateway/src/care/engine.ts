/**
 * Шаги после приёма: что врач рекомендовал сделать дальше, к какому сроку и какой услугой клиники.
 *
 * Разбор детерминированный: правила, словарь сокращений и нечёткое сравнение с прайсом филиала.
 * Каждое решение объяснимо: врач видит дословную цитату, как посчитан срок и почему выбрана услуга.
 *
 * Границы (правило проекта 8):
 * - диагнозов и препаратов не касаемся: строки о лекарствах и дозах пропускаем;
 * - шаг — только предложение. Пациент увидит его после подтверждения врачом;
 * - срок не придумываем: нет срока в тексте — поле пустое, врач выбирает сам.
 */
import type { CareStepKind, ISODate, ProtocolSection, Service, ServiceMatch, SkippedFragment } from '../../../contracts/api.ts';
import { assessAction } from './context.ts';

export interface StepDraft {
  kind: CareStepKind;
  /** Концепт словаря (для отладки и метрик). */
  concept: string;
  /** Дословный фрагмент протокола. */
  quote: string;
  title: string;
  dueFrom: ISODate | null;
  dueTo: ISODate | null;
  dueReason: string;
  match: ServiceMatch | null;
  noMatchReason?: string;
  /** Кандидаты, если услуг несколько: врач выбирает. */
  alternatives?: Array<{ serviceId: number; serviceName: string }>;
  /** Условный шаг: дословное условие врача («при сохранении болей»). Пациенту показывается вместе с условием. */
  condition?: string;
}

export interface StepAnalysis {
  steps: StepDraft[];
  /** Упомянутые действия, которые не стали шагами, с причиной — врач видит, что движок не потерял их молча. */
  skipped: SkippedFragment[];
}

export interface ExtractContext {
  /** Дата протокола (Алматы). От неё считаются сроки. */
  date: ISODate;
  /** Название протокола: подсказывает специальность для «повторного приёма». */
  title: string;
  /** Специальность врача, если известна. */
  specialty?: string;
  /** Услуги филиала (прайс онлайн-записи). */
  services: Service[];
}

/** Версия правил разбора. Меняется при каждой правке правил; по ней видно, какой движок развёрнут и на какой версии мерили слепые наборы. */
export const ENGINE_VERSION = 'rules-2026.12.13-h7-match';

/* ───────────── Текст ───────────── */

const L = '[\\p{L}\\d]';
/** Слово целиком: \b в JS не работает с кириллицей. */
const word = (src: string) => new RegExp(`(?<!${L})(?:${src})(?!${L})`, 'iu');

/** Сокращения врачей → полные формы. Применяются к тексту и к названиям услуг одинаково. */
const ABBR: Array<[RegExp, string]> = [
  // Полные названия исследований в любом падеже → принятое сокращение (найдено независимым тестом Codex: «электрокардиографию»).
  [word('электрокардиограф\\p{L}*|электрокардиограм\\p{L}*'), 'экг'],
  [word('(эзофаго|фибро)?гастродуоденоскоп\\p{L}*|эзофагогастроскоп\\p{L}*'), 'фгдс'],
  [word('ультразвуков\\p{L}* (исследовани|диагностик)\\p{L}*'), 'узи'],
  [word('магнитно[- ]?резонансн\\p{L}* (томограф|исследовани)\\p{L}*'), 'мрт'],
  [word('компьютерн\\p{L}* томограф\\p{L}*'), 'кт'],
  // «ФГС», «ЭГДС» — та же гастроскопия.
  // «Сахар крови» — глюкоза; «околоносовые пазухи» — придаточные.
  [word('сахар\\p{L}* (в )?крови|кровь на сахар|сахар натощак'), 'глюкоза крови'],
  [word('околоносов\\p{L}* пазух\\p{L}*'), 'придаточных пазух носа'],
  [word('бца'), 'брахиоцефальных артерий'],
  [word('фгс|эгдс|гастроскопи\\p{L}*'), 'фгдс'],
  [word('электроэнцефалограф\\p{L}*'), 'ээг'],
  [word('р-гр\\.?|рентгеногр\\.?|r-гр\\.?'), 'рентгенография'],
  [word('ппн'), 'придаточных пазух носа'],
  // Казахские вставки: «қайта қаралу» — повторный осмотр, «тапсыру» — сдать (анализ).
  [word('қайта қарал\\p{L}*|қайта келу'), 'повторный осмотр'],
  [word('тапсыру'), 'сдать'],
  [word('ч/з|ч\\.з\\.?'), 'через'],
  [word('оак'), 'общий анализ крови'],
  [word('оам'), 'общий анализ мочи'],
  [word('обп'), 'органов брюшной полости'],
  [word('огк'), 'органов грудной клетки'],
  [word('омт'), 'органов малого таза'],
  [word('щж'), 'щитовидной железы'],
  [word('бак(?![.\\s]*посев)|бхк|б/х анализ крови'), 'биохимия крови'],
  [word('д\\.?ц\\.?'), 'день цикла'],
  [word('бхс'), 'биохимический скрининг'],
  [word('кон-?ция|конс\\.?|консульт\\.?'), 'консультация'],
  [word('узи'), 'узи'],
  [word('уздг|уздс|дуплекс\\p{L}*'), 'уздг узи сосудов'],
  [word('экг'), 'экг'],
  [word('эхо-?кг'), 'эхокардиография'],
  [word('впч'), 'впч'],
  [word('хгч'), 'хгч'],
  [word('ттг'), 'ттг'],
  [word('фгдс|эгдс'), 'фгдс'],
  [word('гинек\\.?'), 'гинеколога'],
  [word('повт\\.?'), 'повторный'],
  [word('мес\\.?'), 'месяцев'],
  [word('rg|rö|рг'), 'рентген'],
  [word('cbc'), 'общий анализ крови'],
  [word('crp'), 'срб'],
  [word('hba1c|нba1c'), 'гликированный гемоглобин'],
  [word('f\\/u|follow[- ]?up'), 'повторный прием'],
  [word('spirometry'), 'спирометрия'],
  [word('lipid profile|липидный профиль'), 'липидограмма'],
  [word('re-?visit'), 'повторный прием'],
  [word('holter'), 'холтер'],
  [word('нед\\.?'), 'недель'],
  // Латиница в протоколах (найдено слепым набором-4): сокращения исследований и анализов.
  [word('ecg|ekg'), 'экг'],
  [word('echo-?cg|echocardiography|echo'), 'эхокардиография'],
  [word('mri'), 'мрт'],
  [word('ct|msct'), 'кт'],
  [word('usg|ultrasound'), 'узи'],
  [word('x-?ray'), 'рентген'],
  [word('tsh'), 'ттг'],
  [word('ft4'), 'т4 свободный'],
  [word('ft3'), 'т3 свободный'],
  [word('anti-?tpo|ат-?тпо|ат к тпо'), 'антитела к тпо'],
  [word('alt'), 'алт'],
  [word('ast'), 'аст'],
  [word('inr'), 'мно'],
  [word('urinalysis'), 'общий анализ мочи'],
  [word('невр\\.'), 'невролога'],
  [word('нейрохир\\.?'), 'нейрохирурга'],
  [word('рез-?там'), 'результатам'],
];

/**
 * Опечатки в длинных медицинских словах («конултация», «гастроэнтеролга», «натощяк»): слово из 8+ букв,
 * отличающееся от словарного на одну букву (на две — от 10 букв), заменяем словарным. Короткие слова не трогаем:
 * там одна буква меняет смысл.
 */
const VOCAB = ['кольпоскопия', 'кольпоскопию', 'кольпоскопии', 'колоноскопию', 'колоноскопии', 'консультация', 'консультацию', 'консультации', 'натощак', 'хеликобактер', 'гастроэнтеролога', 'гастроэнтеролог', 'эндокринолога', 'эндокринолог', 'кардиолога', 'невролога', 'офтальмолога', 'оториноларинголога', 'дерматолога', 'ревматолога', 'пульмонолога', 'аллерголога', 'травматолога', 'гинеколога', 'терапевта', 'педиатра', 'нейрохирурга', 'инфекциониста', 'гематолога', 'нефролога', 'маммолога', 'флеболога', 'фтизиатра', 'рентгенография', 'флюорография', 'эхокардиография', 'маммография', 'колоноскопия', 'гастроскопия', 'спирометрия', 'денситометрия', 'биохимический', 'коагулограмма', 'липидограмма', 'электролиты', 'кальцитонин', 'ферритин', 'гемоглобин', 'повторный', 'повторно', 'контрольный'];
const typoCache = new Map<string, string>();
/** Словарь для опечаток: ручной список + длинные слова из названий концептов («эхокардиография», «спирография», «щитовидной»). */
let vocabCache: string[] | null = null;
const vocabAll = (): string[] =>
  (vocabCache ??= [...new Set([...VOCAB, ...CONCEPTS.flatMap((c) => c.title.toLowerCase().replace(/ё/g, 'е').split(/[^\p{L}]+/u)).filter((w) => w.length >= 8)])]);
function lev(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
function fixTypo(w: string): string {
  if (w.length < 8 || !/^\p{L}+$/u.test(w)) return w;
  const hit = typoCache.get(w);
  if (hit !== undefined) return hit;
  let out = w;
  const vocab = vocabAll();
  if (!vocab.includes(w)) {
    const max = w.length >= 10 ? 2 : 1;
    // Совпадение начала обязательно: «кардиолога» не превратится в «гинеколога».
    const scored = vocab.filter((v) => v.slice(0, 3) === w.slice(0, 3)).map((v) => [v, lev(w, v, max)] as const).filter(([, d]) => d <= max);
    const best = Math.min(...scored.map(([, d]) => d));
    const cand = scored.filter(([, d]) => d === best).map(([v]) => v);
    // Несколько равных — только формы одного слова («гастроэнтеролог», «гастроэнтеролога»): берём ближайшую по длине.
    if (cand.length && cand.every((v) => v.slice(0, 7) === cand[0].slice(0, 7))) out = cand.sort((a, b) => Math.abs(a.length - w.length) - Math.abs(b.length - w.length))[0];
  }
  typoCache.set(w, out);
  return out;
}

export function normalize(s: string): string {
  let t = s.toLowerCase().replace(/ё/g, 'е');
  for (const [re, full] of ABBR) t = t.replace(new RegExp(re.source, 'giu'), full);
  return t
    .replace(/[-–—/]/g, ' ')
    .replace(/[^\p{L}\d\s,]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map(fixTypo)
    .join(' ');
}

/** Грубая основа слова: первые 5 букв (4 — для коротких). Хватает для падежей: «почек/почки», «кардиолога/кардиолог». */
const stem = (w: string) => (w.length <= 4 ? w : w.slice(0, w.length <= 6 ? 4 : 5));
const STOP = new Set(['в', 'на', 'с', 'и', 'по', 'для', 'от', 'до', 'через', 'врача', 'прием', 'приема', 'консультация', 'осмотр', 'осмотром']);
const stems = (s: string) => new Set(normalize(s).split(/[\s,]+/).filter((w) => w.length > 1 && !STOP.has(w)).map(stem));

/** Коэффициент Дайса по основам слов. */
export function similarity(a: string, b: string): number {
  const x = stems(a);
  const y = stems(b);
  if (x.size === 0 || y.size === 0) return 0;
  let common = 0;
  for (const s of x) if (y.has(s)) common++;
  return (2 * common) / (x.size + y.size);
}

/* ───────────── Словарь ───────────── */

interface Concept {
  id: string;
  kind: CareStepKind;
  title: string;
  /** Узнаём в нормализованном тексте рекомендации. */
  text: RegExp;
  /** Узнаём в нормализованном названии услуги. Нет — услуги такого типа ищем только нечётко. */
  service?: RegExp;
}

const SPECIALTIES: Array<[string, string]> = [
  ['онкогинеколог\\p{L}*', 'онкогинеколога'],
  // Составные специальности раньше простых: «сосудистый хирург» — не «хирург», «кардиохирург» — не «кардиолог».
  ['хирург\\p{L}* стоматолог\\p{L}*|стоматолог\\p{L}* хирург\\p{L}*', 'хирурга-стоматолога'],
  // «стоматолог-терапевт» — стоматолог, а не терапевт.
  ['стоматолог\\p{L}*|дантист\\p{L}*', 'стоматолога'],
  ['ортодонт\\p{L}*', 'ортодонта'],
  ['сосудист\\p{L}* хирург\\p{L}*|ангиохирург\\p{L}*', 'сосудистого хирурга'],
  ['кардиохирург\\p{L}*', 'кардиохирурга'],
  ['нейрохирург\\p{L}*', 'нейрохирурга'],
  ['детск\\p{L}* хирург\\p{L}*', 'детского хирурга'],
  ['акушер\\p{L}* гинеколог\\p{L}*|гинеколог\\p{L}*|гинек\\p{L}*', 'акушера-гинеколога'],
  ['кардиол\\p{L}*', 'кардиолога'],
  ['терапевт\\p{L}*|терапев\\p{L}*', 'терапевта'],
  ['педиатр\\p{L}*', 'педиатра'],
  ['хирург\\p{L}*', 'хирурга'],
  ['ревматолог\\p{L}*', 'ревматолога'],
  ['нефролог\\p{L}*', 'нефролога'],
  ['пульмонолог\\p{L}*', 'пульмонолога'],
  ['аллерголог\\p{L}*', 'аллерголога'],
  ['онколог\\p{L}*|онкомаммолог\\p{L}*', 'онколога'],
  ['травматолог\\p{L}*|ортопед\\p{L}*', 'травматолога-ортопеда'],
  ['гематолог\\p{L}*', 'гематолога'],
  ['инфекционист\\p{L}*', 'инфекциониста'],
  ['флеболог\\p{L}*', 'флеболога'],
  ['психотерапевт\\p{L}*|психиатр\\p{L}*', 'психиатра'],
  ['эндокринолог\\p{L}*', 'эндокринолога'],
  ['невролог\\p{L}*|невропатолог\\p{L}*', 'невролога'],
  ['гастроэнтеролог\\p{L}*', 'гастроэнтеролога'],
  ['уролог\\p{L}*', 'уролога'],
  ['маммолог\\p{L}*', 'маммолога'],
  ['офтальмолог\\p{L}*|окулист\\p{L}*', 'офтальмолога'],
  ['лор\\p{L}*|оториноларинголог\\p{L}*', 'ЛОР-врача'],
  ['дерматолог\\p{L}*|дерматовенеролог\\p{L}*', 'дерматолога'],
  ['генетик\\p{L}*', 'генетика'],
  ['логопед\\p{L}*', 'логопеда'],
  ['сурдолог\\p{L}*', 'сурдолога'],
  ['фтизиатр\\p{L}*', 'фтизиатра'],
];

const CONCEPTS: Concept[] = [
  // Обследования
  { id: 'us_trus', kind: 'diagnostic', title: 'ТРУЗИ предстательной железы', text: /(?<!\p{L})трузи(?!\p{L})|трансректальн\p{L}*/u, service: /(?<!\p{L})трузи(?!\p{L})|трансректал/u },
  { id: 'us_pelvis', kind: 'diagnostic', title: 'УЗИ органов малого таза', text: /узи.*малого таза|малого таза.*узи|трансвагин/u, service: /узи.*малого таза/u },
  { id: 'us_abdomen', kind: 'diagnostic', title: 'УЗИ органов брюшной полости', text: /узи.*брюшн|брюшн.*узи/u, service: /узи.*брюшн/u },
  { id: 'us_adrenal', kind: 'diagnostic', title: 'УЗИ надпочечников', text: /надпочечн/u, service: /надпочечн/u },
  { id: 'us_kidney', kind: 'diagnostic', title: 'УЗИ почек', text: /узи.*(?<!\p{L})поч[еи]|(?<!\p{L})поч[еи]\p{L}*.*узи/u, service: /узи.*(?<!\p{L})поч[еи]/u },
  { id: 'us_thyroid', kind: 'diagnostic', title: 'УЗИ щитовидной железы', text: /узи.*щитовидн|щитовидн.*узи/u, service: /узи.*щитовидн/u },
  { id: 'us_vessels', kind: 'diagnostic', title: 'УЗИ сосудов', text: /узи сосудов|сонных артер|брахиоцефал/u, service: /сосуд|артер|брахиоцефал/u },
  { id: 'us_breast', kind: 'diagnostic', title: 'УЗИ молочных желёз', text: /узи.*молочн|молочн.*узи/u, service: /узи.*молочн/u },
  { id: 'screening', kind: 'diagnostic', title: 'Скрининговое УЗИ при беременности', text: /скрининг(?!.*биохим)(?<!биохимический скрининг)/u, service: /скрининг/u },
  { id: 'echo', kind: 'diagnostic', title: 'Эхокардиография', text: /эхокардиограф/u, service: /эхокардиограф|эхо ?кг/u },
  { id: 'holter', kind: 'diagnostic', title: 'Холтеровское мониторирование ЭКГ', text: /холтер/u, service: /холтер/u },
  { id: 'abpm', kind: 'diagnostic', title: 'Суточное мониторирование АД (СМАД)', text: /(?<!\p{L})смад(?!\p{L})|суточн\p{L}* мониторир\p{L}* (ад|давлен|артериальн\p{L}* давлен)/u, service: /смад|мониторир\p{L}* (ад|артериальн)|артериальн\p{L}* давлен/u },
  { id: 'eeg', kind: 'diagnostic', title: 'ЭЭГ', text: /(?<!\p{L})ээг(?!\p{L})|электроэнцефалогра[фм]/u, service: /ээг|электроэнцефал/u },
  { id: 'oct', kind: 'diagnostic', title: 'ОКТ', text: /(?<!\p{L})окт(?!\p{L})|когерентн\p{L}* томограф/u, service: /(?<!\p{L})окт(?!\p{L})|когерентн/u },
  { id: 'perimetry', kind: 'diagnostic', title: 'Периметрия', text: /периметри/u, service: /периметри/u },
  { id: 'audio', kind: 'diagnostic', title: 'Аудиометрия', text: /аудиометр|аудиограм/u, service: /аудиометр/u },
  { id: 'tympano', kind: 'diagnostic', title: 'Тимпанометрия', text: /тимпанометр|импедансометр/u, service: /тимпанометр|импедансометр/u },
  { id: 'dermato', kind: 'diagnostic', title: 'Дерматоскопия', text: /дерматоскоп/u, service: /дерматоскоп/u },
  { id: 'opg', kind: 'diagnostic', title: 'Ортопантомограмма', text: /ортопантомо|(?<!\p{L})оптг(?!\p{L})/u, service: /ортопантомо|оптг/u },
  { id: 'pet', kind: 'diagnostic', title: 'ПЭТ-КТ', text: /(?<!\p{L})пэт(?!\p{L})|позитрон/u, service: /пэт|позитрон/u },
  { id: 'enmg', kind: 'diagnostic', title: 'ЭНМГ', text: /(?<!\p{L})(энмг|эмг)(?!\p{L})|электронейромиограф|электромиограф/u, service: /энмг|эмг|миограф/u },
  { id: 'uroflow', kind: 'diagnostic', title: 'Урофлоуметрия', text: /урофлоуметр/u, service: /урофлоуметр/u },
  { id: 'elasto', kind: 'diagnostic', title: 'Эластометрия печени', text: /эластометр|эластограф|фиброскан/u, service: /эластометр|эластограф|фиброскан/u },
  { id: 'nasoendo', kind: 'diagnostic', title: 'Эндоскопия носоглотки', text: /эндоскопи\p{L}* (носа|носоглотк|полости носа|лор)|риноскоп|назофаринг/u, service: /эндоскопи\p{L}* (носа|носоглотк|лор)|риноскоп|назофаринг/u },
  { id: 'laryngo', kind: 'diagnostic', title: 'Ларингоскопия', text: /ларингоскоп/u, service: /ларингоскоп/u },
  { id: 'tonometry', kind: 'diagnostic', title: 'Тонометрия глазная', text: /(?<!\p{L})(глазн\p{L}* тонометри|тонометри\p{L}* (глаз|вгд)|внутриглазн|вгд)(?!\p{L})|(?<!\p{L})тонометри[яюи](?!\p{L})(?!.*(дома|дневник|ад(?!\p{L})|давлени))/u, service: /тонометри|внутриглазн/u },
  { id: 'ecg', kind: 'diagnostic', title: 'ЭКГ', text: /(?<!\p{L})экг(?!\p{L})|электрокардиограм/u, service: /экг|электрокардиограм/u },
  { id: 'ct', kind: 'diagnostic', title: 'КТ', text: /(?<!\p{L})кт(?!\p{L})|компьютерн\p{L}* томограф/u, service: /(?<!\p{L})кт(?!\p{L})|компьютерн/u },
  { id: 'mri', kind: 'diagnostic', title: 'МРТ', text: /(?<!\p{L})мрт(?!\p{L})|магнитно/u, service: /мрт|магнитно/u },
  { id: 'fluoro', kind: 'diagnostic', title: 'Флюорография', text: /флюорограф/u, service: /фл[юу]\p{L}{0,2}рограф/u },
  // Услуга — сама рентгенография или рентгеноскопия; «рентгеновская денситометрия», «рентгеновская маммография» — другие исследования.
  { id: 'xray', kind: 'diagnostic', title: 'Рентгенография', text: /рентген|прицельн\p{L}* снимок/u, service: /рентгенограф|рентгеноскоп|(?<!\p{L})рентген(?!\p{L})|(?<!\p{L})р гр(?!\p{L})|снимок|снимк/u },
  { id: 'mammo', kind: 'diagnostic', title: 'Маммография', text: /маммограф/u, service: /маммограф/u },
  { id: 'colpo', kind: 'diagnostic', title: 'Кольпоскопия', text: /кольпоскоп/u, service: /кольпоскоп/u },
  { id: 'stress', kind: 'diagnostic', title: 'Нагрузочный тест', text: /тредмил|велоэргометр|(?<!\p{L})вэм(?!\p{L})|стресс эхо|нагрузочн\p{L}* (тест|проб)/u, service: /тредмил|велоэргометр|нагрузочн/u },
  { id: 'spiro', kind: 'diagnostic', title: 'Спирография', text: /спирограф|спирометр|фвд/u, service: /спиро|фвд/u },
  { id: 'colono', kind: 'diagnostic', title: 'Колоноскопия', text: /колоноскоп/u, service: /колоноскоп/u },
  { id: 'densito', kind: 'diagnostic', title: 'Денситометрия', text: /денситометр/u, service: /денситометр/u },
  { id: 'fgds', kind: 'diagnostic', title: 'ФГДС', text: /фгдс|гастроскоп/u, service: /фгдс|гастроскоп/u },
  { id: 'us_generic', kind: 'diagnostic', title: 'УЗИ', text: /(?<!\p{L})узи(?!\p{L})|ультразвук/u },
  // Анализы
  { id: 'lab_bhs', kind: 'lab', title: 'Биохимический скрининг', text: /биохимический скрининг|пренатальн\p{L}* скрининг/u, service: /биохимическ\p{L}* скрининг|pappa|ассоциир/u },
  { id: 'lab_cbc', kind: 'lab', title: 'Общий анализ крови', text: /общий анализ крови/u, service: /общий анализ крови/u },
  { id: 'lab_urine_special', kind: 'lab', title: 'Анализ мочи (специальный)', text: /нечипоренко|зимницк|посев мочи|бак\p{L}* посев|сулкович/u, service: /нечипоренко|зимницк|посев/u },
  { id: 'lab_ua', kind: 'lab', title: 'Общий анализ мочи', text: /общий анализ мочи/u, service: /общий анализ мочи/u },
  { id: 'lab_hcg', kind: 'lab', title: 'Анализ на ХГЧ', text: /(?<!\p{L})хгч(?!\p{L})/u, service: /(?<!\p{L})хгч(?!\p{L})/u },
  { id: 'lab_lh', kind: 'lab', title: 'Анализ на ЛГ', text: /(?<!\p{L})лг(?!\p{L})|лютеинизир/u, service: /(?<!\p{L})лг(?!\p{L})|лютеинизир/u },
  { id: 'lab_hpv', kind: 'lab', title: 'Мазок на ВПЧ', text: /(?<!\p{L})впч(?!\p{L})|папиллом/u, service: /(?<!\p{L})впч(?!\p{L})|папиллом/u },
  { id: 'lab_cyto', kind: 'lab', title: 'Мазок на цитологию', text: /цитолог/u, service: /цитолог/u },
  { id: 'lab_atpo', kind: 'lab', title: 'Антитела к ТПО', text: /антител\p{L}* к (тпо|тиреопероксидаз\p{L}*)|(?<!\p{L})(ат ?тпо|тпо)(?!\p{L})|тиреопероксидаз/u, service: /(?<!\p{L})тпо(?!\p{L})|тиреопероксид/u },
  { id: 'lab_iron', kind: 'lab', title: 'Железо сывороточное', text: /сывороточн\p{L}* желез|желез[оа] сыворот|(?<!\p{L})железо(?!\p{L})|(?<!\p{L})ожсс(?!\p{L})|трансферрин/u, service: /желез[оа]|ожсс|трансферрин/u },
  { id: 'lab_tsh', kind: 'lab', title: 'ТТГ', text: /(?<!\p{L})ттг(?!\p{L})|тиреотроп/u, service: /(?<!\p{L})ттг(?!\p{L})|тиреотроп/u },
  { id: 'lab_t4', kind: 'lab', title: 'Т4 свободный', text: /(?<!\p{L})т4(?!\p{L})|свободн\p{L}* тироксин/u, service: /(?<!\p{L})т4(?!\p{L})|тироксин/u },
  { id: 'lab_thyroid', kind: 'lab', title: 'Гормоны щитовидной железы', text: /гормон\p{L}* щитовидн/u, service: /гормон\p{L}* щитовидн/u },
  { id: 'lab_gtt', kind: 'lab', title: 'Глюкозотолерантный тест', text: /(?<!\p{L})п?гтт(?!\p{L})|глюкозотолерантн/u, service: /(?<!\p{L})п?гтт(?!\p{L})|толерантн/u },
  { id: 'lab_hba1c', kind: 'lab', title: 'Гликированный гемоглобин', text: /гликирован|hba1c/u, service: /гликирован|hba1c/u },
  { id: 'lab_glucose', kind: 'lab', title: 'Глюкоза крови', text: /глюкоз(?!амин|отолер)/u, service: /глюкоз(?!амин|отолер)/u },
  {
    id: 'lab_biochem',
    kind: 'lab',
    title: 'Биохимия крови',
    text: /(?<!\p{L})(алт|аст|щф|ггтп?|билирубин\p{L}*|креатинин\p{L}*|мочевин\p{L}*|холестерин\p{L}*|хлвп|хлнп|липид\p{L}*|глюкоз\p{L}*|ферритин\p{L}*|амилаз\p{L}*|диастаз\p{L}*|витамин\p{L}*|вит д|вит\p{L}* д|коагулограм\p{L}*|гликирован\p{L}*|микроальбумин\p{L}*|гтт|пгтт|глюкозотолерантн\p{L}*|калий|кали[яю]|натри\p{L}*|биохими\p{L}*)(?!\p{L})/u,
    service: /биохими|холестерин|глюкоз|алт|аст|липид/u,
  },
  { id: 'lab_hormones', kind: 'lab', title: 'Гормоны', text: /(?<!\p{L})фсг(?!\p{L})|пролактин|эстрадиол|прогестерон|тестостерон|кортизол|альдостерон|(?<!\p{L})ренин|инсулин|(?<!\p{L})амг(?!\p{L})|антимюллер|дгэа|papp ?a|кальцитонин\p{L}*|паратгормон\p{L}*|(?<!\p{L})птг(?!\p{L})/u, service: /фсг|пролактин|эстрадиол|прогестерон|тестостерон|кортизол|альдостерон|ренин|инсулин|амг|кальцитонин|паратгормон/u },
  { id: 'lab_coag', kind: 'lab', title: 'Свёртываемость крови', text: /(?<!\p{L})(мно|ачтв|пти|протромбин\p{L}*|коагулограм\p{L}*|фибриноген\p{L}*|д ?димер\p{L}*)(?!\p{L})/u, service: /мно|ачтв|протромбин|коагулограм|фибриноген|димер/u },
  { id: 'lab_inflam', kind: 'lab', title: 'Маркеры воспаления', text: /(?<!\p{L})срб(?!\p{L})|с реактивн|ревмо\p{L}*|ревматоидн\p{L}* фактор|(?<!\p{L})асло?(?!\p{L})|прокальцитон|д димер/u, service: /срб|реактивн|ревмо|асл|прокальцитон|димер/u },
  // Хеликобактер раньше анализа кала: «кал на антиген H. pylori» — это тест на хеликобактер.
  { id: 'lab_hpylori', kind: 'lab', title: 'Тест на хеликобактер', text: /хеликобакт|h ?pylori|пилори|уреазн\p{L}* тест|дыхательн\p{L}* тест/u, service: /хеликобакт|pylori|пилори|уреазн|дыхательн/u },
  { id: 'lab_stool', kind: 'lab', title: 'Анализ кала', text: /(?<!\p{L})кал[аь]?(?!\p{L})|копрограм|яйц\p{L}* глист|(?<!\p{L})я г(?!\p{L})|соскоб|энтеробиоз|скрыт\p{L}* кров/u, service: /кал|копрограм|глист|соскоб|энтеробиоз/u },
  { id: 'lab_allergy', kind: 'lab', title: 'Аллергодиагностика (IgE)', text: /(?<!\p{L})ige(?!\p{L})|иммуноглобулин\p{L}* e(?!\p{L})|аллергопанел|аллергопроб/u, service: /ige|аллерг/u },
  { id: 'lab_tumor', kind: 'lab', title: 'Онкомаркеры', text: /онкомаркер|(?<!\p{L})(са|ca) ?(125|15 3|19 9)|(?<!\p{L})рэа(?!\p{L})|(?<!\p{L})he ?4(?!\d)|(?<!\p{L})пса(?!\p{L})/u, service: /онкомаркер|125|рэа|пса/u },
  { id: 'lab_sputum', kind: 'lab', title: 'Анализ мокроты', text: /мокрот/u, service: /мокрот/u },
  { id: 'lab_infect', kind: 'lab', title: 'Анализы на инфекции', text: /(?<!\p{L})(вич|rw|hbsag|hcv|hbv)(?!\p{L})|гепатит\p{L}* [bcвс]|сифилис|маркер\p{L}* гепатит/u, service: /вич|rw|hbsag|hcv|гепатит|сифилис/u },
  { id: 'lab_ifa', kind: 'lab', title: 'Анализ на паразитов (ИФА)', text: /(?<!\p{L})ифа(?!\p{L})|описторх|лямбл|токс[оа]кар|аскарид/u, service: /ифа|описторх|лямбл|паразит/u },
  { id: 'lab_flora', kind: 'lab', title: 'Мазок на флору', text: /мазок на флору|мазка на флору|(?<!\p{L})флор\p{L}*|(?<!\p{L})пцр(?!\p{L})|иппп/u, service: /флор|пцр|иппп/u },
  { id: 'lab_smear', kind: 'lab', title: 'Мазок', text: /мазок|мазка/u, service: /мазок|мазка/u },
  { id: 'lab_generic', kind: 'lab', title: 'Анализы', text: /анализ\p{L}*|сдать кровь|кровь на/u },
];

/** Повторный приём у того же врача. */
/** Явно повторный визит: «Повторный приём … с результатами анализов» — это визит, а не анализ. */
const FOLLOW_UP_STRONG = /повторн\p{L}* (прием|визит|осмотр|консультац)|повторно (к|у)(?!\p{L})|(?<!\p{L})явк\p{L}*|контрольн\p{L}* (осмотр|прием|визит)/u;
/** «с результатами УЗИ» после повторного визита — упоминание, а не назначение. */
const RESULTS_TAIL = /\s(с|по|после получения|после) результат\p{L}*.*$/u;
/** «Явка после ОАК через 10 дней» — визит, привязанный к анализу; сам анализ назначен отдельно. */
const AFTER_TAIL = /\sпосле\s+(?!того|еды|приема|приёма)\p{L}.*$/u;

/** Срок в названии шага не нужен: он показан отдельно. «БХС в течение недели.» → «БХС». */
export function stripDue(text: string): string {
  return text
    .replace(/\s*(?:,\s*)?(?:в течение|через|спустя|не позднее|в срок|до)\s+\S.*$/u, '')
    .replace(/[\s.;,:]+$/u, '')
    .trim();
}

/** «Контроль АД у себя дома» — не визит; «контроль у эндокринолога» — визит: решает специальность после «у». */
const CONTROL_AT = /(?<!\p{L})контрол\p{L}* (?:\p{L}+ ){0,3}у (?=\p{L})/u;
const FOLLOW_UP = /(?<!\p{L})повтор(?!\p{L}* курс|ить (прием|курс|лечени))\p{L}*|(?<!\p{L})актив\p{L}* на дом|контрольн\p{L}* (осмотр|прием|визит|явк)|явк\p{L}*|динамическ\p{L}* наблюден|контроль через|осмотр через|прийти через/u;
const CONSULT = /консультаци\p{L}*|направ\p{L}*|(?<!\p{L})актив\p{L}*|осмотр\p{L}*|прием\p{L}*|направлен\p{L}* к|к врачу/u;

/** Лекарства и дозы: такие строки не превращаем в шаги. */
const MEDICATION = /\d+\s*(мг|мкг|мл|ед|ме|таб|капс|кап)(?!\p{L})|принима\p{L}*|таблет\p{L}*|капсул\p{L}*|мазь|капли|раз в (день|сутки)|р\/д|инъекц\p{L}*|курсом/u;
const MEDICATION_EXTRA = /(?<!\p{L})по \d+([.,]\d+)?\s*(т|таб\p{L}*|капл\p{L}*|кап|доз\p{L}*|ед)(?!\p{L})|капл\p{L}*|по схеме|препарат\p{L}*|для снижени\p{L}*|для промывани\p{L}*|(?<!\p{L})(?!физио|лфк)\p{L}{3,}о?терапи\p{L}*|глюкозамин|(?<!\p{L})(в\/в|в\/м|п\/к|р\/д)(?!\p{L})|\d\s*%|(?<!\p{L})курс\p{L}* (антибиот|лечени|препарат|приема)/u;
const NEGATION = /не (требуется|показан\p{L}*|нужн\p{L}*|нужен|рекомендован\p{L}*|проводил\p{L}*|делать|сдавать|проводить|назначать|повторять|обязательн\p{L}*)|нет показаний|нет необходимости|нецелесообраз\p{L}*|воздерж\p{L}*|пока не|не надо|не исследовать|по требованию|по необходимости|рассмотреть вопрос|отменить|не проводить/u;
/** Отказ пациента, уже сделанное, страховочные фразы — не план. */
const REFUSAL = /отказал\p{L}*|отказывается|от \p{L}+.* отказ/u;
const ALREADY = /(?<!\p{L})(выполнен[аоы]?|проведен[аоы]?|сдан[аоы]?|получен[аоы]?)(?!\p{L})|в норме|без патологи|доступн\p{L}* (онлайн|в приложении)|результаты \p{L}+ будут|без (\p{L}+ )?изменени|ритм синус|заключени\p{L}* (прилага|приложен)|(?<!\p{L})чсс \d|(?<!\p{L})от \d{1,2}\.\d{1,2}|учитывая (данные|результат\p{L}*)|(?<!\p{L})по данным(?!\p{L})|(?<!\p{L})(осмотрен|консультирован)\p{L}*/u;
/** Значение с единицей: «Глюкоза 6,1 ммоль/л» — результат, а не назначение. */
const VALUE = /\d+([.,]\d+)?\s*(ммоль|мкмоль|нмоль|пмоль|г\/л|мг\/дл|ед\/л|ме\/л|мме\/л|мме|мкме\/мл|пг\/мл|нг\/мл|мм рт|уд\/мин|мкме|×?10)/u;
const ACTION = /сдать|пройти|сделать|выполнить|повтор|контрол|через|в течение|до \d|консульт|запис|явк|направ|провести|рекоменд/u;
/** Делается в другом месте: стационар, поликлиника по прикреплению. Клиника на это не записывает. */
const ELSEWHERE = /в стационар|госпитализ|по месту (прикреплен|жительств)/u;
const SAFETY_NET = /при ухудшени\p{L}*|(?<!\p{L})смп(?!\p{L})|(?<!\d)103(?!\d)|скор\p{L}* помощ|в экстренн\p{L}*/u;

/** Наблюдение без действия в клинике: «мониторинг АД дома» — не услуга. */
const SELF_CARE = /мониторинг|контролировать (ад|давлени|вес)|соблюдать|диета|режим|избегать|ограничить|отказ от/u;

/* ───────────── Сроки ───────────── */

const NUM_WORDS: Record<string, number> = {
  один: 1, одну: 1, одна: 1, два: 2, две: 2, пару: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10,
};

type Unit = 'day' | 'week' | 'month' | 'year';
const unitOf = (u: string): Unit | null =>
  /^(дн|день|дня|дней|сут)/.test(u) ? 'day' : /^нед/.test(u) ? 'week' : /^мес/.test(u) ? 'month' : /^(год|лет|г$)/.test(u) ? 'year' : null;

export function addTo(date: ISODate, n: number, unit: Unit): ISODate {
  const d = new Date(date + 'T00:00:00Z');
  if (unit === 'day') d.setUTCDate(d.getUTCDate() + n);
  else if (unit === 'week') d.setUTCDate(d.getUTCDate() + 7 * n);
  else {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + (unit === 'year' ? 12 * n : n));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
  }
  return d.toISOString().slice(0, 10) as ISODate;
}

const days = (n: number, unit: Unit) => (unit === 'day' ? n : unit === 'week' ? 7 * n : unit === 'month' ? 30 * n : 365 * n);
/** 31.02 не существует: Date.parse её пропускает, поэтому сверяем обратным преобразованием. */
const realDate = (iso: string) => { const d = new Date(`${iso}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso; };
const ru = (d: ISODate) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

/** Срок беременности на дату протокола, в днях: «Беременность 12 недель 5 дней». */
export function gestationDays(text: string): number | null {
  const t = text.toLowerCase().replace(/ё/g, 'е');
  const m = t.match(/(?:беременност\p{L}*|срок\p{L}*(?: беременности)?)\s*:?\s*(\d{1,2})\s*(?:[,.](\d))?\s*нед\p{L}*\.?(?:\s*(\d)\s*(?:дн|д\.|день|дня|дней))?/u);
  if (!m) return null;
  const w = Number(m[1]);
  const d = Number(m[3] ?? m[2] ?? 0);
  return w >= 4 && w <= 42 && d <= 6 ? w * 7 + d : null;
}

export interface Due {
  dueFrom: ISODate | null;
  dueTo: ISODate | null;
  reason: string;
  /** Окно по неделям беременности (для сверки «1-й/2-й скрининг»). */
  weeks?: [number, number];
}

const NO_DUE: Due = { dueFrom: null, dueTo: null, reason: 'Срок в протоколе не указан — выберите его.' };

/** Срок из фразы. Окно: ±10% от интервала, не меньше 3 дней, чтобы было из чего выбрать время. */
export function parseDue(text: string, base: ISODate, gaDays: number | null): Due {
  const t = text.toLowerCase().replace(/ё/g, 'е').replace(/(?<!\p{L})ч\s*[/.]\s*з\.?(?!\p{L})/gu, 'через');

  // «в 19-21,6 недель», «на сроке 30–32 нед.» — по сроку беременности
  const ga = t.match(/(?:в|на)\s+(?:сроке\s+)?(\d{1,2})(?:[,.](\d))?\s*[-–]\s*(\d{1,2})(?:[,.](\d))?\s*нед/u);
  if (ga) {
    const from = Number(ga[1]) * 7 + Number(ga[2] ?? 0);
    const to = Number(ga[3]) * 7 + Number(ga[4] ?? 0);
    const weeks: [number, number] = [Number(ga[1]), Number(ga[3])];
    if (gaDays === null) return { dueFrom: null, dueTo: null, reason: `«${ga[0].trim()}»: срок беременности в протоколе не найден — укажите даты.`, weeks };
    const dueFrom = addTo(base, from - gaDays, 'day');
    const dueTo = addTo(base, to - gaDays, 'day');
    const now = `${Math.floor(gaDays / 7)} нед. ${gaDays % 7} дн.`;
    // Прошедшее окно не сдвигаем: шаг сразу будет «просрочен», врач решит, нужен ли он.
    if (dueTo < base) return { dueFrom, dueTo, weeks, reason: `Окно «${ga[0].trim()}» уже прошло: на ${ru(base)} срок ${now}` };
    return { dueFrom: dueFrom < base ? base : dueFrom, dueTo, weeks, reason: `«${ga[0].trim()}» при сроке ${now} на ${ru(base)}` };
  }

  // «в 20 нед.» — одна неделя беременности: окно на эту неделю.
  const gw = t.match(/(?:в|на)\s+(?:сроке\s+)?(\d{1,2})\s*нед/u);
  if (gw && gaDays !== null) {
    const w = Number(gw[1]);
    const dueFrom = addTo(base, w * 7 - gaDays, 'day');
    const dueTo = addTo(base, w * 7 + 6 - gaDays, 'day');
    const now = `${Math.floor(gaDays / 7)} нед. ${gaDays % 7} дн.`;
    if (dueTo >= base) return { dueFrom: dueFrom < base ? base : dueFrom, dueTo, weeks: [w, w], reason: `«${gw[0].trim()}» при сроке ${now} на ${ru(base)}` };
  }

  // «до конца января», «к концу месяца» — последний день месяца. «До конца недели» не трогаем: неясно, какой недели.
  const eom = t.match(/(?:до|к)\s+концу?\s+(месяца|января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)/u);
  if (eom) {
    const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
    let y = Number(base.slice(0, 4));
    let m = eom[1] === 'месяца' ? Number(base.slice(5, 7)) : MONTHS.indexOf(eom[1]) + 1;
    if (m < Number(base.slice(5, 7))) y += 1;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const to = `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}` as ISODate;
    return { dueFrom: base, dueTo: to, reason: `«${eom[0].trim()}».` };
  }

  // «до 25.12.2026», «до 25.12»
  const until = t.match(/до\s+(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?/u);
  if (until) {
    const y = until[3] ? (until[3].length === 2 ? 2000 + Number(until[3]) : Number(until[3])) : Number(base.slice(0, 4));
    let to = `${y}-${until[2].padStart(2, '0')}-${until[1].padStart(2, '0')}` as ISODate;
    if (!until[3] && to < base) to = `${y + 1}${to.slice(4)}` as ISODate;
    if (realDate(to)) return { dueFrom: base, dueTo: to, reason: `«${until[0].trim()}».` };
  }

  // Дата без «до»: «УЗИ ОМТ 15.02.30», «22.01». Прошедшие даты — не срок (это упоминание сделанного).
  // «1.5 года» — не дата 01.05: после числа идёт единица срока.
  const date = t.match(/(?<![\d.,])(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?(?![\d,]|\.\d|\s*(?:нед|мес|год|лет|дн|сут))/u);
  if (date && Number(date[2]) >= 1 && Number(date[2]) <= 12) {
    const y = date[3] ? (date[3].length === 2 ? 2000 + Number(date[3]) : Number(date[3])) : Number(base.slice(0, 4));
    let to = `${y}-${date[2].padStart(2, '0')}-${date[1].padStart(2, '0')}` as ISODate;
    if (!date[3] && to < base) to = `${y + 1}${to.slice(4)}` as ISODate;
    if (realDate(to) && to >= base) return { dueFrom: base, dueTo: to, reason: `«${date[0]}».` };
  }

  // «сегодня», «завтра» (но не «сегодня-завтра» — это диапазон)
  if (/(?<!\p{L})сегодня(?![\s-]*завтра)/u.test(t)) return { dueFrom: base, dueTo: base, reason: '«сегодня».' };
  if (/(?<![\p{L}-])завтра(?!\p{L})/u.test(t) && !/сегодня/u.test(t)) return { dueFrom: addTo(base, 1, 'day'), dueTo: addTo(base, 1, 'day'), reason: '«завтра».' };

  // «через 48 часов»
  const hours = t.match(/через\s+(\d{1,3})\s*(?:час\p{L}*|ч)(?!\p{L})/u);
  if (hours) return windowFor(base, Math.max(1, Math.round(Number(hours[1]) / 24)), 'day', `«${hours[0]}»`);

  // «через 2-3 месяца», «через 6 мес», «через неделю», «через полгода», «в течение 10 дней»
  const half = t.match(/через\s+(полгода|пол года)/u);
  if (half) return windowFor(base, 26, 'week', `«${half[0]}»`);
  // «через 1,5 месяца», «через 2.5 недели», «через полторы недели» — переводим в недели или дни.
  const frac = t.match(/(через|спустя)\s+(?:(\d{1,2})[.,]5|(полтор\p{L}*))\s*(нед\p{L}*|мес\p{L}*|год\p{L}*)/u);
  if (frac) {
    const n = frac[3] ? 1.5 : Number(frac[2]) + 0.5;
    const u = frac[4];
    if (u.startsWith('нед')) return windowFor(base, Math.round(n * 7), 'day', `«${frac[0]}»`);
    if (u.startsWith('мес')) return windowFor(base, Math.round(n * 30.4), 'day', `«${frac[0]}»`);
    return windowFor(base, Math.round(n * 12), 'month', `«${frac[0]}»`);
  }
  const rx = /(через|в течение|спустя)\s+(\d{1,3}|[а-я]+)?\s*(?:[-–]\s*(\d{1,3})\s*)?(дн\p{L}*|день|дня|дней|сут\p{L}*|нед\p{L}*|мес\p{L}*|год\p{L}*|лет)/u;
  const m = t.match(rx);
  if (m) {
    const unit = unitOf(m[4]);
    const a = m[2] === undefined ? 1 : /^\d+$/.test(m[2]) ? Number(m[2]) : NUM_WORDS[m[2]];
    if (unit && a !== undefined && a > 0) {
      const b = m[3] ? Number(m[3]) : null;
      if (m[1] === 'в течение') return { dueFrom: base, dueTo: addTo(base, b ?? a, unit), reason: `«${m[0]}» от ${ru(base)}.` };
      if (b && b > a) return { dueFrom: addTo(base, a, unit), dueTo: addTo(base, b, unit), reason: `«${m[0]}» от ${ru(base)}.` };
      return windowFor(base, a, unit, `«${m[0]}»`);
    }
  }

  const yearly = t.match(/ежегодно|раз в год|через год/u);
  if (yearly) return windowFor(base, 1, 'year', `«${yearly[0]}»`);
  return NO_DUE;
}

function windowFor(base: ISODate, n: number, unit: Unit, said: string): Due {
  const center = addTo(base, n, unit);
  const tol = Math.max(3, Math.round(days(n, unit) * 0.1));
  const from = addTo(center, -tol, 'day');
  return { dueFrom: from < base ? base : from, dueTo: addTo(center, tol, 'day'), reason: `${said} от ${ru(base)}: ${ru(center)} ± ${tol} дн.` };
}

/* ───────────── Разбор текста ───────────── */

/** Разделы, где врач пишет, что делать дальше. Заключение и описание осмотра не берём. */
const PLAN_SECTION = /рекоменд|назначен|план|явк|повторн|контрол|дообследов|направлен|дальнейш/i;

/** Делит по запятым и «;» вне скобок, но не «21,6». */
function splitItems(sentence: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < sentence.length; i++) {
    const ch = sentence[i];
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    const sep = depth === 0 && (ch === ';' || (ch === ',' && !/\d/.test(sentence[i + 1] ?? '')));
    if (sep) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** Предложения и пункты списков. Точка с пробелом всегда режет: «мес. мусор» → отдельное предложение без смысла. */
export function sentences(text: string): string[] {
  // Строка, начатая со строчной буквы, — продолжение предыдущей («амилаза\nкрови»).
  const lines: string[] = [];
  const dictated = text
    // Диктовка: «точка», «запятая» словами.
    .replace(/\s+точка(?=\s|$)/giu, '.')
    .replace(/\s+запятая(?=\s|$)/giu, ',')
    // Род микроорганизма: «H. pylori», «E. coli» — не конец предложения. «38,5 °C. Актив…» — конец (дальше заглавная).
    .replace(/(?<!\p{L})([A-Z])\.\s+(?=[a-z]{3,})/gu, '$1.')
    // Перенос слова через строку: «Колоно-\nскопия».
    .replace(/(\p{L})-\s*\r?\n\s*(\p{Ll})/gu, '$1$2');
  for (const line of dictated.split(/\r?\n+/)) {
    const t = line.trim();
    if (lines.length && /^\p{Ll}/u.test(t) && !/[.;:]$/.test(lines[lines.length - 1])) lines[lines.length - 1] += ' ' + t;
    else if (t) lines.push(t);
  }
  return lines
    .join('\n')
    // Точка после сокращения («Конс. кардиолога», «д.ц.») — не конец предложения. Но «…5-7 д.ц. Мазок…» — конец.
    // Флага i нет: с ним \p{Lu} совпадает с любой буквой, поэтому регистр сокращений задан явно.
    .split(/\r?\n+|(?<=\.)(?<!(?<!\p{L})(?:[Кк]онс|[Кк]онсульт|[Пп]овт|[Гг]инек|[Нн]апр|[Бб]ак|ц|т\.е|см|р-н)\.)\s+|(?<=(?<!\p{L})ц\.)\s+(?=\p{Lu})|(?:^|\s)[-–•]\s*(?=\S)|(?<=:)\s+(?=[-–•])/u)
    .map((s) => s.replace(/^[-–•\s]+/u, '').replace(/^\d{1,2}[.)]\s+/u, '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 1);
}

/** Способ обследования в начале пункта — переносится на следующие пункты: «УЗИ ОБП, почек» → «УЗИ почек». */
const MODALITY = /^(узи|ультразвуков\p{L}* исследовани\p{L}*|кт|мрт|рентген\p{L}*|анализ\p{L}*(?: крови| мочи)?|консультаци\p{L}*|осмотр\p{L}*)\s/u;

interface RawItem {
  quote: string;
  norm: string;
  sentence: string;
}

/** «ОАК сдан, повторить через месяц»: «повторить» без предмета — повтор предыдущего пункта того же предложения. */
// «повторно ко мне через месяц», «повторно на приём» — это визит, а не повтор анализа: берём только глаголы повтора исследования.
const BARE_REPEAT = /^(повторить|повторно сдать|пересдать|повторно сделать|повторно пройти)(?!\p{L})(?!.*(?<!\p{L})(ко мне|прием|визит|осмотр|явк\p{L}*|консультац\p{L}*)(?!\p{L}))/u;

function itemsOf(text: string): RawItem[] {
  const out: RawItem[] = [];
  for (const sentence of sentences(text)) {
    let prevConcept: string | null = null;
    // «;» разделяет самостоятельные пункты: способ обследования через неё не переносим
    // («УЗДС вен; компрессионный трикотаж» — трикотаж не УЗИ).
    // «ОАК ОАМ» без запятой — два пункта.
    const spaced = sentence.replace(/(?<!\p{L})(оак|оам|экг|хгч|ттг|срб|узи обп)\s+(?=(оак|оам|экг|хгч|ттг|срб)(?!\p{L}))/giu, '$1, ');
    for (const part of spaced.split(/;(?![^(]*\))/u)) {
    let modality: string | null = null;
    // «узи обп+почек» — «+» делит пункты внутри предложения, способ обследования переносится.
    for (const quote of splitItems(part).flatMap((x) => x.split(/\s*\+\s*/u)).filter(Boolean).flatMap(splitAnd)) {
      let norm = normalize(quote);
      const head = norm.match(MODALITY);
      let shown = quote;
      if (head) modality = head[1];
      // Способ обследования не переносим на пункт со своим специалистом: «…, нужна консультация эндокринолога», «ЛОР по показаниям».
      else if (modality && !conceptOf(norm) && !specialtyIn(norm) && !FOLLOW_UP.test(norm) && !/кров|анализ|мазок|моч|кал/u.test(norm) && stripDue(norm).split(' ').length <= 4) {
        norm = `${modality} ${norm}`;
        // «почек» без начала пункта врачу непонятно — цитируем пункт целиком.
        shown = sentence;
      }
      const c = conceptOf(norm);
      if (!c && prevConcept && BARE_REPEAT.test(norm) && !specialtyIn(norm)) norm = `${prevConcept} ${norm}`;
      else if (c) prevConcept = norm.match(c.text)?.[0] ?? prevConcept;
      out.push({ quote: shown.replace(/[\s.;,]+$/u, ''), norm, sentence });
    }
    }
  }
  return out;
}

/** «ОАК и ОАМ», «ЭКГ и консультация кардиолога» — два пункта, если обе части что-то значат сами. */
function splitAnd(item: string): string[] {
  const parts = item.split(/\s+и\s+/u);
  if (parts.length < 2) return [item];
  const head = normalize(parts[0]).match(MODALITY)?.[1];
  const meaningful = (p: string, i: number) => {
    const bare = normalize(p);
    const n = i > 0 && head && !bare.match(MODALITY) ? `${head} ${bare}` : bare;
    return !!conceptOf(n) || !!specialtyIn(n) || FOLLOW_UP.test(n);
  };
  return parts.every(meaningful) ? parts : [item];
}

function conceptOf(norm: string): Concept | null {
  return CONCEPTS.find((c) => c.text.test(norm)) ?? null;
}

/**
 * Вид шага распознан точно (есть шаблон услуги, приём специалиста, повторный приём). Если такой услуги в прайсе нет,
 * подставлять «похожую по смыслу» нельзя: рентгенография лёгких — не денситометрия, даже если обе «рентгеновские».
 */
export function specificConcept(id: string): boolean {
  if (id.startsWith('consult:') || id === 'follow_up' || id === 'screening') return true;
  return !!CONCEPTS.find((c) => c.id === id)?.service;
}

/** Все специальности пункта, составные раньше простых: «сосудистого хирурга» — одна, а не две. */
function specialtiesIn(norm: string): string[] {
  const found: string[] = [];
  let rest = norm;
  for (const [re, gen] of SPECIALTIES) {
    const rx = new RegExp(`(?<!\\p{L})(?:${re})`, 'gu');
    if (rx.test(rest)) {
      found.push(gen);
      rest = rest.replace(rx, ' ');
    }
  }
  return found;
}

function specialtyIn(norm: string): string | null {
  for (const [re, gen] of SPECIALTIES) if (new RegExp(`(?<!\\p{L})(?:${re})`, 'u').test(norm)) return gen;
  return null;
}

/* ───────────── Сопоставление с услугами ───────────── */

/** Удалённые и выездные услуги не предлагаем, если врач не написал об этом прямо. */
const REMOTE = /онлайн|на дом|выезд|вызов|видео/u;
const NOT_REMOTE = /(?<!\p{L})не (на дом|онлайн|выезд|видео)/u;
const remoteCache = new WeakMap<Service[], Service[]>();
function remoteOnly(services: Service[]): Service[] {
  if (!remoteCache.has(services)) {
    const r = services.filter((s) => REMOTE.test(normalize(s.name)));
    remoteCache.set(r, r);
    remoteCache.set(services, r);
  }
  return remoteCache.get(services)!;
}

/**
 * Выбор среди нескольких подходящих услуг — только по словам врача: слово есть в названии одного варианта
 * и его нет в остальных («ФГДС с седацией», «ЭКГ с расшифровкой», «повторный»). Нет такого слова — не выбираем.
 */
function byEvidence(text: string, list: Service[]): Service | null {
  const tokens = (x: string) => normalize(x).replace(/(?<!\p{L})(одн\p{L}*|один)(?!\p{L})/gu, '1').split(' ');
  const words = (x: string) => new Set(tokens(x).filter((w) => (w.length >= 2 || /^\d$/u.test(w)) && !STOP.has(w)).map(stem));
  // «ФГДС без седации», «не нужна седация», «кроме биопсии»: слово под отрицанием — довод против варианта, а не за него.
  const said = new Set<string>();
  const denied = new Set<string>();
  const t = tokens(stripDue(text));
  for (let i = 0; i < t.length; i++) {
    const w = t[i];
    if ((w.length < 2 && !/^\d$/u.test(w)) || STOP.has(w)) continue;
    const neg = [t[i - 1], t[i - 2]].some((p) => p !== undefined && /^(без|не|нет|кроме|исключ\p{L}*)$/u.test(p)) || (t[i + 1] === 'не' && /^(нужн|треб|показ|обяз)/u.test(t[i + 2] ?? ''));
    (neg ? denied : said).add(stem(w));
  }
  const own = list.map((x) => words(x.name));
  const distinct = (o: Set<string>, i: number) => [...o].filter((w) => own.every((p, j) => j === i || !p.has(w)));
  // Вариант, отличие которого врач прямо отверг, выбывает. Если остался один — он и есть выбор врача.
  const alive = list.map((_, i) => !distinct(own[i], i).some((w) => denied.has(w)));
  const hits = own.map((o, i) => (alive[i] ? distinct(o, i).filter((w) => said.has(w)).length : -1));
  const best = Math.max(0, ...hits);
  if (best === 0) {
    const left = alive.flatMap((a, i) => (a ? [i] : []));
    return left.length === 1 && left.length < list.length ? list[left[0]] : null;
  }
  if (hits.filter((h) => h === best).length > 1) return null;
  return list[hits.indexOf(best)];
}

/**
 * Слоты уточнения, по которым услуги одного вида различаются: анатомия, материал, возбудитель, возрастная группа.
 * Совпадение вида исследования и одного слова — не доказательство: «МРТ коленного сустава» ≠ «МРТ головного мозга».
 */
const SLOT = /^(грудн|клетк|головн|мозг|сустав|колен|тазобедр|голеностоп|плеч|локт|кист|позвон|шейн|шеи|поясн|крестц|копчик|брюшн|полост|почеч|почк|почек|печен|желчн|щитов|паращит|таз|молочн|вен|артер|сосуд|аорт|нижн|верхн|конечн|пазух|нос|носа|ух|уш|сердц|легк|легоч|простат|предстат|мочев|надпоч|лимф|слюн|детск|сосудист|челюст|пластич|бца|стоп|бедр|голен|мягк|ткан|кож|придат|мошон|яичк|матк|яичн|плевр|средост|трахе|бронх|кишеч|желуд|пищев|поджел|селез|ногт|кров|моч|кал|мокрот|зев|глотк|уретр|цервик|влагал|флор|впч|цитол|гриб|бактер|микопл|хламид|уреапл|гонор|трихом|кандид|гельмин|глист|яйц|лямбл|скрыт|энтероб|[a-z])/u;
const DROP = /^(\d+|нед\p{L}*|дн\p{L}*|день|мес\p{L}*|год\p{L}*|час\p{L}*|h|орган\p{L}*)$/u;
/** Слова уточнения с учётом сокращений врача: «БЦА» — по первым буквам слов названия, «св.» — по началу слова, «н/к» — буквы подряд. */
function slots(text: string, name: string): { onlyText: string[]; onlyName: string[] } {
  const toks = (x: string) => {
    const raw = normalize(x).split(/[\s,]+/).filter(Boolean);
    const out: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      // Одиночные кириллические буквы подряд («н к» из «н/к») — одно сокращение.
      if (/^[а-я]$/u.test(raw[i]) && /^[а-я]$/u.test(raw[i + 1] ?? '')) {
        let j = i; let acc = '';
        while (/^[а-я]$/u.test(raw[j] ?? '')) acc += raw[j++];
        out.push(acc); i = j - 1; continue;
      }
      if ((raw[i].length > 1 || /^[a-z]$/u.test(raw[i])) && !STOP.has(raw[i]) && !DROP.test(raw[i])) out.push(raw[i]);
    }
    return out;
  };
  const t = toks(stripDue(text));
  const n = toks(name);
  const covered = new Set<number>();
  const onlyText: string[] = [];
  for (const w of t) {
    const hit = n.findIndex((x) => stem(x) === stem(w) || (w.length >= 2 && w.length < x.length && x.startsWith(w)));
    if (hit >= 0) { covered.add(hit); continue; }
    // Сокращение по первым буквам подряд идущих слов названия.
    let acr = -1;
    for (let i = 0; i + w.length <= n.length && acr < 0; i++) if (w.length >= 2 && n.slice(i, i + w.length).map((x) => x[0]).join('') === w) acr = i;
    if (acr >= 0) { for (let k = acr; k < acr + w.length; k++) covered.add(k); continue; }
    onlyText.push(w);
  }
  // Обратное: сокращение в названии услуги, а полностью — в тексте («ОГК» ↔ «грудной клетки» — через словарь сокращений).
  const onlyName = n.filter((x, i) => !covered.has(i) && !t.some((w) => stem(w) === stem(x)));
  return { onlyText, onlyName };
}
/**
 * Уточнения текста и услуги противоречат друг другу: разная анатомия, материал или возбудитель.
 * strict — для визуализации и приёмов: уточнение в названии, которого нет в тексте, тоже не угадываем («Рентген» ↔ «Рентген ОГК», «хирург» ↔ «детский хирург»).
 */
function conflicts(text: string, service: Service, strict: boolean): boolean {
  // «Пояснично-крестцовый отдел» — это позвоночник, даже если слово не написано.
  const t0 = /(шейн|поясн|крестц|грудн)\p{L}*\s+отдел/u.test(normalize(text)) ? `${text} позвоночника` : text;
  // ТРУЗИ — всегда предстательная железа.
  const implied = /(?<!\p{L})трузи(?!\p{L})/u.test(normalize(t0)) ? `${t0} предстательной железы простаты` : t0;
  const { onlyText, onlyName } = slots(implied, service.name);
  const nameSlot = onlyName.some((w) => SLOT.test(w));
  if (nameSlot && onlyText.some((w) => SLOT.test(w))) return true;
  // Строгая проверка — без пояснений в скобках: «Эхокардиография (ЭхоКГ, УЗИ сердца)» не требует слова «сердце» в тексте.
  if (strict && slots(implied, service.name.replace(/\([^)]*\)/gu, ' ')).onlyName.some((w) => SLOT.test(w))) return true;
  return mustDiffer(text, service.name);
}

/**
 * Уточнения, которые меняют услугу, даже если всё остальное совпало (найдено слепым набором-4):
 * детский приём ↔ взрослый, онлайн и на дому ↔ в клинике, с контрастом ↔ без, с ЦДК, антиген ↔ антитела.
 * Уточнение в тексте, которого нет в названии, — не та услуга. «Без …» в тексте при «… » в названии — тоже не та.
 */
const MUST: Array<[string, RegExp]> = [
  ['child', /^детск/u],
  ['remote', /^(онлайн|видео|дистанц|телемед)/u],
  ['home', /^(дом|дому|выезд\p{L}*|вызов\p{L}*)$/u],
  ['contrast', /^контраст/u],
  ['doppler', /^(цдк|доппл|уздг|узд?с)/u],
  ['antigen', /^антиген/u],
  ['antibody', /^антител/u],
  ['sedation', /^(седац|наркоз)/u],
];
const mustTag = (w: string) => MUST.find(([, re]) => re.test(w))?.[0];
function mustDiffer(text: string, name: string): boolean {
  const t = normalize(stripDue(text));
  const n = normalize(name);
  const words = (x: string) => x.split(/[\s,]+/).map(mustTag).filter(Boolean) as string[];
  const negated = new Set(
    [...t.matchAll(/(?<!\p{L})(?:без|не)\s+(\p{L}+)/gu), ...t.matchAll(/(\p{L}+)\s+(?:не|нет)\s+(?:нужн|треб|показ|обяз|надо)/gu)]
      .map((m) => mustTag(m[1]))
      .filter(Boolean) as string[],
  );
  // «КТ … без контраста» в названии — отрицание: такая услуга не подходит к «КТ с контрастом».
  const negName = new Set([...n.matchAll(/(?<!\p{L})(?:без|не)\s+(\p{L}+)/gu)].map((m) => mustTag(m[1])).filter(Boolean) as string[]);
  const inName = new Set(words(n).filter((w) => !negName.has(w)));
  const inText = words(t).filter((w) => !negated.has(w));
  return inText.some((w) => !inName.has(w)) || [...negated].some((w) => inName.has(w)) || [...negName].some((w) => inText.includes(w));
}

/** Показатель из текста есть в названии услуги, или услуга — общая биохимическая панель. «Калий» ≠ «Глюкоза крови». */
function analyteIn(text: string, name: string, concept: Concept): boolean {
  const n = normalize(name);
  if (/биохими|панел|профил/u.test(n)) return true;
  const re = new RegExp(concept.text.source, 'gu');
  const said = [...text.matchAll(re)].map((m) => m[0]);
  if (!said.length) return true;
  const ALIAS: Record<string, RegExp> = { кал: /кали|электролит|(?<!\p{L})k(?!\p{L})/u, нат: /натри|электролит|(?<!\p{L})na(?!\p{L})/u, вит: /витамин|(?<!\p{L})d(?!\p{L})|25/u, хлв: /хлвп|липид|холестер/u, хлн: /хлнп|липид|холестер/u, лип: /липид|холестер/u, хол: /холестер|липид/u, гтт: /гтт|толерант/u, пгт: /гтт|толерант/u };
  return said.some((w) => (ALIAS[w.slice(0, 3)] ?? new RegExp(w.slice(0, Math.min(5, w.length)), 'u')).test(n));
}

type Picked = { match: ServiceMatch | null; reason?: string; alternatives?: StepDraft['alternatives'] };
type PickItem = { norm: string; specialty?: string | null; concept?: Concept | null; weeks?: [number, number] };

/**
 * Конкретные показатели анализов. Если врач назвал показатель, а в прайсе есть отдельная услуга на него, выбираем её,
 * а не общую панель. Панель («Биохимия базовая») подходит только для показателей, которые в неё входят.
 * Услуга, в названии которой другой показатель, не подходит («СА-125» ≠ «ПСА», «ферритин» ≠ «липидный профиль»).
 */
const ANALYTES: Array<{ id: string; text: RegExp; service: RegExp; panel: boolean }> = [
  { id: 'ferritin', text: /ферритин/u, service: /ферритин/u, panel: false },
  { id: 'iron', text: /сывороточн\p{L}* желез|желез[оа] сыворот|(?<!\p{L})железо(?!\p{L})/u, service: /(?<!\p{L})желез[оа](?!\p{L})/u, panel: false },
  { id: 'vitd', text: /витамин\p{L}* ?(d|д)(?!\p{L})|(?<!\p{L})вит\p{L}* (d|д)(?!\p{L})|25 ?(oh|он)/u, service: /витамин\p{L}* ?(d|д)(?!\p{L})|25 ?(oh|он)/u, panel: false },
  { id: 'atpo', text: /(?<!\p{L})тпо(?!\p{L})|тиреопероксидаз/u, service: /(?<!\p{L})тпо(?!\p{L})|тиреопероксид/u, panel: false },
  { id: 'ca125', text: /(?<!\p{L})(са|ca) ?125/u, service: /125/u, panel: false },
  { id: 'psa', text: /(?<!\p{L})пса(?!\p{L})|простатспециф/u, service: /(?<!\p{L})пса(?!\p{L})|простатспециф/u, panel: false },
  { id: 'cea', text: /(?<!\p{L})рэа(?!\p{L})/u, service: /(?<!\p{L})рэа(?!\p{L})/u, panel: false },
  { id: 'ddimer', text: /д ?димер/u, service: /д ?димер/u, panel: false },
  { id: 'inr', text: /(?<!\p{L})мно(?!\p{L})/u, service: /(?<!\p{L})мно(?!\p{L})|протромбин/u, panel: false },
  { id: 'coag', text: /коагулограм/u, service: /коагулограм|гемостаз/u, panel: false },
  { id: 'lipids', text: /липид|(?<!\p{L})хлвп|(?<!\p{L})хлнп|холестерин\p{L}* и фракц/u, service: /липид/u, panel: false },
  { id: 'crp', text: /(?<!\p{L})срб(?!\p{L})|с ?реактивн/u, service: /(?<!\p{L})срб(?!\p{L})|реактивн/u, panel: false },
  { id: 'hba1c', text: /гликирован|hba1c/u, service: /гликирован|hba1c/u, panel: false },
  { id: 'amylase', text: /амилаз|диастаз/u, service: /амилаз|диастаз/u, panel: false },
  { id: 'glucose', text: /глюкоз(?!амин|отолер)|сахар\p{L}* крови/u, service: /глюкоз(?!амин|отолер)/u, panel: true },
  { id: 'creatinine', text: /креатинин/u, service: /креатинин/u, panel: true },
  { id: 'urea', text: /мочевин/u, service: /мочевин/u, panel: true },
  { id: 'alt', text: /(?<!\p{L})алт(?!\p{L})/u, service: /(?<!\p{L})алт(?!\p{L})/u, panel: true },
  { id: 'ast', text: /(?<!\p{L})аст(?!\p{L})/u, service: /(?<!\p{L})аст(?!\p{L})/u, panel: true },
  { id: 'bilirubin', text: /билирубин/u, service: /билирубин/u, panel: true },
  { id: 'protein', text: /общ\p{L}* бел[ок]/u, service: /общ\p{L}* бел[ок]/u, panel: true },
  { id: 'cholesterol', text: /холестерин(?!\p{L}* и фракц)/u, service: /холестерин/u, panel: true },
];
const PANEL_NAME = /биохими|панел/u;
const analytesIn = (norm: string) => ANALYTES.filter((a) => a.text.test(norm));

/** Причина, по которой лабораторная услуга не подходит к названным показателям, или null. */
function analyteGuard(norm: string, serviceName: string): string | null {
  const said = analytesIn(norm);
  if (!said.length) return null;
  const n = normalize(serviceName);
  if (PANEL_NAME.test(n)) {
    const outside = said.filter((a) => !a.panel);
    return outside.length ? `общая панель, а нужен отдельный анализ (${outside.map((a) => a.id).join(', ')}).` : null;
  }
  const named = ANALYTES.filter((a) => a.service.test(n));
  return named.length && !named.some((a) => said.includes(a)) ? 'другой показатель.' : null;
}

/**
 * Проверки совместимости услуги с текстом рекомендации — одни для движка, памяти выбора врача и семантического поиска.
 * strict — уточнение в названии услуги, которого нет в тексте, тоже считаем несовпадением.
 */
export function serviceGuard(text: string, service: Service, strict: boolean): string | null {
  const t = normalize(text);
  if (mustDiffer(t, service.name)) return 'уточнение не совпадает (детский или взрослый, онлайн или очно, контраст, седация, антиген или антитела).';
  if (conflicts(t, service, strict)) return 'другая анатомия, материал или возбудитель.';
  return analyteGuard(t, service.name);
}

/** Последний рубеж для любого пути подбора: услугу с другим обязательным уточнением не выбираем, а показываем врачу. */
function pickService(item: PickItem, services: Service[]): Picked {
  // Врач назвал один конкретный показатель, и в прайсе есть отдельная услуга на него — выбираем её раньше панели.
  if (item.concept?.kind === 'lab') {
    const said = analytesIn(item.norm);
    if (said.length === 1) {
      const own = services.filter((s) => s.online !== false && !REMOTE.test(normalize(s.name)) && !PANEL_NAME.test(normalize(s.name)) && said[0].service.test(normalize(s.name)) && !mustDiffer(item.norm, s.name));
      const asM = (s: Service, confidence: number): ServiceMatch => ({ serviceId: s.id, serviceName: s.name, branchId: s.branchId, confidence, method: 'rules' });
      if (own.length === 1) return { match: asM(own[0], 0.9) };
      if (own.length > 1) {
        const chosen = byEvidence(item.norm, own);
        if (chosen) return { match: asM(chosen, 0.85) };
        return { match: null, alternatives: own.slice(0, 5).map((s) => ({ serviceId: s.id, serviceName: s.name })), reason: `Подходит несколько услуг — выберите: ${own.slice(0, 3).map((s) => `«${s.name}»`).join(', ')}.` };
      }
    }
  }
  const picked = pickServiceInner(item, services);
  if (!picked.match) return picked;
  const svc = services.find((x) => x.id === picked.match!.serviceId);
  if (!svc) return picked;
  const wrongAnalyte = item.concept?.kind === 'lab' ? analyteGuard(item.norm, svc.name) : null;
  if ((item.concept?.id === 'lab_biochem' && !analyteIn(item.norm, svc.name, item.concept)) || wrongAnalyte) {
    return { match: null, alternatives: [{ serviceId: svc.id, serviceName: svc.name }], reason: `Проверьте услугу: «${svc.name}» — ${wrongAnalyte ?? 'другой показатель.'}` };
  }
  if (!mustDiffer(item.norm, svc.name)) return picked;
  return { match: null, alternatives: [{ serviceId: svc.id, serviceName: svc.name }], reason: `Проверьте услугу: в прайсе «${svc.name}» — уточнение не совпадает с рекомендацией.` };
}

function pickServiceInner(item: PickItem, services: Service[]): Picked {
  const allowRemote = REMOTE.test(item.norm) && !NOT_REMOTE.test(item.norm);
  // Врач прямо написал «онлайн» или «на дом» — сначала ищем среди таких услуг того же вида: «на дом» — выезд, «онлайн» — видео.
  if (allowRemote && services !== remoteOnly(services)) {
    const home = /на дом|выезд|вызов/u.test(item.norm);
    const kind = remoteOnly(services).filter((x) => /на дом|выезд|вызов/u.test(normalize(x.name)) === home);
    remoteCache.set(kind, kind); // список уже только из удалённых услуг: повторно не фильтруем
    const remote = kind.length ? pickService(item, kind) : { match: null };
    if (remote.match) return remote;
  }
  const pool = services.filter((s) => s.online !== false && (allowRemote || !REMOTE.test(normalize(s.name))));
  const asMatch = (s: Service, confidence: number, method: ServiceMatch['method']): ServiceMatch => ({
    serviceId: s.id,
    serviceName: s.name,
    branchId: s.branchId,
    confidence: Math.round(confidence * 100) / 100,
    method,
  });
  if (pool.length === 0) return { match: null, reason: 'В филиале нет услуг для онлайн-записи.' };
  // Неоднозначно — услугу не выбираем сами: врач выбирает из вариантов, иначе пациент запишется через администратора.
  const ambiguous = (list: Service[]): Picked => {
    // Без уточнения в тексте («ФГДС» при «с седацией» и «без седации») выбирает врач; его выбор запоминает память врача.
    // Один кандидат — не «несколько услуг», а проверка уточнения.
    if (list.length === 1) return check(list[0]);
    return ambiguousList(list);
  };
  const ambiguousList = (list: Service[]) => ({
    match: null,
    alternatives: list.slice(0, 5).map((s) => ({ serviceId: s.id, serviceName: s.name })),
    reason: `Подходит несколько услуг — выберите: ${list.slice(0, 3).map((s) => `«${s.name}»`).join(', ')}.`,
  });

  // Единственный кандидат с другим уточнением — не выбираем, а показываем врачу для проверки.
  const check = (s: Service) => ({ match: null, alternatives: [{ serviceId: s.id, serviceName: s.name }], reason: `Проверьте услугу: в прайсе «${s.name}» — уточнение не совпадает с рекомендацией.` });

  // 1. Название услуги целиком есть в тексте (или наоборот).
  const exact = pool.filter((s) => {
    const n = normalize(s.name);
    return n.length >= 3 && (item.norm === n || (n.split(' ').length >= 2 && item.norm.includes(n)));
  });
  if (exact.length === 1) {
    // «УЗИ почек» при «УЗИ почек» и «УЗИ почек экспертного класса» — варианты одного: выбираем только по словам врача.
    const n = normalize(exact[0].name);
    const variants = pool.filter((x) => x !== exact[0] && normalize(x.name).includes(n));
    if (variants.length === 0) return { match: asMatch(exact[0], 0.98, 'exact') };
    const chosen = byEvidence(item.norm, [exact[0], ...variants]);
    return chosen ? { match: asMatch(chosen, 0.9, 'rules') } : ambiguous([exact[0], ...variants]);
  }

  // 2. Консультация специалиста.
  if (item.specialty) {
    const re = SPECIALTIES.find(([, gen]) => gen === item.specialty)![0];
    const spec = pool.filter((s) => new RegExp(`(?<!\\p{L})(?:${re})`, 'u').test(normalize(s.name)));
    if (spec.length === 0) return { match: null, reason: `Приёма ${item.specialty} нет в прайсе филиала.` };
    // «Консультация» и «приём» равноценны; при нескольких — ближе по словам к тексту.
    if (spec.length === 1) return conflicts(item.norm, spec[0], true) ? check(spec[0]) : { match: asMatch(spec[0], 0.9, 'rules') };
    const chosen = byEvidence(item.norm, spec);
    if (chosen && !conflicts(item.norm, chosen, true)) return { match: asMatch(chosen, 0.85, 'rules') };
    return ambiguous(spec);
  }

  // 3. Концепт словаря.
  const c = item.concept;
  if (c?.service) {
    let found = pool.filter((s) => c.service!.test(normalize(s.name)));
    // «ВПЧ высокого риска, 14 типов» — не «ВПЧ 16, 18»: разные исследования.
    if (c.id === 'lab_hpv' && /\d+ тип|вкр|высок\p{L}* (канцероген|онкоген)|генотип/u.test(item.norm) && !/(?<!\d)16(?!\d)/u.test(item.norm))
      found = found.filter((s) => !/(?<!\d)(16|18)(?!\d)/u.test(normalize(s.name)));
    // Скрининги различаются по сроку: «1 скрининг» — 11–14 нед., второй — 18–22, третий — 30–34.
    const said = item.norm.match(/(?<!\p{L})(1|2|3|перв\p{L}*|втор\p{L}*|трет\p{L}*)\s*(?:й\s*)?(?:\p{L}+\s+)?скрининг/u)?.[1];
    const saidN = said ? (/^(1|перв)/u.test(said) ? 1 : /^(2|втор)/u.test(said) ? 2 : 3) : null;
    if (c.id === 'screening' && (item.weeks || saidN)) {
      const need = saidN ?? (item.weeks![0] >= 28 ? 3 : item.weeks![0] >= 17 ? 2 : 1);
      const ordinal = (n: string) => Number(n.match(/(\d)\s*(?:й\s*)?скрининг|скрининг\D*(\d)/u)?.slice(1).find(Boolean) ?? NaN);
      const right = found.filter((s) => ordinal(normalize(s.name)) === need || Number.isNaN(ordinal(normalize(s.name))));
      if (right.length === 0 && found.length > 0) {
        return { match: null, reason: `Нужен ${need}-й скрининг${item.weeks ? ` (${item.weeks[0]}–${item.weeks[1]} нед.)` : ''}, а в прайсе только «${found.map((s) => s.name).join('», «')}».` };
      }
      found = right;
    }
    const strict = c.kind === 'diagnostic';
    if (found.length === 1) return conflicts(item.norm, found[0], strict) ? check(found[0]) : { match: asMatch(found[0], 0.9, 'rules') };
    if (found.length > 1) {
      const chosen = byEvidence(item.norm, found);
      if (chosen && !conflicts(item.norm, chosen, strict)) return { match: asMatch(chosen, 0.85, 'rules') };
      // Варианты врачу — без явно противоречащих тексту (другая анатомия или материал).
      const fit = found.filter((x) => !conflicts(item.norm, x, false));
      return ambiguous(fit.length ? fit : found);
    }
  }

  // Тип распознан, но такой услуги нет: нечёткий поиск дал бы ложное совпадение («анализ крови на ТТГ» ≈ «ОАК»).
  if (c?.service) return { match: null, reason: 'Такой услуги нет в прайсе филиала — пациент запишется через администратора.' };

  // 4. Нечёткое сравнение по основам слов (опечатки в прайсе: «Узи почее»).
  const fuzzy = pool.map((s) => ({ s, score: similarity(item.norm, s.name) })).sort((a, b) => b.score - a.score);
  // Два похожих варианта («УЗИ простаты» и «ТРУЗИ простаты») — выбор только по словам врача.
  const close = fuzzy.filter((x) => x.score >= 0.5 && fuzzy[0].score - x.score < 0.15);
  if (fuzzy[0] && fuzzy[0].score >= 0.6 && close.length > 1) {
    const chosen = byEvidence(item.norm, close.map((x) => x.s));
    return chosen ? { match: asMatch(chosen, 0.75, 'fuzzy') } : ambiguous(close.map((x) => x.s));
  }
  // Одно общее слово — не доказательство («массаж» ≠ «массаж спины»): нужно два общих слова или название из одного слова.
  const common = (a: string, b: string) => [...stems(a)].filter((w) => stems(b).has(w)).length;
  if (fuzzy[0] && fuzzy[0].score >= 0.6 && (common(item.norm, fuzzy[0].s.name) >= 2 || stems(fuzzy[0].s.name).size === 1) && (fuzzy.length === 1 || fuzzy[0].score - fuzzy[1].score >= 0.1)) {
    return conflicts(item.norm, fuzzy[0].s, false) ? check(fuzzy[0].s) : { match: asMatch(fuzzy[0].s, Math.min(0.85, fuzzy[0].score), 'fuzzy') };
  }
  return { match: null, reason: 'Такой услуги нет в прайсе филиала — пациент запишется через администратора.' };
}

/* ───────────── Главная функция ───────────── */

export function extractSteps(sections: ProtocolSection[], ctx: ExtractContext): StepDraft[] {
  return analyzeSteps(sections, ctx).steps;
}

export function analyzeSteps(sections: ProtocolSection[], ctx: ExtractContext): StepAnalysis {
  const allText = sections.flatMap((s) => s.fields.map((f) => `${f.label} ${f.value}`)).join('\n');
  const gaDays = gestationDays(allText);
  const services = ctx.services;
  const out: StepDraft[] = [];
  const seen = new Set<string>();
  /** Анализы без услуги в прайсе одного предложения собираем в один шаг, а не в десяток. */
  const pendingLabs = new Map<string, { quotes: string[]; sentence: string; condition?: string }>();
  const skipped: SkippedFragment[] = [];
  /** Условие текущего пункта (слой статуса, context.ts): переносится на все шаги пункта. */
  let condition: string | undefined;

  const push = (d: StepDraft) => {
    if (condition) d = { ...d, condition };
    const key = `${d.concept}:${d.match?.serviceId ?? d.title.toLowerCase()}:${d.dueTo ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(d);
  };
  /** Пропущенный пункт, похожий на действие, — в список «не стало шагом» с причиной. */
  const skip = (quote: string, norm: string, status: SkippedFragment['status'], reason: string, trigger?: string) => {
    if (!(conceptOf(norm) || specialtyIn(norm) || FOLLOW_UP.test(norm))) return;
    if (skipped.some((x) => x.quote === quote)) return;
    skipped.push({ quote, status, reason, ...(trigger ? { trigger } : {}) });
  };

  for (const sec of sections) {
    for (const f of sec.fields) {
      const value = (f.value ?? '').trim();
      if (!value || f.type === 'mkb' || f.type === 'numbers') continue;
      const where = `${sec.title} ${f.label}`;
      if (!PLAN_SECTION.test(where)) continue;

      // Поле-выбор «Явка: через месяц» — повторный приём.
      const labelFollowUp = /явк|повторн|контрол/i.test(f.label) && !conceptOf(normalize(value).replace(RESULTS_TAIL, '')) && !specialtyIn(normalize(value));
      const items = labelFollowUp ? [{ quote: value, norm: `повторный прием ${normalize(value)}`, sentence: value }] : itemsOf(value);

      const perSentence = new Map<string, number>();
      for (const it of items) perSentence.set(it.sentence, (perSentence.get(it.sentence) ?? 0) + 1);
      for (const it of items) {
        let n = it.norm;
        const sn = normalize(it.sentence);
        // Отрицание всего предложения гасит его, только если пункт в нём один: «Отказ от ОАК, ОАМ сдать» — ОАМ остаётся.
        const raw = it.quote.toLowerCase().replace(/ё/g, 'е');
        // Исходную строку проверяем только в своей части до «;»: цитата может охватывать соседний пункт с лекарством.
        const key = n.split(' ').find((w) => w.length >= 3) ?? n;
        const rawPart = raw.split(';').find((p) => normalize(p).includes(key)) ?? raw;
        condition = undefined;
        // «повторить через месяц на фоне приёма препаратов железа»: фон лечения — контекст, а не назначение препарата.
        const BACKGROUND = /на фоне (приема|приёма|терапии|лечения|приема препаратов)[^,;.]*/gu;
        const nMed = n.replace(BACKGROUND, ' '), rawMed = rawPart.replace(BACKGROUND, ' ');
        if (MEDICATION.test(nMed) || MEDICATION_EXTRA.test(nMed) || MEDICATION_EXTRA.test(rawMed)) continue;
        if (VALUE.test(rawPart)) {
          skip(it.quote, n, 'finding', 'Не стало шагом: это результат с числовым значением, а не назначение.');
          continue;
        }
        // Статус действия: отменено, выполнено, анамнез, отрицание, отказ, предмет условия — не шаг; условие — условный шаг.
        const st = assessAction(it.sentence, it.quote);
        if (st.status === 'conditional') {
          condition = st.trigger;
          // Предмет условия не определяет тип шага: «При выявлении ВПЧ — консультация онкогинеколога» — консультация, а не анализ.
          const at = st.trigger ? it.quote.toLowerCase().indexOf(st.trigger.toLowerCase()) : -1;
          if (at >= 0) {
            const core = normalize(it.quote.slice(0, at) + ' ' + it.quote.slice(at + st.trigger!.length));
            if (/\p{L}{2,}/u.test(core) && (conceptOf(core) || specialtyIn(core) || FOLLOW_UP.test(core))) n = core;
          }
        }
        else if (st.status !== 'active') {
          skip(it.quote, n, st.status, st.reason, st.trigger);
          continue;
        }
        // «МРТ (контрастирование не требуется)», «ФГДС — седация не нужна»: отрицание касается уточнения, если в нём есть своё слово.
        const tail = raw.match(/\(([^)]*)\)|\s[—–-]\s(.*)$/u);
        const tailText = tail ? normalize(tail[1] ?? tail[2] ?? '') : '';
        const qualifierOnly = !!tail && NEGATION.test(tailText) && /\p{L}{5,}/u.test(tailText.replace(new RegExp(NEGATION.source, 'gu'), ' ').replace(/(?<!\p{L})(не|нет|без)(?!\p{L})/gu, ' '));
        const negBody = qualifierOnly ? normalize(raw.replace(tail![0], ' ')) : n;
        if (NEGATION.test(negBody) || (!qualifierOnly && perSentence.get(it.sentence) === 1 && NEGATION.test(sn))) {
          const opt = /по (требованию|необходимости)|рассмотреть вопрос|пока не/u.test(negBody + ' ' + sn);
          skip(it.quote, n, opt ? 'optional' : 'negated', opt ? 'Не стало шагом: «по необходимости» или «рассмотреть» — решение о записи не принято.' : 'Не стало шагом: врач указал, что не нужно.');
          continue;
        }
        // «ЭКГ: синусовая тахикардия», «Кардиолог: противопоказаний нет», «ОАК 28.12: гемоглобин 128» — находка, а не назначение.
        const colon = it.quote.match(/^([^:]{1,30}):\s*(.+)$/u);
        if (colon) {
          const after = normalize(colon[2]);
          if (!ACTION.test(after) && (/(?<![\p{L}\d])\d+([.,]\d+)?(?![\p{L}\d])/u.test(after) || (!conceptOf(after) && !specialtyIn(after)))) {
            skip(it.quote, normalize(colon[1]), 'finding', 'Не стало шагом: это находка или результат («…: …»), а не назначение.');
            continue;
          }
        }
        // «ОАК сдан — повторить через месяц»: отметка о сделанном, но действие — повтор.
        const repeatAfterDone = /(?<!\p{L})(повтор\p{L}*|пересдать)(?!\p{L})/u.test(n);
        if (REFUSAL.test(n) || (ALREADY.test(n) && !repeatAfterDone) || SAFETY_NET.test(n) || ELSEWHERE.test(n) || (perSentence.get(it.sentence) === 1 && (REFUSAL.test(sn) || SAFETY_NET.test(sn)))) {
          const [status, reason]: [SkippedFragment['status'], string] = REFUSAL.test(n) || REFUSAL.test(sn)
            ? ['refused', 'Не стало шагом: отказ пациента.']
            : ALREADY.test(n) ? ['completed', 'Не стало шагом: уже выполнено или это результат.']
            : ELSEWHERE.test(n) ? ['elsewhere', 'Не стало шагом: делается в другом учреждении (стационар, поликлиника по прикреплению).']
            : ['safety_net', 'Не стало шагом: «при ухудшении — скорая помощь» — инструкция пациенту, а не запись.'];
          skip(it.quote, n, status, reason);
          continue;
        }
        const due = parseDue(it.quote, ctx.date, gaDays);
        // Срок из предложения переносим на все его пункты («ОАК, ОАМ через 2 недели»),
        // кроме окна по неделям беременности: оно относится к своему пункту («…, УЗИ скрининг в 19–21 нед.»).
        // «…; Rg ОГК — всё до 20.01» — врач сам распространил срок на весь перечень.
        const parts = it.sentence.split(';');
        const mine = Math.max(0, parts.findIndex((p) => p.includes(it.quote)));
        const all = parts.findIndex((p) => /(?<!\p{L})вс[её](?!\p{L})/u.test(p));
        const part = all >= mine ? parts.slice(0, all + 1).join(";") : parts[mine] ?? it.sentence;
        const whole = parseDue(part, ctx.date, gaDays);
        const sentenceDue = due.dueTo || due.weeks ? due : whole.weeks ? { dueFrom: null, dueTo: null, reason: 'Срок в протоколе не указан — выберите его.' } : whole;
        // Короткий пункт из одной специальности («Кардиолог.», «к эндокринологу», «Педиатр на дом») — тоже направление.
        const short = stripDue(n).split(' ').length <= 4 && !conceptOf(n) && !/(рекомендац|назначени|согласова|осмотрен|консультирова|противопоказан|лечени|терапи|заключени|соблюд)\p{L}*/u.test(n);
        const specialty = CONSULT.test(n) || FOLLOW_UP.test(n) || CONTROL_AT.test(n) || short ? specialtyIn(n) : null;
        const followUp = FOLLOW_UP_STRONG.test(n);
        // «По результатам ОАК — повторный приём»: анализ здесь повод визита, а не назначение.
        const concept = conceptOf(followUp ? n.replace(RESULTS_TAIL, '').replace(AFTER_TAIL, '').replace(/^(по|с|после получения|после) результат\p{L}*(?: \p{L}+){0,6}? (?=(повторн|контрольн|явк))/u, '') : n);

        const own = specialtyIn(normalize(ctx.title)) ?? specialtyIn(normalize(ctx.specialty ?? ''));
        if (specialty && specialty === own) {
          // «Осмотр кардиолога» в протоколе кардиолога — повторный приём у своей специальности.
          const picked = pickService({ norm: n, specialty }, services);
          push({
            kind: 'follow_up',
            concept: 'follow_up',
            quote: it.quote,
            title: `Повторный приём ${specialty}`,
            ...dueFields(sentenceDue),
            match: picked.match,
            noMatchReason: picked.reason,
            alternatives: picked.alternatives,
          });
          continue;
        }
        if (specialty) {
          // «Конс. ортодонта и хирурга-стоматолога» — две консультации.
          const all = specialtiesIn(n).filter((x) => x !== own);
          for (const sp of all.length > 1 ? all : [specialty]) {
          const picked = pickService({ norm: all.length > 1 ? `консультация ${sp}` : n, specialty: sp }, services);
          push({
            kind: 'specialist',
            concept: `consult:${sp}`,
            quote: it.quote,
            title: `Консультация ${sp}`,
            ...dueFields(sentenceDue),
            match: picked.match,
            noMatchReason: picked.reason,
            alternatives: picked.alternatives,
          });
          }
          continue;
        }
        if (concept) {
          if (SELF_CARE.test(n) && !/(?<!\p{L})(узи|кт|мрт|экг)(?!\p{L})/u.test(n)) {
            skip(it.quote, n, 'self_care', 'Не стало шагом: самоконтроль или режим, запись не нужна.');
            continue;
          }
          const picked = pickService({ norm: n, concept, weeks: sentenceDue.weeks }, services);
          if (!picked.match && concept.kind === 'lab' && !picked.alternatives?.length) {
            const g = pendingLabs.get(it.sentence) ?? { quotes: [], sentence: it.sentence, condition };
            g.quotes.push(it.quote);
            pendingLabs.set(it.sentence, g);
            continue;
          }
          push({
            kind: concept.kind,
            concept: concept.id,
            quote: it.quote,
            title: concept.id === 'screening' && sentenceDue.weeks ? `Скрининговое УЗИ (${sentenceDue.weeks[0]}–${sentenceDue.weeks[1]} нед.)` : concept.title,
            ...dueFields(sentenceDue),
            match: picked.match,
            noMatchReason: picked.reason,
            alternatives: picked.alternatives,
          });
          continue;
        }
        if (followUp || FOLLOW_UP.test(n)) {
          // Повторный приём — у специалиста этого протокола.
          // Тип приёма из протокола важнее специальности врача в MyDoc: врач может вести приём другого профиля.
          const spec = specialtyIn(normalize(ctx.title)) ?? specialtyIn(normalize(ctx.specialty ?? ''));
          // «Актив на дому» — выездная услуга, «онлайн» — удалённая: слово врача передаём подбору.
          const remote = NOT_REMOTE.test(n) ? undefined : n.match(REMOTE)?.[0];
          const picked = spec ? pickService({ norm: `${/повтор|контрольн/u.test(n) ? 'повторный ' : ''}консультация ${spec}${remote ? ` ${remote}` : ''}`, specialty: spec }, services) : { match: null, reason: 'Специальность врача не определена — выберите услугу.' };
          push({
            kind: 'follow_up',
            concept: 'follow_up',
            quote: it.quote,
            title: spec ? `Повторный приём ${spec}` : 'Повторный приём',
            ...dueFields(sentenceDue),
            match: picked.match,
            noMatchReason: picked.reason,
            alternatives: 'alternatives' in picked ? picked.alternatives : undefined,
          });
        }
      }
    }
  }

  for (const g of pendingLabs.values()) {
    condition = g.condition;
    const whole = parseDue(g.sentence, ctx.date, gaDays);
    const due = whole.weeks ? parseDue(g.quotes.join(', '), ctx.date, gaDays) : whole;
    push({
      kind: 'lab',
      concept: 'lab_group',
      quote: g.quotes.join(', '),
      title: ((q) => (q.length === 1 ? `Анализ: ${q[0]}` : `Анализы: ${q.join(', ')}`))(g.quotes.map(stripDue).filter(Boolean)),
      ...dueFields(due),
      match: null,
      noMatchReason: 'Этих анализов нет в прайсе онлайн-записи — пациент сдаст их через администратора.',
    });
  }
  // Пункт стал шагом в другом месте разбора (например, как часть группы) — из «не стало шагом» его убираем.
  return { steps: out, skipped: skipped.filter((x) => !out.some((s) => s.quote === x.quote)) };
}

const dueFields = (d: Due) => ({ dueFrom: d.dueFrom, dueTo: d.dueTo, dueReason: d.reason });
