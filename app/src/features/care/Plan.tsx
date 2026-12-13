import { Placeholder, Progress } from '../../ui/PatientMotion';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { CareStep, Doctor } from '../../../../contracts/api';
import { api, ApiError } from '../../api/client';
import { useServices } from '../../api/public';
import { Button, Card, ChoiceChip } from '../../ui/Controls';
import { Icon } from '../../ui/Identity';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { radius, space, makeStyles, useTheme } from '../../ui/theme';
import { todayAlmaty } from '../../ui/format';
import { Doctors, priceLabel, Schedule } from '../booking/Schedule';
import { waitForResponse } from '../booking/recovery';
import { conditional, matchedService, patientSteps, validRange, type RecordKey } from '../patient/rules';

type Props = {
  owner: RecordKey;
  openProtocol: (id: string) => void;
  openVisits: () => void;
  openPlan?: () => void;
};

const date = new Intl.DateTimeFormat('ru-RU', { day:'numeric', month:'long', year:'numeric', timeZone:'UTC' });
function deadline(s: CareStep) {
  if (!validRange(s)) return 'Срок нужно уточнить в клинике';
  const from = s.dueFrom && date.format(new Date(s.dueFrom + 'T00:00:00Z'));
  const to = s.dueTo && date.format(new Date(s.dueTo + 'T00:00:00Z'));
  if (from && to && s.dueFrom && s.dueTo) {
    if (from === to) return from;
    if (s.dueFrom.slice(0,7) === s.dueTo.slice(0,7)) return Number(s.dueFrom.slice(8)) + '–' + to;
    return from + ' — ' + to;
  }
  if (from) return 'С ' + from;
  return to ? 'До ' + to : 'Срок не указан';
}

function StepAction({ step, owner }: { step: CareStep; owner: RecordKey }) {
  const { font } = useTheme();
  const styles = useStyles();
  const [choosing, setChoosing] = useState(false);
  const [doctor, setDoctor] = useState<Doctor>();
  const catalog = useServices(owner.branchId);
  if (catalog.isPending) return <Loading />;
  if (catalog.isError) return <ErrorState error={catalog.error} onRetry={() => catalog.refetch()} />;
  const service = matchedService(step, owner, catalog.data.data.services);
  if (!service) return <Text style={font.small}>Не удалось однозначно выбрать услугу. Уточните её в клинике.</Text>;
  return <>
    <Text style={styles.label}>Услуга филиала</Text>
    <Text style={font.body}>{service.name} · {priceLabel(service, doctor)}</Text>
    {!choosing ? <Button label="Записаться" onPress={() => setChoosing(true)} /> :
      doctor ? <>
        <Text style={font.h2}>{doctor.fullName}</Text>
        <ChoiceChip label="Сменить врача" selected={false} onPress={() => setDoctor(undefined)} />
        <Schedule key={doctor.id} service={service} doctor={doctor} sources={[]} step={step} />
      </> : <>
        <Text style={font.h2}>Выберите врача</Text>
        <Doctors service={service} choose={setDoctor} sources={[]} />
        <ChoiceChip label="Свернуть" selected={false} onPress={() => setChoosing(false)} />
      </>}
  </>;
}

