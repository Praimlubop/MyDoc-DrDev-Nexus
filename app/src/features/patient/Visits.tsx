import { Calendar } from '../booking/Calendar';
import { Schedule } from '../booking/Schedule';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import type { Protocol, Appointment, CancelRequest, RescheduleRequest } from '../../../../contracts/api';
import { api } from '../../api/client';
import { useDoctors, useServices, useSlots } from '../../api/public';
import { Button, Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { space, useTheme } from '../../ui/theme';
import { waitForResponse } from '../booking/recovery';

import { belongs, canMove, type RecordKey } from './rules';
import { usePatientVisits } from './patientQueries';
import { usePatientPreferences } from './PatientPreferences';
import { patientDate, type PatientMessage } from './patientLanguage';

const status = { waiting: 'visitWaiting', confirmed: 'visitConfirmed', arrived: 'visitArrived',
  cancelled: 'visitCancelled', no_show: 'visitMissed', prepaid: 'visitPrepaid' } satisfies Record<Appointment['status'], PatientMessage>;
const row = { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm } as const;

export function Visits({ owner, home, initialPast = false, address, openProtocol, openPlan }: { address?: string | null; openProtocol: (id:string) => void; openPlan: () => void; initialPast?: boolean; owner: RecordKey; home: boolean }) {
  const { colors, font } = useTheme();
  const { t, locale } = usePatientPreferences();
  const [cancelled, setCancelled] = useState<Appointment>();
  const [past, setPast] = useState(initialPast);
  const [calendarDay, setCalendarDay] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState('');
  const [repeating, setRepeating] = useState<number>();
  const scope = past ? 'past' : 'upcoming';
  const query = usePatientVisits(owner, scope);
  const protocols = useQuery({
    queryKey: ['card', owner, 'protocols'], enabled: past, gcTime: 0, retry: false,
    queryFn: async () => ({ section: 'protocols' as const, ...await api.get<Protocol[]>('/patient/protocols?branchId=' + owner.branchId) }),
  });
  const visits = (query.data?.data ?? []).filter(a => belongs(a, owner))
    .sort((a,b) => (past ? -1 : 1) * (a.day + a.timeFrom).localeCompare(b.day + b.timeFrom));
  const dates = [...new Set(visits.map(visit => visit.day))].sort();
  const filtered = !home && !past && calendarDay ? visits.filter(visit => visit.day === calendarDay) : visits;
  return <>
    {home ? <Text style={font.h2}>{t('nextVisit')}</Text> : <View style={row}>
      <ChoiceChip label={t('upcoming')} selected={!past} onPress={() => { setPast(false); setCalendarDay(undefined); setNotice(''); setCancelled(undefined); setRepeating(undefined); }} />
      <ChoiceChip label={t('history')} selected={past} onPress={() => { setPast(true); setCalendarDay(undefined); setNotice(''); setCancelled(undefined); setRepeating(undefined); }} />
    </View>}
    {!home && !past && !!dates.length && <>
      <Text accessibilityRole="header" style={font.h2}>{t('calendarVisits')}</Text>
      <Calendar kind="visits" current={calendarDay ?? null} dates={dates} times={[]} pickDay={setCalendarDay} pickTime={() => {}} />
      {!!calendarDay && <ChoiceChip label={t('showAllVisits')} selected={false} onPress={() => setCalendarDay(undefined)} />}
    </>}
    {past && protocols.isError && <ErrorState error={protocols.error} onRetry={() => protocols.refetch()} />}
    {!!notice && <View style={{ gap: space.sm }}>
      <Text accessibilityLiveRegion="polite" style={font.body}>{notice}</Text>
      {failed && <Button label={t('refreshVisits')} busy={query.isFetching} onPress={() => {
        void query.refetch().then(r => { if (r.isSuccess) setNotice(''); });
      }} />}
    </View>}
    {cancelled && !past && <Card>
      <Text style={font.h2}>{t('otherTime')}</Text>
      <Text style={font.body}>{cancelled.doctorName}</Text>
      <Text style={font.small}>{t('cancelledRoute')}</Text>
      <ChoiceChip label={t('reopenRoute')} selected={false}
        onPress={() => { setCancelled(undefined); openPlan(); }} />
      <Rebook key={cancelled.id} visit={cancelled} />
      <ChoiceChip label={t('closeCalendar')} selected={false} onPress={() => setCancelled(undefined)} />
    </Card>}
    {query.isPending ? <Loading /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
      !filtered.length ? cancelled ? null : home ? <Text style={font.small}>{t('noUpcoming')}</Text> : <><SourceBadge source={query.data.meta.source} /><Empty text={t(past ? 'noHistory' : calendarDay ? 'noOnDay' : 'noUpcoming')} /></> :
      filtered.slice(0, home ? 1 : undefined).map(a => <Card key={a.id}>
        <SourceBadge source={a.source} />
        <Text style={{ ...font.h2, color: colors.primary }}>{patientDate(a.day, locale)} · {a.timeFrom}–{a.timeTo}</Text>
        <Text style={font.h2}>{a.services.map(s => s.name).join(', ')}</Text>
        <Text style={font.body}>{a.doctorName}</Text>
        <Text style={font.small}>{t(a.visitState === 'completed' ? 'visitCompleted' : status[a.status])} · {a.totalPrice.toLocaleString(locale)} ₸</Text>
        {!past && <Text style={font.small}>{address || t('addressUnknown')}</Text>}
        {past && protocols.data?.data.filter(p => p.final && belongs(p,owner) && p.appointmentId === a.id &&
          (p.appointmentLink === 'exact' || p.appointmentLink === 'inferred')).map(p =>
          <ChoiceChip key={p.id} label={p.title + ' · ' + t(p.appointmentLink === 'inferred' ? 'sourceInferred' : 'openProtocol')}
            selected={false} onPress={() => openProtocol(p.id)} />)}
        {past && a.services.length === 1 && <>
          <ChoiceChip label={t(repeating === a.id ? 'close' : 'repeat')} selected={repeating === a.id}
            onPress={() => setRepeating(previous => previous === a.id ? undefined : a.id)} />
          {repeating === a.id && <Rebook key={a.id} visit={a} />}
        </>}
        {!past && !query.isFetching && canMove(a, query.dataUpdatedAt) &&
          <Change visit={a} notify={(text, error) => { setNotice(text); setFailed(!!error); }} onCancel={setCancelled} />}
      </Card>)}
  </>;
}

/**
 * Онлайн-оплата (ТЗ 4.10) — имитация Kaspi: шлюз отмечает оплату у себя, деньги не списываются,
 * в MyDoc ничего не пишется (`POST /payments` не вызываем). Повтор возвращает «уже оплачено».
 */
type Reason = NonNullable<CancelRequest['reason']>;
const reasons: Record<Reason,PatientMessage> = {
  inconvenient_time: 'reasonTime', patient_changed_plans: 'reasonPlans', feeling_better: 'reasonHealth', other: 'reasonOther',
};

function Change({ visit, notify, onCancel }: { onCancel: (v?: Appointment) => void; visit: Appointment; notify: (text: string, error?: boolean) => void }) {
  const { font } = useTheme();
  const { t, locale } = usePatientPreferences();
  const [reason, setReason] = useState<Reason>();
  const [mode, setMode] = useState<'move' | 'cancel'>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const cache = useQueryClient();
  async function change(body?: RescheduleRequest) {
    if (lock.current) return;
    if (!canMove(visit, Date.now())) { notify(t('oldVisit')); return; }
    lock.current = true;
    setBusy(true);
    const path = '/patient/appointments/' + visit.id;
    try {
      const { data } = await waitForResponse(body ? api.patch<Appointment>(path, body) : api.del<Appointment>(reason ? path + '?reason=' + reason : path));
      if (data.id !== visit.id || !belongs(data, visit) || (body ?
        data.day !== body.day || data.timeFrom !== body.timeFrom || data.status === 'cancelled' :
        data.status !== 'cancelled')) throw new Error();
      onCancel(body ? undefined : visit);
      notify(body ? t('moved') + ' · ' + patientDate(data.day, locale) + ', ' + data.timeFrom : t('cancelledVisit'));
    } catch {
      notify(t('changeFailed'), true);
    } finally {
      setMode(undefined);
      void Promise.all(['visits','slots','plan'].map(k => cache.invalidateQueries({ queryKey: [k] })));
      setBusy(false);
      lock.current = false;
    }
  }
  if (busy) return <Loading />;
  if (!mode) return <View style={row}>
    <View style={{ flexGrow: 1 }}><Button label={t('move')} onPress={() => setMode('move')} /></View>
    <ChoiceChip label={t('cancel')} selected={false} onPress={() => { setReason(undefined); setMode('cancel'); }} />
  </View>;
  return <>
    {mode === 'move' ? <Move visit={visit} submit={change} /> : <>
      <Text style={font.body}>{t('moveQuestion')}</Text>
      <Text style={font.small}>{t('reasonLabel')}</Text>
      <View style={row}>
        {(Object.keys(reasons) as Reason[]).map(r => <ChoiceChip key={r} label={t(reasons[r])}
          selected={reason === r} onPress={() => setReason(reason === r ? undefined : r)} />)}
      </View>
      <ChoiceChip label={t('moveInstead')} selected={false} onPress={() => setMode('move')} />
      <Button destructive label={t('confirmCancel')} onPress={() => change()} />
    </>}
    <ChoiceChip label={t('keepAppointment')} selected={false} onPress={() => setMode(undefined)} />
  </>;
}

function Move({ visit, submit }: { visit: Appointment; submit: (body: RescheduleRequest) => void }) {
  const { font } = useTheme();
  const { locale, t } = usePatientPreferences();
  const [date, setDate] = useState<string>();
  const [time, setTime] = useState('');
  const serviceIds = visit.services.map(s => s.id);
  const q = useSlots(visit.branchId, serviceIds, visit.doctorId, date);
  if (!serviceIds.length) return <Empty text={t('review')} />;
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const slots = q.data.data;
  const day = date || slots.date;
  const times = day === slots.date && slots.doctorId === visit.doctorId && slots.serviceIds.length === serviceIds.length &&
    serviceIds.every(id => slots.serviceIds.includes(id)) ? slots.starts.filter(t => day !== visit.day || t !== visit.timeFrom) : [];
  return <>
    <Text style={font.body}>{t('keepUntilMoved')}</Text>
    <Calendar current={day} times={times} time={time} dates={[...slots.availableDates, ...(day ? [day] : [])]}
      pickDay={d => { setDate(d); setTime(''); }} pickTime={setTime} />
    {day && times.includes(time) && <Button label={t('move') + ' · ' + patientDate(day, locale) + ', ' + time}
      onPress={() => submit({ day, timeFrom: time, serviceIds, doctorId: visit.doctorId })} />}
  </>;
}

function Rebook({ visit }: { visit: Appointment }) {
  const { font } = useTheme();
  const { t } = usePatientPreferences();
  const services = useServices(visit.branchId);
  const ids = visit.services.map(s => s.id);
  const doctors = useDoctors(visit.branchId, ids);
  if (services.isError) return <ErrorState error={services.error} onRetry={() => services.refetch()} />;
  if (doctors.isError) return <ErrorState error={doctors.error} onRetry={() => doctors.refetch()} />;
  if (ids.length !== 1) return <Text style={font.small}>{t('openCatalog')}</Text>;
  if (services.isPending || doctors.isPending) return <Loading />;
  const service = services.data.data.services.find(s => s.id === ids[0] && s.online && s.branchId === visit.branchId);
  const doctor = doctors.data.data.find(d => d.id === visit.doctorId);
  if (!service || !doctor) return <Text style={font.small}>{t('rebookUnavailable')}</Text>;
  return <>
    <Text style={font.body}>{service.name}</Text>
    <Schedule service={service} doctor={doctor} sources={[]} />
  </>;
}
