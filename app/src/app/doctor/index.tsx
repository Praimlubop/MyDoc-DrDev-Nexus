import { NexusThreads } from '../../ui/CareEditorial';
/**
 * Кабинет врача: расписание по дням и филиалам (ТЗ 5.1, 5.2, 11.2).
 * Филиалы — только те, где у врача должность или график. Данные записей — живые из MyDoc.
 */
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Appointment } from '../../../../contracts/api';
import { useCareGaps, useDoctorBranches, useDoctorNotifications, useSchedule, useScheduleDays } from '../../api/doctor';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { STATUS_LABEL, addDays, dayNumber, relativeDay, statusColors, todayAlmaty, weekdayShort } from '../../ui/format';
import { RoleGate } from '../../auth/RoleGate';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

const VISIT_LABEL = { not_started: '', in_progress: 'Идёт приём', completed: 'Приём завершён' } as const;

export default function DoctorScheduleScreen() {
  return (
    <RoleGate role="doctor">
      <DoctorSchedule />
    </RoleGate>
  );
}

function DoctorSchedule() {
  const { font } = useTheme();
  const styles = useStyles();
  const branches = useDoctorBranches();
  // Выбранный филиал; до выбора — первый из списка (без setState в эффекте).
  const [picked, setBranchId] = useState<number | null>(null);
  const branchId = picked ?? branches.data?.data[0]?.branchId ?? null;
  const [date, setDate] = useState(todayAlmaty());
  const schedule = useSchedule(branchId, date);
  const days = useMemo(() => Array.from({ length: 47 }, (_, i) => addDays(todayAlmaty(), i - 2)), []);
  const busy = useScheduleDays(branchId, addDays(todayAlmaty(), -2));
  const busyMap = useMemo(() => new Map((busy.data?.data ?? []).map((d) => [d.date, d.count])), [busy.data]);
  const nextBusy = (busy.data?.data ?? []).find((d) => d.date > date);
  const gaps = useCareGaps(branchId);
  const gapCount = gaps.data?.data.length ?? 0;
  const notes = useDoctorNotifications(branchId);
  const noteCount = notes.data?.data.length ?? 0;
  // Ошибка загрузки — не «всё в срок»: врач должен знать, что проверка не прошла.
  const gapText = gaps.isError
    ? 'Не удалось проверить записи. Откройте раздел, чтобы повторить'
    : gaps.isPending
      ? 'Проверяем записи…'
      : gapCount > 0
        ? `Без записи и срок вышел или подходит: ${gapCount}`
        : 'Все отправленные шаги в срок или записаны';

  if (branches.isPending) return <Loading />;
  if (branches.isError) return <ErrorState error={branches.error} onRetry={() => branches.refetch()} />;
  const list = branches.data.data;
  if (list.length === 0) return <Empty text="У вас нет филиалов с должностью или графиком приёма." />;
  const current = list.find((b) => b.branchId === branchId) ?? list[0];

  const items = schedule.data?.data ?? [];
  const active = items.filter((a) => a.status !== 'cancelled');
  const done = active.filter((a) => a.visitState === 'completed').length;

  return (
    <FlatList
      data={items}
      keyExtractor={(a) => String(a.id)}
      contentContainerStyle={styles.list}
      refreshControl={<RefreshControl refreshing={schedule.isRefetching} onRefresh={() => void schedule.refetch()} />}
      ListHeaderComponent={
        <View style={styles.header}>
          <Text accessibilityRole="header" style={font.title}>Расписание</Text>
          {list.length > 1 ? (
            <View style={styles.segment} accessibilityRole="tablist">
              {list.map((b) => (
                <Pressable
                  key={`${b.tenantId}:${b.branchId}`}
                  onPress={() => setBranchId(b.branchId)}
                  style={[styles.segmentItem, b.branchId === current.branchId && styles.segmentActive]}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: b.branchId === current.branchId }}
                >
                  <View style={[styles.dot, { backgroundColor: b.accentColor }]} />
                  <Text style={[styles.segmentText, b.branchId === current.branchId && styles.segmentTextActive]} numberOfLines={1}>
                    {b.shortName || b.name}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : (
            <Text style={font.small}>{current.name}</Text>
          )}
          <Pressable
            style={({ pressed }) => [styles.nexus, pressed && { opacity: 0.85 }]}
            onPress={() => router.push({ pathname: '/doctor/nexus', params: { branchId: String(current.branchId) } })}
            accessibilityRole="button"
            accessibilityLabel="Nexus Intelligence: разбор протокола в шаги пациента"
          >
            <NexusThreads />
            <View style={styles.flex1}>
              <Text style={styles.nexusKicker}>NEXUS INTELLIGENCE</Text>
              <Text style={styles.nexusTitle}>Рекомендации протокола — в шаги пациента</Text>
              <Text style={styles.nexusText}>Цитата, срок, условие и услуга из прайса. Решает врач</Text>
            </View>
            <Text style={styles.nexusChevron}>›</Text>
          </Pressable>
          <Pressable
            style={[styles.care, (gapCount > 0 || gaps.isError) && styles.careAlert]}
            onPress={() => router.push({ pathname: '/doctor/care', params: { branchId: String(current.branchId) } })}
            accessibilityRole="button"
            accessibilityLabel={`Шаги пациентов после приёма. ${gapText}`}
          >
            <View style={styles.flex1}>
              <Text style={styles.careTitle}>Шаги пациентов после приёма</Text>
              <Text style={font.small}>{gapText}</Text>
            </View>
            {gapCount > 0 ? <Text style={styles.careBadge}>{gapCount}</Text> : null}
            <Text style={styles.chevron}>›</Text>
          </Pressable>
          <Pressable
            style={styles.notes}
            onPress={() => router.push({ pathname: '/doctor/notifications', params: { branchId: String(current.branchId) } })}
            accessibilityRole="button"
            accessibilityLabel={noteCount > 0 ? `Уведомления: ${noteCount}` : 'Уведомления'}
          >
            <Text style={[styles.notesText, styles.flex1]}>Уведомления</Text>
            {notes.isError ? <Text style={font.small}>не загрузились</Text> : noteCount > 0 ? <Text style={styles.notesBadge}>{noteCount}</Text> : null}
            <Text style={styles.chevron}>›</Text>
          </Pressable>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.days}>
            {days.map((d) => {
              const selected = d === date;
              return (
                <Pressable
                  key={d}
                  onPress={() => setDate(d)}
                  style={[styles.day, selected && styles.daySelected]}
                  accessibilityRole="button"
                  accessibilityLabel={`${relativeDay(d)}${busyMap.get(d) ? `, приёмов: ${busyMap.get(d)}` : ''}`}
                  accessibilityState={{ selected }}
                >
                  <Text style={[styles.dayWeek, selected && styles.dayTextSelected]}>{weekdayShort(d)}</Text>
                  <Text style={[styles.dayNum, selected && styles.dayTextSelected]}>{dayNumber(d)}</Text>
                  <Text style={[styles.dayCount, selected && styles.dayTextSelected]}>{busyMap.get(d) ? busyMap.get(d) : d === todayAlmaty() ? '•' : ' '}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={styles.summary}>
            <Text style={font.h2}>{relativeDay(date)}</Text>
            {active.length > 0 ? (
              <Text style={font.small}>
                {active.length} {plural(active.length, 'приём', 'приёма', 'приёмов')} · завершено {done}
              </Text>
            ) : null}
          </View>
        </View>
      }
      ListEmptyComponent={
        schedule.isPending ? (
          <Loading />
        ) : schedule.isError ? (
          <ErrorState error={schedule.error} onRetry={() => schedule.refetch()} />
        ) : (
          <View style={styles.empty}>
            <Text style={[font.body, styles.emptyText]}>На этот день записей нет.</Text>
            {nextBusy ? (
              <Pressable style={styles.nextBtn} onPress={() => setDate(nextBusy.date)} accessibilityRole="button">
                <Text style={styles.nextText}>
                  Ближайшие приёмы — {relativeDay(nextBusy.date).toLowerCase()} ({nextBusy.count})
                </Text>
              </Pressable>
            ) : null}
          </View>
        )
      }
      renderItem={({ item }) => <VisitCard item={item} date={date} />}
    />
  );
}

function VisitCard({ item, date }: { item: Appointment; date: string }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const status = statusColors(colors)[item.status];
  const cancelled = item.status === 'cancelled';
  const visit = item.visitState && item.visitState !== 'not_started' ? VISIT_LABEL[item.visitState] : '';
  return (
    <Pressable
      style={[styles.card, cancelled && styles.cardMuted]}
      onPress={() =>
        router.push({
          pathname: '/doctor/visit/[id]',
          params: { id: String(item.id), branchId: String(item.branchId), patientId: String(item.patientId), date },
        })
      }
      accessibilityRole="button"
      accessibilityLabel={`${item.timeFrom}, ${item.patientName ?? 'пациент'}, ${STATUS_LABEL[item.status]}`}
    >
      <View style={styles.time}>
        <Text style={styles.timeFrom}>{item.timeFrom}</Text>
        <Text style={font.small}>{item.timeTo}</Text>
      </View>
      <View style={styles.cardBody}>
        <Text style={[font.body, styles.patient, cancelled && styles.strike]} numberOfLines={1}>
          {item.patientName ?? 'Пациент'}
        </Text>
        <Text style={font.small} numberOfLines={2}>
          {item.services.map((s) => s.name).join(', ') || 'Услуга не указана'} · {item.durationMin} мин
        </Text>
        <View style={styles.tags}>
          <Text style={[styles.tag, { color: status, borderColor: status }]}>{STATUS_LABEL[item.status]}</Text>
          {visit ? <Text style={[styles.tag, styles.tagVisit]}>{visit}</Text> : null}
          {item.hasProtocol ? <Text style={[styles.tag, styles.tagDone]}>Протокол</Text> : null}
        </View>
      </View>
    </Pressable>
  );
}

function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  flex1: { flex: 1 },
  care: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.md, borderWidth: 1, borderColor: colors.border },
  careAlert: { borderColor: colors.warning },
  nexus: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: colors.journey, borderRadius: radius.lg, padding: space.lg },
  nexusKicker: { fontSize: 12, fontWeight: '700', letterSpacing: 1, color: colors.journeyAccent },
  nexusTitle: { fontSize: 17, fontWeight: '700', color: colors.onJourney, marginTop: 2 },
  nexusText: { fontSize: 14, color: colors.onJourney, opacity: 0.85, marginTop: 2 },
  nexusChevron: { fontSize: 26, color: colors.onJourney },
  careTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  careBadge: { minWidth: 24, textAlign: 'center', color: colors.primaryText, backgroundColor: colors.warning, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2, fontWeight: '700', overflow: 'hidden' },
  chevron: { fontSize: 22, color: colors.textMuted },
  notes: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  notesText: { fontSize: 15, fontWeight: '600', color: colors.text },
  notesBadge: { minWidth: 24, textAlign: 'center', color: colors.primaryText, backgroundColor: colors.primary, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2, fontWeight: '700', overflow: 'hidden' },
  list: { padding: space.lg, gap: space.md, flexGrow: 1 },
  header: { gap: space.md, marginBottom: space.xs },
  segment: { flexDirection: 'row', backgroundColor: colors.segment, borderRadius: radius.md, padding: 3, gap: 3 },
  segmentItem: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 8, borderRadius: radius.sm },
  segmentActive: { backgroundColor: colors.surface },
  segmentText: { fontSize: 14, color: colors.textMuted, fontWeight: '600' },
  segmentTextActive: { color: colors.text },
  dot: { width: 8, height: 8, borderRadius: 4 },
  days: { gap: space.sm, paddingVertical: 2 },
  day: { width: 48, paddingVertical: space.sm, alignItems: 'center', borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  daySelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  dayWeek: { fontSize: 12, color: colors.textMuted },
  dayNum: { fontSize: 18, fontWeight: '700', color: colors.text },
  dayTextSelected: { color: colors.primaryText },
  dayCount: { fontSize: 11, fontWeight: '700', color: colors.primary, minHeight: 14 },
  empty: { alignItems: 'center', gap: space.md, paddingVertical: space.xxl },
  emptyText: { color: colors.textMuted },
  nextBtn: { borderWidth: 1, borderColor: colors.primary, borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm },
  nextText: { color: colors.primary, fontWeight: '600', fontSize: 15 },
  summary: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  card: { flexDirection: 'row', gap: space.md, backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, borderWidth: 1, borderColor: colors.border },
  cardMuted: { opacity: 0.6 },
  time: { width: 52 },
  timeFrom: { fontSize: 17, fontWeight: '700', color: colors.text },
  cardBody: { flex: 1, gap: 4 },
  patient: { fontWeight: '600' },
  strike: { textDecorationLine: 'line-through' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  tag: { fontSize: 12, fontWeight: '600', borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 1, overflow: 'hidden' },
  tagVisit: { color: colors.local, borderColor: colors.local },
  tagDone: { color: colors.success, borderColor: colors.success },
}));
