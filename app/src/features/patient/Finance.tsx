import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import type { Appointment, BonusAccount, CheckoutRequest, CheckoutResponse, Payment } from '../../../../contracts/api';
import { useMe } from '../../api/auth';
import { api, ApiError, GATEWAY_URL } from '../../api/client';
import { Button, Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { ErrorState, Loading } from '../../ui/States';
import { dateTimeAlmaty, dayMonth } from '../../ui/format';
import { radius, space, useTheme } from '../../ui/theme';
import { waitForResponse } from '../booking/recovery';
import { estimate, ownPayment, safeFile, validCheckout } from './financeRules';
import { belongs, canMove, type RecordKey } from './rules';

const money = (value: number) => value.toLocaleString('ru-RU') + ' ₸';
const date = (day: string) => dayMonth(day) + ' ' + day.slice(0, 4);

export function FileAction({ url, receipt, updatedAt, refresh }: {
  url?: string | null; receipt: boolean; updatedAt?: number; refresh?: () => Promise<unknown>;
}) {
  const { font } = useTheme();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const href = safeFile(url, receipt, GATEWAY_URL);
  if (!href) return <Text style={font.small}>{receipt ? 'Ссылка на чек недоступна.' : 'Нет защищённой ссылки на файл.'} Обратитесь в клинику.</Text>;
  async function open() {
    if (!href || busy) return;
    setError('');
    setBusy(true);
    try {
      if (updatedAt && refresh && Date.now() - updatedAt >= 14 * 60_000) {
        await refresh();
        setError('Срок ссылки истёк. После обновления откройте файл ещё раз.');
      } else {
        await Linking.openURL(href);
      }
    } catch {
      setError('Не удалось открыть файл. Проверьте подключение и повторите попытку.');
    } finally { setBusy(false); }
  }
  return <>
    <Text style={font.small}>{receipt ? 'Чек откроется на сайте ОФД.' : 'Образец без подписи. Ссылка для браузера действует 15 минут.'}</Text>
    <Button label={receipt ? 'Открыть чек' : 'Открыть образец'} busy={busy} onPress={open} />
    {!!error && <Text accessibilityRole="alert" style={font.small}>{error}</Text>}
  </>;
}

export function Bonuses({ account }: { account: BonusAccount }) {
  const { colors, font } = useTheme();
  return <Card>
    <SourceBadge source={account.source} hideLive={false} />
    <View style={{ gap: space.xs, padding: space.lg, backgroundColor: colors.tint, borderRadius: radius.md }}>
      <Text style={font.body}>Бонусный баланс</Text>
      <Text style={{ ...font.large, color: colors.primary }}>{account.balance.toLocaleString('ru-RU')}</Text>
      {account.expiresAt && <Text style={font.small}>Действуют до {date(account.expiresAt)}</Text>}
    </View>
    {account.source === 'mock' && <Text style={font.small}>Пример расчёта по оплатам клиники. Начисляется 3%, при возврате баллы списываются. Потратить их нельзя.</Text>}
    <Text style={font.h2}>История баллов</Text>
    {!account.history.length && <Text style={font.small}>Начислений пока нет.</Text>}
    {account.history.map((h, i) => <View key={i} style={{ gap: space.xs, borderTopWidth: 1, borderColor: colors.border, paddingTop: space.md }}>
      <Text style={{ ...font.h2, color: h.amount > 0 ? colors.success : colors.text }}>{h.amount > 0 ? '+' : ''}{h.amount.toLocaleString('ru-RU')}</Text>
      <Text style={font.body}>{h.reason}</Text>
      <Text style={font.small}>{date(h.date)}</Text>
    </View>)}
  </Card>;
}

function Checkout({ visit, payments, owner }: { visit: Appointment; payments: Payment[]; owner: RecordKey }) {
  const { colors, font } = useTheme();
  const cache = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [result, setResult] = useState<CheckoutResponse>();
  const [error, setError] = useState('');
  const { simulated, due } = estimate(visit, payments);
  const available = !simulated && due > 0 && visit.status !== 'prepaid';
  async function pay() {
    if (locked.current || !confirm || !available || result) return;
    if (!canMove(visit, Date.now())) {
      setError('Время визита наступило. Проверьте запись в клинике.');
      return;
    }
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const body: CheckoutRequest = { appointmentId: visit.id };
      const response = await waitForResponse(api.post<CheckoutResponse>('/patient/payments/checkout', body));
      if (response.meta.source !== 'mock' || !validCheckout(response.data, visit.id)) throw new Error();
      setResult(response.data);
    } catch (e) {
      setError(e instanceof ApiError && [404, 409].includes(e.status) ? e.message :
        'Статус имитации неизвестен. Проверьте обновлённую историю операций.');
    } finally {
      setConfirm(false);
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['card', owner, 'payments'] }),
        cache.invalidateQueries({ queryKey: ['visits', owner, 'upcoming'] }),
      ]);
      locked.current = false;
      setBusy(false);
    }
  }
  return <Card>
    <SourceBadge source="mock" />
    <Text style={{ ...font.h2, color: colors.primary }}>{date(visit.day)} · {visit.timeFrom}</Text>
    <Text style={font.body}>{visit.services.map(s => s.name).join(', ') || visit.doctorName}</Text>
    {result ? <View accessibilityLiveRegion="polite" style={{ gap: space.sm }}>
      <Text style={font.h2}>{result.status === 'already_paid' ? 'Повторная оплата не требуется' : 'Имитация выполнена'} · {money(result.amount)}</Text>
      <Text style={font.body}>{result.note}</Text>
      {result.paidAt && <Text style={font.small}>{dateTimeAlmaty(result.paidAt)}</Text>}
    </View> : simulated ? <Text style={font.body}>Имитация уже выполнена. Деньги не списаны.</Text> :
      !available ? <Text style={font.body}>{visit.totalPrice <= 0 ? 'Стоимость уточните в клинике.' : 'Имитация для предоплаченного визита недоступна.'}</Text> : <>
        <Text style={font.h2}>Расчётный остаток · {money(due)}</Text>
        <Text style={font.small}>Демо Kaspi. Деньги не списываются, в кассу клиники платёж не поступит.</Text>
        {confirm ? <>
          <Text style={font.body}>Сохранить имитацию в истории приложения? Сумму уточнит шлюз с учётом возвратов и частичных оплат.</Text>
          <Button label="Подтвердить имитацию" onPress={pay} busy={busy} />
          {!busy && <ChoiceChip selected={false} label="Отмена" onPress={() => setConfirm(false)} />}
        </> : <Button label="Оплатить в демо" busy={busy} onPress={() => setConfirm(true)} />}
      </>}
    {!!error && <Text accessibilityRole="alert" style={font.body}>{error}</Text>}
  </Card>;
}

