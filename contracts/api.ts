/**
 * Контракты между мобильным приложением и шлюзом MyDoc.
 *
 * Владелец: Claude (архитектура). Изменения — только через PR с меткой `contracts`
 * и ревью второго разработчика. Файл без зависимостей: импортируется и приложением, и шлюзом.
 *
 * Версия контракта: 1
 */

export const CONTRACT_VERSION = 1;

/* ───────────────────────── Общее ───────────────────────── */

/**
 * Откуда пришли данные. Приложение обязано показывать это пользователю там,
 * где источник не `live` (бейдж «Демо», «Заглушка»).
 *  - live  — подтверждённая интеграция с API MyDoc (данные из МИС);
 *  - local — работающая локальная реализация в шлюзе (разрешено заказчиком, метода в API нет);
 *  - mock  — имитация внешней интеграции (оплата, WhatsApp, бонусы);
 */
export type DataSource = 'live' | 'local' | 'mock';

export interface Envelope<T> {
  data: T;
  meta: {
    source: DataSource;
    /** Подписчик MyDoc (организация). */
    tenantId?: string;
    branchId?: number;
    /** ISO-время формирования ответа шлюзом. */
    generatedAt: string;
    /** Курсор следующей страницы, если есть. */
    nextCursor?: string | null;
  };
}

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    /** Готовый текст для пользователя, по-русски, без технических деталей. */
    message: string;
    /** Можно ли повторить запрос без изменений. */
    retryable: boolean;
    correlationId: string;
  };
}

export type ApiErrorCode =
  | 'UNAUTHENTICATED' // нет или истекла сессия → refresh или вход
  | 'FORBIDDEN' // нет прав на ресурс / чужой филиал / чужой пациент
  | 'NOT_FOUND'
  | 'VALIDATION' // неверные параметры
  | 'SLOT_TAKEN' // время уже занято / нет окна — предложить другое
  | 'CONFLICT' // повторное действие, устаревшие данные
  | 'BLACKLISTED' // пациент в чёрном списке (сообщение — нейтральное)
  | 'NO_ONLINE_ACCESS' // у пациента выключен online_access
  | 'RATE_LIMITED' // очередь к MyDoc переполнена
  | 'IDENTITY_MISMATCH' // ИИН уже есть в клинике с другим телефоном: запись не создаётся
  | 'UPSTREAM' // MyDoc вернул ошибку / недоступен
  | 'OFFLINE' // только на клиенте: нет сети
  | 'INTERNAL';

/** Даты: `YYYY-MM-DD`, время: `HH:MM`, всё в Asia/Almaty (UTC+5). */
export type ISODate = string;
export type HHMM = string;

/* ───────────────────────── Клиники ───────────────────────── */

export interface Clinic {
  /** Подписчик MyDoc. Один токен = один подписчик. */
  tenantId: string;
  tenantName: string;
  branchId: number;
  name: string;
  shortName: string;
  address?: string | null;
  /** Цвет акцента в интерфейсе, чтобы пользователь всегда видел, где он. */
  accentColor: string;
}

export interface ServiceCategory {
  id: number;
  branchId: number;
  name: string;
}

export interface Service {
  id: number;
  branchId: number;
  categoryId: number;
  name: string;
  /** Базовая цена, ₸. */
  price: number;
  priceMin: number;
  priceMax: number;
  durationMin: number;
  online: boolean;
  /** Ближайший день с окнами (из /bookingservices), если известен. */
  firstDate?: ISODate | null;
  slotsCount?: number | null;
}

export interface Doctor {
  id: number;
  fullName: string;
  position: string;
  photoUrl: string | null;
  rating: number | null;
  reviewsCount: number;
  /** Цена и длительность выбранной услуги у этого врача, если запрошено с serviceIds. */
  price?: number | null;
  durationMin?: number | null;
}

export interface FreeWindow {
  from: HHMM;
  to: HHMM;
}

export interface DaySlots {
  date: ISODate | null;
  doctorId: number;
  serviceIds: number[];
  /** Длительность услуги у врача, мин. */
  durationMin: number | null;
  /** Свободные окна (как отдаёт MyDoc). */
  windows: FreeWindow[];
  /** Начала приёма, нарезанные шлюзом внутри окон с шагом durationMin. */
  starts: HHMM[];
  availableDates: ISODate[];
}

/* ───────────────────────── Сессия и роли ───────────────────────── */

/** manager — руководитель клиники: отдельная роль с агрегатами без данных пациентов (вход только учётной записью из секрета шлюза MANAGER_ACCOUNTS). */
export type Role = 'patient' | 'doctor' | 'manager';

export interface Session {
  accessToken: string;
  /** Хранить только в SecureStore. */
  refreshToken: string;
  /** Unix ms. */
  accessExpiresAt: number;
  roles: Role[];
  activeRole: Role;
}

export interface PatientProfile {
  /** Пациенты одного человека в разных филиалах/подписчиках. */
  records: Array<{ tenantId: string; branchId: number; patientId: number }>;
  fullName: string;
  /** Маскированный: +7 777 *** ** 88 */
  phoneMasked: string;
  /** Маскированный: 02**********12 — полный ИИН в приложение не отдаём. */
  iinMasked: string | null;
  birthDate: ISODate | null;
  sex: 'male' | 'female' | null;
}

export interface DoctorProfile {
  userId: number;
  fullName: string;
  positions: string[];
  /** Только филиалы, где у врача есть должность. */
  branches: Array<{ tenantId: string; branchId: number }>;
  /**
   * Филиалы, где у врача есть график приёма. Только для показа расписания:
   * график не даёт доступа к медданным филиала. Медданные пациента врач видит,
   * только если у пациента есть запись к этому врачу.
   */
  scheduleBranches?: Array<{ tenantId: string; branchId: number }>;
}

