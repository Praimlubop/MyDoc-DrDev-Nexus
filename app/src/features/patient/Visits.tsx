import { Calendar } from '../booking/Calendar';
import { dayLabel, Schedule } from '../booking/Schedule';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import type { Appointment, CancelRequest, RescheduleRequest } from '../../../../contracts/api';
import { api } from '../../api/client';
import { useDoctors, useServices, useSlots } from '../../api/public';
import { Button, Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { colors, font, space } from '../../ui/theme';
import { waitForResponse } from '../booking/recovery';

import { belongs, canMove, type RecordKey } from './rules';

const status = { waiting: 'Запланирован', confirmed: 'Подтверждён', arrived: 'В клинике',
  cancelled: 'Отменён', no_show: 'Пропущен', prepaid: 'Предоплачен' };
const row = { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm } as const;

export function Visits({ owner, home }: { owner: RecordKey; home: boolean }) {
  const [cancelled, setCancelled] = useState<Appointment>();
  const [past, setPast] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState('');
  const scope = past ? 'past' : 'upcoming';
  const query = useQuery({
    queryKey: ['visits', owner, scope], gcTime: 0, retry: false,
    queryFn: () => waitForResponse(api.get<Appointment[]>('/patient/appointments?scope=' + scope + '&branchId=' + owner.branchId)),
  });
  const visits = (query.data?.data ?? []).filter(a => belongs(a, owner));
  return <>
    {home ? <Text style={font.h2}>Ближайший приём</Text> : <View style={row}>
      <ChoiceChip label="Предстоящие" selected={!past} onPress={() => { setPast(false); setNotice(''); setCancelled(undefined); }} />
      <ChoiceChip label="История" selected={past} onPress={() => { setPast(true); setNotice(''); setCancelled(undefined); }} />
    </View>}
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
      !visits.length ? cancelled ? null : <><SourceBadge source={query.data.meta.source} /><Empty text={past ? 'В истории пока нет записей.' : 'Нет ближайших записей в этом филиале.'} /></> :
      visits.slice(0, home ? 1 : undefined).map(a => <Card key={a.id}>
        <SourceBadge source={a.source} />
        <Text style={{ ...font.h2, color: colors.primary }}>{dayLabel(a.day)} {a.day.slice(0,4)} · {a.timeFrom}–{a.timeTo}</Text>
        <Text style={font.h2}>{a.services.map(s => s.name).join(', ')}</Text>
        <Text style={font.body}>{a.doctorName}</Text>
        <Text style={font.small}>{a.visitState === 'completed' ? 'Завершён' : status[a.status]} · {a.totalPrice.toLocaleString('ru-RU')} ₸</Text>
        {!past && !query.isFetching && canMove(a, query.dataUpdatedAt) &&
          <Change visit={a} notify={(text, error) => { setNotice(text); setFailed(!!error); }} onCancel={setCancelled} />}
      </Card>)}
  </>;
}

type Reason = NonNullable<CancelRequest['reason']>;
const reasons: Record<Reason,string> = {
  patient_changed_plans: 'Изменились планы', feeling_better: 'Стало лучше', other: 'Другая причина',
};

function Change({ visit, notify, onCancel }: { onCancel: (v?: Appointment) => void; visit: Appointment; notify: (text: string, error?: boolean) => void }) {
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
      void Promise.all(['visits','slots'].map(k => cache.invalidateQueries({ queryKey: [k] })));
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
