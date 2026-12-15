import { BrandPlate } from '../../ui/Brand';
import { Placeholder, Progress } from '../../ui/PatientMotion';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { CareStep, Doctor } from '../../../../contracts/api';
import { ApiError } from '../../api/client';
import { useServices } from '../../api/public';
import { Button, Card, ChoiceChip } from '../../ui/Controls';
import { Icon } from '../../ui/Identity';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { alpha, radius, space, makeStyles, useTheme } from '../../ui/theme';
import { todayAlmaty } from '../../ui/format';
import { Doctors, priceLabel, Schedule } from '../booking/Schedule';
import { matchedService, patientSteps, validRange, type RecordKey } from '../patient/rules';
import { bookedStep, optionalStep, stepNeedsReview } from '../patient/lifeRules';
import { usePatientPlan, useReportCondition } from '../patient/patientQueries';
import { usePatientPreferences } from '../patient/PatientPreferences';
import { patientDate, patientDateRange } from '../patient/patientLanguage';

type Props = {
  owner: RecordKey;
  openProtocol: (id: string) => void;
  openVisits: () => void;
};

function useDeadline(s: CareStep) {
  const { t, locale } = usePatientPreferences();
  if (!validRange(s)) return t('invalidDue');
  const from = s.dueFrom && patientDate(s.dueFrom, locale);
  const to = s.dueTo && patientDate(s.dueTo, locale);
  if (s.dueFrom && s.dueTo) return patientDateRange(s.dueFrom, s.dueTo, locale);
  if (from && to) return from === to ? from : from + ' — ' + to;
  if (from) return t('startsOn') + ' ' + from;
  return to ? t('dueBy') + ' ' + to : t('noDue');
}

// Одно правило для главной и маршрута: иначе главная пишет «Уточнить в клинике», а маршрут — «Подтверждено врачом».
function needsReview(step: CareStep, owner: RecordKey) {
  return stepNeedsReview(step, owner, todayAlmaty());
}

function StepAction({ step, owner }: { step: CareStep; owner: RecordKey }) {
  const { font } = useTheme();
  const { t, language } = usePatientPreferences();
  const styles = useStyles();
  const [choosing, setChoosing] = useState(false);
  const [doctor, setDoctor] = useState<Doctor>();
  const catalog = useServices(owner.branchId);
  if (catalog.isPending) return <Loading />;
  if (catalog.isError) return <ErrorState error={catalog.error} onRetry={() => catalog.refetch()} />;
  const service = matchedService(step, owner, catalog.data.data.services);
  if (!service) return <Text style={font.small}>{t('noService')}</Text>;
  return <>
    <Text style={styles.label}>{t('clinicService')}</Text>
    <Text style={font.body}>{service.name} · {priceLabel(service, doctor, language)}</Text>
    {!choosing ? <Button label={t(step.condition?.trim() ? 'conditionBook' : 'book')} onPress={() => setChoosing(true)} /> :
      doctor ? <>
        <Text style={font.h2}>{doctor.fullName}</Text>
        <ChoiceChip label={t('changeDoctor')} selected={false} onPress={() => setDoctor(undefined)} />
        <Schedule key={doctor.id} service={service} doctor={doctor} sources={[]} step={step} />
      </> : <>
        <Text style={font.h2}>{t('selectDoctor')}</Text>
        <Doctors service={service} choose={setDoctor} sources={[]} />
        <ChoiceChip label={t('close')} selected={false} onPress={() => setChoosing(false)} />
      </>}
  </>;
}

/**
 * Медицинское условие (результат, показатель, симптом; неоднозначное — тоже) решает врач. Пациент сообщает ему,
 * запись по шагу откроется после решения врача. Шлюз проверяет то же самое при записи — кнопка здесь лишь подсказка.
 */