export function Finance({ owner, data }: { owner: RecordKey; data: Payment[] }) {
  const { font } = useTheme();
  const records = useMe().data?.data.patient?.records;
  // CheckoutRequest несёт только номер записи. Номера записей уникальны внутри клиники, а карточку шлюз находит сам
  // среди карточек сессии. Неоднозначность возможна только между клиниками — тогда не отправляем запрос.
  const allowed = !!records?.length && records.every(r => r.tenantId === owner.tenantId);
  const visits = useQuery({
    queryKey: ['visits', owner, 'upcoming'], gcTime: 0, retry: false, enabled: allowed,
    queryFn: () => waitForResponse(api.get<Appointment[]>('/patient/appointments?scope=upcoming&branchId=' + owner.branchId)),
  });
  const payments = data.filter(p => ownPayment(p, owner));
  const upcoming = visits.data?.data.filter(v => belongs(v, owner) && canMove(v, visits.dataUpdatedAt)) ?? [];
  return <>
    <Text accessibilityRole="header" style={font.h2}>Предстоящие визиты</Text>
    {!allowed ? <Text style={font.small}>Для карточек в нескольких клиниках демо-оплата недоступна.</Text> :
      visits.isPending ? <Loading /> : visits.isError ? <ErrorState error={visits.error} onRetry={() => visits.refetch()} /> :
      upcoming.length ? upcoming.map(v => <Checkout key={v.id} owner={owner} visit={v} payments={payments} />) :
      <Text style={font.small}>Нет визитов для демо-оплаты.</Text>}
    <Text accessibilityRole="header" style={font.h2}>История операций</Text>
    {!payments.length && <Text style={font.small}>В этом филиале пока нет операций.</Text>}
    {payments.map(p => <Card key={p.id}>
      <SourceBadge source={p.source} hideLive={false} />
      <Text style={font.h2}>{({ income: 'Оплата', refund: 'Возврат', expense: 'Расход' })[p.kind]} · {money(p.amount)}</Text>
      <Text style={font.small}>{date(p.date)}{p.appointmentId ? ' · Визит № ' + p.appointmentId : ''}</Text>
      {p.hasReceipt ? <FileAction url={p.receiptUrl} receipt /> :
        <Text style={font.small}>{p.source === 'mock' ? 'Деньги не списаны. Чек не формируется.' : 'Чек не предоставлен'}</Text>}
    </Card>)}
  </>;
}
