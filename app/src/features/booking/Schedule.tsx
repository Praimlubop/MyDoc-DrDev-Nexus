import { withinStep } from '../patient/rules';
import { Calendar } from './Calendar';
import { Placeholder } from '../../ui/PatientMotion';
import { Confirm } from './Confirm';
import { useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import type { CareStep, DataSource, Doctor, Service } from '../../../../contracts/api';
import { useDoctors, useSlots } from '../../api/public';
import { Empty, ErrorState } from '../../ui/States';
import { SourceBadge } from '../../ui/SourceBadge';
import { radius, space, makeStyles, useTheme } from '../../ui/theme';

export function priceLabel(service: Service, doctor?: Doctor) {
  const amount = doctor?.price ?? service.priceMin;
  const prefix = doctor?.price == null && service.priceMin !== service.priceMax ? 'от ' : '';
  return prefix + amount.toLocaleString('ru-RU') + ' ₸';
}

const dayFormat = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
});

export function dayLabel(date: string) {
  return dayFormat.format(new Date(date + 'T00:00:00Z'));
}

export function Portrait({ doctor }: { doctor: Doctor }) {
  const styles = useStyles();
  const [failed, setFailed] = useState(false);
  if (doctor.photoUrl?.startsWith('https://') && !failed) {
    return <Image source={{ uri: doctor.photoUrl }} style={styles.photo} onError={() => setFailed(true)} />;
  }
  const initials = doctor.fullName.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('');
  return <View style={styles.photo}><Text style={styles.accent}>{initials}</Text></View>;
}

export function Doctors({ service, choose, sources, preferredId }: { sources: DataSource[]; service: Service; choose: (doctor: Doctor) => void; preferredId?: number }) {
  const { font } = useTheme();
  const styles = useStyles();
  const query = useDoctors(service.branchId, [service.id]);
  if (query.isPending) return <Placeholder />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const available = [...query.data.data].sort((a, b) => Number(b.id === preferredId) - Number(a.id === preferredId));
  const missing = Number.isFinite(preferredId) && !available.some(d => d.id === preferredId);
  return (
    <>
      {missing && <Text style={font.small}>Выбранный врач не ведёт эту услугу. Выберите другую услугу или другого врача.</Text>}
      {!sources.includes(query.data.meta.source) && <SourceBadge source={query.data.meta.source} />}
      {!query.data.data.length && <Empty text="Для этой услуги пока нет врачей. Выберите другую услугу." />}
      {available.map(doctor => (
        <Pressable accessibilityRole="button" key={doctor.id} onPress={() => choose(doctor)}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
          <Portrait doctor={doctor} />
          <View style={styles.details}>
            <Text style={font.h2}>{doctor.fullName}</Text>
            {!!doctor.position && <Text style={font.small}>{doctor.position}</Text>}
            <Text style={font.small}>{doctor.id === preferredId ? 'Выбран в каталоге · ' : ''}Карточка и расписание →</Text>
            <Text style={styles.accent}>{priceLabel(service, doctor)} · {doctor.durationMin ?? service.durationMin} мин</Text>
          </View>

        </Pressable>
      ))}
    </>
  );
}

export function Schedule({ service, doctor, sources, step }: { step?: CareStep; sources: DataSource[]; service: Service; doctor: Doctor }) {
  const styles = useStyles();
  const [date, setDate] = useState<string>();
  const [time, setTime] = useState<string>();
  const query = useSlots(service.branchId, [service.id], doctor.id, date);
  if (query.isPending) return <Placeholder />;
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
      {!!starts.length && current && !date && <Text style={styles.accent}>Первое окно · {dayLabel(current)}, {[...starts].sort()[0]}</Text>}
      {step && !dates.length && <Text style={styles.accent}>В указанный срок у этого врача нет доступных дат. Выберите другого врача или уточните срок в клинике.</Text>}
      {step && dates.length > 0 && (!current || !within(current)) && <Text style={styles.accent}>Выберите дату в пределах рекомендации врача.</Text>}
      {(!step || dates.length > 0) && <Calendar current={current && within(current) ? current : null} dates={dates} times={starts} time={time}
        pickDay={day => { setDate(day); setTime(undefined); }} pickTime={setTime} />}
      {selection && (
        <Confirm demo={query.data.meta.source !== 'live'} slot={{ carePlanStepId: step?.id, branchId: service.branchId, doctorId: doctor.id, serviceIds: [service.id], day: current, timeFrom: time }} close={() => setTime(undefined)} summary={[service.name, doctor.fullName, dayLabel(current) + ', ' + time + ' · ' + priceLabel(service, doctor)].join('\n')} />
      )}
    </>
  );
}

const useStyles = makeStyles(({ colors, font }) => StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface,
    padding: space.lg, gap: space.md, borderRadius: radius.lg, borderColor: colors.border, borderWidth: 1,
  },
  pressed: { opacity: 0.75 },
  photo: { width: 58, height: 58, backgroundColor: colors.tint, borderTopLeftRadius: 28, borderTopRightRadius: 9, borderBottomLeftRadius: 9, borderBottomRightRadius: 9, justifyContent: 'center', alignItems: 'center' },
  details: { flex: 1, gap: space.xs },
  accent: { ...font.body, fontWeight: '600', color: colors.primary },
}));