export interface MeResponse {
  roles: Role[];
  activeRole: Role;
  patient?: PatientProfile;
  doctor?: DoctorProfile;
  /** Только у роли manager: клиника руководителя. */
  manager?: { tenantId: string; clinicName: string };
  /**
   * Как выполнен вход. Вход — локальная функция шлюза (в API MyDoc методов входа нет),
   * данные профиля — из MyDoc. demo: true — вход по демо-доступу тестового стенда.
   */
  auth?: { provider: 'gateway'; method: 'password' | 'otp' | 'demo'; demo: boolean; /** У активной роли задан свой пароль. */ hasPassword?: boolean; /** Общий тестовый аккаунт заказчика: пароль выдан заказчиком и не меняется. */ sharedAccount?: boolean };
}

/** Вход по паролю (пациент и врач). */
export interface PasswordLoginRequest {
  role: Role;
  /** Только цифры с кодом страны: 77771234567 */
  phone: string;
  password: string;
}

/**
 * Задать или сменить пароль активной роли. currentPassword не нужен в первые 15 минут после входа по коду
 * (первый пароль и «Забыли пароль»). Демо-вход пароль не меняет (403). Остальные сессии номера закрываются.
 */
export interface SetPasswordRequest {
  newPassword: string;
  currentPassword?: string;
}

/** Код в WhatsApp. Доставка — mock: в демо-режиме код приходит в ответе как `demoCode`. */
export interface OtpRequest {
  role: Role;
  phone: string;
  purpose: 'login' | 'booking';
}
/**
 * Быстрый демо-вход для жюри: только при DEMO_MODE=1, только на тестовом стенде
 * и только в заранее назначенные тестовые аккаунты (синтетические данные стенда).
 */
export interface DemoLoginRequest {
  role: Role;
  /** Только для role=patient из экрана Nexus: id демонстрационного случая (local:demo-…), который показать в этой сессии. */
  demoCase?: string;
}

/** POST /v1/doctor/demo-case (только демо-вход врача): синтетический подписанный протокол для проверки Nexus. */
export interface DemoCaseRequest {
  branchId: number;
  /** Свой текст раздела «Рекомендации» (до 2000 символов, только синтетика). Без него — встроенный пример. */
  recommendations?: string;
}

/** GET /v1/health → data. Приложение по нему решает, показывать ли кнопки демо-входа. */
export interface HealthResponse {
  ok: boolean;
  demoMode: boolean;
  /** Все подключённые клиники — тестовые стенды MyDoc: карточки показываются с меткой «Тестовая карта MyDoc». */
  testStand?: boolean;
  auth: 'gateway-local';
  contractVersion: number;
  demo?: {
    patientLogin: boolean;
    doctorLogin: boolean;
    /** Синтетический номер для записи гостем на демо-стенде (код покажется на экране). */
    guestPhone?: string;
  };
  /** primary — основной шлюз (облако); backup — резервный шлюз на компьютере команды через туннель. Свои сессии и локальные данные у каждого, записи в MyDoc — общие. */
  instance?: 'primary' | 'backup';
  /** Версия правил разбора рекомендаций (шаги после приёма). */
  engineVersion?: string;
}

export interface OtpRequestResponse {
  otpId: string;
  expiresInSec: number;
  channel: 'whatsapp';
  /** Только в демо-стенде. В пилоте отсутствует. */
  demoCode?: string;
}
export interface OtpVerifyRequest {
  otpId: string;
  code: string;
}

/**
 * Запись без предварительной регистрации («пусть заходят все»).
 * Шаг 1: OtpRequest(purpose='booking') → OtpVerify → получаем `bookingTicket`.
 * Шаг 2: GuestBookingRequest. MyDoc сам находит пациента по ИИН или создаёт карточку (без дублей).
 * После записи пациент получает сессию и временный пароль (mock-доставка в WhatsApp).
 */
export interface GuestBookingRequest {
  bookingTicket: string;
  branchId: number;
  doctorId: number;
  serviceIds: number[];
  day: ISODate;
  timeFrom: HHMM;
  fullName: string;
  /** DD.MM.YYYY */
  birthDate: string;
  sex: 'male' | 'female';
  resident: boolean;
  iin?: string;
  passport?: string;
  idempotencyKey: string;
}
export interface GuestBookingResponse {
  appointment: Appointment;
  session: Session;
  isNewPatient: boolean;
  /** Выдан временный пароль (своего ещё не было). Доставка в WhatsApp — имитация (mock). */
  passwordIssued?: boolean;
  /** Только демо-стенд: временный пароль, который в пилоте уходит в WhatsApp. */
  demoPassword?: string;
}

/* ───────────────────────── Записи и визиты ───────────────────────── */

export type AppointmentStatus =
  | 'waiting' // 1
  | 'arrived' // 2
  | 'no_show' // 3
  | 'confirmed' // 4
  | 'prepaid' // 5
  | 'cancelled'; // rec_status = 0

export interface Appointment {
  id: number;
  tenantId: string;
  branchId: number;
  patientId: number;
  /** Для врача — ФИО пациента; для пациента — не заполняется. */
  patientName?: string;
  doctorId: number;
  doctorName: string;
  services: Array<{ id: number; name: string; price: number }>;
  day: ISODate;
  timeFrom: HHMM;
  timeTo: HHMM;
  durationMin: number;
  totalPrice: number;
  status: AppointmentStatus;
  /** Приём открыт/завершён врачом (локально, метода в API нет). */
  visitState?: 'not_started' | 'in_progress' | 'completed';
  /** Есть протокол со status=1. */
  hasProtocol: boolean;
  source: DataSource;
}

export interface CreateAppointmentRequest {
  branchId: number;
  doctorId: number;
  serviceIds: number[];
  day: ISODate;
  timeFrom: HHMM;
  /** UUID, генерирует клиент на одно нажатие «Записаться». */
  idempotencyKey: string;
  /** Если запись делается из шага плана или из предложения окна. */
  carePlanStepId?: string;
}

/** Окно для переноса или повторной записи (`GET /v1/patient/appointments/:id/alternatives`). */
export interface SlotSuggestion {
  tenantId: string;
  branchId: number;
  doctorId: number;
  doctorName: string;
  serviceIds: number[];
  day: ISODate;
  timeFrom: HHMM;
  durationMin: number | null;
  /** true — тот же врач, что в исходной записи. */
  sameDoctor: boolean;
}

