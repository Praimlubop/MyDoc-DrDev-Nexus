import { router } from 'expo-router';
import { selectionAsync } from 'expo-haptics';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Appointment, CareStep } from '../../../../contracts/api';
import { useDoctors } from '../../api/public';
import { Button, Card, ChoiceChip, QuietButton } from '../../ui/Controls';
import { Icon, tabs, useReducedMotion } from '../../ui/Identity';
import { Placeholder } from '../../ui/PatientMotion';
import { BrandPlate } from '../../ui/Brand';
import { Press } from '../../ui/Press';
import { Empty } from '../../ui/States';
import { radius, space, useTheme } from '../../ui/theme';
import { bookedStep, nextRequiredStep, optionalStep, readIds, readyItems, stepNeedsReview, upcomingAppointments, type ReadyItem } from './lifeRules';
import { usePatientLocalList, usePatientPreferences } from './PatientPreferences';
import { usePatientPlan, usePatientVisits } from './patientQueries';
import { patientDate, patientRelativeDay } from './patientLanguage';
import { patientSteps, validRange, type RecordKey } from './rules';
import { addDays, todayAlmaty } from '../../ui/format';

type Props = { owner: RecordKey; address?: string | null; scope: string; persist: boolean; openVisits: () => void; openPlan: () => void };
export type LifeView = 'home' | 'settings' | 'ready' | 'calendar' | 'favorites';
const tabLabels = ['home', 'visits', 'route', 'records', 'profile'] as const;
const row = { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm } as const;
const validDoctor = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const validReady = (v: unknown): v is ReadyItem => readyItems.some(item => item === v);
const decodeDoctors = (raw: string | null) => readIds(raw, validDoctor, 30);
const decodeReady = (raw: string | null) => readIds(raw, validReady, readyItems.length);

export function PatientNav({ active, select }: { active: string; select: (tab: string) => void }) {
  const { colors, font } = useTheme();
  const { t, simple } = usePatientPreferences();
  const reduceMotion = useReducedMotion();
  return <View style={simple ? { ...row, gap: 4 } : { flexDirection: 'row' }}>
    {tabs.map((tab, index) => {
      const selected = tab === active;
      return <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected }}
        accessibilityLabel={t(tabLabels[index])} onPress={() => {
          if (!selected && !reduceMotion && !simple) void selectionAsync().catch(() => {});
          select(tab);
        }}
        style={({ pressed }) => ({ ...(!simple ? { flex: 1 } : { flexGrow: 1, flexBasis: '29%' }),
          minHeight: 52, alignItems: 'center', justifyContent: 'center', gap: 2, padding: 4, borderRadius: 10,
          backgroundColor: selected || pressed ? colors.tint : colors.surface })}>
        {!simple && <Icon name={tab} color={selected ? colors.primary : colors.textMuted} />}
        <Text style={{ ...(simple ? font.body : font.small), fontWeight: selected ? '700' : '500',
          fontSize: simple ? font.body.fontSize : 12, color: selected ? colors.primary : colors.text, textAlign: 'center' }}>
          {t(tabLabels[index])}
        </Text>
      </Pressable>;
    })}
  </View>;
}

export function PatientRow({ title, onPress }: { title: string; onPress: () => void }) {
  const { colors, font } = useTheme();
  return <Pressable accessibilityRole="button" onPress={onPress}
    style={({ pressed }) => ({ minHeight: 56, paddingVertical: space.sm, paddingHorizontal: space.lg,
      borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border, flexDirection: 'row', alignItems: 'center',
      gap: space.md, backgroundColor: pressed ? colors.tint : colors.surface })}>
    <Text style={{ ...font.body, flex: 1 }}>{title}</Text><Icon name="Далее" color={colors.textMuted} />
  </Pressable>;
}

export function PatientSettings() {
  const { font } = useTheme();
  const { t, language, setLanguage, simple, toggleSimple, failed, loaded } = usePatientPreferences();
  if (!loaded) return <Placeholder />;
  return <Card>
    <Text accessibilityRole="header" style={font.h2}>{t('language')}</Text>
    <View style={row}>
      <ChoiceChip label="Русский" selected={language === 'ru'} onPress={() => setLanguage('ru')} />
      <ChoiceChip label="Қазақша" selected={language === 'kk'} onPress={() => setLanguage('kk')} />
    </View>
    <ChoiceChip label={t('simple')} selected={simple} onPress={toggleSimple} />
    <Text style={font.small}>{t('simpleHint')}</Text>
    {failed && <Text accessibilityRole="alert" style={font.body}>{t('saveFailed')}</Text>}
  </Card>;
}

function Retry({ retry }: { retry: () => void }) {
  const { t } = usePatientPreferences();
  const { font } = useTheme();
  return <View style={{ gap: space.sm }}>
    <Text style={font.body}>{t('failed')}</Text>
    <ChoiceChip label={t('retry')} selected={false} onPress={retry} />
  </View>;
}

