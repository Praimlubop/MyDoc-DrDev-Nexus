/**
 * Платежи, документы, бонусы, оплата и уведомления пациента (ТЗ 4.7, 4.9–4.11).
 *
 * - Платежи — live: `/journalpayments` (только свои `client_id`, только `status = 1`), чеки ОФД — `/paymentchecks`.
 * - Документы — чеки ОФД (live, ссылка на сайт ОФД) и образцы согласия и договора клиники (local: формирует шлюз
 *   по реквизитам филиала из MyDoc; открываются по подписанной ссылке на 15 минут).
 * - Бонусы — mock: в API MyDoc их нет. Начисление по правилу-примеру (3% от оплаченных услуг), метка «Имитация».
 * - Оплата — mock Kaspi/WebKassa: `POST /payments` MyDoc из приложения пациента не вызываем (правило 9).
 * - Уведомления — local: собираются из записей MyDoc и событий шлюза; текст нейтральный, без медицинских сведений.
 *
 * Принадлежность проверяем по карточкам из сессии, ответ MyDoc перепроверяем по полям (фильтру API одному не доверяем).
 */
import { Hono } from 'hono';
import type { AppNotification, BonusAccount, CheckoutRequest, CheckoutResponse, ISODate, Payment, PatientDocument } from '../../../contracts/api.ts';
import { assertFinanceAccess } from '../core/access.ts';
import { Catalog, TTL } from '../core/catalog.ts';
import { signToken, verifyToken } from '../core/crypto.ts';
import { GatewayError, badRequest, envelope, notFound } from '../core/http.ts';
import type { PatientRecord } from '../core/identity.ts';
import { sessionOf, type AuthVars, type Sessions } from '../core/session.ts';
import type { Store } from '../core/store.ts';
import type { Tenant, TenantRegistry } from '../core/tenants.ts';
import { ALMATY_OFFSET_SEC, type RawJournal } from '../mydoc/mappers.ts';
import { CARE_STEPS, type StoredStep } from './care.ts';
import { LOCAL_PROTOCOLS, type LocalProtocol } from './protocols.ts';

export interface FinanceDeps {
  registry: TenantRegistry;
  sessions: Sessions;
  store: Store;
  secret: string;
  now?: () => number;
}

interface RawPayment {
  id: number; parent_id: number; operation_type: 'income' | 'expense' | 'refund' | string; record_id: number; client_id: number;
  money: string | number; status: number; date: number; branch_id: number; check_id?: number | null; is_product?: number;
}
interface RawCheck { id: number; parent_id: number; patient_id: number; money: number; type: number; time: number; url: string | null; status: number; branch_id: number; number?: string }
interface RawPatient { id: number; fio?: string; branch_id: number }

/** Доля бонусов в имитации — пример правила лояльности клиники, не данные MyDoc. */
export const BONUS_RATE = 0.03;
const DOC_LINK_TTL_MS = 15 * 60_000;
const MOCK_PAYMENTS = 'mock_payments';

const isoDay = (unixSec: number): ISODate => new Date((unixSec + ALMATY_OFFSET_SEC) * 1000).toISOString().slice(0, 10) as ISODate;
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

