/**
 * Инновация «Ни одного потерянного визита»: шаги после приёма.
 *
 * 1. Врач подписал протокол → шлюз предлагает шаги: цитата, срок, услуга филиала (`care/engine.ts`).
 * 2. Врач подтверждает, правит или отклоняет каждый шаг. Пациент видит только подтверждённые.
 * 3. Статус шага считается по журналу MyDoc при каждом запросе: появилась запись на эту услугу —
 *    «есть запись», визит состоялся — «выполнено», срок прошёл без записи — «просрочено».
 *    Поэтому шаг закрывается, даже если пациент записался по телефону через администратора.
 * 4. Врач видит «потерянные» шаги своих пациентов, клиника — метрики с формулами.
 *
 * Метода для планов лечения в API MyDoc нет, поэтому шаги хранятся в шлюзе (`source: 'local'`);
 * записи, услуги и цены — живые данные MyDoc.
 */
import { Hono } from 'hono';
import type { AppNotification, CareGapRow, CareStep, CareSuggestResponse, ClinicMetric, DoctorMemoryEntry, ISODate, Protocol, Service, ServiceMatch, ServiceSearchResult } from '../../../contracts/api.ts';
import { assertCareRelation, ownCareStepRecord, ownPatientRecords } from '../core/access.ts';
import { Catalog, TTL } from '../core/catalog.ts';
import { GatewayError, badRequest, envelope, notFound } from '../core/http.ts';
import { findPatients, type DoctorRecord } from '../core/identity.ts';
import { DEMO_KEEP, cleanDemoText, personalDataIn, activeDemoProtocolId, demoProtocol, isDemoProtocolId } from '../care/demo-case.ts';
import { sessionOf, type AuthVars, type SessionRecord, type Sessions } from '../core/session.ts';
import type { Store } from '../core/store.ts';
import type { Tenant, TenantRegistry } from '../core/tenants.ts';
import { linkSteps } from '../care/dependencies.ts';
import { classifyCondition, type ConditionKind } from '../care/condition-kind.ts';
import { analyzeSteps, normalize, queryConcept, explainGuards, serviceGuard, specificConcept, type StepDraft } from '../care/engine.ts';
import { forgetChoice, listMemory, lookupMemory, memoryKey, recordChoice, type MemoryActor } from '../care/memory.ts';
import { SEMANTIC_POLICY, SemanticSearch } from '../care/semantic.ts';
import { nexusSuggest } from '../nexus/suggest.ts';
import { ALMATY_OFFSET_SEC, dayTsToISO, mapBookingService, mapSeeing, todayAlmaty, type RawBookingService, type RawJournal, type RawPatient, type RawSeeing } from '../mydoc/mappers.ts';
import { LOCAL_PROTOCOLS, linkAppointment, parseProtocolId, patientJournal, publicProtocol, type LocalProtocol } from './protocols.ts';

export const CARE_STEPS = 'care_steps';

/** Шаг в хранилище шлюза: публичные поля и служебные (автор, исходное предложение для метрик точности). */
export interface StoredStep extends CareStep {
  doctorId: number;
  protocolDate: ISODate;
  /** Момент подписи протокола: записи до него шагу не засчитываются. */
  protocolAt?: string;
  /** Добавлен врачом вручную (движок не нашёл). */
  manual?: boolean;
  /** Запись, на которой написан протокол: её саму не считаем выполнением шага. */
  sourceAppointmentId: number | null;
  concept: string;
  /** Что предложил разбор, до правок врача. */
  suggested: { title: string; serviceId: number | null; dueFrom: ISODate | null; dueTo: ISODate | null; condition?: string; engineServiceId?: number | null };
  /** Ключ памяти выбора врача: по нему подтверждение записывает выбор. */
  memKey?: string;
  /** Врач явно снял условие: шаг стал обязательным. Исходное условие — в suggested.condition. */
  conditionClearedAt?: string;
  /** Врач сам указал, кто решает об условии (иначе — классификатор, неоднозначное решает врач). */
  conditionKindByDoctor?: ConditionKind;
  /** Пациент сообщил, что условие наступило; решение — за врачом. История решений — в conditionLog. */
  conditionReport?: { at: string; status: 'pending' | 'declined'; decidedAt?: string };
  conditionLog?: Array<{ at: string; event: 'reported' | 'declined' | 'cleared' | 'restored' | 'kind'; by: 'patient' | 'doctor'; kind?: ConditionKind }>;
  edited?: boolean;
  decidedAt?: string;
  createdAt: string;
}