export interface AlternativesResponse {
  appointmentId: number;
  /** Ближайшие окна того же врача на те же услуги: до limit, по два начала на день. */
  suggestions: SlotSuggestion[];
  /**
   * Только при otherDoctors=1: ближайшее окно у других врачей (до трёх) на ту же услугу.
   * Совет приложению: сначала запрос без otherDoctors (быстро), затем отдельный с otherDoctors=1 —
   * окна того же врача шлюз отдаст из кэша, ждать придётся только других врачей.
   */
  otherDoctors: SlotSuggestion[];
  /** true — шлюз остановился по лимиту запросов или времени либо MyDoc не ответил по части врачей; список неполный. */
  partial?: boolean;
}

export interface RescheduleRequest {
  day: ISODate;
  timeFrom: HHMM;
  doctorId: number;
  serviceIds: number[];
}

export interface CancelRequest {
  reason?: 'patient_changed_plans' | 'feeling_better' | 'inconvenient_time' | 'other';
  comment?: string;
}

/* ───────────────────────── Протоколы ───────────────────────── */

/** Типы полей — как в конструкторе протоколов MyDoc. */
export type ProtocolFieldType =
  | 'textarea'
  | 'input'
  | 'numbers' // число + единица
  | 'select2' // выбор из вариантов
  | 'calc' // вычисляемое (например, срок беременности)
  | 'mkb' // диагноз по МКБ-10
  | 'unknown';

export interface ProtocolField {
  key: string;
  label: string;
  type: ProtocolFieldType;
  /** Варианты для select2. */
  options?: string[];
  unit?: string;
  required: boolean;
  value: string;
}

export interface ProtocolSection {
  order: number;
  title: string;
  fields: ProtocolField[];
}

export interface Protocol {
  id: string; // `mydoc:154076` или `local:uuid`
  tenantId: string;
  branchId: number;
  patientId: number;
  doctorId: number;
  doctorName: string;
  appointmentId?: number | null;
  /**
   * Как найдена запись: exact — протокол врача из приложения, заполнен из записи;
   * inferred — протокол MyDoc, связи в API нет, запись подобрана по пациенту, врачу, филиалу и дню.
   */
  appointmentLink?: 'exact' | 'inferred' | null;
  title: string;
  createdAt: string; // ISO
  /** Только status=1 показываем пациенту (ответ заказчика). */
  final: boolean;
  sections: ProtocolSection[];
  source: DataSource;
  /** Для local: отправлен ли в МИС. Всегда false, пока нет метода. */
  syncedToMis: boolean;
  /** Демонстрационный случай Nexus с синтетическим текстом (только демо-вход на тестовом стенде). */
  demo?: boolean;
}

export interface ProtocolTemplate {
  id: string;
  title: string;
  /** Специальность/категория, для которой подходит шаблон. */
  specialty: string;
  sections: ProtocolSection[]; // value = значение по умолчанию
  /** Из реальных протоколов MyDoc (структура) или созданный локально. */
  origin: 'mydoc_structure' | 'local';
}

export interface SaveProtocolRequest {
  appointmentId: number;
  templateId: string;
  sections: ProtocolSection[];
  /** Черновик или подписанный протокол. Подписанный виден пациенту. */
  final: boolean;
}

/* ─────────────── Инновация: «Ни одного потерянного визита» ─────────────── */

export type CareStepKind = 'follow_up' | 'diagnostic' | 'lab' | 'specialist';

export type CareStepStatus =
  | 'suggested' // предложено AI, ждёт врача
  | 'confirmed' // подтверждено врачом, пациенту виден
  | 'booked' // есть запись
  | 'done' // визит состоялся
  | 'overdue' // срок прошёл, записи нет
  | 'dismissed'; // отклонено врачом или пациентом

export interface ServiceMatch {
  serviceId: number;
  serviceName: string;
  branchId: number;
  /** 0..1 */
  confidence: number;
  /**
   * exact — выбрал врач; rules/fuzzy — правила движка; learned — память выбора врача или филиала;
   * ai — семантический поиск (BGE-M3), только на тестовом стенде. Любой вариант подтверждает врач.
   */
  method: 'exact' | 'rules' | 'fuzzy' | 'ai' | 'learned';
  /** Врач выбрал услугу, несмотря на предупреждение о несовместимости (подтверждено явно, acknowledgeIncompatible). */
  warning?: string;
  /** Почему предложена эта услуга — для врача: «Вы выбирали её для такой рекомендации 3 раза…». */
  reason?: string;
}

/** Запомненный выбор врача: экран «Мои соответствия». Память — не обучение нейросети, а явные решения врача. */
export interface DoctorMemoryEntry {
  key: string;
  serviceId: number;
  serviceName: string;
  /** Цитата рекомендации, на которой врач выбрал услугу. */
  quote: string;
  /** Сколько раз подряд врач выбирал эту услугу. */
  count: number;
  lastAt: string;
  /** agrees — так же выбирают другие врачи филиала; conflict — другие выбирают иначе; personal_only — только вы. */
  clinic: 'agrees' | 'conflict' | 'personal_only';
}

/** Поиск услуги в окне «Другая услуга». */
export interface ServiceSearchItem {
  serviceId: number;
  serviceName: string;
  score: number;
  /** Услуга не совпадает с рекомендацией по проверкам движка (анатомия, материал, тип процедуры) — в конце списка. */
  incompatible?: string;
}
export interface ServiceSearchResult {
  items: ServiceSearchItem[];
  /** semantic — с моделью BGE-M3; lexical — по словам. */
  mode: 'semantic' | 'lexical';
  fallbackReason?: string;
  /** Запрос узнан как конкретное исследование, но такой услуги в онлайн-прайсе филиала нет: «Эхокардиография». */
  missing?: string;
}

