/**
 * Кабинет врача: расписание по дням и филиалам (ТЗ 5.1, 5.2, 11.2).
 * Филиалы — только те, где у врача должность или график. Данные записей — живые из MyDoc.
 * Иерархия: ближайший приём сегодня, спокойный вход в Nexus, выбор дня, список приёмов.
 * Разделы «Шаги» и «Уведомления» — в нижней панели (DoctorDock) со счётчиками; их запросы шлёт только эта страница.
 */
import { Stack, router } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Appointment } from '../../../../contracts/api';
import { useCareGaps, useDoctorBranches, useDoctorNotifications, useSchedule, useScheduleDays } from '../../api/doctor';
import { RoleGate } from '../../auth/RoleGate';
import { DoctorShell } from '../../features/doctor/DoctorDock';
import { useI18n } from '../../i18n';
import { pluralForm, relativeDayL, weekdayShortL } from '../../i18n/dates';
import type { Key } from '../../i18n/ru';
import { NexusThreads } from '../../ui/CareEditorial';
import { STATUS_KEY, addDays, dayNumber, statusColors, todayAlmaty } from '../../ui/format';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

const VISIT_COUNT = { one: 'doctor.visitCount.one', few: 'doctor.visitCount.few', many: 'doctor.visitCount.many' } as const satisfies Record<string, Key>;

export default function DoctorScheduleScreen() {
  return (
    <RoleGate role="doctor">
      <DoctorSchedule />
    </RoleGate>
  );
}

