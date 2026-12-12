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
import type { CareStepKind, ISODate, ProtocolSection, Service, ServiceMatch } from '../../../contracts/api.ts';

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

/* ───────────── Текст ───────────── */

const L = '[\\p{L}\\d]';
/** Слово целиком: \b в JS не работает с кириллицей. */
const word = (src: string) => new RegExp(`(?<!${L})(?:${src})(?!${L})`, 'iu');

/** Сокращения врачей → полные формы. Применяются к тексту и к названиям услуг одинаково. */
const ABBR: Array<[RegExp, string]> = [
  [word('ч/з|ч\\.з\\.?'), 'через'],
  [word('оак'), 'общий анализ крови'],
  [word('оам'), 'общий анализ мочи'],
  [word('обп'), 'органов брюшной полости'],
  [word('омт'), 'органов малого таза'],
  [word('щж'), 'щитовидной железы'],
  [word('бак|бхк|б/х анализ крови'), 'биохимия крови'],
  [word('д\\.?ц\\.?'), 'день цикла'],
  [word('бхс'), 'биохимический скрининг'],
  [word('кон-?ция|конс\\.?|консульт\\.?'), 'консультация'],
  [word('узи'), 'узи'],
  [word('уздг|уздс|дуплекс\\p{L}*'), 'узи сосудов'],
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
  [word('нед\\.?'), 'недель'],
];

