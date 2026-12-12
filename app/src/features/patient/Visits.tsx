import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import type { Appointment, RescheduleRequest } from '../../../../contracts/api';
import { api } from '../../api/client';
import { useSlots } from '../../api/public';
import { Button, Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { colors, font, space } from '../../ui/theme';
import { waitForResponse } from '../booking/recovery';
import { dayLabel } from '../booking/Schedule';

import { belongs, canMove, type RecordKey } from './rules';

const status = { waiting: 'Запланирован', confirmed: 'Подтверждён', arrived: 'В клинике',
  cancelled: 'Отменён', no_show: 'Пропущен', prepaid: 'Предоплачен' };
const row = { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm } as const;

export function Visits({ owner, home }: { owner: RecordKey; home: boolean }) {
  const [past, setPast] = useState(false);
  const [notice, setNotice] = useState('');
  const scope = past ? 'past' : 'upcoming';
  const query = useQuery({
    queryKey: ['visits', owner, scope], gcTime: 0, retry: false,
    queryFn: () => waitForResponse(api.get<Appointment[]>('/patient/appointments?scope=' + scope + '&branchId=' + owner.branchId)),
  });
  const visits = (query.data?.data ?? []).filter(a => belongs(a, owner));
  return <>
    {home ? <Text style={font.h2}>Ближайший приём</Text> : <View style={row}>
      <ChoiceChip label="Предстоящие" selected={!past} onPress={() => { setPast(false); setNotice(''); }} />
      <ChoiceChip label="История" selected={past} onPress={() => { setPast(true); setNotice(''); }} />
    </View>}
    {!!notice && <View style={{ gap: space.sm }}>
      <Text accessibilityLiveRegion="polite" style={font.body}>{notice}</Text>
      <Button label="Обновить записи" busy={query.isFetching} onPress={() => {
        void query.refetch().then(r => { if (r.isSuccess) setNotice(''); });
      }} />
    </View>}
    {query.isPending ? <Loading /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
      !visits.length ? <><SourceBadge source={query.data.meta.source} /><Empty text={past ? 'В истории пока нет записей.' : 'Нет ближайших записей в этом филиале.'} /></> :
      visits.slice(0, home ? 1 : undefined).map(a => <Card key={a.id}>
        <SourceBadge source={a.source} />
        <Text style={{ ...font.h2, color: colors.primary }}>{dayLabel(a.day)} {a.day.slice(0,4)} · {a.timeFrom}–{a.timeTo}</Text>
        <Text style={font.h2}>{a.services.map(s => s.name).join(', ')}</Text>
        <Text style={font.body}>{a.doctorName}</Text>
        <Text style={font.small}>{a.visitState === 'completed' ? 'Завершён' : status[a.status]} · {a.totalPrice.toLocaleString('ru-RU')} ₸</Text>
        {!past && !query.isFetching && canMove(a, query.dataUpdatedAt) &&
          <Change visit={a} notify={setNotice} />}
      </Card>)}
  </>;
}

function Change({ visit, notify }: { visit: Appointment; notify: (text: string) => void }) {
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
      const { data } = await waitForResponse(body ? api.patch<Appointment>(path, body) : api.del<Appointment>(path));
      if (data.id !== visit.id || !belongs(data, visit) || (body ?
        data.day !== body.day || data.timeFrom !== body.timeFrom || data.status === 'cancelled' :
        data.status !== 'cancelled')) throw new Error();
      notify(body ? 'Перенесено на ' + dayLabel(data.day) + ', ' + data.timeFrom : 'Запись отменена. Она осталась в истории.');
    } catch {
      notify('Изменение не подтверждено. Проверьте актуальное время в списке записей или свяжитесь с клиникой.');
    } finally {
      setMode(undefined);
      void Promise.all(['visits','slots'].map(k => cache.invalidateQueries({ queryKey: [k] })));
      setBusy(false);
      lock.current = false;
    }
  }
  if (busy) return <Loading />;
  if (!mode) return <View style={row}>
    <ChoiceChip label="Перенести" selected={false} onPress={() => setMode('move')} />
    <ChoiceChip label="Отменить" selected={false} onPress={() => setMode('cancel')} />
  </View>;
  return <>
    {mode === 'move' ? <Move visit={visit} submit={change} /> : <>
      <Text style={font.body}>Освободить время для другого пациента? Вернуть этот слот может не получиться.</Text>
      <Button label="Подтвердить отмену" onPress={() => change()} />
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
    <Text style={font.body}>Новое время у того же врача · Алматы</Text>
    <View style={row}>{slots.availableDates.map(d => <ChoiceChip key={d} label={dayLabel(d)} selected={day === d}
      onPress={() => { setDate(d); setTime(''); }} />)}</View>
    {!times.length && <Empty text="Других окон на этот день нет." />}
    <View style={row}>{times.map(t => <ChoiceChip key={t} label={t} selected={t === time} onPress={() => setTime(t)} />)}</View>
    {day && times.includes(time) && <Button label={'Перенести на ' + dayLabel(day) + ', ' + time}
      onPress={() => submit({ day, timeFrom: time, serviceIds, doctorId: visit.doctorId })} />}
  </>;
}