export interface CareStep {
  id: string;
  tenantId: string;
  branchId: number;
  patientId: number;
  protocolId: string;
  kind: CareStepKind;
  /** Как написал врач — дословная цитата из протокола. */
  quote: string;
  /** Понятная пациенту формулировка («УЗИ: второй скрининг»). */
  title: string;
  /** Срок, когда шаг нужно выполнить. */
  dueFrom: ISODate | null;
  dueTo: ISODate | null;
  /** Как рассчитан срок — показываем врачу. */
  dueReason?: string;
  match: ServiceMatch | null;
  /** Почему нет совпадения: «услуги нет в прайсе филиала». */
  noMatchReason?: string;
  /** Если подходит несколько услуг: врач выбирает из них (только в ответах врачу). */
  /** incompatible — вариант не совпадает с рекомендацией по параметрам; выбрать можно только с явным подтверждением. */
  alternatives?: Array<{ serviceId: number; serviceName: string; incompatible?: string }>;
  status: CareStepStatus;
  appointmentId?: number | null;
  updatedAt: string;
  /** Условный шаг: дословное условие врача («при сохранении болей»). Пациенту показывать вместе с условием, не как обязательное действие. */
  condition?: string;
  /**
   * Кто решает, что условие наступило (решение 14.12). everyday — бытовое или организационное: пациент записывается сам.
   * clinical — медицинское, лабораторное, числовое, о симптомах; неоднозначное — тоже clinical. Пациент только сообщает врачу,
   * запись по шагу откроется, когда врач снимет условие. Есть только у условных шагов.
   */
  conditionKind?: 'everyday' | 'clinical';
  /** Пациент сообщил, что условие наступило. pending — ждёт решения врача; declined — врач решил, что условие пока не наступило. */
  conditionReport?: { at: string; status: 'pending' | 'declined'; decidedAt?: string };
  /** Nexus Explain (только врачу): какие проверки совместимости пройдены для выбранной услуги. Без процентов уверенности. */
  explain?: { checks: Array<{ label: string; ok: boolean; note?: string }> };
  /**
   * Nexus Dependencies: шаг ждёт результатов других шагов того же протокола — только если врач прямо так написал.
   * because — слова врача («с результатами анализов»). Сроки не меняются.
   */
  after?: { stepIds: string[]; titles: string[]; because: string };
  /**
   * Nexus Radar: запись по этому шагу отменили или пациент не пришёл, новой записи нет — назначение врача действует.
   * day — дата отменённого приёма (не дата отмены). Записывает только сам пациент, автоматически ничего не создаём.
   */
  lostVisit?: { day: ISODate; kind: 'cancelled' | 'no_show' };
}

/**
 * Действие, упомянутое в рекомендациях, которое не стало шагом (только в ответах врачу).
 * Врач видит, что движок ничего не потерял молча, и может добавить шаг вручную, если не согласен.
 */
export interface SkippedFragment {
  quote: string;
  status: 'cancelled' | 'completed' | 'historical' | 'negated' | 'refused' | 'mention' | 'optional' | 'finding' | 'elsewhere' | 'safety_net' | 'self_care';
  /** Дословный фрагмент, по которому принято решение («отменить», «сданы 03.01»). */
  trigger?: string;
  reason: string;
}

/**
 * Предложение освободившегося окна. Не лист ожидания: адресуется пациентам
 * с подтверждённым шагом на эту услугу, приоритет — по клиническому сроку.
 * Пациент сам подтверждает запись. Окно держится за первым принявшим (атомарно).
 */
export interface SlotOffer {
  id: string;
  stepId: string;
  branchId: number;
  doctorId: number;
  doctorName: string;
  serviceId: number;
  serviceName: string;
  day: ISODate;
  timeFrom: HHMM;
  /** Почему предложено именно вам: «срок УЗИ — до 24.12». */
  reason: string;
  expiresAt: string; // ISO
  status: 'open' | 'accepted' | 'taken' | 'expired' | 'declined';
}

export interface CareGapRow {
  step: CareStep;
  patientName: string;
  daysOverdue: number;
  lastContactAt: string | null;
  /**
   * Почему шаг в списке: срок прошёл; срок подходит; запись по шагу отменили или пациент не пришёл — шаг снова открыт.
   * Срочность не присваиваем: только факт из журнала MyDoc.
   */
  reason?: 'overdue' | 'soon' | 'cancelled' | 'no_show' | 'condition_reported';
  /** День отменённой или пропущенной записи. */
  lostVisitDay?: ISODate;
}

/** Метрики для клиники. Каждое число помечено: факт из данных или гипотеза. */
export interface ClinicMetric {
  key: string;
  label: string;
  value: number;
  unit: '₸' | '%' | 'шт' | 'ч';
  basis: 'measured' | 'estimate';
  /** Как посчитано — формула человеческим языком. */
  formula: string;
}

/* ── Nexus Intelligence Orchestrator: трасса работы агентов при разборе протокола (только врачу) ── */

/**
 * Агенты Nexus. Каждый — обёртка над существующим кодом шлюза (движок правил, память выбора, BGE-M3,
 * защитные проверки, зависимости шагов). Агенты не ставят диагнозы, не назначают лечение, не записывают
 * пациента и не меняют предложение разбора: их выводы — дополнительная информация для врача.
 */
export type NexusAgentId = 'protocol' | 'rules' | 'memory' | 'semantic' | 'review' | 'safety' | 'continuity' | 'scheduling' | 'quality';

/** passed — проверки пройдены; flagged_for_doctor — нужно решение врача; blocked — вариант не пройдёт без явного решения врача; skipped — агент не работал (причина в reason). */
export type NexusDecision = 'passed' | 'flagged_for_doctor' | 'blocked' | 'skipped';

/**
 * Чем получен результат проверки (для честной подписи в интерфейсе):
 * rules — детерминированные правила движка; memory — память выбора врача; bge-m3 — модель смыслового поиска
 * (только синтетические протоколы); safety — медицинская валидация (защитные проверки совместимости и условий).
 */
export type NexusMethod = 'rules' | 'memory' | 'bge-m3' | 'safety';