function ConditionReport({ step, owner }: { step: CareStep; owner: RecordKey }) {
  const { colors, font } = useTheme();
  const { t } = usePatientPreferences();
  const report = useReportCondition(owner);
  const pending = step.conditionReport?.status === 'pending';
  const declined = step.conditionReport?.status === 'declined';
  return <>
    <Text style={font.body}>{t(pending ? 'conditionPending' : declined ? 'conditionDeclined' : 'conditionDoctor')}</Text>
    {!pending && <Button label={t('conditionReport')} busy={report.isPending} onPress={() => report.mutate(step.id)} />}
    {report.isError && <Text accessibilityRole="alert" style={{ ...font.small, color: colors.warning }}>{t('conditionReportFailed')}</Text>}
  </>;
}

/** Состояние шага для полной карточки и для компактной строки маршрута: одни и те же правила. */
function stepFacts(step: CareStep, owner: RecordKey) {
  const done = step.status === 'done';
  const booked = bookedStep(step);
  const conditional = !!step.condition?.trim();
  // Нет поля (старый шлюз) — считаем, что решает врач: так безопаснее.
  const doctorDecides = conditional && step.conditionKind !== 'everyday';
  const overdue = !conditional && step.status === 'overdue';
  const clarify = !done && !booked && !overdue && needsReview(step, owner);
  // Шлюз не делает условный шаг просроченным (он может не понадобиться), поэтому истёкший срок проверяем здесь:
  // иначе «Записаться» откроет пустой календарь.
  const expired = conditional && !done && !booked && !!step.dueTo && validRange(step) && step.dueTo < todayAlmaty();
  // Nexus Radar: запись по шагу отменили или пропустили, новой нет. Предлагаем выбрать время — записывает только сам пациент.
  const lost = !!step.lostVisit && !done && !booked;
  const label = done ? 'done' : overdue ? 'duePassed' : booked ? 'booked' : conditional ? 'conditional' : clarify ? 'review' : 'approved';
  const lostKey = doctorDecides ? 'lostConditionDoctor' : conditional ? 'lostCondition' : overdue ? 'lostLate' :
    step.lostVisit?.kind === 'no_show' ? 'lostNoShow' : 'lostCancelled';
  return { done, booked, conditional, doctorDecides, overdue, clarify, expired, lost, label, lostKey } as const;
}

function Milestone({ step, owner, openVisits, openProtocol }: Props & { step: CareStep }) {
  const { colors, font } = useTheme();
  const { t, locale } = usePatientPreferences();
  const deadline = useDeadline(step);
  const styles = useStyles();
  const { done, booked, conditional, doctorDecides, overdue, clarify, expired, lost, label: labelKey, lostKey } = stepFacts(step, owner);
  const label = t(labelKey);
  return <Card>
    <View style={styles.row}>
      <View style={[styles.tag, (overdue || clarify) && styles.late]}>
        <Text style={[styles.status, (overdue || clarify) && { color: colors.warning }]}>{label}</Text>
      </View>
    </View>
    {conditional && <Text selectable style={font.body}>{step.condition}</Text>}
    <Text style={font.h2}>{step.title}</Text>
    {conditional && !done && !booked && <Text style={font.small}>{t('conditionalOnly')}. {t('askCondition')}</Text>}
    <View style={styles.row}>
      <Icon name="Записи" color={overdue ? colors.warning : colors.primary} />
      <Text style={[font.body, styles.range]}>{deadline}</Text>
    </View>
    <Text selectable style={font.body}><Text style={styles.label}>{t('fromProtocol')}: </Text>{step.quote || t('openProtocol')}</Text>
    {!!step.protocolId && <Pressable accessibilityRole="button" onPress={() => openProtocol(step.protocolId)}
      style={({pressed}) => [styles.link, pressed && styles.pressed]}>
      <Text style={styles.linkText}>{t('openProtocol')} →</Text>
    </Pressable>}
    {(booked || done || overdue) && step.match?.branchId === owner.branchId && <Text style={font.small}>{step.match.serviceName}</Text>}
    {lost && <Text accessibilityRole="alert" style={styles.lostNote}>
      {t(lostKey, { day: patientDate(step.lostVisit!.day, locale) })}
    </Text>}
    {conditional && (step.status === 'overdue' || expired) ? <Text style={font.body}>{t('conditionExpired')}</Text> :
      overdue ? (lost ? null : <Text style={font.body}>{t('expired')}</Text>) :
      booked ? <ChoiceChip label={t('appointments')} selected={false} onPress={openVisits} /> :
      // noMatchReason написан для врача (о пациенте в третьем лице, по-русски) — пациенту свой текст.
      clarify ? <Text style={font.body}>{t('clarifyHint')}</Text> :
      !done && (doctorDecides ? <ConditionReport step={step} owner={owner} /> : <StepAction step={step} owner={owner} />)}
  </Card>;
}

