import { Calendar } from '../booking/Calendar';
import { dayLabel, Schedule } from '../booking/Schedule';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import type { Protocol, Appointment, CancelRequest, CheckoutResponse, RescheduleRequest } from '../../../../contracts/api';
import { api, ApiError } from '../../api/client';
import { useDoctors, useServices, useSlots } from '../../api/public';
import { Button, Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { space, useTheme } from '../../ui/theme';
import { waitForResponse } from '../booking/recovery';

import { belongs, canMove, type RecordKey } from './rules';

const status = { waiting: 'Запланирован', confirmed: 'Подтверждён', arrived: 'В клинике',
  cancelled: 'Отменён', no_show: 'Пропущен', prepaid: 'Предоплачен' };
const row = { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm } as const;

export function Visits({ owner, home, initialPast = false, address, openProtocol }: { address?: string | null; openProtocol: (id:string) => void; initialPast?: boolean; owner: RecordKey; home: boolean }) {
  const { colors, font } = useTheme();
  const [cancelled, setCancelled] = useState<Appointment>();
  const [past, setPast] = useState(initialPast);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState('');
  const scope = past ? 'past' : 'upcoming';
  const query = useQuery({
    queryKey: ['visits', owner, scope], gcTime: 0, retry: false,
    queryFn: () => waitForResponse(api.get<Appointment[]>('/patient/appointments?scope=' + scope + '&branchId=' + owner.branchId)),
  });
  const protocols = useQuery({
    queryKey: ['card', owner, 'protocols'], enabled: past, gcTime: 0, retry: false,
    queryFn: async () => ({ section: 'protocols' as const, ...await api.get<Protocol[]>('/patient/protocols?branchId=' + owner.branchId) }),
  });
  const visits = (query.data?.data ?? []).filter(a => belongs(a, owner))
    .sort((a,b) => (past ? -1 : 1) * (a.day + a.timeFrom).localeCompare(b.day + b.timeFrom));
  return <>
    {home ? <Text style={font.h2}>Ближайший приём</Text> : <View style={row}>
      <ChoiceChip label="Предстоящие" selected={!past} onPress={() => { setPast(false); setNotice(''); setCancelled(undefined); }} />
      <ChoiceChip label="История" selected={past} onPress={() => { setPast(true); setNotice(''); setCancelled(undefined); }} />
    </View>}
    {past && protocols.isError && <ErrorState error={protocols.error} onRetry={() => protocols.refetch()} />}
    {!!notice && <View style={{ gap: space.sm }}>
      <Text accessibilityLiveRegion="polite" style={font.body}>{notice}</Text>
      {failed && <Button label="Обновить записи" busy={query.isFetching} onPress={() => {
        void query.refetch().then(r => { if (r.isSuccess) setNotice(''); });
      }} />}
    </View>}
    {cancelled && !past && <Card>
      <Text style={font.h2}>Другое время у этого врача</Text>
      <Text style={font.body}>{cancelled.doctorName}</Text>
      <Rebook key={cancelled.id} visit={cancelled} />
      <ChoiceChip label="Закрыть расписание" selected={false} onPress={() => setCancelled(undefined)} />
    </Card>}
    {query.isPending ? <Loading /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
      !visits.length ? cancelled ? null : home ? <Text style={font.small}>В этом филиале пока нет предстоящих визитов.</Text> : <><SourceBadge source={query.data.meta.source} /><Empty text={past ? 'В истории пока нет записей.' : 'Нет ближайших записей в этом филиале.'} /></> :
      visits.slice(0, home ? 1 : undefined).map(a => <Card key={a.id}>
        <SourceBadge source={a.source} />
        <Text style={{ ...font.h2, color: colors.primary }}>{dayLabel(a.day)} {a.day.slice(0,4)} · {a.timeFrom}–{a.timeTo}</Text>
        <Text style={font.h2}>{a.services.map(s => s.name).join(', ')}</Text>
        <Text style={font.body}>{a.doctorName}</Text>
        <Text style={font.small}>{a.visitState === 'completed' ? 'Завершён' : status[a.status]} · {a.totalPrice.toLocaleString('ru-RU')} ₸</Text>
        {!past && !!address && <Text style={font.small}>{address}</Text>}
        {past && protocols.data?.data.filter(p => p.final && belongs(p,owner) && p.appointmentId === a.id &&
          (p.appointmentLink === 'exact' || p.appointmentLink === 'inferred')).map(p =>
          <ChoiceChip key={p.id} label={p.title + (p.appointmentLink === 'inferred' ? ' · по дате и врачу' : ' · протокол')}
            selected={false} onPress={() => openProtocol(p.id)} />)}
        {!past && a.status !== 'cancelled' && a.status !== 'prepaid' && a.totalPrice > 0 && <Pay key={'pay' + a.id} visit={a} />}
        {!past && !query.isFetching && canMove(a, query.dataUpdatedAt) &&
          <Change visit={a} notify={(text, error) => { setNotice(text); setFailed(!!error); }} onCancel={setCancelled} />}
      </Card>)}
  </>;
}

/**
 * Онлайн-оплата (ТЗ 4.10) — имитация Kaspi: шлюз отмечает оплату у себя, деньги не списываются,
 * в MyDoc ничего не пишется (`POST /payments` не вызываем). Повтор возвращает «уже оплачено».
 */
function Pay({ visit }: { visit: Appointment }) {
  const { colors, font } = useTheme();
  const cache = useQueryClient();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  async function pay() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post<CheckoutResponse>('/patient/payments/checkout', { appointmentId: visit.id });
      // Повторное нажатие (после перезапуска кнопка видна снова): шлюз отвечает «уже оплачено» — говорим об этом прямо.
      setNote(data.status === 'already_paid' && data.note.startsWith('Имитация') ? 'Этот визит уже оплачен в режиме имитации: деньги не списывались.' : data.note);
      void cache.invalidateQueries({ queryKey: ['card'] });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Оплата не прошла. Проверьте связь и попробуйте ещё раз.');
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  if (note) return <View style={{ gap: space.xs }}><SourceBadge source="mock" /><Text style={font.body}>{note}</Text></View>;
  return <View style={{ gap: space.xs }}>
    <View style={[row, { alignItems: 'center' }]}>
      <ChoiceChip label={busy ? 'Оплачиваем…' : 'Оплатить ' + visit.totalPrice.toLocaleString('ru-RU') + ' ₸'} selected={false} onPress={() => void pay()} />
      <SourceBadge source="mock" />
    </View>
    {!!error && <Text accessibilityRole="alert" style={{ ...font.small, color: colors.danger }}>{error}</Text>}
  </View>;
}

type Reason = NonNullable<CancelRequest['reason']>;
const reasons: Record<Reason,string> = {
  inconvenient_time: 'Неудобное время', patient_changed_plans: 'Изменились планы', feeling_better: 'Стало лучше', other: 'Другая причина',
};

function Change({ visit, notify, onCancel }: { onCancel: (v?: Appointment) => void; visit: Appointment; notify: (text: string, error?: boolean) => void }) {
  const { font } = useTheme();
  const [reason, setReason] = useState<Reason>();
  const [mode, setMode] = useState<'move' | 'cancel'>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const cache = useQueryClient();
  async function change(body?: RescheduleRequest) {
    if (lock.current) return;
    if (!canMove(visit, Date.now())) { notify('Время приёма уже наступило. Обновите список.'); return; }
    lock.current = true;
    setBusy(true);
    const path = '/patient/appointments/' + visit.id;
    try {
      const { data } = await waitForResponse(body ? api.patch<Appointment>(path, body) : api.del<Appointment>(reason ? path + '?reason=' + reason : path));
      if (data.id !== visit.id || !belongs(data, visit) || (body ?
        data.day !== body.day || data.timeFrom !== body.timeFrom || data.status === 'cancelled' :
        data.status !== 'cancelled')) throw new Error();
      onCancel(body ? undefined : visit);
      notify(body ? 'Перенесено на ' + dayLabel(data.day) + ', ' + data.timeFrom : 'Запись отменена. Она осталась в истории.');
    } catch {
      notify('Изменение не подтверждено. Проверьте актуальное время в списке записей или свяжитесь с клиникой.', true);
    } finally {
      setMode(undefined);
      void Promise.all(['visits','slots','plan'].map(k => cache.invalidateQueries({ queryKey: [k] })));
      setBusy(false);
      lock.current = false;
    }
  }
  if (busy) return <Loading />;
  if (!mode) return <View style={row}>
    <View style={{ flexGrow: 1 }}><Button label="Перенести" onPress={() => setMode('move')} /></View>
    <ChoiceChip label="Отменить" selected={false} onPress={() => { setReason(undefined); setMode('cancel'); }} />
  </View>;
  return <>
    {mode === 'move' ? <Move visit={visit} submit={change} /> : <>
      <Text style={font.body}>Отменить приём? Это время сможет занять другой пациент.</Text>
      <Text style={font.small}>Причина для клиники · по желанию</Text>
      <View style={row}>
        {(Object.keys(reasons) as Reason[]).map(r => <ChoiceChip key={r} label={reasons[r]}
          selected={reason === r} onPress={() => setReason(reason === r ? undefined : r)} />)}
      </View>
      <ChoiceChip label="Лучше перенести" selected={false} onPress={() => setMode('move')} />
      <Button destructive label="Подтвердить отмену" onPress={() => change()} />
    </>}
    <ChoiceChip label="Оставить как есть" selected={false} onPress={() => setMode(undefined)} />
  </>;
}

function Move({ visit, submit }: { visit: Appointment; submit: (body: RescheduleRequest) => void }) {
  const { font } = useTheme();
  const [date, setDate] = useState<string>();
  const [time, setTime] = useState('');
  const serviceIds = visit.services.map(s => s.id);
  const q = useSlots(visit.branchId, serviceIds, visit.doctorId, date);
  if (!serviceIds.length) return <Empty text="Уточните услугу в клинике." />;
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const slots = q.data.data;
  const day = date || slots.date;
  const times = day === slots.date && slots.doctorId === visit.doctorId && slots.serviceIds.length === serviceIds.length &&
    serviceIds.every(id => slots.serviceIds.includes(id)) ? slots.starts.filter(t => day !== visit.day || t !== visit.timeFrom) : [];
  return <>
    <Text style={font.body}>Старая запись сохраняется до подтверждения переноса.</Text>
    <Calendar current={day} times={times} time={time} dates={[...slots.availableDates, ...(day ? [day] : [])]}
      pickDay={d => { setDate(d); setTime(''); }} pickTime={setTime} />
    {day && times.includes(time) && <Button label={'Перенести на ' + dayLabel(day) + ', ' + time}
      onPress={() => submit({ day, timeFrom: time, serviceIds, doctorId: visit.doctorId })} />}
  </>;
}

function Rebook({ visit }: { visit: Appointment }) {
  const { font } = useTheme();
  const services = useServices(visit.branchId);
  const ids = visit.services.map(s => s.id);
  const doctors = useDoctors(visit.branchId, ids);
  if (services.isError) return <ErrorState error={services.error} onRetry={() => services.refetch()} />;
  if (doctors.isError) return <ErrorState error={doctors.error} onRetry={() => doctors.refetch()} />;
  if (ids.length !== 1) return <Text style={font.small}>Для новой записи выберите услуги в каталоге.</Text>;
  if (services.isPending || doctors.isPending) return <Loading />;
  const service = services.data.data.services.find(s => s.id === ids[0] && s.online && s.branchId === visit.branchId);
  const doctor = doctors.data.data.find(d => d.id === visit.doctorId);
  if (!service || !doctor) return <Text style={font.small}>Онлайн-запись к этому врачу сейчас недоступна.</Text>;
  return <>
    <Text style={font.body}>{service.name}</Text>
    <Schedule service={service} doctor={doctor} sources={[]} />
  </>;
}