/** Что фактически сделал один агент. Тексты — по-русски, без персональных данных: только счётчики, названия услуг и причины. */
export interface NexusAgentRun {
  id: NexusAgentId;
  title: string;
  /** Чьи результаты агент использовал (рёбра графа). */
  after: NexusAgentId[];
  /** Что получил на вход — кратко, только счётчики. */
  input: string;
  /** Что сделал — одна строка. */
  did: string;
  /** Счётчики для локализованной строки в приложении (ключи зависят от агента). */
  counts: Record<string, number>;
  checks: Array<{ label: string; ok: boolean; note?: string }>;
  decision: NexusDecision;
  reason: string;
  /** Какие методы фактически отработали у агента (в порядке значимости). Нет поля — старая трасса. */
  methods?: NexusMethod[];
  /** Режим Review: 'rules_memory' (правила против памяти, модель не работала) или 'rules_memory_semantic'. */
  mode?: string;
  /** Время работы агента, мс (в Cloudflare Workers таймеры огрублены: у быстрых агентов бывает 0). */
  ms: number;
}

/** Шаг, по которому агент просит решения врача. Выбор разбора не меняется. */
export interface NexusStepFlag {
  stepId: string;
  title: string;
  agent: NexusAgentId;
  decision: 'flagged_for_doctor' | 'blocked';
  reason: string;
  /** Мнения разных методов об услуге — чтобы врач видел оба варианта. */
  variants?: Array<{
    source: 'rules' | 'memory' | 'semantic' | 'proposal';
    serviceId: number;
    serviceName: string;
    score?: number;
    /** Вердикт Safety, который оркестратор запросил для этого варианта при расхождении методов (нет поля — не запрашивался). */
    safe?: boolean;
    /** Почему вариант не прошёл проверку (если safe === false). */
    safetyNote?: string;
  }>;
  /** Короткое «почему так» по фактическим данным шага: метод, совпадение, проверки. Без выдуманных причин. */
  explain?: string;
  /** Куда оркестратор направил флаг: нужно решение врача (медицинское условие или несовместимый вариант). */
  route?: 'doctor_decision';
  /** Метод, которым получен флаг. */
  method?: NexusMethod;
}

/** Решение самого оркестратора по результатам агентов: что увидел, что сделал, почему. */
export interface NexusOrchestratorDecision {
  /** Короткий код правила: 'review-safety' | 'semantic-unavailable' | 'clinical-route' | 'all-unsafe'. */
  code: 'review-safety' | 'semantic-unavailable' | 'clinical-route' | 'all-unsafe';
  /** Результаты каких агентов были основанием. */
  from: NexusAgentId[];
  /** Какого агента или проверку оркестратор запустил или перенастроил (если запускал). */
  action: string;
  saw: string;
  did: string;
  why: string;
  stepId?: string;
  stepTitle?: string;
}

export interface NexusTrace {
  /** Версия оркестратора и движка правил. */
  version: string;
  startedAt: string;
  totalMs: number;
  agents: NexusAgentRun[];
  flags: NexusStepFlag[];
  /** Решения оркестратора по результатам агентов. Нет поля — старая трасса. */
  orchestrator?: { decisions: NexusOrchestratorDecision[] };
  summary: {
    agents: number;
    ran: number;
    skipped: number;
    /** Шагов, по которым нужен взгляд врача (уникальные stepId во flags). */
    needsDoctor: number;
    /** Расхождений независимых методов подбора услуги (Review Agent). */
    disagreements: number;
    /** Вариантов, которые Safety Agent не пропустит без явного решения врача. */
    blocked: number;
  };
}

/** Ответ POST /doctor/protocols/:id/care-steps/suggest: обычный конверт со списком шагов и трасса агентов. */
export interface CareSuggestResponse extends Envelope<CareStep[]> {
  nexusTrace?: NexusTrace;
}

/* ───────────────────────── Финансы, документы, уведомления ───────────────────────── */

export interface Payment {
  id: number;
  /** Клиника (подписчик): номера филиалов разных клиник могут совпасть. */
  tenantId?: string;
  /** Карточка пациента: на одном телефоне бывает несколько карточек (семья, дубли в МИС). */
  patientId?: number;
  branchId: number;
  appointmentId: number | null;
  amount: number;
  date: ISODate;
  kind: 'income' | 'refund' | 'expense';
  hasReceipt: boolean;
  receiptUrl?: string | null;
  source: DataSource;
}

/** Имитация оплаты Kaspi/WebKassa: деньги не списываются, в кассу MyDoc ничего не передаётся. */
export interface CheckoutRequest {
  appointmentId: number;
}

export interface CheckoutResponse {
  appointmentId: number;
  /** already_paid — уже оплачено в приложении (имитация) или по данным клиники. */
  status: 'paid' | 'already_paid';
  amount: number;
  provider: 'kaspi';
  paidAt: string | null;
  source: 'mock';
  note: string;
}

export interface BonusAccount {
  tenantId: string;
  branchId: number;
  balance: number;
  expiresAt: ISODate | null;
  history: Array<{ date: ISODate; amount: number; reason: string }>;
  source: DataSource; // mock: метода в API нет
}

export interface PatientDocument {
  id: string;
  tenantId?: string;
  /** Карточка пациента, к которой относится документ. */
  patientId?: number;
  branchId: number;
  title: string;
  kind: 'contract' | 'consent' | 'offer' | 'certificate' | 'protocol_pdf' | 'receipt' | 'study_media';
  date: ISODate;
  url: string | null;
  mimeType: string;
  appointmentId?: number | null;
  source: DataSource;
}

export interface AppNotification {
  id: string;
  /** Нейтральный текст, без медицинских сведений. */
  title: string;
  body: string;
  kind: 'appointment' | 'reminder' | 'result_ready' | 'care_step' | 'slot_offer' | 'system';
  createdAt: string;
  read: boolean;
  /** Внутренняя ссылка: mydoc://appointment/123 */
  link?: string;
  /**
   * Структура события для текста на языке интерфейса (title/body шлюз пишет по-русски).
   * Есть только у уведомлений врача, которые собирает шлюз; клиент без него показывает title/body как есть.
   */
  event?: AppNotificationEvent;
}

