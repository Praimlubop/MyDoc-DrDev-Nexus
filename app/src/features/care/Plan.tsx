import { useQuery, useQueryClient } from '@tanstack/react-query';
import { uuid } from 'expo';
import { useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Appointment, CareStep, Doctor, SlotOffer } from '../../../../contracts/api';
import { api, ApiError } from '../../api/client';
import { useServices } from '../../api/public';
import { Button, Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { colors, font, space, radius } from '../../ui/theme';
import { waitForResponse } from '../booking/recovery';
import { dayLabel, Doctors, Schedule } from '../booking/Schedule';
import { belongs, eligible, matchedService, type RecordKey } from '../patient/rules';

export function Plan({ owner, openProtocol }: { owner: RecordKey; openProtocol?: (id: string) => void }) {
  const plan = useQuery({ queryKey: ['plan', owner], refetchInterval: q => q.state.error ? false : 12000, retry: false, gcTime: 0,
    queryFn: () => api.get<CareStep[]>('/patient/care-steps?branchId=' + owner.branchId) });
  const steps = plan.data?.data.filter(s => belongs(s, owner) && ['confirmed','booked','done','overdue'].includes(s.status)) ?? [];
  const completed = steps.filter(s => s.status === 'done').length;
  const offers = useQuery({ queryKey: ['offers', owner], retry: false, gcTime: 0,
    enabled: !!steps.some(s => s.status === 'confirmed' && !!s.match),
    refetchInterval: q => q.state.error ? false : 12000,
    queryFn: () => api.get<SlotOffer[]>('/patient/offers') });
  if (plan.isPending) return <Loading />;
  if (plan.isError) return plan.error instanceof ApiError && plan.error.status === 404 ?
    <Text style={font.small}>План врача пока недоступен в приложении.</Text> :
    <ErrorState error={plan.error} onRetry={() => plan.refetch()} />;
  return <>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <Text accessibilityRole="header" style={font.h2}>Мой план</Text>
      {!!steps.length && <Text style={font.small}>Выполнено {completed} из {steps.length}</Text>}
    </View>
    {!steps.length && <><SourceBadge source={plan.data.meta.source} /><Empty text="Пока нет подтверждённых шагов." /></>}
    {steps.map(step => <Card key={step.id}>
      <SourceBadge source={plan.data.meta.source} />
      <Text style={font.h2}>{step.title}</Text>
      <View style={{ padding: space.md, gap: space.xs, backgroundColor: colors.tint, borderRadius: radius.md }}>
        <Text style={{ ...font.small, color: colors.primary, fontWeight: '700' }}>Из протокола врача</Text>
        <Text style={font.body}>«{step.quote}»</Text>
        {!!step.protocolId && !!openProtocol && <Pressable accessibilityRole="button" onPress={() => openProtocol(step.protocolId)}
          style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.65 : 1 })}>
          <Text style={{ ...font.body, fontWeight: '600', color: colors.primary }}>Открыть протокол →</Text>
        </Pressable>}
      </View>
      {(!!step.dueFrom || !!step.dueTo) && <Text style={{ ...font.body, fontWeight: '600' }}>
        {[step.dueFrom && 'С ' + dayLabel(step.dueFrom), step.dueTo && (step.dueFrom ? 'по ' : 'До ') + dayLabel(step.dueTo)].filter(Boolean).join(' ')}
      </Text>}
      {step.status === 'confirmed' && !step.appointmentId ?
        <Match step={step} offers={offers.isError ? [] : offers.data?.data ?? []} checkedAt={offers.dataUpdatedAt} owner={owner} /> :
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
    <Text style={font.body}>{service.name} · {service.priceMin !== service.priceMax ? 'от ' : ''}{service.priceMin.toLocaleString('ru-RU')} ₸</Text>
    {offer && !opened && <Offer key={offer.id} offer={offer} owner={owner} />}
    <ChoiceChip label={opened ? 'Скрыть расписание' : offer ? 'Выбрать другое время' : 'Выбрать время'} selected={opened}
      onPress={() => { setOpened(!opened); setDoctor(undefined); }} />
    {opened && (doctor ? <>
      <Text style={font.body}>{doctor.fullName}</Text>
      <ChoiceChip label="Другой врач" selected={false} onPress={() => setDoctor(undefined)} />
      <Schedule service={service} doctor={doctor} sources={[catalog.data.meta.source]} step={step} />
    </> : <Doctors service={service} choose={setDoctor} sources={[catalog.data.meta.source]} />)}
  </>;
}

function Offer({ offer, owner }: { offer: SlotOffer; owner: RecordKey }) {
  const [review, setReview] = useState(false);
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
      {review ? <>
        <Text style={font.body}>Подтвердите запись на услугу «{offer.serviceName}». Время клиники · Алматы.</Text>
        <Button label="Подтвердить запись" busy={busy} onPress={() => respond(true)} />
        {!busy && <ChoiceChip label="Назад" selected={false} onPress={() => setReview(false)} />}
      </> : <Button label={'Выбрать ' + offer.timeFrom} busy={busy} onPress={() => setReview(true)} />}
      {!busy && !review && <ChoiceChip label="Не подходит" selected={false} onPress={() => respond(false)} />}
    </>}
  </>;
}
