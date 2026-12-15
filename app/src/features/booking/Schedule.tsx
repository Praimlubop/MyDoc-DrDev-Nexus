import { withinStep } from '../patient/rules';
import { Calendar } from './Calendar';
import { Confirm } from './Confirm';
import { useState } from 'react';
import { translate, useI18n, type Locale } from '../../i18n';
import { dayLabelL } from '../../i18n/dates';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import type { CareStep, DataSource, Doctor, Service } from '../../../../contracts/api';
import { useDoctors, useSlots } from '../../api/public';
import { Empty, ErrorState } from '../../ui/States';
import { SourceBadge } from '../../ui/SourceBadge';
import { Monogram } from '../../ui/Brand';
import { Icon } from '../../ui/Identity';
import { Press } from '../../ui/Press';
import { radius, space, makeStyles, useTheme } from '../../ui/theme';

export function priceLabel(service: Service, doctor?: Doctor, locale: Locale = 'ru') {
  const amount = (doctor?.price ?? service.priceMin).toLocaleString('ru-RU') + ' ₸';
  const from = doctor?.price == null && service.priceMin !== service.priceMax;
  return from ? translate(locale, 'booking.priceFrom', { price: amount }) : amount;
}

export function dayLabel(date: string, locale: Locale = 'ru') {
  return dayLabelL(date, locale);
}

export function Portrait({ doctor }: { doctor: Doctor }) {
  const styles = useStyles();
  const [failed, setFailed] = useState(false);
  if (doctor.photoUrl?.startsWith('https://') && !failed) {
    return <Image source={{ uri: doctor.photoUrl }} style={styles.photo} onError={() => setFailed(true)} />;
  }
  return <Monogram name={doctor.fullName} size={58} />;
}

/** Поиск врачей и окон: одна строка вместо скелетонов — внутри карточки шага скелетоны выглядели как зависшая загрузка. */
function Searching() {
  const { font, colors } = useTheme();
  const { t } = useI18n();
  return <View accessibilityRole="progressbar" accessibilityLabel={t('patient.searching')}
    style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.md }}>
    <ActivityIndicator color={colors.primary} />
    <Text style={[font.small, { color: colors.textMuted }]}>{t('patient.searching')}</Text>
  </View>;
}

export function Doctors({ service, choose, sources, preferredId }: { sources: DataSource[]; service: Service; choose: (doctor: Doctor) => void; preferredId?: number }) {
  const { font, type, colors } = useTheme();
  const { t, locale } = useI18n();
  const styles = useStyles();
  const query = useDoctors(service.branchId, [service.id]);
  if (query.isPending) return <Searching />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const available = [...query.data.data].sort((a, b) => Number(b.id === preferredId) - Number(a.id === preferredId));
  const missing = Number.isFinite(preferredId) && !available.some(d => d.id === preferredId);
  return (
    <>
      {missing && <Text style={font.small}>{t('booking.missingDoctor')}</Text>}
      {!sources.includes(query.data.meta.source) && <SourceBadge source={query.data.meta.source} />}
      {!query.data.data.length && <Empty text={t('booking.noDoctors')} />}
      {available.map(doctor => (
        <Press accessibilityRole="button" key={doctor.id} onPress={() => choose(doctor)} style={styles.row}>
          <Portrait doctor={doctor} />
          <View style={styles.details}>
            {!!doctor.position && <Text numberOfLines={2} style={type.overline}>{doctor.position}</Text>}
            <Text style={type.callout}>{doctor.fullName}</Text>
            <Text style={font.small}>{doctor.id === preferredId ? t('booking.pickedInCatalog') : ''}{t('booking.cardSchedule')}</Text>
            <View style={styles.facts}>
              <View style={styles.fact}><Text style={styles.factText}>{priceLabel(service, doctor, locale)}</Text></View>
              <View style={styles.fact}><Text style={styles.factText}>{t('common.minutes', { n: doctor.durationMin ?? service.durationMin })}</Text></View>
            </View>
          </View>
          <Icon name="Далее" color={colors.textMuted} />
        </Press>
      ))}
    </>
  );
}

/** Из Nexus Smart Schedule: шаг плана и день/время, предложенные планом. Время — только подсказка, выбирает и подтверждает пациент. */
export type PlanSlot = { stepId: string; day: string; time?: string };

export function Schedule({ service, doctor, sources, step, plan }: { step?: CareStep; plan?: PlanSlot; sources: DataSource[]; service: Service; doctor: Doctor }) {
  const styles = useStyles();
  const { t, locale } = useI18n();
  const [date, setDate] = useState<string | undefined>(plan?.day);
  const [time, setTime] = useState<string>();
  const query = useSlots(service.branchId, [service.id], doctor.id, date);
  if (query.isPending) return <Searching />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const slots = query.data.data;
  const within = (d: string) => !step || withinStep(d, step);
  const current = date ?? slots.date;
  const dates = [...new Set([...slots.availableDates, ...(current ? [current] : [])])].filter(within).sort();
  const starts = current && within(current) && slots.serviceIds.length === 1 && slots.serviceIds[0] === service.id && current === slots.date && doctor.id === slots.doctorId ? slots.starts : [];
  const selection = current && time && starts.includes(time);

  return (
    <>
      {!sources.includes(query.data.meta.source) && <SourceBadge source={query.data.meta.source} />}
      {!!starts.length && current && !date && <Text style={styles.accent}>{t('booking.firstSlot', { day: dayLabel(current, locale), time: [...starts].sort()[0] })}</Text>}
      {plan?.time && current === plan.day && current === slots.date && doctor.id === slots.doctorId && <Text accessibilityLiveRegion="polite" style={styles.accent}>
        {starts.includes(plan.time) ? t('patient.schedHintFree', { time: plan.time }) : starts.length ? t('patient.schedHintTaken', { time: plan.time }) : t('patient.schedHintNoDay')}</Text>}
      {step && !dates.length && <Text style={styles.accent}>{t('booking.noDatesInTerm')}</Text>}
      {step && dates.length > 0 && (!current || !within(current)) && <Text style={styles.accent}>{t('booking.pickInTerm')}</Text>}
      {(!step || dates.length > 0) && <Calendar current={current && within(current) ? current : null} dates={dates} times={starts} time={time}
        pickDay={day => { setDate(day); setTime(undefined); }} pickTime={setTime} />}
      {selection && (
        <Confirm demo={query.data.meta.source !== 'live'} slot={{ carePlanStepId: step?.id ?? plan?.stepId, branchId: service.branchId, doctorId: doctor.id, serviceIds: [service.id], day: current, timeFrom: time }} close={() => setTime(undefined)} summary={[service.name, doctor.fullName, dayLabel(current, locale) + ', ' + time + ' · ' + priceLabel(service, doctor, locale)].join('\n')} />
      )}
    </>
  );
}

const useStyles = makeStyles(({ colors, font, elevation }) => StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, boxShadow: elevation.raised,
    padding: space.lg, gap: space.md, borderRadius: radius.lg,
  },
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  fact: { backgroundColor: colors.sunken, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.xs },
  factText: { ...font.small, color: colors.text, fontWeight: '600' },
  pressed: { opacity: 0.75 },
  photo: { width: 58, height: 58, backgroundColor: colors.tint, borderTopLeftRadius: 28, borderTopRightRadius: 9, borderBottomLeftRadius: 9, borderBottomRightRadius: 9, justifyContent: 'center', alignItems: 'center' },
  details: { flex: 1, gap: space.xs },
  accent: { ...font.body, fontWeight: '600', color: colors.primary },
}));