export interface AppNotificationEvent {
  type: 'step_cancelled' | 'step_no_show' | 'step_condition' | 'step_booked' | 'step_overdue' | 'draft_unsigned';
  patientName: string;
  /** ДД.ММ: дата записи, срока или черновика. */
  date?: string;
  /** ЧЧ:ММ — время визита (step_booked). */
  time?: HHMM;
  /** Срок шага уже прошёл (step_cancelled, step_no_show). */
  late?: boolean;
}

/* ───────────────────────── Маршруты шлюза ───────────────────────── */

/**
 * Префикс: `/v1`. Заголовок `Authorization: Bearer <accessToken>` для закрытых маршрутов.
 * Все ответы — Envelope<T>; ошибки — ApiErrorBody с HTTP 4xx/5xx.
 * ✅ = реализовано в шлюзе, ⏳ = в работе. Статус обновляет владелец маршрута.
 */
export const ROUTES = {
  // Гость (без входа)
  clinics: 'GET /v1/clinics', // Clinic[]
  services: 'GET /v1/clinics/:branchId/services', // {categories, services}
  doctors: 'GET /v1/clinics/:branchId/doctors?serviceIds=', // Doctor[]
  slots: 'GET /v1/clinics/:branchId/slots?serviceIds=&doctorId=&date=', // DaySlots

  // Вход
  login: 'POST /v1/auth/login', // PasswordLoginRequest → Session
  setPassword: 'POST /v1/auth/password', // SetPasswordRequest → {ok}
  otpRequest: 'POST /v1/auth/otp', // OtpRequest → OtpRequestResponse
  otpVerify: 'POST /v1/auth/otp/verify', // OtpVerifyRequest → Session | {bookingTicket}
  refresh: 'POST /v1/auth/refresh', // {refreshToken} → Session
  logout: 'POST /v1/auth/logout',
  switchRole: 'POST /v1/auth/role', // {role} → Session
  demoLogin: 'POST /v1/auth/demo', // DemoLoginRequest → Session (только демо-стенд)
  me: 'GET /v1/me', // MeResponse
  guestBooking: 'POST /v1/booking/guest', // GuestBookingRequest → GuestBookingResponse

  // Пациент
  patientClinics: 'GET /v1/patient/clinics', // Clinic[] (где есть записи или данные)
  patientAppointments: 'GET /v1/patient/appointments?scope=upcoming|past&branchId=', // Appointment[]
  createAppointment: 'POST /v1/patient/appointments', // CreateAppointmentRequest → Appointment
  reschedule: 'PATCH /v1/patient/appointments/:id', // RescheduleRequest → Appointment
  alternatives: 'GET /v1/patient/appointments/:id/alternatives?limit=6&otherDoctors=1', // → AlternativesResponse (своя запись, в т.ч. отменённая)
  cancel: 'DELETE /v1/patient/appointments/:id', // CancelRequest(query) → Appointment
  patientProtocols: 'GET /v1/patient/protocols?branchId=', // Protocol[] (final only)
  patientProtocol: 'GET /v1/patient/protocols/:id?tenantId=', // Protocol; id — mydoc:N или local:uuid; tenantId — из списка, номера разных клиник могут совпасть
  patientPayments: 'GET /v1/patient/payments?branchId=', // Payment[]
  patientBonuses: 'GET /v1/patient/bonuses', // BonusAccount[] (mock)
  patientDocuments: 'GET /v1/patient/documents?branchId=', // PatientDocument[]
  patientNotifications: 'GET /v1/patient/notifications', // AppNotification[]
  patientPlan: 'GET /v1/patient/care-steps?branchId=', // CareStep[] (confirmed+)
  reportCondition: 'POST /v1/patient/care-steps/:id/condition-report', // → CareStep; только условный шаг с conditionKind 'clinical': пациент сообщает врачу, решает врач
  patientOffers: 'GET /v1/patient/offers', // SlotOffer[]
  acceptOffer: 'POST /v1/patient/offers/:id/accept', // {idempotencyKey} → Appointment
  declineOffer: 'POST /v1/patient/offers/:id/decline',
  payMock: 'POST /v1/patient/payments/checkout', // CheckoutRequest → CheckoutResponse (mock Kaspi/WebKassa)
  documentFile: 'GET /v1/files/document?t=', // HTML-образец документа по подписанной ссылке из PatientDocument.url (15 минут)

  // Врач
  doctorBranches: 'GET /v1/doctor/branches', // Clinic[]
  doctorSchedule: 'GET /v1/doctor/schedule?branchId=&date=', // Appointment[]
  doctorScheduleDays: 'GET /v1/doctor/schedule/days?branchId=&from=&to=', // Array<{date, count}> — дни с неотменёнными приёмами
  doctorPatient: 'GET /v1/doctor/patients/:patientId?branchId=', // PatientProfile (в пределах прав)
  doctorPatientHistory: 'GET /v1/doctor/patients/:patientId/history?branchId=', // {appointments, protocols}
  visitState: 'POST /v1/doctor/appointments/:id/state', // {state} → Appointment (local)
  templates: 'GET /v1/doctor/templates?branchId=', // ProtocolTemplate[]
  saveProtocol: 'POST /v1/doctor/protocols', // SaveProtocolRequest → Protocol (local); черновик можно перезаписать, подписанный — 409
  doctorVisitProtocol: 'GET /v1/doctor/appointments/:id/protocol', // Protocol | null — протокол врача к своей записи
  suggestSteps: 'POST /v1/doctor/protocols/:id/care-steps/suggest', // → CareStep[]; id — local:uuid (свой подписанный) или mydoc:N; повтор заменяет только неразобранные
  addStep: 'POST /v1/doctor/protocols/:id/care-steps', // {title, kind, serviceId?: number|null, dueTo?: ISODate|null} → CareStep (suggested, quote «Добавлено врачом»)
  protocolSteps: 'GET /v1/doctor/protocols/:id/care-steps', // CareStep[] — все шаги протокола с решениями врача
  skippedFragments: 'GET /v1/doctor/protocols/:id/care-steps/skipped', // SkippedFragment[] — что не стало шагом и почему (отменено, выполнено, анамнез, отказ, условие)
  confirmSteps: 'POST /v1/doctor/care-steps/confirm', // {steps: [{id, status: confirmed|dismissed, title?, dueFrom?, dueTo?, serviceId?: number|null, condition?: string|null, conditionKind?: 'everyday'|'clinical', conditionReport?: 'declined'}]} → CareStep[]; condition: null — врач явно снял условие; conditionReport: 'declined' — условие пока не наступило
  doctorMemory: 'GET /v1/doctor/memory?branchId=', // DoctorMemoryEntry[] — личная память выбора услуг (в демо — только эта сессия)
  forgetMemory: 'POST /v1/doctor/memory/forget', // {branchId, key} → {forgotten: boolean}
  integrationStatus: 'GET /v1/integration/status', // → IntegrationStatus — живая проверка API MyDoc, только количества
  demoCase: 'POST /v1/doctor/demo-case', // { branchId } → Protocol (demo: true) — демонстрационный приём Nexus, только демо-вход врача
  serviceSearch: 'GET /v1/doctor/services/search?branchId=&q=&stepId=', // ServiceSearchResult; stepId — проверить совместимость с рекомендацией шага
  careGaps: 'GET /v1/doctor/care-gaps?branchId=', // CareGapRow[]
  doctorNotifications: 'GET /v1/doctor/notifications?branchId=', // AppNotification[] (local): запись по шагу, просрочка без записи, неподписанный черновик
  clinicMetrics: 'GET /v1/clinic/metrics?branchId=', // ClinicMetric[]
  careSchedule: 'GET /v1/patient/care-schedule?branchId=&prefer=', // CareSchedulePlan — только предложение, записывает пациент
  clinicIntelligence: 'GET /v1/manager/clinic-intelligence?branchId=&period=7d|30d', // ClinicIntelligence — только роль manager, только агрегаты без данных пациентов

  // Служебное
  health: 'GET /v1/health',
} as const;

