import { useQueryClient } from '@tanstack/react-query';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { CareScheduleSkipped, CareScheduleVariant, CareScheduleVisit, CareStep } from '../../../../contracts/api';
import { useMe } from '../../api/auth';
import { useClinics, useServices } from '../../api/public';
import { BrandPlate } from '../../ui/Brand';
import { Button, ChoiceChip } from '../../ui/Controls';
import { Press } from '../../ui/Press';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, Loading } from '../../ui/States';
import { radius, space, makeStyles, useTheme } from '../../ui/theme';
import { Placeholder } from '../../ui/PatientMotion';
import { usePatientPreferences } from '../patient/PatientPreferences';
import { useCareSchedule, usePatientPlan } from '../patient/patientQueries';
import type { PatientMessage } from '../patient/patientLanguage';
import { almatyTime, dayHeading, dayShort, groupByDay, knownReason, splitMinutes, summarize, type PriceRange, type SkipReason } from './scheduleView';

type Prefer = 'morning' | 'afternoon' | 'evening';
type T = (key: PatientMessage, vars?: Record<string, string | number>) => string;

const variantText = {
  fastest: ['schedVariantFastest', 'schedVariantFastestHint'],
  fewest_trips: ['schedVariantFewest', 'schedVariantFewestHint'],
  convenient: ['schedVariantConvenient', 'schedVariantConvenientHint'],
} as const satisfies Record<CareScheduleVariant['key'], readonly [PatientMessage, PatientMessage]>;

const reasonText = {
  clinical_condition: 'schedReasonClinical', everyday_condition: 'schedReasonEveryday', no_service: 'schedReasonNoService',
  no_slots: 'schedReasonNoSlots', dependency: 'schedReasonDependency', limit: 'schedReasonLimit', budget: 'schedReasonBudget',
} as const satisfies Record<SkipReason, PatientMessage>;

const preferOptions: Array<{ value?: Prefer; label: PatientMessage }> = [
  { label: 'schedPreferAny' }, { value: 'morning', label: 'schedPreferMorning' },
  { value: 'afternoon', label: 'schedPreferAfternoon' }, { value: 'evening', label: 'schedPreferEvening' },
];

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const money = (n: number) => n.toLocaleString('ru-RU');

function sameVisits(a?: CareScheduleVariant, b?: CareScheduleVariant) {
  if (!a || !b || a.visits.length !== b.visits.length) return false;
  const sig = (v: CareScheduleVariant) => v.visits.map(x => x.stepId + '@' + x.day + 'T' + x.timeFrom + '/' + x.doctorId).sort().join('|');
  return sig(a) === sig(b);
}

function minutes(total: number, t: T) {
  const { hours, minutes: m } = splitMinutes(total);
  return hours ? t('schedHoursMinutes', { h: hours, m }) : t('schedMinutes', { m });
}

