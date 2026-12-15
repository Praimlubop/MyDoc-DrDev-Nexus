import { beforeEach, describe, expect, it } from 'vitest';
import type { CareStep, NexusTrace, ProtocolSection, Service } from '../../contracts/api.ts';
import { createApp } from '../src/app.ts';
import { SemanticSearch, type EmbeddingProvider } from '../src/care/semantic.ts';
import { Store } from '../src/core/store.ts';
import { TENANTS, TenantRegistry } from '../src/core/tenants.ts';
import { MyDocClient } from '../src/mydoc/client.ts';
import type { SuggestIO } from '../src/nexus/agents.ts';
import { Orchestrator, planOrder, type NexusAgent } from '../src/nexus/orchestrator.ts';
import { safetyVerdict } from '../src/nexus/arbiter.ts';
import { redactDeep } from '../src/nexus/privacy.ts';
import { nexusSuggest } from '../src/nexus/suggest.ts';

// Только синтетические данные: телефоны, ИИН, имена и тексты протоколов выдуманы.
const SECRET = 'z'.repeat(32);
const OWNER = '77000000021';
const DOCTOR = '77000000023';
const DAY = (iso: string) => Date.parse(iso + 'T00:00:00Z') / 1000 - 5 * 3600;
const D0 = DAY('2030-01-05');
const ORDER = ['protocol', 'rules', 'memory', 'semantic', 'review', 'safety', 'continuity', 'scheduling', 'quality'];

function ser(v: unknown): string {
  if (typeof v === 'string') return `s:${Buffer.byteLength(v, 'utf8')}:"${v}";`;
  const entries = Array.isArray(v) ? v.map((x, i) => [i, x] as const) : Object.entries(v as object);
  return `a:${entries.length}:{${entries.map(([k, x]) => (typeof k === 'number' ? `i:${k};` : ser(k)) + ser(x)).join('')}}`;
}
const field = (label: string, type: string, value: string) => [label, type, '', '0', '0', value];
const seeing = (id: number, patientId: number, rec: string) => ({
  id, patient_id: patientId, user_id: 437, create_date: D0 + 10 * 3600 + 1200, status: 1, token: 'x', branch_id: 2, last_update_time: '',
  details: [
    { detail_id: id * 10 + 1, group_num: 1, group_name: 'Прием терапевта', data: ser([field('Жалобы', 'textarea', 'Синтетическая жалоба')]) },
    { detail_id: id * 10 + 2, group_num: 2, group_name: 'Рекомендации', data: ser([field('', 'textarea', rec)]) },
  ],
});
const bsvc = (id: number, name: string) => ({ id, cat_id: 1, branch_id: 2, name, cost: 1000, minCost: 1000, maxCost: 1000, duration: 1800, isonline: 1, status: 1, slots_count: 5, max_window: 30, first_date: null });

let rec: string;
let price: ReturnType<typeof bsvc>[];
let nowMs: number;

function fakeFetch(): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/', '');
    const q = url.searchParams;
    let data: unknown = [];
    if (path === 'patients') {
      const all = [{ id: 3001, branch_id: 2, fio: 'Пациентова Синтетика', dob: '01.01.1980', sex: 1, phone: OWNER, iin: null, online_access: 1, last_update_time: '' }];
      data = all.filter((p) => (!q.get('phone') || p.phone === q.get('phone')) && (!q.get('id') || String(p.id) === q.get('id')));
    }
    if (path === 'patientseeing') data = [seeing(701, 3001, rec)];
    if (path === 'journal') data = [{ id: 801, patient_id: 3001, master_id: 437, branch_id: 2, day: D0, timefrom: 36000, timeto: 37800, status: 2, rec_status: 1, dateadd: 0, comment: null, last_update_time: '', details: [{ detail_id: 801, service_id: 9370, cost: 0, serv_cost: 0, duration: 1800, detail_status: 1 }] }].filter((r) => !q.get('patient_id') || String(r.patient_id) === q.get('patient_id'));
    if (path === 'journalpayments') data = [];
    if (path === 'bookingservices') data = { categories: [], services: price };
    if (path === 'users') data = [{ id: 437, fullname: 'Врач Синтетический', username: DOCTOR }];
    if (path === 'userpositions') data = [{ id: 1, user_id: 437, pos_id: '5', branch_id: 2 }];
    if (path === 'positions') data = [{ id: 5, branch_id: 2, name: 'Терапевт' }];
    if (path === 'worktime') data = q.get('doc_id') === '437' ? [{ branch_id: 2 }] : [];
    if (path === 'branches') data = [{ id: 2, name: 'Филиал', short_name: 'Ф', director: '', bin: '' }];
    return new Response(JSON.stringify({ IsSuccess: true, Error: null, Data: data }), { status: 200 });
  };
}