/** Компактная строка шага на линии маршрута: название, срок, статус; нажатие раскрывает полную карточку. */
function StepRow({ step, owner, open }: { step: CareStep; owner: RecordKey; open: () => void }) {
  const { colors, font, type } = useTheme();
  const { t, locale } = usePatientPreferences();
  const deadline = useDeadline(step);
  const styles = useStyles();
  const f = stepFacts(step, owner);
  const warn = f.overdue || f.clarify;
  const status = t(f.label);
  return <View style={{ gap: space.sm }}>
    <Pressable accessibilityRole="button" accessibilityLabel={[step.title, deadline, status].join(', ')} onPress={open}
      style={({ pressed }) => [styles.stepRow, pressed && { backgroundColor: colors.tint }]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={2} style={type.callout}>{step.title}</Text>
        <Text numberOfLines={2} style={type.footnote}>{deadline} · <Text style={{ fontWeight: '700', color: warn ? colors.warning : colors.primary }}>{status}</Text></Text>
      </View>
      <Icon name="Далее" color={colors.textMuted} />
    </Pressable>
    {f.lost && <Text accessibilityRole="alert" style={styles.lostNote}>
      {t(f.lostKey, { day: patientDate(step.lostVisit!.day, locale) })}
    </Text>}
  </View>;
}

export function Plan(props: Props) {
  const { colors, font } = useTheme();
  const { t } = usePatientPreferences();
  const styles = useStyles();
  const { owner } = props;
  const [showDone, setShowDone] = useState(false);
  const [opened, setOpened] = useState<string>();
  const plan = usePatientPlan(owner);
  if (plan.isPending) return <Placeholder />;
  if (plan.isError) return plan.error instanceof ApiError && plan.error.status === 404 ?
    <Text style={font.small}>{t('unavailable')}</Text> :
    <ErrorState error={plan.error} onRetry={() => plan.refetch()} />;
  const published = patientSteps(plan.data.data, owner);
  const conditional = published.filter(optionalStep);
  const steps = published.filter(s => !optionalStep(s));
  const pending = steps.filter(s => s.status !== 'done');
  const completed = steps.length - pending.length;
  const scheduled = pending.filter(bookedStep).length;
  const review = pending.filter(s => s.status === 'overdue' ||
    (s.status === 'confirmed' && s.appointmentId == null && needsReview(s, owner))).length;
  const actionable = pending.length - scheduled - review;
  // Ближайший шаг, по которому можно действовать (не записан), раскрыт сразу; выбранный пациентом — вместо него.
  const nearest = (pending.find(s => !bookedStep(s)) ?? pending[0])?.id;
  const expandedId = opened && pending.some(s => s.id === opened) ? opened : nearest;
  return <>
    <BrandPlate>
      <View style={styles.row}>
        <Text accessibilityRole="header" style={{ ...font.h2, color: colors.onJourney,flexShrink:1 }}>{steps.length ? t('done') + ' ' + completed + ' / ' + steps.length : t('afterVisit')}</Text>
        <View style={{backgroundColor:colors.surface,borderRadius:16}}><SourceBadge source={plan.data.meta.source} /></View>
      </View>
      {!!steps.length && <Progress completed={completed} total={steps.length} />}
      {!!pending.length && <View style={{ flexDirection: 'row', gap: space.md }}>
        {([[actionable, 'chooseTime'], [scheduled, 'booked'], [review, 'review']] as const).filter(([n]) => n > 0).map(([n, key]) =>
          <View key={key} style={{ flex: 1, gap: 2 }}>
            <Text style={{ ...font.title, fontSize: 22, lineHeight: 28, fontWeight: '700', color: colors.onJourney }}>{n}</Text>
            <Text numberOfLines={2} style={{ ...font.small, fontSize: 13, lineHeight: 17, color: colors.onJourney }}>{t(key)}</Text>
          </View>)}
      </View>}
      {!!steps.length && <Text style={[font.small, { color: colors.journeyAccent }]}>{t('progressNote')}</Text>}
    </BrandPlate>
    {actionable > 0 && <View style={styles.schedule}>
      <Text style={font.h2}>{t('schedCardTitle')}</Text>
      <Text style={font.small}>{t('schedCardText')}</Text>
      <Button label={t('schedCardAction')} onPress={() => router.push({ pathname: '/schedule', params: { branchId: owner.branchId } })} />
    </View>}
    <View style={styles.row}>
      <Text style={font.h2}>{t(pending.length ? 'nextSteps' : 'recommended')}</Text>
      <Pressable accessibilityRole="button" disabled={plan.isFetching} style={styles.link} onPress={() => plan.refetch()}>
        <Text style={styles.linkText}>{t(plan.isFetching ? 'refreshing' : 'refresh')}</Text>
      </Pressable>
    </View>
    {!published.length && <Empty text={t('waitDoctor')} />}
    {pending.map((s,i) => <View key={s.id} style={{flexDirection:'row',gap:space.sm}}>
      <View accessible={false} style={{width:16,alignItems:'center'}}>
        <View style={{position:'absolute',width:2,top:i ? -space.md : 24,...(i === pending.length-1 ? {height:i ? 40 : 0} : {bottom:-space.md}),backgroundColor:colors.border}} />
        <View style={{marginTop:21,width:16,height:16,borderRadius:8,borderWidth:4,borderColor:
          s.status === 'overdue' || needsReview(s, owner) ? colors.warning : colors.primary,backgroundColor:i ? colors.surface : colors.journeyAccent}} />
      </View>
      <View style={{flex:1}}>{s.id === expandedId ? <Milestone {...props} step={s} /> : <StepRow step={s} owner={owner} open={() => setOpened(s.id)} />}</View>
    </View>)}
    {!!conditional.length && <Text accessibilityRole="header" style={font.h2}>{t('conditionalOnly')}</Text>}
    {conditional.map(s => <Milestone {...props} key={s.id} step={s} />)}
    {completed > 0 && <ChoiceChip label={t('done') + ' · ' + completed + (showDone ? '  −' : '  +')}
      selected={showDone} onPress={() => setShowDone(!showDone)} />}
    {showDone && steps.filter(s => s.status === 'done').map(s => <Milestone {...props} key={s.id} step={s} />)}
  </>;
}

const useStyles = makeStyles(({ colors, font, elevation }) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap', justifyContent: 'space-between' },
  summary: { padding: space.lg, gap: space.sm, backgroundColor: colors.journey, borderRadius: radius.lg },
  tag: { paddingHorizontal: space.md, paddingVertical: space.xs, backgroundColor: colors.tint, borderRadius: radius.pill },
  late: { backgroundColor: colors.warningSurface },
  lostNote: { backgroundColor: colors.warningSurface, borderRadius: radius.md, padding: 12, fontSize: 14, lineHeight: 20, fontWeight: '500', color: colors.warning, overflow: 'hidden' },
  status: { ...font.small, fontWeight: '700', color: colors.primary },
  stepRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, paddingHorizontal: space.lg, backgroundColor: colors.surface, borderRadius: radius.md, boxShadow: elevation.flat },
  label: { ...font.small, fontWeight: '600' },
  range: { flex: 1, fontWeight: '600' },
  link: { minHeight: 44, justifyContent: 'center' },
  linkText: { ...font.body, color: colors.primary, fontWeight: '600' },
  pressed: { opacity: 0.7 },
  schedule: { gap: space.sm, padding: space.lg, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1.5, borderColor: colors.primary, boxShadow: elevation.floating },
}));