export function financeRoutes(deps: FinanceDeps) {
  const { registry, sessions, store, secret } = deps;
  const now = deps.now ?? Date.now;
  const r = new Hono<AuthVars>();

  const parseBranch = (q: string | undefined) => {
    if (q === undefined || q === '') return undefined;
    const n = Number(q);
    if (!Number.isInteger(n) || n <= 0) throw badRequest('Неверный филиал.');
    return n;
  };

  /** Карточки пациента по клиникам. Одна карточка — одна клиника (подписчик); филиалы клиники видят одну карточку. */
  const tenantsOf = (records: PatientRecord[]) => {
    const out: Array<{ tenant: Tenant; rec: PatientRecord }> = [];
    for (const rec of records) {
      const tenant = registry.get(rec.tenantId);
      if (tenant && !out.some((x) => x.tenant.config.id === rec.tenantId && x.rec.patientId === rec.patientId)) out.push({ tenant, rec });
    }
    return out;
  };

  const paymentsOf = async (tenant: Tenant, patientId: number): Promise<RawPayment[]> => {
    const rows = await tenant.client.getAllCursor<RawPayment>('journalpayments', { client_id: patientId, status: 1, limit: 100 }, 3, TTL.booking);
    return rows.filter((p) => p.client_id === patientId && p.status === 1 && !p.is_product);
  };
  const checksOf = async (tenant: Tenant, patientId: number): Promise<RawCheck[]> => {
    const rows = (await tenant.client.get<RawCheck[]>('paymentchecks', { patient_id: patientId, status: 1, limit: 100 }, TTL.booking)).Data ?? [];
    return rows.filter((c) => c.patient_id === patientId && c.status === 1);
  };
  const journalOf = async (tenant: Tenant, patientId: number): Promise<RawJournal[]> =>
    (await tenant.client.getAllCursor<RawJournal>('journal', { patient_id: patientId, limit: 100 }, 5, TTL.booking)).filter((x) => x.patient_id === patientId);

  /* ── Платежи (live) ── */

  r.get('/patient/payments', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const branchId = parseBranch(c.req.query('branchId'));
    const out: Payment[] = [];
    for (const { tenant, rec } of tenantsOf(assertFinanceAccess(s))) {
      const [payments, checks] = await Promise.all([paymentsOf(tenant, rec.patientId), checksOf(tenant, rec.patientId)]);
      const checkById = new Map(checks.map((x) => [x.id, x]));
      for (const p of payments) {
        if (branchId !== undefined && p.branch_id !== branchId) continue;
        const kind = p.operation_type === 'refund' || p.operation_type === 'expense' ? p.operation_type : 'income';
        const check = p.check_id ? checkById.get(p.check_id) : undefined;
        out.push({
          id: p.id,
          tenantId: tenant.config.id,
          branchId: p.branch_id,
          appointmentId: p.record_id || null,
          amount: Math.abs(Number(p.money) || 0),
          date: isoDay(p.date),
          kind,
          hasReceipt: !!check,
          receiptUrl: check?.url ?? null,
          source: 'live',
        });
      }
    }
    out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));
    return c.json(envelope(out, { source: 'live' }));
  });

  /* ── Бонусы (mock) ── */

  r.get('/patient/bonuses', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const out: BonusAccount[] = [];
    for (const { tenant, rec } of tenantsOf(assertFinanceAccess(s))) {
      const payments = await paymentsOf(tenant, rec.patientId);
      const byBranch = new Map<number, BonusAccount>();
      for (const p of [...payments].sort((a, b) => a.date - b.date)) {
        const money = Math.abs(Number(p.money) || 0);
        const amount = Math.round(money * BONUS_RATE) * (p.operation_type === 'refund' ? -1 : p.operation_type === 'income' ? 1 : 0);
        if (!amount) continue;
        const acc = byBranch.get(p.branch_id) ?? { tenantId: tenant.config.id, branchId: p.branch_id, balance: 0, expiresAt: null, history: [], source: 'mock' as const };
        acc.balance = Math.max(0, acc.balance + amount);
        acc.history.push({ date: isoDay(p.date), amount, reason: amount > 0 ? 'Начисление за оплаченный визит (имитация)' : 'Списание при возврате (имитация)' });
        byBranch.set(p.branch_id, acc);
      }
      // Филиал карточки показываем всегда: пустой счёт — тоже ответ.
      if (!byBranch.has(rec.branchId)) byBranch.set(rec.branchId, { tenantId: tenant.config.id, branchId: rec.branchId, balance: 0, expiresAt: null, history: [], source: 'mock' });
      out.push(...byBranch.values());
    }
    for (const a of out) a.history.reverse();
    return c.json(envelope(out, { source: 'mock' }));
  });

  /* ── Оплата (mock Kaspi/WebKassa) ── */

  r.post('/patient/payments/checkout', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const b = (await c.req.json().catch(() => ({}))) as Partial<CheckoutRequest>;
    const appointmentId = Number(b.appointmentId);
    if (!Number.isInteger(appointmentId) || appointmentId <= 0) throw badRequest('Неверный номер записи.');
    for (const { tenant, rec } of tenantsOf(assertFinanceAccess(s))) {
      const row = (await journalOf(tenant, rec.patientId)).find((x) => x.id === appointmentId);
      if (!row) continue;
      if (row.rec_status === 0) throw new GatewayError('CONFLICT', 409, 'Запись отменена — оплачивать нечего.');
      const key = `${tenant.config.id}:${appointmentId}`;
      const done = store.get<CheckoutResponse>(MOCK_PAYMENTS, key);
      if (done) return c.json(envelope({ ...done, status: 'already_paid' } satisfies CheckoutResponse, { source: 'mock' }));
      const amount = (row.details ?? []).filter((d) => d.detail_status !== 0).reduce((sum, d) => sum + (Number(d.cost) || 0), 0);
      const paidInClinic = (await paymentsOf(tenant, rec.patientId)).some((p) => p.record_id === appointmentId && p.operation_type === 'income');
      if (paidInClinic) return c.json(envelope({ appointmentId, status: 'already_paid', amount, provider: 'kaspi', paidAt: null, source: 'mock', note: 'По данным клиники визит уже оплачен.' } satisfies CheckoutResponse, { source: 'mock' }));
      const res: CheckoutResponse = {
        appointmentId,
        status: 'paid',
        amount,
        provider: 'kaspi',
        paidAt: new Date(now()).toISOString(),
        source: 'mock',
        note: 'Имитация оплаты: деньги не списываются, в кассу клиники платёж не передаётся.',
      };
      store.set(MOCK_PAYMENTS, key, res);
      return c.json(envelope(res, { source: 'mock' }));
    }
    throw notFound('Запись не найдена.');
  });

  /* ── Документы ── */

  const docTitle = { consent: 'Согласие на обработку персональных данных', offer: 'Договор на оказание платных медицинских услуг' } as const;

  r.get('/patient/documents', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const branchId = parseBranch(c.req.query('branchId'));
    const origin = new URL(c.req.url).origin;
    const out: PatientDocument[] = [];
    for (const { tenant, rec } of tenantsOf(assertFinanceAccess(s))) {
      for (const ch of await checksOf(tenant, rec.patientId)) {
        if (branchId !== undefined && ch.branch_id !== branchId) continue;
        out.push({
          id: `receipt:${tenant.config.id}:${ch.id}`,
          branchId: ch.branch_id,
          title: ch.type === 3 ? `Чек возврата${ch.number ? ` № ${ch.number}` : ''}` : `Кассовый чек${ch.number ? ` № ${ch.number}` : ''}`,
          kind: 'receipt',
          date: isoDay(ch.time),
          url: ch.url,
          mimeType: 'text/html',
          source: 'live',
        });
      }
      // Образцы документов клиники — в филиале карточки (или в запрошенном филиале той же клиники).
      const docBranch = branchId ?? rec.branchId;
      if (branchId !== undefined && !(await new Catalog(tenant).branches()).some((x) => x.id === branchId)) continue;
      for (const kind of ['consent', 'offer'] as const) {
        const t = await signToken(secret, { t: 'doc', kind, tenantId: tenant.config.id, patientId: rec.patientId, branchId: docBranch, exp: now() + DOC_LINK_TTL_MS });
        out.push({
          id: `${kind}:${tenant.config.id}:${docBranch}`,
          branchId: docBranch,
          title: docTitle[kind],
          kind,
          date: isoDay(Math.floor(now() / 1000)),
          url: `${origin}/v1/files/document?t=${encodeURIComponent(t)}`,
          mimeType: 'text/html',
          source: 'local',
        });
      }
    }
    return c.json(envelope(out, { source: 'live' }));
  });

  /** Образец документа по подписанной ссылке (открывается в браузере телефона, без заголовка авторизации). */
  r.get('/files/document', async (c) => {
    const p = await verifyToken<{ t: string; kind: 'consent' | 'offer'; tenantId: string; patientId: number; branchId: number; exp: number }>(secret, c.req.query('t') ?? '');
    if (!p || p.t !== 'doc' || p.exp < now() || !(p.kind in docTitle)) throw notFound('Ссылка устарела. Откройте документ в приложении ещё раз.');
    const tenant = registry.get(p.tenantId);
    if (!tenant) throw notFound('Документ не найден.');
    const [branches, patient] = await Promise.all([
      new Catalog(tenant).branches(),
      tenant.client.get<RawPatient[]>('patients', { id: p.patientId }, TTL.booking).then((x) => (x.Data ?? []).find((y) => y.id === p.patientId)),
    ]);
    const br = branches.find((x) => x.id === p.branchId);
    if (!br || !patient) throw notFound('Документ не найден.');
    const clinic = escapeHtml(br.name.trim());
    const bin = br.bin ? ` (БИН ${escapeHtml(String(br.bin))})` : '';
    const name = escapeHtml((patient.fio ?? '').trim() || 'Пациент');
    const body =
      p.kind === 'consent'
        ? `<p>Я, ${name}, даю согласие ${clinic}${bin} на сбор и обработку моих персональных данных, в том числе сведений о здоровье, для оказания медицинских услуг, записи на приём и ведения медицинской документации, в соответствии с Законом Республики Казахстан «О персональных данных и их защите».</p>
<p>Согласие действует до его отзыва. Отозвать согласие можно письменным заявлением в клинику.</p>`
        : `<p>${clinic}${bin} (Исполнитель) и ${name} (Пациент) заключают договор на оказание платных медицинских услуг по прейскуранту Исполнителя.</p>
<p>Перечень и стоимость услуг определяются записью на приём. Оплата — в клинике или в приложении. Пациент вправе отказаться от услуги до её оказания, отменив запись.</p>`;
    const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${docTitle[p.kind]}</title>
<style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;max-width:680px;margin:24px auto;padding:0 16px;color:#1f2933}h1{font-size:20px}.note{background:#fdf3f7;border-radius:8px;padding:12px;font-size:14px}</style></head>
<body><p class="note">Образец документа, сформирован приложением по реквизитам клиники из МИС MyDoc. Подписанный экземпляр хранится в клинике.</p>
<h1>${docTitle[p.kind]}</h1>${body}<p>${clinic}${br.director ? `, руководитель — ${escapeHtml(br.director.trim())}` : ''}</p></body></html>`;
    return c.html(html, 200, { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  });

  /* ── Уведомления (local) ── */

  r.get('/patient/notifications', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const out: AppNotification[] = [];
    const nowSec = Math.floor(now() / 1000);
    for (const { tenant, rec } of tenantsOf(assertFinanceAccess(s))) {
      const branches = new Map((await new Catalog(tenant).branches()).map((b) => [b.id, (b.short_name || b.name).trim()]));
      for (const row of await journalOf(tenant, rec.patientId)) {
        const start = row.day + row.timefrom;
        const hhmm = `${String(Math.floor(row.timefrom / 3600)).padStart(2, '0')}:${String(Math.floor((row.timefrom % 3600) / 60)).padStart(2, '0')}`;
        const when = `${isoDay(row.day).split('-').reverse().join('.')} в ${hhmm}`;
        const where = branches.get(row.branch_id) ?? 'клиника';
        if (row.rec_status === 0) {
          if (start > nowSec - 30 * 86400) out.push({ id: `cancel:${tenant.config.id}:${row.id}`, kind: 'appointment', title: 'Запись отменена', body: `Визит ${when}, ${where}.`, createdAt: new Date(start * 1000).toISOString(), read: false, link: `mydoc://appointment/${row.id}` });
          continue;
        }
        if (start > nowSec && start - nowSec <= 7 * 86400) {
          out.push({ id: `remind:${tenant.config.id}:${row.id}`, kind: 'reminder', title: 'Напоминание о визите', body: `Визит ${when}, ${where}.`, createdAt: new Date(Math.max(row.dateadd, start - 7 * 86400) * 1000).toISOString(), read: false, link: `mydoc://appointment/${row.id}` });
        } else if (row.dateadd > nowSec - 14 * 86400 && start > nowSec) {
          out.push({ id: `booked:${tenant.config.id}:${row.id}`, kind: 'appointment', title: 'Вы записаны', body: `Визит ${when}, ${where}.`, createdAt: new Date(row.dateadd * 1000).toISOString(), read: false, link: `mydoc://appointment/${row.id}` });
        }
      }
      for (const p of store.values<LocalProtocol>(LOCAL_PROTOCOLS)) {
        if (p.tenantId !== tenant.config.id || p.patientId !== rec.patientId || !p.final) continue;
        out.push({ id: `doc:${p.id}`, kind: 'result_ready', title: 'Новый документ после приёма', body: 'Откройте раздел «Медкарта», чтобы посмотреть.', createdAt: p.updatedAt, read: false, link: `mydoc://protocol/${encodeURIComponent(p.id)}` });
      }
      const plans = new Map<string, string>();
      for (const st of store.values<StoredStep>(CARE_STEPS)) {
        if (st.tenantId !== tenant.config.id || st.patientId !== rec.patientId || st.status === 'suggested' || st.status === 'dismissed') continue;
        const at = st.decidedAt ?? st.updatedAt;
        if (!plans.has(st.protocolId) || plans.get(st.protocolId)! < at) plans.set(st.protocolId, at);
      }
      for (const [protocolId, at] of plans) out.push({ id: `plan:${protocolId}`, kind: 'care_step', title: 'Врач отправил план следующих шагов', body: 'Откройте «Мой план», чтобы записаться.', createdAt: at, read: false, link: 'mydoc://plan' });
    }
    out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return c.json(envelope(out.slice(0, 50), { source: 'local' }));
  });

  return r;
}
