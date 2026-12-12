import { useQuery, useQueryClient } from '@tanstack/react-query';
import { uuid } from 'expo';
import { useRef, useState } from 'react';
import { Text } from 'react-native';
import type { Appointment, CareStep, Doctor, SlotOffer } from '../../../../contracts/api';
import { api, ApiError } from '../../api/client';
import { useServices } from '../../api/public';
import { Button, Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { font } from '../../ui/theme';
import { waitForResponse } from '../booking/recovery';
import { dayLabel, Doctors, Schedule } from '../booking/Schedule';
import { belongs, eligible, matchedService, type RecordKey } from '../patient/rules';

export function Plan({ owner }: { owner: RecordKey }) {
  const plan = useQuery({ queryKey: ['plan', owner], refetchInterval: q => q.state.error ? false : 12000, retry: false, gcTime: 0,
    queryFn: () => api.get<CareStep[]>('/patient/care-steps?branchId=' + owner.branchId) });
  const steps = plan.data?.data.filter(s => belongs(s, owner) && ['confirmed','booked','done','overdue'].includes(s.status)) ?? [];
  const offers = useQuery({ queryKey: ['offers', owner], retry: false, gcTime: 0,
    enabled: !!steps.some(s => s.status === 'confirmed' && !!s.match),
    refetchInterval: q => q.state.error ? false : 12000,
    queryFn: () => api.get<SlotOffer[]>('/patient/offers') });
  if (plan.isPending) return <Loading />;
  if (plan.isError) return plan.error instanceof ApiError && plan.error.status === 404 ?
    <Text style={font.small}>План врача пока не подключён к шлюзу.</Text> :
    <ErrorState error={plan.error} onRetry={() => plan.refetch()} />;
  return <>
    <Text style={font.h2}>Мой план</Text>
    {!steps.length && <><SourceBadge source={plan.data.meta.source} /><Empty text="Пока нет подтверждённых шагов." /></>}
    {steps.map(step => <Card key={step.id}>
      <SourceBadge source={plan.data.meta.source} />
      <Text style={font.h2}>{step.title}</Text>
      <Text style={font.small}>Из протокола врача</Text>
      <Text style={font.body}>«{step.quote}»</Text>
      {!!step.dueFrom && <Text style={font.small}>С {dayLabel(step.dueFrom)}</Text>}
      {!!step.dueTo && <Text style={font.small}>До {dayLabel(step.dueTo)}</Text>}
      {step.status === 'confirmed' && !step.appointmentId ?
        <Match step={step} offers={offers.data?.data ?? []} checkedAt={offers.dataUpdatedAt} owner={owner} /> :
        <Text style={font.body}>{step.status === 'done' ? 'Выполнено' : step.status === 'overdue' ?
          'Срок прошёл. Уточните дальнейшие действия у врача.' : 'Есть запись'}</Text>}
    </Card>)}
    {offers.isError && <Text style={font.small}>Предложения свободного времени пока недоступны.</Text>}
  </>;
}

function Match({ step, offers, owner, checkedAt }: { checkedAt: number; step: CareStep; offers: SlotOffer[]; owner: RecordKey }) {
  const catalog = useServices(owner.branchId);
  const [opened, setOpened] = useState(false);
  const [doctor, setDoctor] = useState<Doctor>();
  if (catalog.isPending) return <Loading />;
  if (catalog.isError) return <ErrorState error={catalog.error} onRetry={() => catalog.refetch()} />;
  const service = matchedService(step, owner, catalog.data.data.services);
  if (!service) return <Text style={font.body}>Уточните услугу в клинике. Автоматическая запись недоступна.</Text>;
  const offer = offers.find(o => eligible(o, step, service, checkedAt));
  return <>
    <Text style={font.small}>В каталоге · {service.name}</Text>
    {offer && <Offer key={offer.id} offer={offer} owner={owner} />}
    <ChoiceChip label={opened ? 'Скрыть расписание' : 'Выбрать время'} selected={opened}
      onPress={() => { setOpened(!opened); setDoctor(undefined); }} />
    {opened && (doctor ? <>
      <Text style={font.body}>{doctor.fullName}</Text>
      <Schedule service={service} doctor={doctor} sources={[catalog.data.meta.source]} step={step} />
    </> : <Doctors service={service} choose={setDoctor} sources={[catalog.data.meta.source]} />)}
  </>;
}

function Offer({ offer, owner }: { offer: SlotOffer; owner: RecordKey }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [key] = useState(() => uuid.v4());
  const lock = useRef(false);
  const cache = useQueryClient();
  async function respond(accept: boolean) {
    if (lock.current) return;
    if (!(Date.parse(offer.expiresAt) > Date.now())) { setMessage('Срок предложения истёк.'); return; }
    lock.current = true;
    setBusy(true);
    const base = '/patient/offers/' + encodeURIComponent(offer.id);
    try {
      if (accept) {
        const { data } = await waitForResponse(api.post<Appointment>(base + '/accept', { idempotencyKey: key }));
        if (!belongs(data, owner) || data.day !== offer.day || data.timeFrom !== offer.timeFrom ||
          data.doctorId !== offer.doctorId || data.status === 'cancelled' || !data.services.some(s => s.id === offer.serviceId)) throw new Error();
        setMessage('Запись создана.');
      } else {
        await waitForResponse(api.post(base + '/decline'));
        setMessage('Предложение отклонено.');
      }
    } catch {
      setMessage('Не удалось подтвердить изменение. Проверьте свои записи.');
    } finally {
      setBusy(false);
      for (const k of ['offers','plan','visits','slots']) void cache.invalidateQueries({ queryKey: [k] });
    }
  }
  return <>
    <Text style={font.h2}>Освободилось время · {dayLabel(offer.day)}, {offer.timeFrom}</Text>
    <Text style={font.body}>{offer.doctorName} · {offer.reason}</Text>
    {message ? <Text style={font.body}>{message}</Text> : <>
      <Button label="Принять и записаться" busy={busy} onPress={() => respond(true)} />
      {!busy && <ChoiceChip label="Не подходит" selected={false} onPress={() => respond(false)} />}
    </>}
  </>;
}