export interface CareDeps {
  registry: TenantRegistry;
  sessions: Sessions;
  store: Store;
  /** Поиск услуги по смыслу (BGE-M3). Без него — правила, память и поиск по словам. */
  semantic?: SemanticSearch | null;
  now?: () => number;
  /** Телефон демо-аккаунта пациента (только DEMO_MODE): к нему привязывается демонстрационный приём Nexus. */
  demoPatientPhone?: string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_STEPS = 30;
/** Минут работы администратора на один шаг, который иначе пришлось бы найти в протоколе и согласовать звонком. Гипотеза для пилота. */
const ADMIN_MIN_PER_STEP = 4;

export function publicStep(s: StoredStep): CareStep {
  const { doctorId, protocolDate, protocolAt, manual, sourceAppointmentId, concept, suggested, edited, decidedAt, createdAt, conditionClearedAt, memKey,
    conditionKindByDoctor, conditionReport, conditionLog, ...base } = s;
  // Кто решает об условии — только у условных шагов. Сообщение пациента показываем, пока условие не снято.
  const rest: CareStep = base.condition
    ? { ...base, conditionKind: conditionKindOf(s), ...(conditionReport ? { conditionReport } : {}) }
    : base;
  // Nexus Explain: для выбранной услуги показываем врачу, какие проверки совместимости она прошла.
  const pub: CareStep =
    rest.match && !manual
      ? { ...rest, explain: { checks: explainGuards(s.quote, { id: rest.match.serviceId, name: rest.match.serviceName, branchId: s.branchId } as Service) } }
      : rest;
  if (!pub.alternatives?.length || manual) return pub;
  // Варианты помечаем той же проверкой, что и ручной выбор: врач видит несовместимость до нажатия, а не ошибкой при отправке.
  return {
    ...pub,
    alternatives: pub.alternatives.map((a) => {
      const why = serviceGuard(s.quote, { id: a.serviceId, name: a.serviceName, branchId: s.branchId } as Service, false);
      return why ? { ...a, incompatible: why } : a;
    }),
  };
}

/**
 * Статус по журналу MyDoc. Ищем неотменённую запись пациента в том же филиале на услугу шага,
 * не раньше дня протокола и не саму исходную запись.
 */
/** Шаг для пациента: без служебного — вариантов услуг, причин подбора, предупреждений и проверок, которые видит только врач. */
/** Кто решает об условии шага: врач указал явно — его решение, иначе классификатор (неоднозначное — врач). */
export function conditionKindOf(s: Pick<StoredStep, 'condition' | 'conditionKindByDoctor'>): ConditionKind {
  return s.conditionKindByDoctor ?? classifyCondition(s.condition).kind;
}

export function patientStep(s: StoredStep): CareStep {
  const { alternatives, explain, ...pub } = publicStep(s);
  if (!pub.match) return pub;
  const { reason, warning, ...match } = pub.match;
  return { ...pub, match };
}

export function liveStatus(step: StoredStep, journal: RawJournal[], nowMs: number): { status: CareStep['status']; appointmentId: number | null } {
  const { status, appointmentId } = liveRow(step, journal, nowMs);
  return { status, appointmentId };
}

/** То же, что liveStatus, плюс строка журнала — для метрик (когда создана запись). Наружу строку не отдаём. */
/**
 * Nexus Radar: запись по шагу была, но её отменили или пациент не пришёл, а новой нет — шаг снова открыт.
 * Те же условия совпадения, что в liveRow: пациент, филиал, услуга шага, запись после подписи протокола.
 */
export function lostVisit(
  step: StoredStep,
  journal: RawJournal[],
  nowMs: number,
  taken?: ReadonlySet<number>,
  lostTaken?: ReadonlySet<number>,
): { day: ISODate; kind: 'cancelled' | 'no_show'; rowId: number } | null {
  const serviceId = step.match?.serviceId;
  // Выполненный, отклонённый врачом или уже перезаписанный шаг не открываем: важна только отмена без новой записи.
  if (!serviceId || step.status !== 'confirmed') return null;
  const live = liveRow(step, journal, nowMs, taken).status;
  if (live !== 'confirmed' && live !== 'overdue') return null;
  const from = step.protocolAt ? Date.parse(step.protocolAt) : Date.parse(`${step.protocolDate}T00:00:00Z`) - ALMATY_OFFSET_SEC * 1000;
  const lost = journal
    .filter(
      (r) =>
        r.patient_id === step.patientId &&
        r.branch_id === step.branchId &&
        r.id !== step.sourceAppointmentId &&
        !lostTaken?.has(r.id) &&
        (r.day + r.timefrom) * 1000 >= from &&
        (r.details ?? []).some((d) => d.service_id === serviceId) &&
        (r.rec_status === 0 || (r.status === 3 && (r.day + Math.max(r.timeto, r.timefrom)) * 1000 <= nowMs)),
    )
    .sort((a, b) => b.day + b.timefrom - (a.day + a.timefrom))[0];
  // day — дата самого приёма, а не дата отмены: MyDoc не отдаёт, когда запись отменили.
  return lost ? { day: dayTsToISO(lost.day), kind: lost.rec_status === 0 ? 'cancelled' : 'no_show', rowId: lost.id } : null;
}

function liveRow(step: StoredStep, journal: RawJournal[], nowMs: number, taken?: ReadonlySet<number>): { status: CareStep['status']; appointmentId: number | null; row?: RawJournal } {
  if (step.status !== 'confirmed') return { status: step.status, appointmentId: step.appointmentId ?? null };
  const today = todayAlmaty(nowMs);
  const serviceId = step.match?.serviceId;
  if (serviceId) {
    // Засчитываем только записи, которые начинаются после подписи протокола: прошедшая утром запись — не ответ на рекомендацию вечера.
    const from = step.protocolAt ? Date.parse(step.protocolAt) : Date.parse(`${step.protocolDate}T00:00:00Z`) - ALMATY_OFFSET_SEC * 1000;
    const startMs = (r: RawJournal) => (r.day + r.timefrom) * 1000;
    const endMs = (r: RawJournal) => (r.day + Math.max(r.timeto, r.timefrom)) * 1000;
    const rows = journal
      .filter(
        (r) =>
          r.patient_id === step.patientId &&
          r.branch_id === step.branchId &&
          r.rec_status !== 0 &&
          r.id !== step.sourceAppointmentId &&
          !taken?.has(r.id) &&
          startMs(r) >= from &&
          (r.details ?? []).some((d) => d.service_id === serviceId && d.detail_status !== 0),
      )
      .sort((a, b) => startMs(a) - startMs(b));
    const done = rows.find((r) => r.status === 2 && startMs(r) <= nowMs);
    if (done) return { status: 'done', appointmentId: done.id, row: done };
    // Предстоящая — ещё не закончилась. Прошедшая без отметки «пришёл» шаг не закрывает.
    const upcoming = rows.find((r) => r.status !== 3 && endMs(r) > nowMs);
    if (upcoming) return { status: 'booked', appointmentId: upcoming.id, row: upcoming };
  }
  // Условный шаг («если ТТГ выше нормы») не просрочивается: выполнилось ли условие, знает только врач и пациент.
  if (step.dueTo && step.dueTo < today && !step.condition) return { status: 'overdue', appointmentId: null };
  return { status: 'confirmed', appointmentId: null };
}

export interface ResolvedStep {
  live: { status: CareStep['status']; appointmentId: number | null };
  row?: RawJournal;
  lost: ReturnType<typeof lostVisit>;
}

/**
 * Статусы всех шагов одного пациента по его журналу. Одна запись MyDoc закрывает не больше одного шага:
 * два самостоятельных назначения одной услуги («ОАК сейчас» и «ОАК через 3 месяца», УЗИ от двух врачей)
 * требуют двух записей. Шаги разбирают записи по порядку: раньше подписанный протокол, затем раньше срок.
 * Так же и отменённая запись открывает заново только один шаг. Порядок одинаков у врача и у пациента.
 */
export function resolveSteps(steps: StoredStep[], journal: RawJournal[], nowMs: number): Map<string, ResolvedStep> {
  const at = (s: StoredStep) => s.protocolAt ?? `${s.protocolDate}T00:00:00Z`;
  const order = [...steps].sort(
    (a, b) => at(a).localeCompare(at(b)) || (a.dueFrom ?? a.dueTo ?? '9999').localeCompare(b.dueFrom ?? b.dueTo ?? '9999') || a.id.localeCompare(b.id),
  );
  // Запись, уже закреплённая за шагом вне статуса «подтверждён» (выполнен вручную), другим шагам не достаётся.
  const taken = new Set<number>(order.filter((s) => s.status !== 'confirmed' && s.appointmentId).map((s) => s.appointmentId as number));
  const lives = new Map<string, ReturnType<typeof liveRow>>();
  for (const st of order) {
    const live = liveRow(st, journal, nowMs, taken);
    if (st.status === 'confirmed' && live.row && (live.status === 'booked' || live.status === 'done')) taken.add(live.row.id);
    lives.set(st.id, live);
  }
  const lostTaken = new Set<number>();
  const out = new Map<string, ResolvedStep>();
  for (const st of order) {
    const { row, ...live } = lives.get(st.id)!;
    const lost = lostVisit(st, journal, nowMs, taken, lostTaken);
    if (lost) lostTaken.add(lost.rowId);
    out.set(st.id, { live, row, lost });
  }
  return out;
}

export function careRoutes(deps: CareDeps) {
  const r = new Hono<AuthVars>();
  const { registry, sessions, store } = deps;
  const now = deps.now ?? Date.now;

  const allowedBranches = (d: DoctorRecord) => new Set([...d.branchIds, ...d.scheduleBranchIds]);

  const doctorInBranch = (s: SessionRecord, branchId: number) => {
    if (!Number.isInteger(branchId) || branchId <= 0) throw badRequest('Выберите филиал.');
    const doctor = s.doctors.find((d) => allowedBranches(d).has(branchId));
    const tenant = doctor && registry.get(doctor.tenantId);
    if (!doctor || !tenant) throw notFound('Филиал не найден.');
    return { doctor, tenant };
  };

  const branchServices = async (tenant: Tenant, branchId: number): Promise<Service[]> => {
    const res = await tenant.client.get<{ services: RawBookingService[] }>('bookingservices', { branch_id: branchId }, TTL.booking);
    return (res.Data?.services ?? []).map(mapBookingService).filter((s) => s.branchId === branchId);
  };

  const specialtyOf = async (tenant: Tenant, userId: number, branchId: number): Promise<string> => {
    const catalog = new Catalog(tenant);
    const [positions, ups] = await Promise.all([catalog.positions(), catalog.userPositions()]);
    const name = new Map(positions.map((p) => [p.id, p.name.trim()]));
    return ups
      .filter((u) => u.user_id === userId && u.branch_id === branchId)
      .map((u) => name.get(Number(u.pos_id)) ?? '')
      .filter((n) => n && !/администр|регистрат|кассир/i.test(n))
      .join(', ');
  };

  /** Протокол, к которому врач предлагает шаги: свой подписанный из приложения или подписанный в MyDoc при связи с пациентом. */
  const protocolForDoctor = async (s: SessionRecord, rawId: string): Promise<{ protocol: Protocol; tenant: Tenant; doctor: DoctorRecord }> => {
    if (rawId.startsWith('local:')) {
      const p = store.values<LocalProtocol>(LOCAL_PROTOCOLS).find((x) => x.id === rawId);
      const doctor = p && s.doctors.find((d) => d.tenantId === p.tenantId && d.userId === p.doctorId);
      const tenant = doctor && registry.get(doctor.tenantId);
      if (!p || !doctor || !tenant || !p.final) throw notFound('Протокол не найден.');
      return { protocol: p, tenant, doctor };
    }
    const id = parseProtocolId(rawId.replace(/^mydoc:/, ''));
    for (const doctor of s.doctors) {
      const tenant = registry.get(doctor.tenantId);
      if (!tenant) continue;
      const rows = (await tenant.client.get<RawSeeing[]>('patientseeing', { id, limit: 1 }, TTL.booking)).Data ?? [];
      const row = rows.find((x) => x.id === id && x.status === 1);
      if (!row) continue;
      // Чужой протокол врач видит только при связи с пациентом (иначе 404, как несуществующий).
      await assertCareRelation(registry, s, tenant.config.id, row.patient_id);
      if (row.user_id !== doctor.userId && !allowedBranches(doctor).has(row.branch_id)) throw notFound('Протокол не найден.');
      const names = await new Catalog(tenant).resolvers();
      const journal = await patientJournal(tenant, row.patient_id);
      const protocol = mapSeeing(row, { tenantId: tenant.config.id, doctorName: names.doctorName, appointmentId: linkAppointment(row, journal) });
      return { protocol, tenant, doctor };
    }
    throw notFound('Протокол не найден.');
  };

  const toStored = (d: StepDraft & { engineServiceId?: number | null; memKey?: string }, p: Protocol, doctor: DoctorRecord, protocolDate: ISODate, stamp: string): StoredStep => ({
    id: `step:${crypto.randomUUID()}`,
    tenantId: p.tenantId,
    branchId: p.branchId,
    patientId: p.patientId,
    protocolId: p.id,
    kind: d.kind,
    quote: d.quote,
    title: d.title,
    dueFrom: d.dueFrom,
    dueTo: d.dueTo,
    dueReason: d.dueReason,
    match: d.match,
    noMatchReason: d.match && !d.alternatives ? undefined : d.noMatchReason,
    alternatives: d.alternatives,
    ...(d.condition ? { condition: d.condition } : {}),
    status: 'suggested',
    appointmentId: null,
    updatedAt: stamp,
    doctorId: doctor.userId,
    protocolDate,
    protocolAt: p.createdAt,
    sourceAppointmentId: p.appointmentId ?? null,
    concept: d.concept,
    suggested: { title: d.title, serviceId: d.match?.serviceId ?? null, dueFrom: d.dueFrom, dueTo: d.dueTo, ...(d.condition ? { condition: d.condition } : {}), engineServiceId: d.engineServiceId ?? d.match?.serviceId ?? null },
    ...(d.memKey ? { memKey: d.memKey } : {}),
    createdAt: stamp,
  });

  /** Демо-аккаунт общий для всех экспертов: память его сессии — в песочнице и в общую память филиала не попадает. */
  const actorOf = (s: SessionRecord, tenantId: string, branchId: number, doctorId: number): MemoryActor => ({ tenantId, branchId, doctorId, ...(s.demo ? { sandbox: s.sid } : {}) });

  /**
   * Подсказка после правил движка. Порядок и права:
   * 1) память выбора врача (и филиала) — только явные решения врачей, только совместимые с текстом услуги;
   * 2) смысловой поиск BGE-M3 — только когда правила ничего не нашли и не было неоднозначности, только на тестовом стенде,
   *    с порогом, отрывом от второго варианта и строгой проверкой уточнений. Иначе — только варианты для выбора врачом.
   * Всё это — предложение: шаг уходит пациенту только после подтверждения врачом.
   */
  const enrich = async (d: StepDraft, tenant: Tenant, branchId: number, services: Service[], actor: MemoryActor, synthetic: boolean) => {
    const bookable = services.filter((x) => x.online !== false);
    const memKey = memoryKey(d.kind, d.concept, d.quote);
    const out: StepDraft & { engineServiceId: number | null; memKey: string } = { ...d, engineServiceId: d.match?.serviceId ?? null, memKey };
    if (d.concept === 'manual') return out;
    const mem = lookupMemory(store, actor, memKey, bookable, (svc) => serviceGuard(d.quote, svc, false), now(), {
      quote: d.quote,
      engineServiceId: d.match?.serviceId ?? null,
      alternatives: (d.alternatives ?? []).map((a) => a.serviceId),
    });
    if (mem.suggestion) {
      const m = mem.suggestion;
      const prev = d.match && d.match.serviceId !== m.serviceId ? [{ serviceId: d.match.serviceId, serviceName: d.match.serviceName }] : [];
      out.match = { serviceId: m.serviceId, serviceName: m.serviceName, branchId, confidence: m.confidence, method: 'learned', reason: m.reason };
      out.alternatives = [...prev, ...(d.alternatives ?? []).filter((a) => a.serviceId !== m.serviceId)].slice(0, 5);
      if (!out.alternatives.length) out.alternatives = undefined;
      out.noMatchReason = undefined;
      return out;
    }
    if (mem.conflict?.length && !d.match) {
      const names = mem.conflict.map((x) => `«${x.serviceName}» (${x.doctors})`).join(', ');
      out.alternatives = [...mem.conflict.map((x) => ({ serviceId: x.serviceId, serviceName: x.serviceName })), ...(d.alternatives ?? []).filter((a) => !mem.conflict!.some((x) => x.serviceId === a.serviceId))].slice(0, 5);
      out.noMatchReason = `Врачи филиала выбирали по-разному: ${names}. Выберите услугу.`;
      return out;
    }
    const engineRefusedAmbiguity = !d.match && (d.alternatives?.length ?? 0) > 1;
    if (d.match || engineRefusedAmbiguity || !synthetic || !deps.semantic || deps.semantic.allowed(tenant.config)) return out;
    const res = await deps.semantic.search(tenant.config, branchId, d.quote, bookable, { limit: 5, actor: actor.sandbox ?? `${actor.tenantId}:${actor.doctorId}`, guard: (svc) => serviceGuard(d.quote, svc, false) });
    if (res.mode !== 'semantic') return out;
    // Вид распознан, а услуги такого вида нет — модель только перечисляет варианты, сама не предлагает.
    const mayPropose = !specificConcept(d.concept);
    const ok = res.items.filter((x) => !x.incompatible);
    const top = ok[0];
    const second = ok[1]?.score ?? 0;
    const topSvc = top && bookable.find((x) => x.id === top.serviceId);
    if (mayPropose && top && topSvc && top.score >= SEMANTIC_POLICY.proposeTau && top.score - second >= SEMANTIC_POLICY.proposeMargin && !serviceGuard(d.quote, topSvc, true)) {
      out.match = {
        serviceId: top.serviceId,
        serviceName: top.serviceName,
        branchId,
        confidence: Math.round(Math.min(0.8, top.score) * 100) / 100,
        method: 'ai',
        reason: `Правила не нашли услугу; ближайшая по смыслу (BGE-M3, сходство ${top.score.toFixed(2)}). Проверьте: похожая не значит та же.`,
      };
      out.noMatchReason = undefined;
    }
    const alts = ok.filter((x) => x.serviceId !== out.match?.serviceId).slice(0, 4).map((x) => ({ serviceId: x.serviceId, serviceName: x.serviceName }));
    out.alternatives = alts.length ? alts : d.alternatives;
    return out;
  };

  const stepsOfProtocol = (tenantId: string, protocolId: string) =>
    store.values<StoredStep>(CARE_STEPS).filter((x) => x.tenantId === tenantId && x.protocolId === protocolId);

  /**
   * Предложить шаги. Повторный вызов заменяет только неразобранные предложения:
   * подтверждённые и отклонённые врачом шаги остаются как есть и не дублируются.
   */
  r.post('/doctor/protocols/:id/care-steps/suggest', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const { protocol, tenant, doctor } = await protocolForDoctor(s, c.req.param('id'));
    const [services, specialty] = await Promise.all([branchServices(tenant, protocol.branchId), specialtyOf(tenant, protocol.doctorId, protocol.branchId)]);
    const protocolDate = todayAlmaty(Date.parse(protocol.createdAt));
    const existing = stepsOfProtocol(tenant.config.id, protocol.id);
    const actor = actorOf(s, tenant.config.id, protocol.branchId, doctor.userId);
    const decided = existing.filter((x) => x.status !== 'suggested' || x.manual);
    const engineId = (x: StoredStep) => (x.suggested.engineServiceId !== undefined ? x.suggested.engineServiceId : x.suggested.serviceId);
    const same = (d: StepDraft, x: StoredStep) => x.concept === d.concept && engineId(x) === (d.match?.serviceId ?? null) && x.quote === d.quote;
    const stamp = new Date(now()).toISOString();
    const bookable = services.filter((x) => x.online !== false);
    // Nexus Orchestrator: разбор (правила → память → BGE-M3 по утверждённой политике) теми же функциями, что и раньше,
    // затем независимые проверки агентов. Предложение не меняется; трасса — дополнительная информация только врачу.
    let fresh: StoredStep[] = [];
    const { trace } = await nexusSuggest(
      {
        sections: protocol.sections,
        ctx: { date: protocolDate, title: protocol.title, specialty, services },
        isDecided: (d) => decided.some((x) => same(d, x)),
        decided: decided.map(publicStep),
        enrich: (d) => enrich(d, tenant, protocol.branchId, services, actor, isDemoProtocolId(protocol.id)),
        memory: (d) =>
          lookupMemory(store, actor, memoryKey(d.kind, d.concept, d.quote), bookable, (svc) => serviceGuard(d.quote, svc, false), now(), {
            quote: d.quote,
            engineServiceId: d.match?.serviceId ?? null,
            alternatives: (d.alternatives ?? []).map((a) => a.serviceId),
          }),
        materialize: (enriched) => {
          // Добавленные врачом вручную шаги повторный разбор не трогает.
          for (const old of existing) if (old.status === 'suggested' && !old.manual) store.delete(CARE_STEPS, old.id);
          fresh = enriched.map((d) => toStored(d, protocol, doctor, protocolDate, stamp));
          for (const st of fresh) store.set(CARE_STEPS, st.id, st);
          return fresh.map(publicStep);
        },
        // Независимая сверка по смыслу — отдельным лимитом, чтобы не занимать лимит поиска врача в «Другой услуге».
        semantic: deps.semantic
          ? {
              off: isDemoProtocolId(protocol.id) ? deps.semantic.allowed(tenant.config) : SemanticSearch.REAL_PROTOCOL_OFF,
              search: (quote, guard) =>
                deps.semantic!.search(tenant.config, protocol.branchId, quote, bookable, { limit: 5, guard, actor: `nexus:${actor.sandbox ?? `${actor.tenantId}:${actor.doctorId}`}` }),
            }
          : null,
      },
      { now },
    );
    const list = linkSteps([...decided, ...fresh].map(publicStep));
    const body: CareSuggestResponse = { ...envelope(list, { source: 'local', tenantId: tenant.config.id, branchId: protocol.branchId }), ...(trace ? { nexusTrace: trace } : {}) };
    return c.json(body);
  });