export function ScheduleScreen({ branchId }: { branchId: number }) {
  const { colors, font } = useTheme();
  const { t, language } = usePatientPreferences();
  const styles = useStyles();
  const me = useMe();
  const clinics = useClinics();
  const catalog = useServices(branchId);
  const qc = useQueryClient();
  const focused = useIsFocused();
  const [prefer, setPrefer] = useState<Prefer>();
  const [chosen, setChosen] = useState<CareScheduleVariant['key']>();
  const owner = me.data?.data.patient?.records.find(r => r.branchId === branchId);
  const steps = usePatientPlan(owner ?? { tenantId: '', branchId, patientId: 0 });
  const schedule = useCareSchedule(branchId, prefer);
  // Вернулись с экрана записи: окна могли измениться, записанный шаг должен уйти из плана.
  const was = useRef(focused);
  useEffect(() => {
    if (focused && !was.current) void schedule.refetch();
    was.current = focused;
  }, [focused, schedule]);

  if (me.isPending) return <Loading />;
  if (!owner) return <Empty text={t('notLinked')} />;

  const stepById = new Map<string, CareStep>((steps.data?.data ?? []).map(s => [s.id, s]));
  const clinic = clinics.data?.data.find(c => c.branchId === branchId);
  const prices = new Map<number, PriceRange>((catalog.data?.data.services ?? []).map(s => [s.id, { min: s.priceMin, max: s.priceMax }]));
  const plan = schedule.data?.data;
  const allVariants = plan?.variants ?? [];
  // Если «Быстрее» и «Меньше поездок» дают одни и те же приёмы, показываем одну карточку.
  const merged = sameVisits(allVariants.find(v => v.key === 'fastest'), allVariants.find(v => v.key === 'fewest_trips'));
  const variants = merged ? allVariants.filter(v => v.key !== 'fewest_trips') : allVariants;
  const variant = variants.find(v => v.key === chosen) ?? variants[0];
  const partial = plan?.partial === true;
  const progress = plan?.progress;
  const refreshing = schedule.isFetching && !!plan;

  const book = (visit: CareScheduleVisit) => {
    // Окна берём у MyDoc заново: сбрасываем кэш окон филиала, экран записи запросит их сам.
    qc.removeQueries({ queryKey: ['slots', visit.branchId] });
    router.push({ pathname: '/clinic/[branchId]', params: {
      branchId: visit.branchId, serviceId: visit.serviceId, doctorId: visit.doctorId,
      day: visit.day, time: visit.timeFrom, stepId: visit.stepId,
    } });
  };

  return <ScrollView contentContainerStyle={styles.page}>
    <BrandPlate>
      <Text accessibilityRole="header" style={{ ...font.title, color: colors.onJourney }}>{t('schedCardTitle')}</Text>
      <Text style={{ ...font.body, color: colors.onJourney, opacity: 0.88 }}>{t('schedIntro')}</Text>
      <View style={styles.badges}>
        {!!clinic && <Text style={{ ...font.small, color: colors.journeyAccent }}>{clinic.tenantName} · {clinic.name}</Text>}
        <View style={styles.badgeBox}><SourceBadge source="live" hideLive={false} /></View>
      </View>
    </BrandPlate>

    <View style={styles.group} accessibilityRole="radiogroup">
      <Text style={font.small}>{t('schedPreferTitle')}</Text>
      <View style={styles.chips}>
        {preferOptions.map(o => <ChoiceChip key={o.label} label={t(o.label)} selected={prefer === o.value}
          onPress={() => { setPrefer(o.value); setChosen(undefined); }} />)}
      </View>
    </View>

    {schedule.isPending && <View style={styles.group}>
      <Placeholder />
      <Text accessibilityLiveRegion="polite" style={font.body}>{t('schedLoading')}</Text>
    </View>}

    {schedule.isError && !plan && <View style={styles.group}>
      <Text accessibilityRole="alert" style={{ ...font.body, color: colors.danger }}>{t('schedError')}</Text>
      <Button label={t('schedRetry')} onPress={() => schedule.refetch()} />
    </View>}

    {!!plan && <>
      {partial && <View accessibilityLiveRegion="polite" style={styles.notice}>
        <Text style={{ ...font.body, fontWeight: '600' }}>
          {progress ? t('schedPartial', { done: progress.done, total: progress.total }) : t('schedPartialTitle')}
        </Text>
        {!!progress && <Text style={font.small}>{t('schedPartialShort')}</Text>}
      </View>}

      {!variants.length && !plan.skipped.length && !partial && <Empty text={t('schedEmpty')} />}
      {!variants.length && (!!plan.skipped.length) && !partial && <Text style={font.body}>{t('schedNoVariants')}</Text>}

      {!!variants.length && <>
        <View style={styles.segments} accessibilityRole="radiogroup">
          {variants.map(v => {
            const selected = v.key === variant?.key;
            const [name] = v.key === 'fastest' && merged ? ['schedVariantBoth'] as const : variantText[v.key] ?? ['schedVariantFastest'];
            const sum = summarize(v, prices);
            const span = sum.firstDay === sum.lastDay ? dayShort(sum.firstDay, language) : dayShort(sum.firstDay, language) + ' — ' + dayShort(sum.lastDay, language);
            return <Press key={v.key} accessibilityRole="radio" accessibilityLabel={t(name) + ', ' + t('schedTripsDays', { n: sum.trips }) + ', ' + span}
              accessibilityState={{ selected, checked: selected }} onPress={() => setChosen(v.key)}
              style={[styles.segment, selected && styles.segmentOn]}>
              <Text numberOfLines={2} style={[styles.segmentText, selected && { color: colors.primary }]}>{t(name)}</Text>
              <Text numberOfLines={1} style={styles.segmentCaption}>{t('schedTripsDays', { n: sum.trips })}</Text>
              <Text numberOfLines={2} style={styles.segmentCaption}>{span}</Text>
            </Press>;
          })}
        </View>
        {!prefer && !variants.some(v => v.key === 'convenient') && <Text style={font.small}>{t('schedPreferHint')}</Text>}
        {!!variant && <VariantView variant={variant} merged={merged} stepById={stepById} prices={prices} book={book} clinicName={clinic?.name} />}
      </>}

      {!!plan.skipped.length && <Skipped items={plan.skipped} stepById={stepById} />}

      <View style={styles.group}>
        <Button label={t(refreshing ? 'schedRefreshing' : 'schedRefreshWindows')} busy={refreshing}
          onPress={() => schedule.refetch()} />
        {schedule.isError && <Text accessibilityRole="alert" style={{ ...font.small, color: colors.danger }}>{t('schedError')}</Text>}
        {!!almatyTime(plan.generatedAt) && <Text style={font.small}>{t('schedGenerated', { time: almatyTime(plan.generatedAt) })}</Text>}
        <Text style={font.small}>{plan.disclaimer}</Text>
      </View>
    </>}
  </ScrollView>;
}