export function normalize(s: string): string {
  let t = s.toLowerCase().replace(/ё/g, 'е');
  for (const [re, full] of ABBR) t = t.replace(new RegExp(re.source, 'giu'), full);
  return t
    .replace(/[-–—/]/g, ' ')
    .replace(/[^\p{L}\d\s,]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
  ['фтизиатр\\p{L}*', 'фтизиатра'],
];

const CONCEPTS: Concept[] = [
  // Обследования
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
  { id: 'abpm', kind: 'diagnostic', title: 'Суточное мониторирование АД (СМАД)', text: /(?<!\p{L})смад(?!\p{L})|суточн\p{L}* мониторир\p{L}* (ад|давлен)/u, service: /смад|мониторирование ад|давлени/u },
  { id: 'eeg', kind: 'diagnostic', title: 'ЭЭГ', text: /(?<!\p{L})ээг(?!\p{L})|электроэнцефалограф/u, service: /ээг|электроэнцефал/u },
  { id: 'oct', kind: 'diagnostic', title: 'ОКТ', text: /(?<!\p{L})окт(?!\p{L})|когерентн\p{L}* томограф/u, service: /(?<!\p{L})окт(?!\p{L})|когерентн/u },
  { id: 'perimetry', kind: 'diagnostic', title: 'Периметрия', text: /периметри/u, service: /периметри/u },
  { id: 'audio', kind: 'diagnostic', title: 'Аудиометрия', text: /аудиометр|аудиограм/u, service: /аудиометр/u },
  { id: 'tympano', kind: 'diagnostic', title: 'Тимпанометрия', text: /тимпанометр|импедансометр/u, service: /тимпанометр|импедансометр/u },
  { id: 'dermato', kind: 'diagnostic', title: 'Дерматоскопия', text: /дерматоскоп/u, service: /дерматоскоп/u },
  { id: 'opg', kind: 'diagnostic', title: 'Ортопантомограмма', text: /ортопантомо|(?<!\p{L})оптг(?!\p{L})/u, service: /ортопантомо|оптг/u },
  { id: 'pet', kind: 'diagnostic', title: 'ПЭТ-КТ', text: /(?<!\p{L})пэт(?!\p{L})|позитрон/u, service: /пэт|позитрон/u },
  { id: 'ecg', kind: 'diagnostic', title: 'ЭКГ', text: /(?<!\p{L})экг(?!\p{L})|электрокардиограм/u, service: /экг|электрокардиограм/u },
  { id: 'ct', kind: 'diagnostic', title: 'КТ', text: /(?<!\p{L})кт(?!\p{L})|компьютерн\p{L}* томограф/u, service: /(?<!\p{L})кт(?!\p{L})|компьютерн/u },
  { id: 'mri', kind: 'diagnostic', title: 'МРТ', text: /(?<!\p{L})мрт(?!\p{L})|магнитно/u, service: /мрт|магнитно/u },
  { id: 'xray', kind: 'diagnostic', title: 'Рентгенография', text: /рентген|флюорограф|прицельн\p{L}* снимок/u, service: /рентген|флюорограф/u },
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
  { id: 'lab_tsh', kind: 'lab', title: 'Гормоны щитовидной железы', text: /(?<!\p{L})ттг(?!\p{L})|(?<!\p{L})т4(?!\p{L})|гормон\p{L}* щитовидн/u, service: /ттг|т4|щитовидн/u },
  {
    id: 'lab_biochem',
    kind: 'lab',
    title: 'Биохимия крови',
    text: /(?<!\p{L})(алт|аст|щф|ггтп?|билирубин\p{L}*|креатинин\p{L}*|мочевин\p{L}*|холестерин\p{L}*|хлвп|хлнп|липид\p{L}*|глюкоз\p{L}*|ферритин\p{L}*|амилаз\p{L}*|диастаз\p{L}*|витамин\p{L}*|вит д|вит\p{L}* д|коагулограм\p{L}*|гликирован\p{L}*|микроальбумин\p{L}*|калий|кали[яю]|натри\p{L}*|биохими\p{L}*)(?!\p{L})/u,
    service: /биохими|холестерин|глюкоз|алт|аст|липид/u,
  },
  { id: 'lab_hormones', kind: 'lab', title: 'Гормоны', text: /(?<!\p{L})фсг(?!\p{L})|пролактин|эстрадиол|прогестерон|тестостерон|кортизол|альдостерон|(?<!\p{L})ренин|инсулин|(?<!\p{L})амг(?!\p{L})|антимюллер|дгэа|papp ?a/u, service: /фсг|пролактин|эстрадиол|прогестерон|тестостерон|кортизол|альдостерон|ренин|инсулин|амг/u },
  { id: 'lab_inflam', kind: 'lab', title: 'Маркеры воспаления', text: /(?<!\p{L})срб(?!\p{L})|с реактивн|ревмо\p{L}*|ревматоидн\p{L}* фактор|(?<!\p{L})асло?(?!\p{L})|прокальцитон|д димер/u, service: /срб|реактивн|ревмо|асл|прокальцитон|димер/u },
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
const FOLLOW_UP_STRONG = /повторн\p{L}* (прием|визит|осмотр|консультац)|(?<!\p{L})явк\p{L}*|контрольн\p{L}* (осмотр|прием|визит)/u;
/** «с результатами УЗИ» после повторного визита — упоминание, а не назначение. */
const RESULTS_TAIL = /\s(с|по|после получения|после) результат\p{L}*.*$/u;

/** Срок в названии шага не нужен: он показан отдельно. «БХС в течение недели.» → «БХС». */
export function stripDue(text: string): string {
  return text
    .replace(/\s*(?:,\s*)?(?:в течение|через|спустя|не позднее|в срок|до)\s+\S.*$/u, '')
    .replace(/[\s.;,:]+$/u, '')
    .trim();
}

const FOLLOW_UP = /повтор\p{L}*|(?<!\p{L})актив\p{L}* на дом|контрольн\p{L}* (осмотр|прием|визит|явк)|явк\p{L}*|динамическ\p{L}* наблюден|контроль через|осмотр через|прийти через/u;
const CONSULT = /консультаци\p{L}*|(?<!\p{L})актив\p{L}*|осмотр\p{L}*|прием\p{L}*|направлен\p{L}* к|к врачу/u;

/** Лекарства и дозы: такие строки не превращаем в шаги. */
const MEDICATION = /\d+\s*(мг|мкг|мл|ед|ме|таб|капс|кап)(?!\p{L})|принима\p{L}*|таблет\p{L}*|капсул\p{L}*|мазь|капли|раз в (день|сутки)|р\/д|инъекц\p{L}*|курсом/u;
const NEGATION = /не (требуется|показан\p{L}*|нужн\p{L}*|нужен|рекомендован\p{L}*|проводил\p{L}*)|нет показаний|отменить|не проводить/u;
/** Отказ пациента, уже сделанное, страховочные фразы — не план. */
const REFUSAL = /отказал\p{L}*|отказывается|от \p{L}+.* отказ/u;
const ALREADY = /(?<!\p{L})(выполнен[аоы]?|проведен[аоы]?|сдан[аоы]?|получен[аоы]?)(?!\p{L})|в норме|без патологи|доступн\p{L}* (онлайн|в приложении)|результаты \p{L}+ будут|без (\p{L}+ )?изменени|ритм синус|(?<!\p{L})чсс \d|(?<!\p{L})от \d{1,2}\.\d{1,2}/u;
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
    if (!Number.isNaN(Date.parse(to))) return { dueFrom: base, dueTo: to, reason: `«${until[0].trim()}».` };
  }

  // Дата без «до»: «УЗИ ОМТ 15.02.30», «22.01». Прошедшие даты — не срок (это упоминание сделанного).
  const date = t.match(/(?<![\d.,])(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?(?![\d,]|\.\d)/u);
  if (date && Number(date[2]) >= 1 && Number(date[2]) <= 12) {
    const y = date[3] ? (date[3].length === 2 ? 2000 + Number(date[3]) : Number(date[3])) : Number(base.slice(0, 4));
    let to = `${y}-${date[2].padStart(2, '0')}-${date[1].padStart(2, '0')}` as ISODate;
    if (!date[3] && to < base) to = `${y + 1}${to.slice(4)}` as ISODate;
    if (!Number.isNaN(Date.parse(to)) && to >= base) return { dueFrom: base, dueTo: to, reason: `«${date[0]}».` };
  }

  // «через 48 часов»
  const hours = t.match(/через\s+(\d{1,3})\s*(?:час\p{L}*|ч)(?!\p{L})/u);
  if (hours) return windowFor(base, Math.max(1, Math.round(Number(hours[1]) / 24)), 'day', `«${hours[0]}»`);

  // «через 2-3 месяца», «через 6 мес», «через неделю», «через полгода», «в течение 10 дней»
  const half = t.match(/через\s+(полгода|полтора месяца|пол года)/u);
  if (half) return windowFor(base, half[1].startsWith('полтора') ? 6 : 26, 'week', `«${half[0]}»`);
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
  for (const line of text.split(/\r?\n+/)) {
    const t = line.trim();
    if (lines.length && /^\p{Ll}/u.test(t) && !/[.;:]$/.test(lines[lines.length - 1])) lines[lines.length - 1] += ' ' + t;
    else if (t) lines.push(t);
  }
  return lines
    .join('\n')
    // Точка после сокращения («Конс. кардиолога», «д.ц.») — не конец предложения. Но «…5-7 д.ц. Мазок…» — конец.
    // Флага i нет: с ним \p{Lu} совпадает с любой буквой, поэтому регистр сокращений задан явно.
    .split(/\r?\n+|(?<=\.)(?<!(?<!\p{L})(?:[Кк]онс|[Кк]онсульт|[Пп]овт|[Гг]инек|[Нн]апр|ц|т\.е|см|р-н)\.)\s+|(?<=(?<!\p{L})ц\.)\s+(?=\p{Lu})|(?:^|\s)[-–•]\s*(?=\S)|(?<=:)\s+(?=[-–•])/u)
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

function itemsOf(text: string): RawItem[] {
  const out: RawItem[] = [];
  for (const sentence of sentences(text)) {
    // «;» разделяет самостоятельные пункты: способ обследования через неё не переносим
    // («УЗДС вен; компрессионный трикотаж» — трикотаж не УЗИ).
    for (const part of sentence.split(/;(?![^(]*\))/u)) {
    let modality: string | null = null;
    // «узи обп+почек» — «+» делит пункты внутри предложения, способ обследования переносится.
    for (const quote of splitItems(part).flatMap((x) => x.split(/\s*\+\s*/u)).filter(Boolean).flatMap(splitAnd)) {
      let norm = normalize(quote);
      const head = norm.match(MODALITY);
      let shown = quote;
      if (head) modality = head[1];
      else if (modality && !conceptOf(norm) && !FOLLOW_UP.test(norm) && !/кров|анализ|мазок|моч|кал/u.test(norm) && stripDue(norm).split(' ').length <= 4) {
        norm = `${modality} ${norm}`;
        // «почек» без начала пункта врачу непонятно — цитируем пункт целиком.
        shown = sentence;
      }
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
const remoteCache = new WeakMap<Service[], Service[]>();
function remoteOnly(services: Service[]): Service[] {
  if (!remoteCache.has(services)) {
    const r = services.filter((s) => REMOTE.test(normalize(s.name)));
    remoteCache.set(r, r);
    remoteCache.set(services, r);
  }
  return remoteCache.get(services)!;
}

function pickService(
  item: { norm: string; specialty?: string | null; concept?: Concept | null; weeks?: [number, number] },
  services: Service[],
): { match: ServiceMatch | null; reason?: string; alternatives?: StepDraft['alternatives'] } {
  const allowRemote = REMOTE.test(item.norm);
  // Врач прямо написал «онлайн» или «на дом» — сначала ищем среди таких услуг.
  if (allowRemote && services !== remoteOnly(services)) {
    const remote = pickService(item, remoteOnly(services));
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

  // 1. Название услуги целиком есть в тексте (или наоборот).
  const exact = pool.filter((s) => {
    const n = normalize(s.name);
    return n.length >= 3 && (item.norm === n || (n.split(' ').length >= 2 && item.norm.includes(n)));
  });
  if (exact.length === 1) return { match: asMatch(exact[0], 0.98, 'exact') };

  // 2. Консультация специалиста.
  if (item.specialty) {
    const re = SPECIALTIES.find(([, gen]) => gen === item.specialty)![0];
    const spec = pool.filter((s) => new RegExp(`(?<!\\p{L})(?:${re})`, 'u').test(normalize(s.name)));
    if (spec.length === 0) return { match: null, reason: `Приёма ${item.specialty} нет в прайсе филиала.` };
    // «Консультация» и «приём» равноценны; при нескольких — ближе по словам к тексту.
    const ranked = spec.map((s) => ({ s, score: similarity(item.norm, s.name) + (/консультац/u.test(normalize(s.name)) && /консультац/u.test(item.norm) ? 0.2 : 0) }));
    ranked.sort((a, b) => b.score - a.score);
    if (ranked.length === 1 || ranked[0].score - ranked[1].score >= 0.15) return { match: asMatch(ranked[0].s, 0.9, 'rules') };
    return {
      match: asMatch(ranked[0].s, 0.6, 'rules'),
      alternatives: ranked.map((r) => ({ serviceId: r.s.id, serviceName: r.s.name })),
      reason: 'Подходит несколько услуг — проверьте выбор.',
    };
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
    if (found.length === 1) return { match: asMatch(found[0], 0.9, 'rules') };
    if (found.length > 1) {
      const ranked = found.map((s) => ({ s, score: similarity(item.norm, s.name) })).sort((a, b) => b.score - a.score);
      return {
        match: asMatch(ranked[0].s, 0.6, 'rules'),
        alternatives: ranked.map((r) => ({ serviceId: r.s.id, serviceName: r.s.name })),
        reason: 'Подходит несколько услуг — проверьте выбор.',
      };
    }
  }

  // Тип распознан, но такой услуги нет: нечёткий поиск дал бы ложное совпадение («анализ крови на ТТГ» ≈ «ОАК»).
  if (c?.service) return { match: null, reason: 'Такой услуги нет в прайсе филиала — пациент запишется через администратора.' };

  // 4. Нечёткое сравнение по основам слов (опечатки в прайсе: «Узи почее»).
  const fuzzy = pool.map((s) => ({ s, score: similarity(item.norm, s.name) })).sort((a, b) => b.score - a.score);
  if (fuzzy[0] && fuzzy[0].score >= 0.6 && (fuzzy.length === 1 || fuzzy[0].score - fuzzy[1].score >= 0.1)) {
    return { match: asMatch(fuzzy[0].s, Math.min(0.85, fuzzy[0].score), 'fuzzy') };
  }
  return { match: null, reason: 'Такой услуги нет в прайсе филиала — пациент запишется через администратора.' };
}

/* ───────────── Главная функция ───────────── */

export function extractSteps(sections: ProtocolSection[], ctx: ExtractContext): StepDraft[] {
  const allText = sections.flatMap((s) => s.fields.map((f) => `${f.label} ${f.value}`)).join('\n');
  const gaDays = gestationDays(allText);
  const services = ctx.services;
  const out: StepDraft[] = [];
  const seen = new Set<string>();
  /** Анализы без услуги в прайсе одного предложения собираем в один шаг, а не в десяток. */
  const pendingLabs = new Map<string, { quotes: string[]; sentence: string }>();

  const push = (d: StepDraft) => {
    const key = `${d.concept}:${d.match?.serviceId ?? d.title.toLowerCase()}:${d.dueTo ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(d);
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
        const n = it.norm;
        const sn = normalize(it.sentence);
        // Отрицание всего предложения гасит его, только если пункт в нём один: «Отказ от ОАК, ОАМ сдать» — ОАМ остаётся.
        if (MEDICATION.test(n) || NEGATION.test(n) || (perSentence.get(it.sentence) === 1 && NEGATION.test(sn))) continue;
        if (REFUSAL.test(n) || ALREADY.test(n) || SAFETY_NET.test(n) || ELSEWHERE.test(n) || (perSentence.get(it.sentence) === 1 && (REFUSAL.test(sn) || SAFETY_NET.test(sn)))) continue;
        const due = parseDue(it.quote, ctx.date, gaDays);
        // Срок из предложения переносим на все его пункты («ОАК, ОАМ через 2 недели»),
        // кроме окна по неделям беременности: оно относится к своему пункту («…, УЗИ скрининг в 19–21 нед.»).
        const whole = parseDue(it.sentence, ctx.date, gaDays);
        const sentenceDue = due.dueTo || due.weeks ? due : whole.weeks ? { dueFrom: null, dueTo: null, reason: 'Срок в протоколе не указан — выберите его.' } : whole;
        const specialty = CONSULT.test(n) || /консультац/u.test(n) ? specialtyIn(n) : null;
        const followUp = FOLLOW_UP_STRONG.test(n);
        const concept = conceptOf(followUp ? n.replace(RESULTS_TAIL, '') : n);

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
          if (SELF_CARE.test(n) && !/(?<!\p{L})(узи|кт|мрт|экг)(?!\p{L})/u.test(n)) continue;
          const picked = pickService({ norm: n, concept, weeks: sentenceDue.weeks }, services);
          if (!picked.match && concept.kind === 'lab') {
            const g = pendingLabs.get(it.sentence) ?? { quotes: [], sentence: it.sentence };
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
          const remote = n.match(REMOTE)?.[0];
          const picked = spec ? pickService({ norm: `консультация ${spec}${remote ? ` ${remote}` : ''}`, specialty: spec }, services) : { match: null, reason: 'Специальность врача не определена — выберите услугу.' };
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
  return out;
}

const dueFields = (d: Due) => ({ dueFrom: d.dueFrom, dueTo: d.dueTo, dueReason: d.reason });