function Milestone({ step, owner, openVisits, openProtocol }: Props & { step: CareStep }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const done = step.status === 'done';
  const booked = step.status === 'booked' || (step.status === 'confirmed' && step.appointmentId != null);
  const overdue = step.status === 'overdue';
  const ifNeeded = conditional(step);
  const clarify = !done && !booked && !overdue && (!step.match || !validRange(step));
  // Условный шаг — не проблема, даже если услуга или срок не определены: он нужен, только если условие выполнится.
  const label = done ? 'Выполнено' : overdue ? 'Срок прошёл' : booked ? 'Есть запись' : ifNeeded ? 'По условию' : clarify ? 'Уточнить в клинике' : 'Подтверждено врачом';
  const warn = overdue || (clarify && !ifNeeded);
  const expired = ifNeeded && !!step.dueTo && validRange(step) && step.dueTo < todayAlmaty();
  return <Card>
    <View style={styles.row}>
      <View style={[styles.tag, warn && styles.late]}>
        <Text style={[styles.status, warn && { color: colors.warning }]}>{label}</Text>
      </View>
    </View>
    <Text style={font.h2}>{step.title}</Text>
    {!!step.condition?.trim() && <View style={styles.condition} accessible
      accessibilityLabel={'Только при условии: ' + step.condition}>
      <Text style={styles.label}>Только при условии</Text>
      <Text selectable style={font.body}>«{step.condition.trim()}»</Text>
      {ifNeeded && <Text style={font.small}>{expired
        ? 'Срок из протокола прошёл. Если условие выполнилось, уточните у врача, когда записаться.'
        : 'Записывайтесь, если условие выполнилось. Если не уверены, уточните у врача.'}</Text>}
    </View>}
    <View style={styles.row}>
      <Icon name="Записи" color={overdue ? colors.warning : ifNeeded ? colors.textMuted : colors.primary} />
      <Text style={[font.body, styles.range]}>{deadline(step)}</Text>
    </View>
    <View style={styles.quote}>
      <Text style={styles.label}>Из протокола врача</Text>
      <Text selectable style={font.body}>{step.quote || 'Откройте исходный протокол'}</Text>
      {!!step.protocolId && <Pressable accessibilityRole="button" onPress={() => openProtocol(step.protocolId)}
        style={({pressed}) => [styles.link, pressed && styles.pressed]}>
        <Text style={styles.linkText}>Открыть протокол →</Text>
      </Pressable>}
    </View>
    {(booked || done || overdue) && step.match?.branchId === owner.branchId && <Text style={font.small}>{step.match.serviceName}</Text>}
    {overdue ? <Text style={font.body}>Уточните у врача, как продолжить. Срок в плане сохранён.</Text> :
      booked ? <ChoiceChip label="Мои записи" selected={false} onPress={openVisits} /> :
      clarify ? <Text style={font.body}>{step.noMatchReason || 'Уточните услугу и срок в клинике.'}</Text> :
      !done && !expired && <StepAction step={step} owner={owner} />}
  </Card>;
}

