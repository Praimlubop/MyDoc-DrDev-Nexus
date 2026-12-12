import { Confirm } from './Confirm';
import { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { CareStep, DataSource, Doctor, Service } from '../../../../contracts/api';
import { useDoctors, useSlots } from '../../api/public';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { SourceBadge } from '../../ui/SourceBadge';
import { colors, font, radius, space } from '../../ui/theme';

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

function Portrait({ doctor }: { doctor: Doctor }) {
  const [failed, setFailed] = useState(false);
  if (doctor.photoUrl?.startsWith('https://') && !failed) {
    return <Image source={{ uri: doctor.photoUrl }} style={styles.photo} onError={() => setFailed(true)} />;
  }
  const initials = doctor.fullName.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('');
  return <View style={styles.photo}><Text style={styles.accent}>{initials}</Text></View>;
}

export function Doctors({ service, choose, sources }: { sources: DataSource[]; service: Service; choose: (doctor: Doctor) => void }) {
  const query = useDoctors(service.branchId, [service.id]);
  if (query.isPending) return <Loading />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  return (
    <>
      {!sources.includes(query.data.meta.source) && <SourceBadge source={query.data.meta.source} />}
      {!query.data.data.length && <Empty text="Для этой услуги пока нет врачей. Выберите другую услугу." />}
      {query.data.data.map(doctor => (
        <Pressable accessibilityRole="button" key={doctor.id} onPress={() => choose(doctor)}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
          <Portrait doctor={doctor} />
          <View style={styles.details}>
            <Text style={font.h2}>{doctor.fullName}</Text>
            {!!doctor.position && <Text style={font.small}>{doctor.position}</Text>}
            {doctor.rating != null && doctor.reviewsCount > 0 && (
              <Text style={font.small}>★ {doctor.rating} · Отзывов {doctor.reviewsCount}</Text>
            )}
            <Text style={styles.accent}>{priceLabel(service, doctor)} · {doctor.durationMin ?? service.durationMin} мин</Text>
          </View>
        </Pressable>
      ))}
    </>
  );
}

export function Schedule({ service, doctor, sources, step }: { step?: CareStep; sources: DataSource[]; service: Service; doctor: Doctor }) {
  const [date, setDate] = useState<string>();
  const [time, setTime] = useState<string>();
  const query = useSlots(service.branchId, [service.id], doctor.id, date);
  if (query.isPending) return <Loading />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const slots = query.data.data;
  const within = (d: string) => (!step?.dueFrom || d >= step.dueFrom) && (!step?.dueTo || d <= step.dueTo);
  const current = date ?? slots.date;
  const dates = [...new Set([...slots.availableDates, ...(current ? [current] : [])])].filter(within).sort();
  const starts = current && within(current) && slots.serviceIds.length === 1 && slots.serviceIds[0] === service.id && current === slots.date && doctor.id === slots.doctorId ? slots.starts : [];
  const selection = current && time && starts.includes(time);

  return (
    <>
      {!sources.includes(query.data.meta.source) && <SourceBadge source={query.data.meta.source} />}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
        {dates.map(day => (
          <Pressable key={day} accessibilityRole="button" accessibilityState={{ selected: day === current }}
            onPress={() => { setDate(day); setTime(undefined); }}
            style={[styles.chip, day === current && styles.chosen]}>
            <Text style={day === current ? styles.light : font.body}>{dayLabel(day)}</Text>
          </Pressable>
        ))}
      </ScrollView>
      {starts.length ? (
        <>
          <Text style={font.small}>Время клиники · Алматы (UTC+5)</Text>
          <View style={styles.times}>
            {starts.map(start => (
              <Pressable key={start} accessibilityRole="button" accessibilityState={{ selected: time === start }}
                onPress={() => setTime(start)} style={[styles.chip, time === start && styles.chosen]}>
                <Text style={time === start ? styles.light : font.body}>{start}</Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : <Empty text={dates.length > 1 ? 'На этот день нет мест. Выберите другую дату.' : 'Нет свободного времени. Выберите другого врача.'} />}
      {selection && (
        <Confirm demo={query.data.meta.source !== 'live'} slot={{ carePlanStepId: step?.id, branchId: service.branchId, doctorId: doctor.id, serviceIds: [service.id], day: current, timeFrom: time }} close={() => setTime(undefined)} summary={[service.name, doctor.fullName, dayLabel(current) + ', ' + time + ' · ' + priceLabel(service, doctor)].join('\n')} />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface,
    padding: space.lg, gap: space.md, borderRadius: radius.lg,
  },
  pressed: { opacity: 0.75 },
  photo: { width: 58, height: 58, backgroundColor: colors.bg, borderRadius: 29, justifyContent: 'center', alignItems: 'center' },
  details: { flex: 1, gap: space.xs },
  accent: { ...font.body, fontWeight: '600', color: colors.primary },
  strip: { gap: space.sm },
  times: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    minHeight: 48, minWidth: 72, justifyContent: 'center', alignItems: 'center',
    padding: space.md, backgroundColor: colors.surface, borderRadius: radius.md,
  },
  chosen: { backgroundColor: colors.primary },
  light: { ...font.body, color: colors.primaryText, fontWeight: '600' },
});