export function PatientLife(props: Props & { life: Exclude<LifeView, 'settings' | 'favorites'>; openReady: () => void }) {
  const { owner, life, openVisits, openPlan, openReady } = props;
  const { t, locale, simple } = usePatientPreferences();
  const { font, colors, type, elevation } = useTheme();
  const appointments = usePatientVisits(owner, 'upcoming');
  const plan = usePatientPlan(owner);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(tick);
  }, []);
  const upcoming = upcomingAppointments(appointments.data?.data ?? [], owner, Math.max(now, appointments.dataUpdatedAt));
  const visit = upcoming[0];
  const steps = patientSteps(plan.data?.data ?? [], owner);
  const step = nextRequiredStep(steps, owner);
  const ownCurrentPlan = !plan.isError;
  const ownCurrentVisits = !appointments.isError;

  if (life === 'ready') {
    if (appointments.isPending) return <Placeholder />;
    if (!ownCurrentVisits) return <Retry retry={() => void appointments.refetch()} />;
    return visit ? <Ready key={visit.id} {...props} visit={visit} /> : <Empty text={t('noVisit')} />;
  }

  if (life === 'calendar') return <>
    {appointments.isPending || plan.isPending ? <Placeholder /> : null}
    {appointments.isError && <Retry retry={() => void appointments.refetch()} />}
    {plan.isError && <Retry retry={() => void plan.refetch()} />}
    <HealthCalendar visits={ownCurrentVisits ? upcoming : []} steps={ownCurrentPlan ? steps : []}
      openVisits={openVisits} openPlan={openPlan} openReady={openReady}
      firstVisitReady={visit} settled={appointments.isSuccess && plan.isSuccess} />
  </>;

  return <View style={{ gap: space.md }}>
    {appointments.isPending || plan.isPending ? <Placeholder /> : null}
    {appointments.isError && <Retry retry={() => void appointments.refetch()} />}
    {plan.isError && <Retry retry={() => void plan.refetch()} />}
    {ownCurrentVisits && visit && <View style={{ backgroundColor: colors.surface, borderRadius: radius.xl, padding: space.xl, gap: space.sm, boxShadow: elevation.floating }}>
      <Text style={type.overline}>{t('nextVisit')}</Text>
      <Text accessibilityRole="header" style={{ ...type.headline, fontSize: simple ? 30 : 28, lineHeight: simple ? 36 : 34, letterSpacing: -0.6 }}>{patientRelativeDay(visit.day, todayAlmaty(), locale)}{visit.day === todayAlmaty() || visit.day === addDays(todayAlmaty(), 1) ? ', ' + visit.timeFrom : ''}</Text>
      <Text style={{ ...type.callout, color: colors.primary, ...type.numeric }}>{visit.day === todayAlmaty() || visit.day === addDays(todayAlmaty(), 1) ? patientDate(visit.day, locale) : visit.timeFrom}</Text>
      <Text style={{ ...type.callout, flexShrink: 1 }}>{visit.services.map(item => item.name).join(', ') || visit.doctorName}</Text>
      <View style={{ height: space.xs }} />
      <Button label={t('ready')} onPress={openReady} />
      {!simple && <PatientRow title={t('appointments')} onPress={openVisits} />}
    </View>}
    {ownCurrentPlan && step && <BrandPlate>
      <Text style={{ ...type.overline, color: colors.journeyAccent }}>{t('nextStep')} · Nexus</Text>
      <Text accessibilityRole="header" style={{ ...font.title, color: colors.onJourney }}>{step.title}</Text>
      {step.dueTo && validRange(step) && <Text style={{ ...font.body, color: colors.onJourney }}>
        {patientDate(step.dueTo, locale)}
      </Text>}
      <Text style={{ ...font.body, color: colors.onJourney }}>{t(stepNeedsReview(step, owner, todayAlmaty()) ? 'review' : 'approved')}</Text>
      <View style={{ height: space.xs }} />
      <QuietButton onDark label={t('myRoute')} onPress={openPlan} />
    </BrandPlate>}
    {appointments.isSuccess && plan.isSuccess && !visit && !step && <Text style={font.small}>{t('noActions')}</Text>}
  </View>;
}