/**
 * Nexus Smart Schedule: предложение порядка и времени записей по подтверждённым врачом шагам.
 * Шлюз только читает: ничего не записывает в MyDoc. Порядок и сроки — из назначений врача, их мы не меняем.
 */
export interface CareScheduleVisit {
  stepId: string;
  title: string;
  serviceId: number;
  serviceName: string;
  branchId: number;
  doctorId: number;
  doctorName: string;
  day: ISODate;
  timeFrom: HHMM;
  timeTo: HHMM;
  durationMin: number;
}

export interface CareScheduleVariant {
  /** fastest — всё как можно раньше; fewest_trips — максимум визитов в один день; convenient — предпочтение времени дня (нужен prefer). */
  key: 'fastest' | 'fewest_trips' | 'convenient';
  title: string;
  visits: CareScheduleVisit[];
  /** Число разных дней. */
  trips: number;
  firstDay: ISODate;
  lastDay: ISODate;
  /** Почему так, человеческим языком. */
  notes: string[];
}

export interface CareScheduleSkipped {
  stepId: string;
  title: string;
  reason: 'clinical_condition' | 'everyday_condition' | 'no_service' | 'no_slots' | 'dependency' | 'limit' | 'budget';
  text: string;
}

export interface CareSchedulePlan {
  variants: CareScheduleVariant[];
  skipped: CareScheduleSkipped[];
  horizonDays: number;
  generatedAt: string;
  disclaimer: string;
  /** true — расчёт не уложился во время ответа: окна проверены не все; повторите запрос через 3–5 с, найденное уже в кэше. */
  partial?: boolean;
  /** Сколько проверок окон выполнено из запланированных (только при partial). */
  progress?: { done: number; total: number };
}

/**
 * GET /v1/integration/status — проверка интеграции с MyDoc. Шлюз сам делает настоящие запросы к API MyDoc
 * и отдаёт только обезличенные количества. Без токенов, пациентов и медицинских данных.
 */
export interface IntegrationProbe {
  /** Метод API MyDoc, например «GET /bookingservices». */
  method: string;
  ok: boolean;
  /** Время ответа MyDoc, мс. */
  latencyMs: number;
  /** Сколько записей пришло (услуг, врачей, дат). null — при ошибке. */
  count: number | null;
  /** Класс ошибки (auth, rate_limit, upstream…), без текста ответа. */
  error: string | null;
}

export interface IntegrationStatus {
  checkedAt: string;
  durationMs: number;
  /** Сколько секунд назад сделана проверка (результат держим 60 с). */
  cachedForSec: number;
  gateway: { commit: string; engineVersion: string; contractVersion: number; instance: string; semantic: string };
  tenants: Array<{
    tenantId: string;
    name: string;
    testStand: boolean;
    probes: IntegrationProbe[];
    branches: Array<{ branchId: number; name: string; sampleService: string | null; probes: IntegrationProbe[] }>;
    /** Время последнего успешного ответа MyDoc этому подписчику. */
    lastOkAt: string | null;
    /** Запросов к MyDoc и ошибок с запуска шлюза. */
    requests: number;
    errors: number;
  }>;
}

/* ─────────────── Nexus Clinic Intelligence: кабинет руководителя ─────────────── */

export type ClinicIntelPeriod = '7d' | '30d';

/**
 * Одно число дашборда руководителя с происхождением.
 * source: live — данные MyDoc (журнал, прайс, график); local — шаги приложения в шлюзе.
 * scope: period — за выбранный период; now — состояние на сегодня; ahead — ближайшие 7 дней.
 */
export interface ClinicIntelMetric {
  value: number;
  source: DataSource;
  scope: 'period' | 'now' | 'ahead';
}