function Stat({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  const { font } = useTheme();
  const styles = useStyles();
  return <View accessible accessibilityLabel={label + ': ' + value} style={[styles.stat, wide && styles.statWide]}>
    <Text style={font.small}>{label}</Text>
    <Text style={{ ...font.h2, flexShrink: 1 }}>{value}</Text>
  </View>;
}

function VariantView({ variant, merged, stepById, prices, book, clinicName }: {
  variant: CareScheduleVariant; merged: boolean; stepById: Map<string, CareStep>; prices: Map<number, PriceRange>;
  book: (visit: CareScheduleVisit) => void; clinicName?: string;
}) {
  const { colors, font } = useTheme();
  const { t, language } = usePatientPreferences();
  const styles = useStyles();
  const sum = summarize(variant, prices);
  const hint = variant.key === 'fastest' && merged ? 'schedVariantBothHint' : (variantText[variant.key] ?? variantText.fastest)[1];
  const groups = groupByDay(variant.visits);
  const period = sum.firstDay === sum.lastDay ? dayShort(sum.firstDay, language) : dayShort(sum.firstDay, language) + ' — ' + dayShort(sum.lastDay, language);
  const notes = language === 'ru' ? variant.notes : [];
  return <>
    <Text style={font.small}>{t(hint)}</Text>
    <View style={styles.stats}>
      <Stat label={t('schedStatVisits')} value={String(sum.visits)} />
      <Stat label={t('schedTripsTitle')} value={t('schedDaysN', { n: sum.trips })} />
      <Stat label={t('schedStatPeriod')} value={period} />
      <Stat label={t('schedStatTime')} value={minutes(sum.totalMin, t)} />
    </View>
    {sum.price && <Stat wide label={t('schedStatPrice')}
      value={t(sum.price.from ? 'schedPriceFrom' : 'schedPrice', { amount: money(sum.price.amount) })} />}
    {!!sum.price && <Text style={font.small}>{t('schedPriceNote')}</Text>}
    <Text style={font.small}>{t('schedBookNote')}</Text>

    <View>
      {groups.map((g, gi) => <View key={g.day} style={styles.dayRow}>
        <View accessible={false} style={styles.rail}>
          <View style={[styles.line, gi === groups.length - 1 ? { top: gi ? 0 : 14, height: gi ? 14 : 0 } : { top: gi ? 0 : 14, bottom: 0 }]} />
          <View style={[styles.dot, { backgroundColor: gi ? colors.surface : colors.journeyAccent, borderColor: colors.primary }]} />
        </View>
        <View style={styles.dayBody}>
          <Text accessibilityRole="header" style={font.h2}>{capitalize(dayHeading(g.day, language))}</Text>
          {g.visits.map(v => {
            const step = stepById.get(v.stepId);
            const after = step?.after?.titles ?? [];
            const price = prices.get(v.serviceId);
            const time = v.timeFrom + '–' + v.timeTo;
            return <View key={v.stepId + v.timeFrom} style={styles.visit}>
              <View style={styles.timeRow}>
                <Text style={styles.time}>{time}</Text>
                <Text style={font.small}>{t('schedDuration', { m: v.durationMin })}</Text>
              </View>
              <Text style={font.h2}>{v.serviceName}</Text>
              {v.title !== v.serviceName && <Text style={font.small}>{v.title}</Text>}
              <Text style={font.body}>{v.doctorName}</Text>
              {!!clinicName && <Text style={font.small}>{clinicName}</Text>}
              {!!price && <Text style={font.small}>{t(price.min !== price.max ? 'schedPriceFrom' : 'schedPrice', { amount: money(price.min) })}</Text>}
              {!!step?.condition?.trim() && <Text style={styles.tag}>{t('schedConditional')}</Text>}
              {!!after.length && <View style={styles.dependency}>
                <Text style={{ ...font.small, color: colors.text, fontWeight: '600' }}>{t('schedAfter', { titles: after.join('», «') })}</Text>
                {!!step?.after?.because && <Text style={font.small}>{t('schedAfterBecause', { because: step.after.because })}</Text>}
              </View>}
              <Button label={t('schedBook')} onPress={() => book(v)} />
            </View>;
          })}
        </View>
      </View>)}
    </View>

    {!!notes.length && <View style={styles.notes}>
      <Text style={{ ...font.small, fontWeight: '700' }}>{t('schedWhy')}</Text>
      {notes.map(n => <Text key={n} style={font.small}>{n}</Text>)}
    </View>}
  </>;
}

function Skipped({ items, stepById }: { items: CareScheduleSkipped[]; stepById: Map<string, CareStep> }) {
  const { colors, font } = useTheme();
  const { t, language } = usePatientPreferences();
  const styles = useStyles();
  return <View style={styles.group}>
    <Text accessibilityRole="header" style={font.h2}>{t('schedSkippedTitle')}</Text>
    <Text style={font.small}>{t('schedSkippedIntro')}</Text>
    {items.map(s => {
      const known = knownReason(s.reason);
      const conditional = s.reason === 'clinical_condition' || s.reason === 'everyday_condition' || !!stepById.get(s.stepId)?.condition?.trim();
      return <View key={s.stepId} style={styles.skipped}>
        <Text style={font.h2}>{s.title}</Text>
        {conditional && <Text style={styles.tag}>{t('schedConditional')}</Text>}
        <Text style={{ ...font.body, color: colors.text }}>{known ? t(reasonText[s.reason]) : s.text}</Text>
        {known && language === 'ru' && s.reason === 'no_service' && !!s.text && <Text style={font.small}>{s.text}</Text>}
      </View>;
    })}
  </View>;
}

const useStyles = makeStyles(({ colors, font, elevation }) => StyleSheet.create({
  page: { padding: space.lg, gap: space.md, paddingBottom: space.xxl },
  statWide: { flexBasis: 'auto', alignSelf: 'stretch' },
  segmentNumber: { fontSize: 28, lineHeight: 32, fontWeight: '700', letterSpacing: -0.6, color: colors.text, fontVariant: ['tabular-nums'] },
  segmentCaption: { ...font.small, fontSize: 12, lineHeight: 16, textAlign: 'center' },
  hero: { padding: space.lg, gap: space.sm, backgroundColor: colors.journey, borderRadius: radius.lg },
  badges: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm },
  badgeBox: { backgroundColor: colors.surface, borderRadius: radius.pill },
  group: { gap: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  notice: { padding: space.md, gap: space.xs, backgroundColor: colors.tint, borderRadius: radius.md },
  segments: { flexDirection: 'row', gap: space.xs, padding: space.xs, backgroundColor: colors.sunken, borderRadius: radius.lg },
  segment: { flex: 1, minHeight: 104, paddingHorizontal: space.sm, paddingVertical: space.md, borderRadius: radius.lg - space.xs, alignItems: 'center', justifyContent: 'center', gap: 2 },
  segmentOn: { backgroundColor: colors.surface, boxShadow: elevation.raised },
  segmentText: { ...font.small, color: colors.textMuted, fontWeight: '700', textAlign: 'center' },
  pressed: { opacity: 0.76 },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  stat: { flexGrow: 1, flexBasis: '45%', padding: space.md, gap: space.xs, backgroundColor: colors.surface, borderRadius: radius.md, boxShadow: elevation.flat },
  dayRow: { flexDirection: 'row', gap: space.sm },
  rail: { width: 16, alignItems: 'center' },
  line: { position: 'absolute', width: 2, backgroundColor: colors.border },
  dot: { marginTop: 8, width: 16, height: 16, borderRadius: 8, borderWidth: 4 },
  dayBody: { flex: 1, gap: space.sm, paddingBottom: space.lg },
  visit: { padding: space.lg, gap: space.xs, backgroundColor: colors.surface, borderRadius: radius.lg, boxShadow: elevation.raised },
  timeRow: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm, flexWrap: 'wrap' },
  time: { ...font.h2, color: colors.primary, fontVariant: ['tabular-nums'] },
  tag: { ...font.small, alignSelf: 'flex-start', fontWeight: '700', color: colors.warning, backgroundColor: colors.warningSurface, paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.pill, overflow: 'hidden' },
  dependency: { padding: space.md, gap: space.xs, backgroundColor: colors.bg, borderRadius: radius.md },
  notes: { padding: space.md, gap: space.xs, backgroundColor: colors.bg, borderRadius: radius.md },
  skipped: { padding: space.lg, gap: space.xs, backgroundColor: colors.surface, borderRadius: radius.lg, boxShadow: elevation.flat },
}));