function Ready({ visit, address, scope, persist }: Pick<Props, 'address' | 'scope' | 'persist'> & { visit: Appointment }) {
  const { t, locale } = usePatientPreferences();
  const { colors, font } = useTheme();
  const checks = usePatientLocalList('mydoc.ready.v1.' + scope + '.' + visit.id, decodeReady, persist);
  return <Card>
    <Text accessibilityRole="header" style={font.title}>{patientDate(visit.day, locale)} · {visit.timeFrom}</Text>
    <Text style={font.body}>{visit.doctorName}</Text>
    <Text style={font.body}>{address || t('addressUnknown')}</Text>
    <Text style={font.small}>{t('readyHint')} {t('noClinicInstructions')}</Text>
    {!checks.loaded && <Placeholder />}
    {checks.loaded && readyItems.map(item => {
      const checked = checks.value.includes(item);
      return <Pressable key={item} accessibilityRole="checkbox" accessibilityState={{ checked }} aria-checked={checked}
        onPress={() => checks.update(list => checked ? list.filter(value => value !== item) : [...list, item])}
        style={({ pressed }) => ({ minHeight: 52, padding: space.sm, flexDirection: 'row', alignItems: 'center',
          gap: space.sm, backgroundColor: checked || pressed ? colors.tint : colors.surface })}>
        <Text accessible={false} style={{ ...font.body, color: colors.primary, width: 28 }}>{checked ? '✓' : '○'}</Text>
        <Text style={{ ...font.body, flex: 1 }}>{t(item)}</Text>
      </Pressable>;
    })}
    {checks.failed && <Text accessibilityRole="alert" style={font.body}>{t('saveFailed')}</Text>}
  </Card>;
}

function HealthCalendar({ visits, steps, openVisits, openPlan, openReady, firstVisitReady, settled }: {
  visits: Appointment[]; steps: CareStep[]; openVisits: () => void; openPlan: () => void; openReady: () => void;
  firstVisitReady?: Appointment; settled: boolean;
}) {
  const { t, locale } = usePatientPreferences();
  const { font } = useTheme();
  const events = [
    ...visits.map(v => ({ key: 'visit-' + v.id, day: v.day, time: v.timeFrom, text: v.doctorName,
      source: t('visitSource'), action: openVisits })),
    ...steps.filter(s => s.status !== 'done' && !bookedStep(s) && validRange(s) && (s.dueTo || s.dueFrom))
      .map(s => ({ key: 'step-' + s.id, day: s.dueTo || s.dueFrom || '', time: '', text: s.title,
        source: t('stepSource') + (optionalStep(s) ? ' · ' + t('conditional') : ''), action: openPlan })),
    ...(firstVisitReady ? [{ key: 'ready', day: firstVisitReady.day, time: '', text: t('ready'),
      source: t('personalSource'), action: openReady }] : []),
  ].sort((a, b) => a.day.localeCompare(b.day) || a.time.localeCompare(b.time));
  if (!events.length) return settled ? <Empty text={t('noCalendar')} /> : null;
  return <View style={{ gap: space.sm }}>
    {events.map((event, index) => <View key={event.key} style={{ gap: space.xs }}>
      {events[index - 1]?.day !== event.day &&
        <Text accessibilityRole="header" style={font.h2}>{patientDate(event.day, locale)}</Text>}
      <PatientRow title={[event.source, event.time, event.text].filter(Boolean).join(' · ')} onPress={event.action} />
    </View>)}
  </View>;
}

export function FavoriteDoctors({ owner, scope, persist }: Pick<Props, 'owner' | 'scope' | 'persist'>) {
  const { t } = usePatientPreferences();
  const { font } = useTheme();
  const saved = usePatientLocalList('mydoc.favorite-doctors.v1.' + scope, decodeDoctors, persist);
  const list = useDoctors(owner.branchId, [], true);
  const [showCatalog, setShowCatalog] = useState(false);
  if (list.isPending || !saved.loaded) return <Placeholder />;
  if (list.isError) return <Retry retry={() => void list.refetch()} />;
  const available = showCatalog ? list.data.data : list.data.data.filter(d => saved.value.includes(d.id));
  return <>
    <ChoiceChip label={t(showCatalog ? 'favorites' : 'allDoctors')} selected={showCatalog} onPress={() => setShowCatalog(v => !v)} />
    {!showCatalog && !available.length && <Empty text={t('noFavorites')} />}
    {saved.value.some(id => !list.data.data.some(d => d.id === id)) && <Text style={font.small}>{t('favoriteMissing')}</Text>}
    {available.map(doctor => {
      const selected = saved.value.includes(doctor.id);
      return <Card key={doctor.id}>
        <Text accessibilityRole="header" style={font.h2}>{doctor.fullName}</Text>
        {!!doctor.position && <Text style={font.body}>{doctor.position}</Text>}
        <ChoiceChip label={t(selected ? 'removeFavorite' : 'addFavorite')} selected={selected}
          onPress={() => saved.update(ids => selected ? ids.filter(id => id !== doctor.id) : [doctor.id, ...ids].slice(0, 30))} />
        <PatientRow title={t('viewServices')} onPress={() => router.push({
          pathname: '/clinic/[branchId]', params: { branchId: String(owner.branchId), doctorId: String(doctor.id) },
        })} />
      </Card>;
    })}
    {saved.failed && <Text accessibilityRole="alert" style={font.body}>{t('saveFailed')}</Text>}
  </>;
}