/** Минуты от полуночи по времени Алматы. */
function nowMinutes() {
  const d = new Date(Date.now() + 5 * 3600_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}
function toMinutes(hhmm: string) {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function DoctorSchedule() {
  const { font } = useTheme();
  const { t, locale } = useI18n();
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
  // Данные для счётчиков панели: те же запросы, что раньше шли с главной; панель читает их из кэша.
  useCareGaps(branchId);
  useDoctorNotifications(branchId);
  // Расписание на сегодня нужно панели всегда, даже когда выбран другой день.
  const today = todayAlmaty();
  useSchedule(branchId, today);

  const items = useMemo(() => schedule.data?.data ?? [], [schedule.data]);
  const active = items.filter((a) => a.status !== 'cancelled');
  const done = active.filter((a) => a.visitState === 'completed').length;
  const left = active.length - done;
  // Ближайший приём: идущий сейчас, иначе первый незавершённый. Только для сегодняшнего дня.
  const upcoming = useMemo(() => {
    if (date !== today) return null;
    const open = items
      .filter((a) => a.status !== 'cancelled' && a.visitState !== 'completed')
      .sort((a, b) => a.timeFrom.localeCompare(b.timeFrom));
    return open.find((a) => a.visitState === 'in_progress') ?? open[0] ?? null;
  }, [items, date, today]);

  if (branches.isPending) return <Loading />;
  if (branches.isError) return <ErrorState error={branches.error} onRetry={() => branches.refetch()} />;
  const list = branches.data.data;
  if (list.length === 0) return <Empty text={t('doctor.noBranches')} />;
  const rel = (d: string) => relativeDayL(d, todayAlmaty(), locale);
  const current = list.find((b) => b.branchId === branchId) ?? list[0];

  return (
    <DoctorShell active="visits" branchId={branchId}>
      <FlatList
        data={items}
        keyExtractor={(a) => String(a.id)}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={schedule.isRefetching} onRefresh={() => void schedule.refetch()} />}
        ListHeaderComponent={
          <View style={styles.header}>
            <Stack.Screen options={{ title: t('doctor.visitsTitle') }} />
            {list.length > 1 ? (
              <View style={styles.segment} role="tablist">
                {list.map((b) => {
                  const on = b.branchId === current.branchId;
                  return (
                    <Pressable
                      key={`${b.tenantId}:${b.branchId}`}
                      onPress={() => setBranchId(b.branchId)}
                      style={[styles.segmentItem, on && styles.segmentActive]}
                      role="tab"
                      aria-selected={on}
                    >
                      <View style={[styles.dot, { backgroundColor: b.accentColor }]} />
                      <Text style={[styles.segmentText, on && styles.segmentTextActive]} numberOfLines={1}>
                        {b.shortName || b.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : (
              <Text style={font.small}>{current.name}</Text>
            )}

            {upcoming ? <NextVisit item={upcoming} date={date} /> : null}

            <Pressable
              style={({ pressed }) => [styles.nexus, pressed && { opacity: 0.88 }]}
              onPress={() => router.push({ pathname: '/doctor/nexus', params: { branchId: String(current.branchId) } })}
              accessibilityRole="button"
              accessibilityLabel={t('doctor.nexusLabel')}
            >
              <NexusThreads />
              <View style={styles.flex1}>
                <Text style={styles.nexusKicker}>NEXUS INTELLIGENCE</Text>
                <Text style={styles.nexusTitle}>{t('doctor.nexusTitle')}</Text>
                <Text style={styles.nexusText}>{t('doctor.nexusText')}</Text>
              </View>
              <Text style={styles.nexusChevron}>›</Text>
            </Pressable>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.days}
              role="tablist"
              accessibilityLabel={t('dd.pickDay')}
            >
              {days.map((d) => {
                const selected = d === date;
                const n = busyMap.get(d);
                return (
                  <Pressable
                    key={d}
                    onPress={() => setDate(d)}
                    style={[styles.day, selected && styles.daySelected]}
                    role="tab"
                    aria-selected={selected}
                    accessibilityLabel={n ? t('doctor.dayLabel', { day: rel(d), n }) : rel(d)}
                  >
                    <Text style={[styles.dayWeek, selected && styles.dayTextSelected]}>{weekdayShortL(d, locale)}</Text>
                    <Text style={[styles.dayNum, selected && styles.dayTextSelected]}>{dayNumber(d)}</Text>
                    <Text style={[styles.dayCount, selected && styles.dayTextSelected]}>{n ? n : d === today ? '•' : ' '}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            <View style={styles.summary}>
              <Text accessibilityRole="header" style={font.h2}>{rel(date)}</Text>
              {active.length > 0 ? (
                <Text style={styles.summaryText}>
                  {date === today && left === 0
                    ? t('dd.allDone')
                    : t('doctor.summary', { count: t(VISIT_COUNT[pluralForm(active.length)], { n: active.length }), done })}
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
              <Text style={[font.body, styles.emptyText]}>{t('doctor.noVisits')}</Text>
              {nextBusy ? (
                <Pressable style={styles.nextBtn} onPress={() => setDate(nextBusy.date)} accessibilityRole="button">
                  <Text style={styles.nextText}>{t('doctor.nextBusy', { day: rel(nextBusy.date).toLowerCase(), n: nextBusy.count })}</Text>
                </Pressable>
              ) : null}
            </View>
          )
        }
        renderItem={({ item }) => <VisitCard item={item} date={date} next={item.id === upcoming?.id} />}
      />
    </DoctorShell>
  );
}

function openVisit(item: Appointment, date: string) {
  router.push({
    pathname: '/doctor/visit/[id]',
    params: { id: String(item.id), branchId: String(item.branchId), patientId: String(item.patientId), date },
  });
}

/** Крупная карточка ближайшего приёма: время, пациент, услуга и одно действие. */
function NextVisit({ item, date }: { item: Appointment; date: string }) {
  const styles = useStyles();
  const { t } = useI18n();
  const running = item.visitState === 'in_progress';
  const diff = toMinutes(item.timeFrom) - nowMinutes();
  const when = running
    ? t('dd.now')
    : diff <= 0
      ? ''
      : diff < 60
        ? t('dd.inMin', { n: diff })
        : t('dd.inHour', { h: Math.floor(diff / 60), m: diff % 60 });
  const name = item.patientName ?? t('doctor.patient');
  const service = item.services.map((s) => s.name).join(', ') || t('doctor.noService');
  return (
    <Pressable
      style={({ pressed }) => [styles.hero, pressed && { opacity: 0.9 }]}
      onPress={() => openVisit(item, date)}
      accessibilityRole="button"
      accessibilityLabel={`${running ? t('dd.now') : t('dd.next')}, ${item.timeFrom}, ${name}. ${t('dd.open')}`}
    >
      <View style={styles.heroTop}>
        <Text style={styles.heroKicker}>{running ? t('dd.now') : t('dd.next')}</Text>
        {when ? <Text style={styles.heroWhen}>{when}</Text> : null}
      </View>
      <View style={styles.heroRow}>
        <Text style={styles.heroTime}>{item.timeFrom}</Text>
        <View style={styles.flex1}>
          <Text style={styles.heroName} numberOfLines={2}>{name}</Text>
          <Text style={styles.heroService} numberOfLines={2}>
            {service} · {t('common.minutes', { n: item.durationMin })}
          </Text>
        </View>
      </View>
      <View style={styles.heroAction}>
        <Text style={styles.heroActionText}>{t('dd.open')}</Text>
        <Text style={styles.heroActionText}>›</Text>
      </View>
    </Pressable>
  );
}

function VisitCard({ item, date, next }: { item: Appointment; date: string; next: boolean }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const { t } = useI18n();
  const status = statusColors(colors)[item.status];
  const cancelled = item.status === 'cancelled';
  const finished = item.visitState === 'completed';
  const visit = item.visitState === 'in_progress' ? t('doctor.inProgress') : finished ? t('doctor.completed') : '';
  const statusLabel = t(STATUS_KEY[item.status]);
  return (
    <Pressable
      style={({ pressed }) => [styles.card, next && styles.cardNext, (cancelled || finished) && styles.cardMuted, pressed && { opacity: 0.85 }]}
      onPress={() => openVisit(item, date)}
      accessibilityRole="button"
      accessibilityLabel={`${item.timeFrom}, ${item.patientName ?? t('doctor.patient').toLowerCase()}, ${statusLabel}`}
    >
      <View style={styles.time}>
        <Text style={styles.timeFrom}>{item.timeFrom}</Text>
        <Text style={font.small}>{item.timeTo}</Text>
      </View>
      <View style={styles.cardBody}>
        <Text style={[font.body, styles.patient, cancelled && styles.strike]} numberOfLines={1}>
          {item.patientName ?? t('doctor.patient')}
        </Text>
        <Text style={font.small} numberOfLines={2}>
          {item.services.map((s) => s.name).join(', ') || t('doctor.noService')} · {t('common.minutes', { n: item.durationMin })}
        </Text>
        <View style={styles.tags}>
          <Text style={[styles.tag, { color: status, borderColor: status }]}>{statusLabel}</Text>
          {visit ? <Text style={[styles.tag, styles.tagVisit]}>{visit}</Text> : null}
          {item.hasProtocol ? <Text style={[styles.tag, styles.tagDone]}>{t('doctor.protocol')}</Text> : null}
        </View>
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  flex1: { flex: 1 },
  list: { padding: space.lg, gap: space.sm, flexGrow: 1 },
  header: { gap: space.md, marginBottom: space.xs },
  // Ближайший приём: тёмная поверхность темы (journey) даёт максимальный контраст в обеих темах.
  hero: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.md, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  heroTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  heroKicker: { fontSize: 12, fontWeight: '700', letterSpacing: 0.8, color: colors.primary, textTransform: 'uppercase' },
  heroWhen: { fontSize: 14, fontWeight: '700', color: colors.text },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  heroTime: { fontSize: 34, fontWeight: '700', letterSpacing: -0.8, color: colors.text, fontVariant: ['tabular-nums'] },
  heroName: { fontSize: 18, fontWeight: '700', color: colors.text },
  heroService: { fontSize: 14, color: colors.textMuted, marginTop: 2 },
  heroAction: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 44, borderRadius: radius.md, backgroundColor: colors.primary, paddingHorizontal: space.lg },
  heroActionText: { fontSize: 16, fontWeight: '700', color: colors.primaryText },
  nexus: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: colors.journey, borderRadius: radius.lg, paddingVertical: space.md, paddingHorizontal: space.lg, minHeight: 64 },
  nexusKicker: { fontSize: 11, fontWeight: '700', letterSpacing: 1, color: colors.journeyAccent },
  nexusTitle: { fontSize: 16, fontWeight: '700', color: colors.onJourney, marginTop: 2 },
  nexusText: { fontSize: 13, color: colors.onJourney, opacity: 0.85, marginTop: 2 },
  nexusChevron: { fontSize: 26, color: colors.onJourney },
  segment: { flexDirection: 'row', backgroundColor: colors.segment, borderRadius: radius.md, padding: 3, gap: 3 },
  segmentItem: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: space.sm, borderRadius: radius.sm },
  segmentActive: { backgroundColor: colors.surface },
  segmentText: { fontSize: 14, color: colors.textMuted, fontWeight: '600' },
  segmentTextActive: { color: colors.text },
  dot: { width: 8, height: 8, borderRadius: 4 },
  days: { gap: space.sm, paddingVertical: 2 },
  day: { width: 52, minHeight: 72, paddingVertical: space.sm, alignItems: 'center', borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  daySelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  dayWeek: { fontSize: 12, color: colors.textMuted },
  dayNum: { fontSize: 18, fontWeight: '700', color: colors.text },
  dayTextSelected: { color: colors.primaryText },
  dayCount: { fontSize: 11, fontWeight: '700', color: colors.primary, minHeight: 14 },
  empty: { alignItems: 'center', gap: space.md, paddingVertical: space.xxl },
  emptyText: { color: colors.textMuted },
  nextBtn: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderColor: colors.primary, borderRadius: radius.pill, paddingHorizontal: space.lg },
  nextText: { color: colors.primary, fontWeight: '600', fontSize: 15 },
  summary: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.sm },
  summaryText: { fontSize: 14, color: colors.textMuted, flexShrink: 1, textAlign: 'right' },
  card: { flexDirection: 'row', gap: space.md, backgroundColor: colors.surface, borderRadius: radius.lg, paddingVertical: space.md, paddingHorizontal: space.lg, borderWidth: 1, borderColor: colors.border, minHeight: 72 },
  cardNext: { borderColor: colors.primary, borderWidth: StyleSheet.hairlineWidth },
  cardMuted: { opacity: 0.65 },
  time: { width: 52 },
  timeFrom: { fontSize: 17, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
  cardBody: { flex: 1, gap: 3 },
  patient: { fontWeight: '600' },
  strike: { textDecorationLine: 'line-through' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  tag: { fontSize: 12, fontWeight: '600', borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 1, overflow: 'hidden' },
  tagVisit: { color: colors.local, borderColor: colors.local },
  tagDone: { color: colors.success, borderColor: colors.success },
}));