function makeApp(embeddings: EmbeddingProvider | null = null) {
  const registry = new TenantRegistry({ MYDOC_TOKEN_MD: 'test' }, TENANTS, () => new MyDocClient({ token: 'test', minIntervalMs: 0, fetchImpl: fakeFetch(), now: () => nowMs }));
  const app = createApp(
    { SESSION_SECRET: SECRET, DEMO_MODE: '1', DEMO_PASSWORD: 'demo-pass', DEMO_PHONES: [OWNER, DOCTOR].join(','), DEMO_PATIENT_PHONE: OWNER, DEMO_DOCTOR_PHONE: DOCTOR },
    { registry, store: new Store(), now: () => nowMs, embeddings },
  );
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await app.request(`/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
  const login = async (role: 'patient' | 'doctor', phone: string) => {
    const r = await app.request('/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role, phone, password: 'demo-pass' }) });
    return ((await r.json()) as any).data.accessToken as string;
  };
  /** Синтетический демо-случай (local:demo-…): единственный протокол, чей текст может уходить в BGE-M3. */
  const demoCase = async (recommendations: string) => {
    const r = await app.request('/v1/auth/demo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'doctor' }) });
    const doc = ((await r.json()) as any).data.accessToken as string;
    const created = await call('POST', '/doctor/demo-case', doc, { branchId: 2, recommendations });
    expect(created.status).toBe(200);
    return { doc, id: encodeURIComponent(created.json.data.id as string) };
  };
  return { call, login, demoCase };
}

/** Настоящий протокол (mydoc:701) или, по умолчанию, синтетический демо-случай с тем же текстом (только он может уходить в BGE-M3). */
async function suggest(embeddings: EmbeddingProvider | null = null, real = false) {
  const ctx = makeApp(embeddings);
  let doc: string;
  let pid: string;
  if (real) {
    doc = await ctx.login('doctor', DOCTOR);
    pid = 'mydoc:701';
  } else {
    const d = await ctx.demoCase(rec);
    doc = d.doc;
    pid = d.id;
  }
  const res = await ctx.call('POST', `/doctor/protocols/${pid}/care-steps/suggest`, doc);
  expect(res.status).toBe(200);
  return { ...ctx, doc, pid, steps: res.json.data as CareStep[], trace: res.json.nexusTrace as NexusTrace };
}

/** Фальшивая модель (во внешний сервис ничего не уходит): «сдать …» и «глюкоза» — одно направление, остальное — другое. */
const disagreeing = (): EmbeddingProvider => ({
  model: 'fake',
  embed: async (texts) => texts.map((t) => (/^сдать|глюкоз/u.test(t) ? [1, 0, 0] : [0, 0, 1])),
});
const broken: EmbeddingProvider = { model: 'broken', embed: async () => { throw new Error('503'); } };
const agentOf = (t: NexusTrace, id: string) => t.agents.find((a) => a.id === id)!;
/** То, что видит врач в шаге, без случайных id и времени. */
const shape = (s: CareStep) => ({ kind: s.kind, quote: s.quote, title: s.title, dueFrom: s.dueFrom, dueTo: s.dueTo, match: s.match, alternatives: s.alternatives, condition: s.condition, noMatchReason: s.noMatchReason, status: s.status });

beforeEach(() => {
  nowMs = (D0 + 12 * 3600) * 1000;
  rec = 'Сдать ОАК через 2 недели. Консультация кардиолога. Аторвастатин 20 мг 1 раз в день.';
  price = [bsvc(9419, 'ОАК'), bsvc(9487, 'Консультация кардиолога'), bsvc(9370, 'Консультация врача терапевта'), bsvc(9440, 'Глюкоза крови')];
});

describe('Nexus Orchestrator: граф и трасса', () => {
  it('агенты выполняются в порядке графа; цикл в графе — ошибка', () => {
    const a = (id: any, after: any[]): NexusAgent<null> => ({ id, title: id, after, run: () => ({ input: '', did: '', decision: 'passed', reason: '' }) });
    const shuffled = [a('quality', ['review', 'safety']), a('review', ['rules', 'semantic']), a('semantic', ['memory']), a('safety', ['memory']), a('memory', ['protocol']), a('rules', ['protocol']), a('protocol', [])];
    const order = planOrder(shuffled).map((x) => x.id);
    for (const x of shuffled) for (const dep of x.after) expect(order.indexOf(dep)).toBeLessThan(order.indexOf(x.id));
    expect(() => planOrder([a('rules', ['review']), a('review', ['rules'])])).toThrow(/цикл/);
  });

  it('разбор возвращает трассу девяти агентов в порядке графа; пациенту трасса не уходит', async () => {
    const { trace, call, login, steps, doc } = await suggest(null, true);
    expect(trace.agents.map((x) => x.id)).toEqual(ORDER);
    expect(trace.summary.agents).toBe(9);
    for (const run of trace.agents) {
      expect(run.did.length).toBeGreaterThan(0);
      expect(['passed', 'flagged_for_doctor', 'blocked', 'skipped']).toContain(run.decision);
      expect(run.reason.length).toBeGreaterThan(0);
      expect(run.ms).toBeGreaterThanOrEqual(0);
    }
    expect(agentOf(trace, 'protocol').counts.steps).toBe(steps.length);
    // Лекарство шагом не стало, а Quality Agent подтверждает: ни препаратов, ни доз в предложениях.
    expect(steps.some((s) => /аторвастатин/iu.test(s.title))).toBe(false);
    expect(agentOf(trace, 'quality').checks.find((c) => /препаратов и доз/u.test(c.label))!.ok).toBe(true);
    // Scheduling Agent MyDoc не вызывает и только сообщает о Smart Schedule.
    expect(agentOf(trace, 'scheduling').counts.ready).toBeGreaterThan(0);
    // Повторное открытие (GET) и пациент: трассы нет.
    expect((await call('GET', '/doctor/protocols/mydoc:701/care-steps', doc)).json.nexusTrace).toBeUndefined();
    await call('POST', '/doctor/care-steps/confirm', doc, { steps: steps.map((s) => ({ id: s.id, status: 'confirmed' })) });
    const pat = await call('GET', '/patient/care-steps', await login('patient', OWNER));
    expect(pat.status).toBe(200);
    expect(pat.json.nexusTrace).toBeUndefined();
    expect(JSON.stringify(pat.json)).not.toMatch(/Review Agent|flagged_for_doctor/u);
  });

  it('в трассе нет персональных данных: ни ФИО, ни телефона, ни ИИН', async () => {
    rec = 'Повторный приём через 2 недели, связаться: Иванов Пётр +7 700 000 00 22, ИИН 000000000000. Анализ: Иванов Пётр 000000000000. ОАК через 2 недели.';
    const { trace } = await suggest(null, true);
    const text = JSON.stringify(trace);
    expect(text).not.toMatch(/Иванов|Пётр/u);
    expect(text).not.toMatch(/700\s?000\s?00\s?22|000000000000/u);
    expect(text).not.toContain('Пациентова');
    expect(text).not.toContain('3001'); // id пациента в трассу не пишем
    // Очистка не портит служебные id шагов.
    const r = redactDeep({ stepId: 'step:12345678-1234-1234-1234-123456789012', title: 'звонок 87011234567' });
    expect(r.value.stepId).toBe('step:12345678-1234-1234-1234-123456789012');
    expect(r.value.title).not.toContain('87011234567');
  });

  it('расхождение правил и смысла → flagged_for_doctor с обоими вариантами; выбор разбора не меняется', async () => {
    const { steps, trace } = await suggest(disagreeing());
    const cbc = steps.find((s) => /ОАК/u.test(s.quote))!;
    expect(cbc.match).toMatchObject({ serviceId: 9419 }); // правила выбрали ОАК и остались при своём
    const review = agentOf(trace, 'review');
    expect(review.decision).toBe('flagged_for_doctor');
    expect(review.counts.disagreements).toBeGreaterThanOrEqual(1);
    const flag = trace.flags.find((f) => f.agent === 'review' && f.stepId === cbc.id)!;
    expect(flag.decision).toBe('flagged_for_doctor');
    expect(flag.reason).toMatch(/разошлись/u);
    expect(flag.variants?.map((v) => [v.source, v.serviceId])).toEqual([['rules', 9419], ['semantic', 9440]]);
    expect(trace.summary.disagreements).toBeGreaterThanOrEqual(1);
    expect(trace.summary.needsDoctor).toBeGreaterThanOrEqual(1);
  });

  it('совпали правила и смысл → passed', async () => {
    const agreeing: EmbeddingProvider = { model: 'fake', embed: async (texts) => texts.map((t) => (/анализ крови|^оак/u.test(t) ? [1, 0, 0] : /кардиолог/u.test(t) ? [0, 1, 0] : [0, 0, 1])) };
    rec = 'ОАК через 2 недели. Консультация кардиолога.';
    const { trace } = await suggest(agreeing);
    const review = agentOf(trace, 'review');
    expect(review.decision).toBe('passed');
    expect(review.counts.agreed).toBe(2);
    expect(review.counts.disagreements).toBe(0);
  });

  it('Safety не пропускает несовместимый вариант: «УЗИ почек» без допплера на «УЗИ почек с допплерографией»', async () => {
    rec = 'УЗИ почек с допплерографией сосудов почек в течение 10 дней.';
    price = [...price, bsvc(9501, 'УЗИ почек')];
    const { steps, trace, call, doc } = await suggest(null, true);
    const us = steps.find((s) => /почек/u.test(s.quote))!;
    expect(us.match).toBeNull();
    const safety = agentOf(trace, 'safety');
    expect(safety.counts.blocked).toBeGreaterThanOrEqual(1);
    const flag = trace.flags.find((f) => f.agent === 'safety' && f.stepId === us.id && f.decision === 'blocked')!;
    expect(flag.variants?.map((v) => v.serviceId)).toContain(9501);
    expect(flag.reason).toMatch(/явным подтверждением/u);
    // И шлюз действительно не примет этот вариант без явного подтверждения врача.
    const res = await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: us.id, status: 'confirmed', serviceId: 9501 }] });
    expect(res.status).toBe(409);
  });

  it('медицинское условие — решение врача (Safety), бытовое — нет', async () => {
    rec = 'Если боли в правом подреберье сохранятся, консультация кардиолога. ОАК через 2 недели.';
    const { steps, trace } = await suggest(null, true);
    const cond = steps.find((s) => s.condition)!;
    expect(cond).toBeTruthy();
    expect(trace.flags.some((f) => f.agent === 'safety' && f.stepId === cond.id && /решает врач/u.test(f.reason))).toBe(true);
    expect(agentOf(trace, 'safety').counts.clinical).toBe(1);
  });

  it('модель недоступна → Semantic Agent skipped с причиной, разбор работает', async () => {
    const { steps, trace } = await suggest(broken);
    expect(steps.length).toBeGreaterThan(0);
    const sem = agentOf(trace, 'semantic');
    expect(sem.decision).toBe('skipped');
    expect(sem.reason).toMatch(/недоступна/u); // синтетический случай: модель вызвана и недоступна
    // Без модели Review работает на правилах и памяти и не падает.
    expect(agentOf(trace, 'review').decision).not.toBe('skipped');
  });

  it('без модели (локальный шлюз) → Semantic Agent skipped: «не подключена»', async () => {
    const { trace } = await suggest(null);
    expect(agentOf(trace, 'semantic').decision).toBe('skipped');
    expect(agentOf(trace, 'semantic').reason).toMatch(/не подключена/u);
  });

  it('настоящий протокол: BGE-M3 не вызывается ни разу, Semantic Agent skipped с причиной REAL_PROTOCOL_OFF', async () => {
    let calls = 0;
    const spy: EmbeddingProvider = { model: 'fake', embed: async (texts) => (calls++, texts.map(() => [1, 0, 0])) };
    rec = 'Анализ на глюкозу через неделю. ОАК через 2 недели. Консультация кардиолога.';
    const real = await suggest(spy, true);
    expect(calls).toBe(0);
    const sem = agentOf(real.trace, 'semantic');
    expect(sem.decision).toBe('skipped');
    expect(sem.reason).toContain(SemanticSearch.REAL_PROTOCOL_OFF);
    expect(real.steps.every((x) => !x.match || x.match.method !== 'ai')).toBe(true);
    expect(agentOf(real.trace, 'review').decision).not.toBe('skipped');
    // Тот же текст в синтетическом случае — модель работает.
    const demo = await suggest(spy);
    expect(calls).toBeGreaterThan(0);
    expect(agentOf(demo.trace, 'semantic').decision).not.toBe('skipped');
  });

  it('результат разбора не зависит от агентов проверки: с моделью-«спорщиком», со сломанной моделью и без модели — одно и то же', async () => {
    rec = 'Сдать ОАК через 2 недели. Консультация кардиолога. Повторный приём терапевта через месяц с результатами анализов.';
    const a = await suggest(disagreeing());
    const b = await suggest(broken);
    const c = await suggest(null);
    // Все шаги здесь подобраны правилами: модель в разборе не участвует, а Review/Safety только добавляют флаги.
    expect(a.steps.every((s) => !s.match || s.match.method !== 'ai')).toBe(true);
    expect(a.steps.map(shape)).toEqual(c.steps.map(shape));
    expect(b.steps.map(shape)).toEqual(c.steps.map(shape));
    // Ответ разбора — ровно то, что сохранено (GET повторного открытия).
    const again = (await a.call('GET', `/doctor/protocols/${a.pid}/care-steps`, a.doc)).json.data as CareStep[];
    expect(again.map(shape)).toEqual(a.steps.map(shape));
    // Continuity Agent видит порядок, который написал врач.
    expect(agentOf(a.trace, 'continuity').counts.links).toBe(1);
  });
});

describe('Nexus Orchestrator: решения оркестратора и метки методов', () => {
  const decisionsOf = (t: NexusTrace, code: string) => (t.orchestrator?.decisions ?? []).filter((d) => d.code === code);

  it('расхождение Review → оркестратор запускает Safety по каждому варианту и пишет решение; выбор разбора прежний', async () => {
    const withModel = await suggest(disagreeing());
    const without = await suggest(null);
    const cbc = withModel.steps.find((s) => /ОАК/u.test(s.quote))!;
    const flag = withModel.trace.flags.find((f) => f.agent === 'review' && f.stepId === cbc.id)!;
    expect(flag.variants!.length).toBe(2);
    for (const v of flag.variants!) expect(typeof v.safe).toBe('boolean');
    const dec = decisionsOf(withModel.trace, 'review-safety').concat(decisionsOf(withModel.trace, 'all-unsafe')).find((d) => d.stepId === cbc.id)!;
    expect(dec).toBeTruthy();
    expect(dec.from).toEqual(['review', 'safety']);
    expect(dec.saw.length).toBeGreaterThan(0);
    expect(dec.did.length).toBeGreaterThan(0);
    expect(dec.why.length).toBeGreaterThan(0);
    // Объяснение построено на фактах шага: метод выбора, проверки совместимости, мнение BGE-M3.
    expect(flag.explain).toMatch(/правила/u);
    expect(flag.explain).toMatch(/проверки совместимости: \d+ из \d+/u);
    expect(flag.explain).toMatch(/BGE-M3/u);
    expect(flag.method).toBe('bge-m3');
    // С моделью и без неё разбор одинаков, а решений «semantic-unavailable» с моделью нет.
    expect(withModel.steps.map(shape)).toEqual(without.steps.map(shape));
    expect(decisionsOf(withModel.trace, 'semantic-unavailable')).toHaveLength(0);
    expect(agentOf(withModel.trace, 'review').mode).toBe('rules_memory_semantic');
  });

  it('модель недоступна, не подключена или протокол настоящий → решение «semantic-unavailable», Review в режиме «правила и память»', async () => {
    for (const t of [(await suggest(broken)).trace, (await suggest(null)).trace, (await suggest(disagreeing(), true)).trace]) {
      const d = decisionsOf(t, 'semantic-unavailable');
      expect(d).toHaveLength(1);
      expect(d[0].did).toMatch(/правила и память/u);
      expect(agentOf(t, 'review').mode).toBe('rules_memory');
      expect(agentOf(t, 'review').methods).toEqual(['rules', 'memory']);
      expect(agentOf(t, 'semantic').methods).toEqual([]);
    }
    const real = (await suggest(disagreeing(), true)).trace;
    expect(decisionsOf(real, 'semantic-unavailable')[0].saw).toContain(SemanticSearch.REAL_PROTOCOL_OFF);
  });

  it('медицинское условие → оркестратор направляет в «нужно решение врача» и пишет решение', async () => {
    rec = 'Если боли в правом подреберье сохранятся, консультация кардиолога. ОАК через 2 недели.';
    const { steps, trace } = await suggest(null, true);
    const cond = steps.find((s) => s.condition)!;
    const f = trace.flags.find((x) => x.agent === 'safety' && x.stepId === cond.id && /решает врач/u.test(x.reason))!;
    expect(f.route).toBe('doctor_decision');
    expect(f.method).toBe('safety');
    const d = decisionsOf(trace, 'clinical-route').find((x) => x.stepId === cond.id)!;
    expect(d.from).toEqual(['safety']);
    expect(d.why).toMatch(/врач/u);
  });

  it('у каждого агента — метка фактически отработавших методов; BGE-M3 только в агентах, где модель работала', async () => {
    const { trace } = await suggest(disagreeing());
    expect(agentOf(trace, 'rules').methods).toEqual(['rules']);
    expect(agentOf(trace, 'semantic').methods).toEqual(['bge-m3']);
    expect(agentOf(trace, 'safety').methods).toEqual(['safety']);
    expect(agentOf(trace, 'review').methods).toEqual(['rules', 'memory', 'bge-m3']);
    expect(agentOf(trace, 'memory').methods).toContain('memory');
    // Решения оркестратора не содержат персональных данных и лишних служебных полей.
    expect(JSON.stringify(trace.orchestrator)).not.toMatch(/3001|Пациентова/u);
    const real = await suggest(disagreeing(), true);
    expect(agentOf(real.trace, 'memory').methods).not.toContain('bge-m3');
  });

  it('Safety-вердикт варианта: допплер в рекомендации, услуга без допплера — небезопасна; обычная — безопасна', () => {
    const svc = (id: number, name: string) => ({ id, name, branchId: 2 }) as Service;
    const bad = safetyVerdict('УЗИ почек с допплерографией сосудов почек', svc(9501, 'УЗИ почек'));
    expect(bad.safe).toBe(false);
    expect(bad.note).toBeTruthy();
    const good = safetyVerdict('ОАК через 2 недели', svc(9419, 'ОАК'));
    expect(good.safe).toBe(true);
    expect(good.passed).toBe(good.total);
  });
});

describe('Nexus Orchestrator: изоляция сбоев', () => {
  const section: ProtocolSection[] = [{ order: 1, title: 'Рекомендации', fields: [{ key: 'r', label: '', type: 'textarea', required: false, value: 'ОАК через 2 недели.' }] }];
  const svc = { id: 9419, name: 'ОАК', branchId: 2, categoryId: 1, price: 1, priceMin: 1, priceMax: 1, durationMin: 15, online: true } as Service;
  const io = (over: Partial<SuggestIO> = {}): SuggestIO & { stored: unknown[] } => {
    const stored: unknown[] = [];
    return {
      stored,
      sections: section,
      ctx: { date: '2030-01-05', title: 'Приём терапевта', services: [svc] },
      isDecided: () => false,
      decided: [],
      enrich: async (d) => ({ ...d, engineServiceId: d.match?.serviceId ?? null, memKey: 'k' }),
      memory: () => ({ suggestion: null }),
      materialize: (p) => {
        const steps = p.map((d, i) => ({ id: `step:${i}`, tenantId: 'md', branchId: 2, patientId: 1, protocolId: 'p', kind: d.kind, quote: d.quote, title: d.title, dueFrom: d.dueFrom, dueTo: d.dueTo, match: d.match, alternatives: d.alternatives, status: 'suggested' as const, updatedAt: '' }));
        stored.push(...steps);
        return steps;
      },
      semantic: null,
      ...over,
    };
  };

  it('предложения уходят в сохранение без изменений; агенты проверки работают на копиях', async () => {
    const produced: unknown[] = [];
    let received: unknown[] = [];
    let snapshot: unknown[] = [];
    const base = io();
    const x = io({
      enrich: async (d) => {
        const p = await base.enrich(d);
        produced.push(p);
        return p;
      },
      materialize: (p) => {
        received = p;
        const out = base.materialize(p);
        snapshot = structuredClone(out);
        return out;
      },
    });
    const { trace, fresh } = await nexusSuggest(x, { now: () => nowMs });
    expect(trace).toBeDefined();
    // Сохраняется ровно то, что вернула политика подбора, — те же объекты, в том же порядке.
    expect(received).toHaveLength(produced.length);
    received.forEach((p, i) => expect(p).toBe(produced[i]));
    // После всех агентов проверки сохранённые шаги не изменились.
    expect(fresh).toEqual(snapshot);
    expect(fresh[0].match).toMatchObject({ serviceId: 9419 });
  });

  it('сбой некритичного агента → skipped с причиной; разбор и трасса остаются', async () => {
    const x = io();
    Object.defineProperty(x, 'decided', { get: () => { throw new Error('boom: 87011234567'); } });
    const { trace, fresh } = await nexusSuggest(x, { now: () => nowMs });
    expect(fresh.length).toBe(1);
    const cont = trace!.agents.find((a) => a.id === 'continuity')!;
    expect(cont.decision).toBe('skipped');
    expect(cont.reason).toMatch(/не затронуто/u);
    expect(JSON.stringify(trace)).not.toContain('87011234567'); // текст ошибки в трассу не попадает
  });

  it('сбой самого разбора (критичный агент) — ошибка как раньше, ничего не сохранено', async () => {
    const x = io({ enrich: async () => { throw new Error('enrich'); } });
    await expect(nexusSuggest(x, { now: () => nowMs })).rejects.toThrow('enrich');
    expect(x.stored).toEqual([]);
  });

  it('время каждого агента измеряется', async () => {
    let t = 0;
    const orc = new Orchestrator<null>({ now: () => nowMs, clock: () => (t += 5), version: 'v' });
    await orc.run({ id: 'protocol', title: 'P', after: [], run: () => ({ input: 'i', did: 'd', decision: 'passed', reason: 'r' }) }, null);
    const tr = orc.finish(1);
    expect(tr.agents[0].ms).toBe(5);
    expect(tr.summary).toMatchObject({ agents: 1, ran: 1, skipped: 0, needsDoctor: 0 });
  });
});