/** Агрегаты клиники для руководителя. Ни ФИО, ни телефонов, ни ИИН, ни номеров пациентов, записей и шагов. */
export interface ClinicIntelligence {
  /** Контур: кабинет руководителя работает только на тестовом стенде MyDoc с синтетическими данными. */
  contour: { testStand: true; /** synthetic — вымышленные агрегаты (по умолчанию); real — расчёт по MyDoc и шагам шлюза (MANAGER_REAL_DATA=1). */ mode?: 'synthetic' | 'real' };
  clinic: { tenantId: string; name: string };
  branches: Array<{ branchId: number; name: string }>;
  /** Выбранный филиал; null — все филиалы клиники. */
  branchId: number | null;
  period: { key: ClinicIntelPeriod; from: ISODate; to: ISODate };
  generatedAt: string;
  /** Воронка шагов, отправленных за период: один шаг — одна запись; каждый следующий этап входит в предыдущий. */
  funnel: { recommended: ClinicIntelMetric; confirmed: ClinicIntelMetric; booked: ClinicIntelMetric; attended: ClinicIntelMetric };
  /** Приёмы по шагам, отменённые или пропущенные за период (по дате приёма), и восстановленные: пациент записался заново. Один шаг — одна запись. */
  lostVisits: { cancelled: ClinicIntelMetric; noShow: ClinicIntelMetric; recovered: ClinicIntelMetric };
  /** Незакрытые шаги по срокам (сегодня). Условные шаги — отдельно: они не просрочены, пока условие не наступило. */
  openSteps: { overdueOver14: ClinicIntelMetric; overdue: ClinicIntelMetric; dueSoon: ClinicIntelMetric; later: ClinicIntelMetric; conditional: ClinicIntelMetric };
  /** Возвращаемость: пациенты с шагами за период и те из них, кто пришёл по шагу. */
  returning: { patients: ClinicIntelMetric; returned: ClinicIntelMetric };
  /** Потенциальная стоимость незакрытых шагов по прайсу — оценка, не выручка и не доказанный эффект. */
  potential: { value: number; currency: 'KZT'; steps: number; source: DataSource; scope: 'now'; kind: 'estimate_not_revenue' };
  /** Загрузка расписания на ближайшие 7 дней. null — график работы не получен из MyDoc. */
  schedule: Array<{
    branchId: number;
    name: string;
    appointments: ClinicIntelMetric;
    bookedHours: ClinicIntelMetric;
    capacityHours: ClinicIntelMetric | null;
    freeHours: ClinicIntelMetric | null;
    loadPct: ClinicIntelMetric | null;
  }>;
  /** Ограничения расчёта: schedule_unavailable, journal_truncated, app_steps_not_mis; в синтетике — synthetic_only. */
  limits: string[];
  /** Только mode=real: происхождение разделов. app — шаги и протоколы, созданные в приложении (не эквивалентны исходным данным МИС); mydoc — чтение MyDoc. */
  origin?: { funnel: 'app'; lostVisits: 'app'; openSteps: 'app'; returning: 'app'; potential: 'app'; schedule: 'mydoc' };
  /** Только mode=synthetic: расширенные вымышленные показатели управленческого кабинета. */
  synthetic?: ClinicIntelSynthetic;
}

/** Ключи специальностей и услуг синтетического сценария; подписи — в словарях приложения (mgr.spec.*, mgr.svc.*). */
export type ClinicIntelSpecialty = 'therapist' | 'cardio' | 'neuro' | 'ent' | 'ultrasound' | 'lab';
export type ClinicIntelService = 'first_visit' | 'followup' | 'ecg' | 'uzi' | 'blood_panel' | 'mri';

/**
 * Синтетический сценарий руководителя: всё вымышлено, детерминировано по периоду и филиалу, MyDoc не вызывается.
 * Прогнозы и потенциальные потери — оценка, не выручка. Сумма по филиалам равна показателю «Все филиалы».
 */
export interface ClinicIntelSynthetic {
  kind: 'synthetic_scenario';
  /** Динамика по дням периода. */
  trend: { days: ISODate[]; booked: number[]; attended: number[]; lost: number[]; recovered: number[] };
  /** Итоги предыдущего периода такой же длины — база для процентов изменения. */
  previous: { booked: number; attended: number; lost: number; recovered: number };
  /** Маршруты по видам шагов: воронка внутри каждого. */
  routes: Array<{ kind: 'diagnostic' | 'followup' | 'procedure' | 'consult'; recommended: number; confirmed: number; booked: number; attended: number }>;
  /** Сравнение филиалов (при выборе одного филиала — одна строка). */
  branchCompare: Array<{ branchId: number; name: string; booked: number; attended: number; lost: number; recovered: number; attendedPct: number; loadPct: number; freeHours: number }>;
  /** Загрузка специалистов по специальностям на 7 дней вперёд. */
  specialists: Array<{ specialty: ClinicIntelSpecialty; doctors: number; capacityHours: number; bookedHours: number; freeHours: number; loadPct: number }>;
  /** Свободные окна по дням на 7 дней вперёд (окно — 30 минут). */
  freeWindows: Array<{ day: ISODate; windows: number; hours: number }>;
  /** Востребованность услуг за период. */
  services: Array<{ service: ClinicIntelService; bookings: number; sharePct: number; trendPct: number; price: number }>;
  /** Эффективность сопровождения: напоминания и сроки записи. */
  care: { remindersSent: number; remindersToBooking: number; avgDaysToBook: number; closedStepsPct: number };
  /** Потенциальные потери по причинам, тенге: оценка по прайсу, не выручка. */
  lossEstimate: { value: number; currency: 'KZT'; kind: 'estimate_not_revenue'; byReason: { cancelled: number; noShow: number; overdue: number } };
  /** Эффект Nexus: пациенты с сопровождением и без него. Наблюдательное сравнение, не доказательство причины. */
  nexusEffect: { withCare: { patients: number; attendedPct: number }; withoutCare: { patients: number; attendedPct: number }; liftPp: number; recoveredVisits: number; method: 'cohort_comparison_illustrative' };
  /** Качество обслуживания. */
  quality: { avgWaitMin: number; onTimeStartPct: number; ratingAvg: number; ratingCount: number };
}