  /**
   * Шаг, который врач добавил сам (движок его не нашёл). Попадает в неразобранные и уходит пациенту вместе с остальными.
   * Сколько шагов добавлено вручную — метрика пропусков разбора на реальных протоколах.
   */
  r.post('/doctor/protocols/:id/care-steps', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const { protocol, tenant, doctor } = await protocolForDoctor(s, c.req.param('id'));
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const title = typeof body?.title === 'string' ? body.title.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim() : '';
    if (!title || Array.from(title).length > 120) throw badRequest('Название шага: от 1 до 120 символов.');
    const kinds = ['follow_up', 'diagnostic', 'lab', 'specialist'] as const;
    const kind = kinds.find((k) => k === body?.kind);
    if (!kind) throw badRequest('Тип шага: follow_up, diagnostic, lab или specialist.');
    const dueTo = body?.dueTo ?? null;
    if (dueTo !== null && (typeof dueTo !== 'string' || !ISO_DAY.test(dueTo) || Number.isNaN(Date.parse(dueTo)))) throw badRequest('Срок в формате ГГГГ-ММ-ДД.');
    let match: ServiceMatch | null = null;
    if (body?.serviceId !== undefined && body.serviceId !== null) {
      const svc = (await branchServices(tenant, protocol.branchId)).find((x) => x.id === Number(body.serviceId) && x.online !== false);
      if (!svc) throw badRequest('Такой услуги нет в прайсе филиала.');
      match = { serviceId: svc.id, serviceName: svc.name, branchId: svc.branchId, confidence: 1, method: 'exact' };
    }
    if (stepsOfProtocol(tenant.config.id, protocol.id).length >= MAX_STEPS) throw badRequest('У протокола уже 30 шагов.');
    const stamp = new Date(now()).toISOString();
    const draft: StepDraft = {
      kind,
      concept: 'manual',
      quote: 'Добавлено врачом',
      title,
      dueFrom: null,
      dueTo: dueTo as ISODate | null,
      dueReason: dueTo ? 'Срок выбран врачом.' : 'Срок не указан.',
      match,
      noMatchReason: match ? undefined : 'Услугу подберёт администратор.',
    };
    const st = { ...toStored(draft, protocol, doctor, todayAlmaty(Date.parse(protocol.createdAt)), stamp), manual: true };
    store.set(CARE_STEPS, st.id, st);
    return c.json(envelope(publicStep(st), { source: 'local', tenantId: tenant.config.id, branchId: protocol.branchId }));
  });

  /**
   * Что движок прочитал, но не сделал шагом, и почему: отменено, выполнено, анамнез, отказ, «не нужно», предмет условия.
   * Врач видит, что ничего не потеряно молча, и при несогласии добавляет шаг вручную. Только врачу протокола.
   */
  r.get('/doctor/protocols/:id/care-steps/skipped', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const { protocol, tenant } = await protocolForDoctor(s, c.req.param('id'));
    const [services, specialty] = await Promise.all([branchServices(tenant, protocol.branchId), specialtyOf(tenant, protocol.doctorId, protocol.branchId)]);
    const { skipped } = analyzeSteps(protocol.sections, { date: todayAlmaty(Date.parse(protocol.createdAt)), title: protocol.title, specialty, services });
    return c.json(envelope(skipped, { source: 'local', tenantId: tenant.config.id, branchId: protocol.branchId }));
  });

  /** Шаги протокола (для повторного открытия экрана врача). */
  r.get('/doctor/protocols/:id/care-steps', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const { protocol, tenant } = await protocolForDoctor(s, c.req.param('id'));
    return c.json(envelope(linkSteps(stepsOfProtocol(tenant.config.id, protocol.id).map(publicStep)), { source: 'local', tenantId: tenant.config.id, branchId: protocol.branchId }));
  });

  /**
   * Решение врача по шагам. Из запроса берём только id, решение и правки (название, срок, услуга);
   * пациент, филиал и протокол — из сохранённого шага. Услугу проверяем по прайсу филиала.
   */
  r.post('/doctor/care-steps/confirm', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const body = (await c.req.json().catch(() => null)) as { steps?: unknown } | null;
    const input = Array.isArray(body?.steps) ? (body!.steps as Array<Record<string, unknown>>) : null;
    if (!input || input.length === 0 || input.length > MAX_STEPS) throw badRequest('Передайте от 1 до 30 шагов.');
    const stamp = new Date(now()).toISOString();
    const servicesCache = new Map<string, Service[]>();
    const out: StoredStep[] = [];
    const updates: StoredStep[] = [];
    const before = new Map<string, StoredStep>();
    for (const raw of input) {
      const id = typeof raw?.id === 'string' ? raw.id : '';
      const step = store.get<StoredStep>(CARE_STEPS, id);
      const doctor = step && s.doctors.find((d) => d.tenantId === step.tenantId && d.userId === step.doctorId);
      const tenant = doctor && registry.get(doctor.tenantId);
      if (!step || !doctor || !tenant) throw notFound('Шаг не найден.');
      const decision = raw.status;
      if (decision !== 'confirmed' && decision !== 'dismissed') throw badRequest('Решение: confirmed или dismissed.');
      const next: StoredStep = { ...step, status: decision, decidedAt: stamp, updatedAt: stamp };

      if (raw.title !== undefined) {
        const title = typeof raw.title === 'string' ? raw.title.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim() : '';
        if (!title || Array.from(title).length > 120) throw badRequest('Название шага: от 1 до 120 символов.');
        next.title = title;
      }
      for (const k of ['dueFrom', 'dueTo'] as const) {
        if (raw[k] === undefined) continue;
        const v = raw[k];
        if (v !== null && (typeof v !== 'string' || !ISO_DAY.test(v) || Number.isNaN(Date.parse(v)))) throw badRequest('Срок в формате ГГГГ-ММ-ДД.');
        next[k] = v as ISODate | null;
      }
      if (next.dueFrom && next.dueTo && next.dueFrom > next.dueTo) throw badRequest('Начало срока позже окончания.');
      if (raw.dueFrom !== undefined || raw.dueTo !== undefined) next.dueReason = 'Срок выбран врачом.';
      if (raw.condition !== undefined) {
        // Снять условие можно только явным решением врача: шаг станет обязательным и сможет просрочиться.
        if (raw.condition === null) {
          if (next.condition) {
            delete next.condition;
            next.conditionClearedAt = stamp;
            next.conditionLog = [...(next.conditionLog ?? []), { at: stamp, event: 'cleared', by: 'doctor' }];
            if (next.conditionReport?.status === 'pending') next.conditionReport = { ...next.conditionReport, decidedAt: stamp };
          }
        } else {
          // Новое условие придумать нельзя: так можно было бы спрятать просроченный шаг из списка потерянных.
          // Разрешено только вернуть исходное условие из протокола.
          if (typeof raw.condition !== 'string' || !step.suggested.condition || raw.condition.trim() !== step.suggested.condition) {
            throw badRequest('Условие можно только снять или вернуть исходное из протокола.');
          }
          if (!step.condition) next.conditionLog = [...(next.conditionLog ?? []), { at: stamp, event: 'restored', by: 'doctor' }];
          next.condition = step.suggested.condition;
          next.conditionClearedAt = undefined;
          next.conditionReport = undefined;
        }
      }
      if (raw.conditionKind !== undefined) {
        if (raw.conditionKind !== 'everyday' && raw.conditionKind !== 'clinical') throw badRequest('Кто решает об условии: everyday или clinical.');
        if (!next.condition) throw badRequest('У шага нет условия.');
        if (raw.conditionKind !== conditionKindOf(next)) next.conditionLog = [...(next.conditionLog ?? []), { at: stamp, event: 'kind', by: 'doctor', kind: raw.conditionKind }];
        next.conditionKindByDoctor = raw.conditionKind;
      }
      if (raw.conditionReport !== undefined) {
        // Врач решил, что условие пока не наступило: шаг остаётся условным, пациент может сообщить снова.
        if (raw.conditionReport !== 'declined') throw badRequest('Ответ на сообщение пациента: declined или снять условие.');
        if (!next.condition || next.conditionReport?.status !== 'pending') throw badRequest('Сообщения пациента об условии нет.');
        next.conditionReport = { ...next.conditionReport, status: 'declined', decidedAt: stamp };
        next.conditionLog = [...(next.conditionLog ?? []), { at: stamp, event: 'declined', by: 'doctor' }];
      }
      if (raw.serviceId !== undefined) {
        if (raw.serviceId === null) {
          next.match = null;
          next.noMatchReason = 'Услугу выберет администратор.';
        } else {
          const sid = Number(raw.serviceId);
          const key = `${tenant.config.id}:${step.branchId}`;
          if (!servicesCache.has(key)) servicesCache.set(key, await branchServices(tenant, step.branchId));
          const svc = servicesCache.get(key)!.find((x) => x.id === sid && x.online !== false);
          if (!svc) throw badRequest('Такой услуги нет в прайсе филиала.');
          if (svc.id !== step.match?.serviceId) {
            // Ручной выбор не обходит проверку совместимости: несовместимую услугу врач подтверждает явно,
            // и предупреждение остаётся в шаге.
            const warning = serviceGuard(step.quote, svc, false);
            if (warning && (raw as { acknowledgeIncompatible?: unknown }).acknowledgeIncompatible !== true) {
              throw new GatewayError('CONFLICT', 409, `«${svc.name}» не совпадает с рекомендацией «${step.quote}»: ${warning} Выберите другую услугу или подтвердите выбор явно.`);
            }
            const match: ServiceMatch = { serviceId: svc.id, serviceName: svc.name, branchId: svc.branchId, confidence: 1, method: 'exact',
              ...(warning ? { warning, reason: `Выбрано врачом, несмотря на предупреждение: ${warning}` } : {}) };
            next.match = match;
          }
          next.noMatchReason = undefined;
        }
        next.alternatives = undefined;
      }
      next.edited =
        next.title !== step.suggested.title ||
        (next.match?.serviceId ?? null) !== step.suggested.serviceId ||
        next.dueFrom !== step.suggested.dueFrom ||
        next.dueTo !== step.suggested.dueTo ||
        (next.condition ?? null) !== (step.suggested.condition ?? null);
      updates.push(next);
      before.set(next.id, step);
    }
    // Всё проверено — сохраняем разом: ошибка в одном шаге не оставляет половину решений.
    for (const next of updates) {
      store.set(CARE_STEPS, next.id, next);
      out.push(next);
      remember(s, next, before.get(next.id)!);
    }
    return c.json(envelope(linkSteps(out.map(publicStep)), { source: 'local' }));
  });

  /**
   * Память выбора: записываем только явное решение врача — услугу, выбранную вместо предложенной (или когда её не было),
   * и подтверждённую подсказку памяти. Подтверждение собственного выбора движка не записываем: правила и так его повторят.
   */
  function remember(s: SessionRecord, st: StoredStep, prev: StoredStep) {
    if (st.status !== 'confirmed' || st.manual || !st.memKey || !st.match) return;
    // Выбор вопреки предупреждению о несовместимости — решение врача по этому случаю, а не образец для подсказок.
    if (st.match.warning) return;
    // Повторное подтверждение того же решения — не новый выбор: счётчик не накручиваем.
    if (prev.status === 'confirmed' && prev.match?.serviceId === st.match.serviceId) return;
    const suggestedId = st.suggested.serviceId;
    const wasLearned = st.match.method === 'learned' && st.match.serviceId === suggestedId;
    const changed = st.match.serviceId !== suggestedId;
    if (!wasLearned && !changed) return;
    recordChoice(store, actorOf(s, st.tenantId, st.branchId, st.doctorId), st.memKey, {
      at: st.decidedAt ?? new Date(now()).toISOString(),
      serviceId: st.match.serviceId,
      serviceName: st.match.serviceName,
      quote: st.quote,
      action: wasLearned ? 'accepted' : 'chosen',
    });
  }

  /** «Мои соответствия»: что помнится и почему. Демо-аккаунт видит только память своей сессии. */
  r.get('/doctor/memory', sessions.require('doctor'), (c) => {
    const s = sessionOf(c);
    const branchId = Number(c.req.query('branchId'));
    const { doctor, tenant } = doctorInBranch(s, branchId);
    const list: DoctorMemoryEntry[] = listMemory(store, actorOf(s, tenant.config.id, branchId, doctor.userId), now());
    return c.json(envelope(list, { source: 'local', tenantId: tenant.config.id, branchId }));
  });

  /** Забыть выбор: память перестаёт предлагать эту услугу, история остаётся для разбора. */
  r.post('/doctor/memory/forget', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const body = (await c.req.json().catch(() => null)) as { branchId?: unknown; key?: unknown } | null;
    const branchId = Number(body?.branchId);
    const key = typeof body?.key === 'string' ? body.key : '';
    if (!key || key.length > 300) throw badRequest('Неверный ключ.');
    const { doctor, tenant } = doctorInBranch(s, branchId);
    const forgotten = forgetChoice(store, actorOf(s, tenant.config.id, branchId, doctor.userId), key, new Date(now()).toISOString());
    return c.json(envelope({ forgotten }, { source: 'local', tenantId: tenant.config.id, branchId }));
  });

  /**
   * Поиск услуги в окне «Другая услуга». С моделью — по смыслу и словам, без неё — по словам (причину показываем).
   * stepId — шаг врача: услуги, не совместимые с его рекомендацией, уходят в конец с причиной.
   */
  r.get('/doctor/services/search', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const branchId = Number(c.req.query('branchId'));
    const q = (c.req.query('q') ?? '').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim();
    if (!q || Array.from(q).length > SEMANTIC_POLICY.queryMaxChars) throw badRequest('Запрос: от 1 до 200 символов.');
    const { doctor, tenant } = doctorInBranch(s, branchId);
    const stepId = c.req.query('stepId');
    let quote: string | null = null;
    let synthetic = false;
    if (stepId) {
      const st = store.get<StoredStep>(CARE_STEPS, stepId);
      if (!st || st.tenantId !== tenant.config.id || st.doctorId !== doctor.userId || st.branchId !== branchId) throw notFound('Шаг не найден.');
      quote = st.manual ? null : st.quote;
      synthetic = isDemoProtocolId(st.protocolId);
    }
    const services = (await branchServices(tenant, branchId)).filter((x) => x.online !== false);
    // Проверки движка — и для цитаты шага, и для свободного запроса: «УЗИ сердца» не должен выдать «УЗИ почек» первым.
    const text = quote ?? q;
    const concept = queryConcept(q) ?? (quote ? queryConcept(quote) : null);
    const guard = (svc: Service) =>
      serviceGuard(text, svc, false) ?? (concept && !concept.service.test(normalize(svc.name)) ? `другое исследование (нужно: ${concept.title.toLowerCase()}).` : null);
    const missing = concept && !services.some((x) => concept.service.test(normalize(x.name))) ? concept.title : null;
    // Без модели тот же поиск работает по словам и честно говорит почему.
    const res = await (deps.semantic ?? new SemanticSearch({ store, provider: null, now })).search(tenant.config, branchId, q, services, { limit: 8, guard, actor: s.sid, off: stepId && !synthetic ? SemanticSearch.REAL_PROTOCOL_OFF : null });
    // Услуги, которые движок узнаёт как то же исследование, — первыми, даже если по словам не похожи («УЗИ сердца» → «ЭхоКГ»).
    const same = concept ? services.filter((x) => concept.service.test(normalize(x.name)) && !guard(x)) : [];
    const ranked = [
      ...same.map((x) => ({ serviceId: x.id, serviceName: x.name, score: 1, incompatible: undefined as string | undefined })),
      ...res.items.filter((x) => !same.some((y) => y.id === x.serviceId)),
    ].slice(0, 8);
    const out: ServiceSearchResult = {
      items: ranked.map((x) => ({ serviceId: x.serviceId, serviceName: x.serviceName, score: Math.round(x.score * 100) / 100, ...(x.incompatible ? { incompatible: x.incompatible } : {}) })),
      mode: res.mode,
      ...(res.fallbackReason ? { fallbackReason: res.fallbackReason } : {}),
      ...(missing ? { missing } : {}),
    };
    return c.json(envelope(out, { source: 'local', tenantId: tenant.config.id, branchId }));
  });

  /** План пациента: только подтверждённые врачом шаги его карточек, статус — по живому журналу. */
  r.get('/patient/care-steps', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const q = c.req.query('branchId');
    const branchId = q ? Number(q) : undefined;
    if (branchId !== undefined && (!Number.isInteger(branchId) || branchId <= 0)) throw badRequest('Неверный филиал.');
    const out: CareStep[] = [];
    for (const rec of ownPatientRecords(s)) {
      const tenant = registry.get(rec.tenantId);
      if (!tenant) continue;
      const steps = store
        .values<StoredStep>(CARE_STEPS)
        .filter((x) => x.tenantId === rec.tenantId && x.patientId === rec.patientId && x.status === 'confirmed' && (branchId === undefined || x.branchId === branchId));
      // Демо-пациент общий для экспертов: показываем шаги только одного демонстрационного случая.
      const demo = activeDemoProtocolId(store.values<LocalProtocol>(LOCAL_PROTOCOLS).filter((p) => p.tenantId === rec.tenantId && p.patientId === rec.patientId), steps, s.demoCase);
      for (let i = steps.length - 1; i >= 0; i--) if (isDemoProtocolId(steps[i].protocolId) && steps[i].protocolId !== demo) steps.splice(i, 1);
      if (steps.length === 0) continue;
      const journal = await patientJournal(tenant, rec.patientId);
      // Те же шаги, что видит врач: подтверждённые и уже закрытые записью — порядок разбора записей у обоих один.
      const closed = store
        .values<StoredStep>(CARE_STEPS)
        .filter((x) => x.tenantId === rec.tenantId && x.patientId === rec.patientId && x.status !== 'confirmed' && x.appointmentId);
      const resolved = resolveSteps([...steps, ...closed], journal, now());
      for (const st of steps) {
        const { live, lost } = resolved.get(st.id)!;
        out.push({ ...patientStep(st), ...live, ...(lost ? { lostVisit: { day: lost.day, kind: lost.kind } } : {}) });
      }
    }
    const rank: Record<string, number> = { overdue: 0, confirmed: 1, booked: 2, done: 3 };
    out.splice(0, out.length, ...linkSteps(out));
    out.sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || (a.dueTo ?? '9999').localeCompare(b.dueTo ?? '9999'));
    return c.json(envelope(out, { source: 'local' }));
  });

  /**
   * Пациент сообщает врачу, что медицинское условие шага наступило. Это не подтверждение: запись по шагу
   * откроется, только когда врач снимет условие. Бытовое условие пациент решает сам — сообщать не нужно.
   */
  r.post('/patient/care-steps/:id/condition-report', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const step = store.get<StoredStep>(CARE_STEPS, c.req.param('id'));
    ownCareStepRecord(s, step);
    const st = step!;
    if (!st.condition) throw notFound('Шаг плана не найден.');
    if (conditionKindOf(st) !== 'clinical') throw new GatewayError('CONFLICT', 409, 'Это условие вы решаете сами: выберите время.');
    if (st.conditionReport?.status !== 'pending') {
      const stamp = new Date(now()).toISOString();
      const next: StoredStep = { ...st, conditionReport: { at: stamp, status: 'pending' }, conditionLog: [...(st.conditionLog ?? []), { at: stamp, event: 'reported', by: 'patient' }], updatedAt: stamp };
      store.set(CARE_STEPS, st.id, next);
      return c.json(envelope(patientStep(next), { source: 'local' }));
    }
    return c.json(envelope(patientStep(st), { source: 'local' }));
  });

  /** Шаги пациентов врача в филиале с живым статусом. */
  const doctorSteps = async (tenant: Tenant, doctor: DoctorRecord, branchId: number) => {
    const today = todayAlmaty(now());
    const steps = store
      .values<StoredStep>(CARE_STEPS)
      .filter((x) => x.tenantId === tenant.config.id && x.branchId === branchId && x.doctorId === doctor.userId && x.status === 'confirmed');
    const byPatient = new Map<number, StoredStep[]>();
    for (const st of steps) byPatient.set(st.patientId, [...(byPatient.get(st.patientId) ?? []), st]);
    const out: Array<{ step: StoredStep; live: ReturnType<typeof liveStatus>; row?: RawJournal; lost: ReturnType<typeof lostVisit> }> = [];
    for (const [pid, list] of byPatient) {
      const journal = await patientJournal(tenant, pid);
      // Записи распределяются по всем шагам пациента в филиале, не только по шагам этого врача: иначе
      // запись по шагу коллеги засчиталась бы и его шагу той же услуги.
      const all = store
        .values<StoredStep>(CARE_STEPS)
        .filter((x) => x.tenantId === tenant.config.id && x.patientId === pid && x.branchId === branchId && (x.status === 'confirmed' || x.appointmentId));
      const resolved = resolveSteps(all, journal, now());
      // Отмена важна, только пока шаг снова открыт: если пациент уже перезаписался или пришёл — не показываем.
      for (const st of list) out.push({ step: st, ...resolved.get(st.id)! });
    }
    return { today, out };
  };

  /**
   * Уведомления врачу (ТЗ 5.11), local: собираются из того, что шлюз уже знает, — без рассылок и без хранения.
   * Пациент записался по шагу врача; шаг просрочен без записи (условные не считаем); черновик протокола не подписан.
   * Текст без диагнозов и названий исследований: имя пациента и дата. Подробности — на экранах кабинета.
   */
  r.get('/doctor/notifications', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const branchId = Number(c.req.query('branchId'));
    const { doctor, tenant } = doctorInBranch(s, branchId);
    const { out } = await doctorSteps(tenant, doctor, branchId);
    const names = new Map<number, string>();
    const nameOf = async (pid: number) => {
      if (!names.has(pid)) {
        const p = ((await tenant.client.get<RawPatient[]>('patients', { id: pid, limit: 5 }, TTL.reference)).Data ?? []).find((x) => x.id === pid);
        names.set(pid, p?.fio.trim() || 'Пациент');
      }
      return names.get(pid)!;
    };
    const ddmm = (iso: string) => iso.slice(0, 10).split('-').reverse().slice(0, 2).join('.');
    const list: AppNotification[] = [];
    for (const { step, live, row, lost } of out) {
      // Одно уведомление на шаг: отмена важнее просрочки, id привязан к строке журнала — повтор запроса не плодит дубли.
      if (lost && !step.condition) {
        list.push({
          id: `step-lost:${step.id}:${lost.rowId}`, kind: 'care_step',
          event: { type: lost.kind === 'cancelled' ? 'step_cancelled' : 'step_no_show', patientName: await nameOf(step.patientId), date: ddmm(lost.day), late: live.status === 'overdue' },
          title: lost.kind === 'cancelled' ? 'Запись по вашему шагу отменена' : 'Пациент не пришёл по вашему шагу',
          body: `${await nameOf(step.patientId)} · запись на ${ddmm(lost.day)}. Новой записи нет${live.status === 'overdue' ? ', срок прошёл' : ''}.`,
          createdAt: new Date(Math.min(now(), Date.parse(`${lost.day}T00:00:00Z`) - ALMATY_OFFSET_SEC * 1000)).toISOString(), read: false, link: 'mydoc://doctor/care',
        });
      } else if (step.condition && step.conditionReport?.status === 'pending' && live.status === 'confirmed') {
        list.push({
          id: `step-condition:${step.id}:${step.conditionReport.at}`, kind: 'care_step', title: 'Пациент сообщает: условие шага наступило',
          event: { type: 'step_condition', patientName: await nameOf(step.patientId) },
          body: `${await nameOf(step.patientId)} · решите, снять ли условие. Пока условие не снято, запись по шагу закрыта.`,
          createdAt: step.conditionReport.at, read: false, link: 'mydoc://doctor/care',
        });
      } else if (live.status === 'booked' && row) {
        const hh = String(Math.floor(row.timefrom / 3600)).padStart(2, '0');
        const mm = String(Math.floor((row.timefrom % 3600) / 60)).padStart(2, '0');
        list.push({
          id: `step-booked:${step.id}`, kind: 'care_step', title: 'Пациент записался по вашему шагу',
          event: { type: 'step_booked', patientName: await nameOf(step.patientId), date: ddmm(dayTsToISO(row.day)), time: `${hh}:${mm}` },
          body: `${await nameOf(step.patientId)} · визит ${ddmm(dayTsToISO(row.day))} в ${hh}:${mm}`,
          createdAt: new Date((row.dateadd || Math.floor(now() / 1000)) * 1000).toISOString(), read: false, link: 'mydoc://doctor/care',
        });
      } else if (live.status === 'overdue' && !step.condition && step.dueTo) {
        list.push({
          id: `step-overdue:${step.id}`, kind: 'care_step', title: 'Шаг пациента просрочен без записи',
          event: { type: 'step_overdue', patientName: await nameOf(step.patientId), date: ddmm(step.dueTo) },
          body: `${await nameOf(step.patientId)} · срок до ${ddmm(step.dueTo)}`,
          createdAt: new Date(Date.parse(step.dueTo) + 86400_000 - ALMATY_OFFSET_SEC * 1000).toISOString(), read: false, link: 'mydoc://doctor/care',
        });
      }
    }
    for (const p of store.values<LocalProtocol>(LOCAL_PROTOCOLS)) {
      if (p.tenantId !== tenant.config.id || p.branchId !== branchId || p.doctorId !== doctor.userId || p.final) continue;
      list.push({
        id: `draft:${p.id}`, kind: 'system', title: 'Протокол не подписан',
        event: { type: 'draft_unsigned', patientName: await nameOf(p.patientId), date: ddmm(p.updatedAt) },
        body: `${await nameOf(p.patientId)} · черновик от ${ddmm(p.updatedAt)}. Пациент увидит протокол после подписи.`,
        createdAt: p.updatedAt, read: false, link: p.appointmentId ? `mydoc://doctor/protocol/${p.appointmentId}` : 'mydoc://doctor',
      });
    }
    list.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return c.json(envelope(list.slice(0, 50), { source: 'local', tenantId: tenant.config.id, branchId }));
  });

  /**
   * «Потерянные» шаги: срок прошёл или истекает в ближайшие 7 дней, а записи нет.
   * Это список для звонка администратора или напоминания, а не автоматическая рассылка.
   */
  r.get('/doctor/care-gaps', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const branchId = Number(c.req.query('branchId'));
    const { doctor, tenant } = doctorInBranch(s, branchId);
    const { today, out } = await doctorSteps(tenant, doctor, branchId);
    const soon = new Date(Date.parse(today) + 7 * 86400_000).toISOString().slice(0, 10);
    const rows: CareGapRow[] = [];
    for (const { step, live, lost } of out) {
      // Условный шаг — не потерянный визит, пока условие не наступило. Исключение: пациент сообщил о нём — нужен ответ врача.
      if (step.condition && !(step.conditionReport?.status === 'pending' && live.status === 'confirmed')) continue;
      if (step.condition) {
        const p = ((await tenant.client.get<RawPatient[]>('patients', { id: step.patientId, limit: 5 }, TTL.reference)).Data ?? []).find((x) => x.id === step.patientId);
        rows.push({ step: { ...publicStep(step), ...live }, patientName: p?.fio.trim() || 'Пациент', daysOverdue: 0, lastContactAt: step.conditionReport!.at, reason: 'condition_reported' });
        continue;
      }
      const isSoon = live.status === 'confirmed' && !!step.dueTo && step.dueTo <= soon;
      if (live.status !== 'overdue' && !isSoon && !lost) continue;
      const reason: CareGapRow['reason'] = lost ? lost.kind : live.status === 'overdue' ? 'overdue' : 'soon';
      const p = ((await tenant.client.get<RawPatient[]>('patients', { id: step.patientId, limit: 5 }, TTL.reference)).Data ?? []).find((x) => x.id === step.patientId);
      const daysOverdue = step.dueTo ? Math.round((Date.parse(today) - Date.parse(step.dueTo)) / 86400_000) : 0;
      rows.push({ step: { ...publicStep(step), ...live }, patientName: p?.fio.trim() || 'Пациент', daysOverdue, lastContactAt: null, reason, ...(lost ? { lostVisitDay: lost.day } : {}) });
    }
    rows.sort((a, b) => b.daysOverdue - a.daysOverdue);
    return c.json(envelope(rows, { source: 'local', tenantId: tenant.config.id, branchId }));
  });

  /**
   * Метрики филиала по шагам врача. Каждое число помечено: измерено по данным или оценка, и как посчитано.
   * Персональных данных нет — только счётчики и суммы.
   */
  /**
   * Статистика маршрутов для врача: качество разбора и выполнение рекомендаций. Денег здесь нет и не будет:
   * финансы — модуль analytics/economics.ts для будущего кабинета руководителя (решение пользователя 13.12).
   */
  r.get('/clinic/metrics', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const branchId = Number(c.req.query('branchId'));
    const { doctor, tenant } = doctorInBranch(s, branchId);
    const mine = store.values<StoredStep>(CARE_STEPS).filter((x) => x.tenantId === tenant.config.id && x.branchId === branchId && x.doctorId === doctor.userId);
    // Качество разбора считаем только по предложенным шагам; добавленные врачом — отдельная метрика пропусков.
    const all = mine.filter((x) => !x.manual);
    const manualCount = mine.filter((x) => x.manual).length;
    const decided = all.filter((x) => x.status === 'confirmed' || x.status === 'dismissed');
    const confirmed = all.filter((x) => x.status === 'confirmed');
    const edited = mine.filter((x) => x.status === 'confirmed' && x.edited);
    const { out } = await doctorSteps(tenant, doctor, branchId);
    const count = (st: CareStep['status']) => out.filter((o) => o.live.status === st).length;
    const pct = (a: number, b: number) => (b === 0 ? 0 : Math.round((100 * a) / b));
    const booked = out.filter((o) => o.live.status === 'booked' || o.live.status === 'done');
    const done = out.filter((o) => o.live.status === 'done');
    const open = new Set(out.filter((o) => !o.step.condition && (o.live.status === 'confirmed' || o.live.status === 'overdue')).map((o) => o.step.patientId));
    const conditional = out.filter((o) => o.step.condition && o.live.status === 'confirmed').length;
    const repeatDone = done.filter((o) => o.step.kind === 'follow_up').length;
    const matchedConfirmed = confirmed.filter((x) => x.match);
    // Динамика: визиты по шагам, состоявшиеся за последние 30 дней и за 30 дней до них.
    const t = now();
    const startOf = (o: (typeof out)[number]) => (o.row ? (o.row.day + o.row.timefrom) * 1000 : 0);
    const last30 = done.filter((o) => startOf(o) > t - 30 * 86400_000).length;
    const prev30 = done.filter((o) => startOf(o) <= t - 30 * 86400_000 && startOf(o) > t - 60 * 86400_000).length;

    const metrics: ClinicMetric[] = [
      { key: 'steps_confirmed', label: 'Шагов отправлено пациентам', value: out.length, unit: 'шт', basis: 'measured', formula: 'Подтверждённые вами шаги, включая добавленные вручную.' },
      { key: 'booked_or_done', label: 'Рекомендации выполняются', value: pct(booked.length, out.length), unit: '%', basis: 'measured', formula: 'Шаги, по которым есть запись или визит состоялся (журнал MyDoc), ÷ отправленные шаги.' },
      { key: 'done', label: 'Выполнено', value: done.length, unit: 'шт', basis: 'measured', formula: 'Визит по шагу состоялся: отметка «пришёл» в MyDoc после подписи протокола.' },
      { key: 'repeat_visits', label: 'Повторные приёмы состоялись', value: repeatDone, unit: 'шт', basis: 'measured', formula: 'Шаги «повторный приём», по которым пациент пришёл.' },
      { key: 'open_routes', label: 'Пациентов с незавершённым маршрутом', value: open.size, unit: 'шт', basis: 'measured', formula: 'Пациенты, у которых есть отправленный шаг без записи и без визита.' },
      { key: 'overdue', label: 'Просрочено без записи', value: count('overdue'), unit: 'шт', basis: 'measured', formula: 'Срок прошёл, записи на услугу шага в журнале нет. Условные шаги сюда не входят.' },
      { key: 'conditional', label: 'Условных шагов ждут условия', value: conditional, unit: 'шт', basis: 'measured', formula: 'Шаги вида «если … — …» без записи. Не считаются просроченными: наступило ли условие, решает врач и пациент.' },
      { key: 'done_last30', label: 'Выполнено за 30 дней', value: last30, unit: 'шт', basis: 'measured', formula: `Визиты по шагам за последние 30 дней. За предыдущие 30 дней: ${prev30}.` },
      { key: 'steps_suggested', label: 'Шагов предложено разбором', value: all.length, unit: 'шт', basis: 'measured', formula: 'Шаги, найденные в подписанных протоколах (без добавленных вручную).' },
      { key: 'accepted_as_is', label: 'Принято без правок', value: pct(confirmed.filter((x) => !x.edited).length, decided.length), unit: '%', basis: 'measured', formula: 'Подтверждено без изменений ÷ все ваши решения (подтверждено + отклонено).' },
      { key: 'edited', label: 'Исправлено вами', value: edited.length, unit: 'шт', basis: 'measured', formula: 'Подтверждённые шаги, в которых вы меняли название, услугу или срок.' },
      { key: 'added_manually', label: 'Добавлено вручную', value: manualCount, unit: 'шт', basis: 'measured', formula: 'Шаги, которые разбор не нашёл и вы добавили сами. Мера пропусков разбора.' },
      { key: 'dismissed', label: 'Отклонено', value: pct(decided.length - confirmed.length, decided.length), unit: '%', basis: 'measured', formula: 'Отклонено ÷ все ваши решения.' },
      { key: 'admin_hours', label: 'Время администратора', value: Math.round((matchedConfirmed.length * ADMIN_MIN_PER_STEP) / 6) / 10, unit: 'ч', basis: 'estimate', formula: `Шаги с подобранной услугой × ${ADMIN_MIN_PER_STEP} мин (найти рекомендацию в протоколе, подобрать услугу и срок). Норматив — гипотеза для пилота.` },
    ];
    return c.json(envelope(metrics, { source: 'local', tenantId: tenant.config.id, branchId }));
  });

  /**
   * Демонстрационный приём Nexus (только демо-вход врача на тестовом стенде).
   * Создаёт подписанный протокол с синтетическим текстом для демо-аккаунта пациента. В MyDoc ничего не пишет.
   * Разбор, правка и подтверждение — обычными маршрутами: эксперт проходит тот же путь, что и врач.
   */
  const demoKey = (p: Protocol) => `${p.tenantId}:${p.id}`;
  // Карточки демо-пациента: один поиск в MyDoc на 10 минут, чтобы частые нажатия не занимали общую очередь запросов к МИС.
  let demoPatients: { at: number; list: Awaited<ReturnType<typeof findPatients>> } | null = null;
  const demoPatientRecords = async (phone: string) => {
    if (!demoPatients || now() - demoPatients.at > 600_000) demoPatients = { at: now(), list: await findPatients(registry, phone) };
    return demoPatients.list;
  };
  r.post('/doctor/demo-case', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const body = (await c.req.json().catch(() => null)) as { branchId?: unknown; recommendations?: unknown } | null;
    const { doctor, tenant } = doctorInBranch(s, Number(body?.branchId));
    if (!s.demo || !deps.demoPatientPhone || !tenant.config.testStand) throw notFound('Демонстрационный приём доступен только при демо-входе на тестовом стенде.');
    const own = cleanDemoText(body?.recommendations);
    const pd = own ? personalDataIn(own) : null;
    if (pd) throw badRequest(`Похоже, в тексте есть персональные данные (${pd}). Демонстрационный приём — только для вымышленных рекомендаций: уберите их и повторите.`);
    const records = (await demoPatientRecords(deps.demoPatientPhone)).filter((p) => p.tenantId === tenant.config.id);
    // Сначала выбранный филиал; если там нет карточки демо-пациента — другой филиал этого врача, где она есть.
    const allowed = allowedBranches(doctor);
    const patient = records.find((p) => p.branchId === Number(body?.branchId)) ?? records.find((p) => allowed.has(p.branchId));
    if (!patient) throw notFound('У демо-пациента нет карточки в филиалах этого врача.');
    const branchId = patient.branchId;
    const stamp = new Date(now()).toISOString();
    const names = await new Catalog(tenant).resolvers();
    const protocol = demoProtocol({
      uuid: crypto.randomUUID(), tenantId: tenant.config.id, branchId, patientId: patient.patientId,
      doctorId: doctor.userId, doctorName: names.doctorName(doctor.userId), stamp,
      recommendations: own ?? undefined,
    });
    store.set(LOCAL_PROTOCOLS, demoKey(protocol), protocol);
    // Храним несколько последних случаев: остальные удаляем вместе с шагами, чтобы маршрут демо-пациента не разрастался.
    const demos = store.values<LocalProtocol>(LOCAL_PROTOCOLS).filter((p) => isDemoProtocolId(p.id)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    for (const old of demos.slice(DEMO_KEEP)) {
      store.prune<StoredStep>(CARE_STEPS, (st) => st.protocolId === old.id);
      store.delete(LOCAL_PROTOCOLS, demoKey(old));
    }
    return c.json(envelope(publicProtocol(protocol), { source: 'local', tenantId: tenant.config.id, branchId }));
  });

  return r;
}