export function Plan(props: Props) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const { owner, openPlan } = props;
  const [showDone, setShowDone] = useState(false);
  const plan = useQuery({
    queryKey: ['plan', owner], retry: false, gcTime: 0,
    refetchOnMount: 'always', refetchOnWindowFocus: true,
    queryFn: () => waitForResponse(api.get<CareStep[]>('/patient/care-steps?branchId=' + owner.branchId)),
  });
  if (plan.isPending) return <Placeholder />;
  if (plan.isError) return plan.error instanceof ApiError && plan.error.status === 404 ?
    <Text style={font.small}>План врача пока недоступен в приложении.</Text> :
    <ErrorState error={plan.error} onRetry={() => plan.refetch()} />;
  const steps = patientSteps(plan.data.data, owner);
  const pending = steps.filter(s => s.status !== 'done');
  const completed = steps.length - pending.length;
  // Прогресс — по обязательным шагам: условный может так и не понадобиться.
  const total = steps.filter(s => !conditional(s)).length;
  const next = pending[0];
  if (openPlan) return <Pressable accessibilityRole="button" onPress={openPlan}
    style={({pressed}) => [styles.preview, pressed && styles.pressed]}>
    <View style={styles.row}>
      <Icon name="Маршрут" color={colors.journeyAccent} />
      <Text style={{...font.small,color:colors.journeyAccent,fontWeight:'600',flex:1}}>{total ? 'Мой маршрут · ' + completed + ' из ' + total : 'Мой маршрут'}</Text>
      <Text style={{...font.small,color:colors.journeyAccent}}>Открыть →</Text>
    </View>
    <Text style={{...font.title,color:colors.onJourney}}>{next?.title || (completed ? 'Все шаги выполнены' : 'Пока нет рекомендаций')}</Text>
    {!!next && <Text style={{...font.body,color:colors.onJourney}}>{deadline(next)}</Text>}
    {!!total && <Progress completed={completed} total={total} />}
    <View style={styles.row}>
      <Text style={{...font.small,color:colors.journeyAccent,flexShrink:1}}>{next ? next.status === 'overdue' ? 'Срок прошёл' :
        next.status === 'booked' || next.appointmentId != null ? 'Есть запись' :
        !next.match || !validRange(next) ? 'Уточнить в клинике' : conditional(next) ? 'По условию: ' + next.condition?.trim() :
        'Подтверждено врачом' : completed ? 'Завершено' : 'После подтверждения врачом'}</Text>
      <View style={{backgroundColor:colors.surface,borderRadius:16}}><SourceBadge source={plan.data.meta.source} /></View>
    </View>
  </Pressable>;
  return <>
    <View style={styles.summary}>
      <View style={styles.row}>
        <Text accessibilityRole="header" style={{ ...font.h2, color: colors.onJourney,flexShrink:1 }}>{total ? 'Выполнено ' + completed + ' из ' + total : 'После приёма'}</Text>
        <View style={{backgroundColor:colors.surface,borderRadius:16}}><SourceBadge source={plan.data.meta.source} /></View>
      </View>
      {!!total && <Progress completed={completed} total={total} />}
      {steps.length > total && <Text style={{ ...font.small, color: colors.onJourney }}>{'И по условию: ' + (steps.length - total) + '. Они нужны, только если условие выполнится.'}</Text>}
    </View>
    <View style={styles.row}>
      <Text style={font.h2}>{pending.length ? 'Следующие шаги' : 'Рекомендации'}</Text>
      <Pressable accessibilityRole="button" disabled={plan.isFetching} style={styles.link} onPress={() => plan.refetch()}>
        <Text style={styles.linkText}>{plan.isFetching ? 'Обновление…' : 'Обновить'}</Text>
      </Pressable>
    </View>
    {!steps.length && <Empty text="Здесь появятся рекомендации после подтверждения врачом." />}
    {pending.map((s,i) => <View key={s.id} style={{flexDirection:'row',gap:space.sm}}>
      <View accessible={false} style={{width:16,alignItems:'center'}}>
        <View style={{position:'absolute',width:2,top:i ? -space.md : 24,...(i === pending.length-1 ? {height:i ? 40 : 0} : {bottom:-space.md}),backgroundColor:colors.border}} />
        <View style={{marginTop:21,width:16,height:16,borderRadius:8,borderWidth:4,borderColor:
          s.status === 'overdue' ? colors.warning : conditional(s) ? colors.textMuted : !s.match ? colors.warning : colors.primary,backgroundColor:i ? colors.surface : colors.journeyAccent}} />
      </View>
      <View style={{flex:1}}><Milestone {...props} step={s} /></View>
    </View>)}
    {completed > 0 && <ChoiceChip label={'Выполнено · ' + completed + (showDone ? '  −' : '  +')}
      selected={showDone} onPress={() => setShowDone(!showDone)} />}
    {showDone && steps.filter(s => s.status === 'done').map(s => <Milestone {...props} key={s.id} step={s} />)}
  </>;
}

const useStyles = makeStyles(({ colors, font }) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap', justifyContent: 'space-between' },
  summary: { padding: space.lg, gap: space.sm, backgroundColor: colors.journey, borderRadius: radius.lg },
  tag: { paddingHorizontal: space.md, paddingVertical: space.xs, backgroundColor: colors.tint, borderRadius: radius.pill },
  late: { backgroundColor: colors.warningSurface },
  status: { ...font.small, fontWeight: '700', color: colors.primary },
  preview: { backgroundColor: colors.journey, borderRadius: 24, padding: 20, gap: space.md },
  condition: { padding: space.md, gap: space.xs, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, borderStyle: 'dashed' },
  quote: { paddingHorizontal: space.md, paddingTop: space.md, paddingBottom: space.xs, backgroundColor: colors.bg, borderRadius: radius.md, gap: space.xs },
  label: { ...font.small, fontWeight: '600' },
  range: { flex: 1, fontWeight: '600' },
  link: { minHeight: 44, justifyContent: 'center' },
  linkText: { ...font.body, color: colors.primary, fontWeight: '600' },
  pressed: { opacity: 0.7 },
}));
