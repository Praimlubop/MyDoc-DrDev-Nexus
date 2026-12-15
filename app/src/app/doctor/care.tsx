/**
 * «Шаги пациентов»: кому из пациентов врача нужен звонок, и что дала функция клинике.
 * Список — подсказка для звонка администратора, а не автоматическая рассылка.
 * У каждого числа метрик видно, факт это или оценка, и как оно посчитано.
 */
import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { CareGapRow, ClinicMetric, DoctorMemoryEntry } from '../../../../contracts/api';
import { useCareGaps, useClinicMetrics, useConfirmSteps, useDoctorMemory, useForgetMemory } from '../../api/doctor';
import { RoleGate } from '../../auth/RoleGate';
import { DoctorShell } from '../../features/doctor/DoctorDock';
import { dueText } from '../../features/doctor/CareStepsReview';
import { useI18n } from '../../i18n';
import { dayMonthL, pluralForm } from '../../i18n/dates';
import type { Key } from '../../i18n/ru';
import { ErrorState, Loading } from '../../ui/States';
import { SourceBadge } from '../../ui/SourceBadge';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

export default function CareScreenScreen() {
  const { branchId } = useLocalSearchParams<{ branchId: string }>();
  return (
    <RoleGate role="doctor">
      <DoctorShell active="steps" branchId={Number(branchId) || null}>
        <CareScreen key={branchId} branchId={Number(branchId)} />
      </DoctorShell>
    </RoleGate>
  );
}

function CareScreen({ branchId }: { branchId: number }) {
  const { font } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  const gaps = useCareGaps(branchId);
  const metrics = useClinicMetrics(branchId);
  const memory = useDoctorMemory(branchId);
  const refreshing = gaps.isRefetching || metrics.isRefetching || memory.isRefetching;

  return (
    <ScrollView
      contentContainerStyle={styles.page}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void Promise.all([gaps.refetch(), metrics.refetch(), memory.refetch()])} />}
    >
      <Stack.Screen options={{ title: t('doctor.care.title') }} />
      <View style={styles.header}>
        <Text style={[font.h2, styles.flex]}>{t('doctor.care.attention')}</Text>
        <SourceBadge source="local" />
      </View>
      <Text style={font.small}>{t('doctor.care.attentionHint')}</Text>
      {gaps.isPending ? (
        <Loading />
      ) : gaps.isError ? (
        <ErrorState error={gaps.error} onRetry={() => gaps.refetch()} />
      ) : gaps.data.data.length === 0 ? (
        <View style={styles.card}>
          <Text style={font.body}>{t('doctor.care.noGaps')}</Text>
        </View>
      ) : (
        <GapList rows={gaps.data.data} />
      )}

      <Text style={[font.h2, styles.top]}>{t('doctor.care.howDone')}</Text>
      {metrics.isPending ? (
        <Loading />
      ) : metrics.isError ? (
        <ErrorState error={metrics.error} onRetry={() => metrics.refetch()} />
      ) : (
        <View style={styles.grid}>
          {metrics.data.data.map((m) => (
            <Metric key={m.key} m={m} />
          ))}
        </View>
      )}
      <Text style={[font.small, styles.top]}>{t('doctor.care.metricsNote')}</Text>

      <View style={[styles.header, styles.top]}>
        <Text style={[font.h2, styles.flex]}>{t('doctor.care.memory')}</Text>
        <SourceBadge source="local" />
      </View>
      <Text style={font.small}>{t('doctor.care.memoryHint')}</Text>
      {memory.isPending ? (
        <Loading />
      ) : memory.isError ? (
        <ErrorState error={memory.error} onRetry={() => memory.refetch()} />
      ) : memory.data.data.length === 0 ? (
        <View style={styles.card}>
          <Text style={font.body}>{t('doctor.care.memoryEmpty')}</Text>
        </View>
      ) : (
        memory.data.data.map((m) => <MemoryRow key={m.key} m={m} branchId={branchId} />)
      )}
    </ScrollView>
  );
}

type Filter = 'all' | 'overdue' | 'soon' | 'lost' | 'condition';
const reasonOf = (r: CareGapRow): Exclude<Filter, 'all'> =>
  r.reason === 'cancelled' || r.reason === 'no_show' ? 'lost' : r.reason === 'condition_reported' ? 'condition' : r.reason ?? (r.step.status === 'overdue' ? 'overdue' : 'soon');
const FILTERS: Array<{ id: Filter; label: Key }> = [
  { id: 'all', label: 'common.all' },
  { id: 'condition', label: 'doctor.care.filter.condition' },
  { id: 'lost', label: 'doctor.care.filter.lost' },
  { id: 'overdue', label: 'doctor.care.filter.overdue' },
  { id: 'soon', label: 'doctor.care.filter.soon' },
];

/** Фильтры показываем, только если причин больше одной; пустые фильтры скрываем. */
function GapList({ rows }: { rows: CareGapRow[] }) {
  const styles = useStyles();
  const { t } = useI18n();
  const [filter, setFilter] = useState<Filter>('all');
  const counts = { all: rows.length, overdue: 0, soon: 0, lost: 0, condition: 0 } as Record<Filter, number>;
  for (const r of rows) counts[reasonOf(r)]++;
  const visible = FILTERS.filter((x) => x.id === 'all' || counts[x.id] > 0);
  const shown = filter === 'all' ? rows : rows.filter((r) => reasonOf(r) === filter);
  return (
    <>
      {visible.length > 2 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters} accessibilityRole="tablist">
          {visible.map((x) => {
            const on = x.id === filter;
            return (
              <Pressable key={x.id} onPress={() => setFilter(x.id)} style={[styles.filter, on && styles.filterOn]} accessibilityRole="tab" accessibilityState={{ selected: on }}>
                <Text style={[styles.filterText, on && styles.filterTextOn]}>
                  {t(x.label)} · {counts[x.id]}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
      {byPatient(shown).map((p) => (
        <PatientGaps key={p.key} name={p.name} rows={p.rows} />
      ))}
    </>
  );
}

/**
 * Один пациент — одна карточка. Полностью одинаковые шаги (повторные демо-случаи, дубли протокола) сворачиваем в строку «×N»:
 * врачу важно, что пациент не записан, а не сколько раз это назначено.
 */
function byPatient(rows: CareGapRow[]) {
  const out = new Map<string, { key: string; name: string; rows: Array<{ row: CareGapRow; count: number }> }>();
  for (const row of rows) {
    const key = `${row.step.tenantId}:${row.step.patientId}`;
    const p = out.get(key) ?? { key, name: row.patientName, rows: [] };
    // Сворачиваем только полностью одинаковые шаги: другой срок, условие, статус, услуга или цитата — отдельная строка.
    const sig = (r: CareGapRow) => JSON.stringify([r.step.title, r.step.match?.serviceId ?? null, r.step.dueFrom, r.step.dueTo, r.step.status, r.step.condition ?? null, r.step.quote, r.reason ?? null, r.lostVisitDay ?? null]);
    const same = p.rows.find((x) => sig(x.row) === sig(row));
    if (same) {
      same.count += 1;
      if (row.daysOverdue > same.row.daysOverdue) same.row = row;
    } else p.rows.push({ row, count: 1 });
    out.set(key, p);
  }
  return [...out.values()];
}

function PatientGaps({ name, rows }: { name: string; rows: Array<{ row: CareGapRow; count: number }> }) {
  const { font } = useTheme();
  const { t, locale } = useI18n();
  const styles = useStyles();
  const anyOverdue = rows.some((x) => x.row.step.status === 'overdue' || reasonOf(x.row) === 'lost');
  return (
    <View style={[styles.card, anyOverdue && styles.cardAlert]}>
      <Text style={styles.name}>{name}</Text>
      {rows.map(({ row, count }) => {
        const overdue = row.step.status === 'overdue';
        return (
          <View key={row.step.id} style={styles.gapLine}>
            <View style={styles.flex}>
              <Text style={font.body}>
                {row.step.title}
                {count > 1 ? <Text style={styles.times}>{`  ×${count}`}</Text> : null}
              </Text>
              <Text style={font.small}>
                {dueText(t, locale, row.step.dueFrom, row.step.dueTo)}
                {row.step.match ? ` · ${row.step.match.serviceName}` : ` · ${t('doctor.care.viaAdmin')}`}
              </Text>
              {row.lostVisitDay && (row.reason === 'cancelled' || row.reason === 'no_show') ? (
                <Text style={styles.lostLine}>
                  {row.reason === 'cancelled'
                    ? t('doctor.care.lostCancelled', { day: dayMonthL(row.lostVisitDay, locale) })
                    : t('doctor.care.lostNoShow', { day: dayMonthL(row.lostVisitDay, locale) })}
                </Text>
              ) : null}
              {row.reason === 'condition_reported' ? <ConditionDecision row={row} /> : null}
            </View>
            <Text style={[styles.pill, overdue || reasonOf(row) === 'lost' ? styles.pillAlert : styles.pillSoon]}>
              {row.reason === 'condition_reported'
                ? t('doctor.care.pillCondition')
                : row.reason === 'cancelled'
                ? t('doctor.care.pillCancelled')
                : row.reason === 'no_show'
                  ? t('doctor.care.pillNoShow')
                  : overdue
                    ? t('doctor.care.pillOverdue', { n: row.daysOverdue })
                    : t('doctor.care.pillSoon')}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/**
 * Пациент сообщил, что медицинское условие шага наступило. Это не подтверждение: решает врач.
 * «Наступило» снимает условие — шаг становится обязательным, запись открывается. «Пока нет» — шаг остаётся условным.
 */
function ConditionDecision({ row }: { row: CareGapRow }) {
  const styles = useStyles();
  const { t, locale } = useI18n();
  const confirm = useConfirmSteps(row.step.protocolId, row.step.branchId);
  const decide = (yes: boolean) =>
    confirm.mutate([{ id: row.step.id, status: 'confirmed', ...(yes ? { condition: null } : { conditionReport: 'declined' as const }) }]);
  return (
    <View style={styles.condBox}>
      <Text style={styles.condText}>
        {t('doctor.care.condReported', { cond: row.step.condition ?? '', when: row.lastContactAt ? `, ${dayMonthL(row.lastContactAt.slice(0, 10), locale)}` : '' })}
      </Text>
      <View style={styles.condActions}>
        <Pressable onPress={() => decide(true)} disabled={confirm.isPending} accessibilityRole="button" hitSlop={6}>
          <Text style={styles.link}>{t('doctor.care.condYes')}</Text>
        </Pressable>
        <Pressable onPress={() => decide(false)} disabled={confirm.isPending} accessibilityRole="button" hitSlop={6}>
          <Text style={styles.linkMuted}>{t('doctor.care.condNo')}</Text>
        </Pressable>
      </View>
      {confirm.isError ? <Text style={styles.warnText}>{t('doctor.care.failed')}</Text> : null}
    </View>
  );
}

const CLINIC: Record<DoctorMemoryEntry['clinic'], Key> = {
  agrees: 'doctor.care.clinic.agrees',
  conflict: 'doctor.care.clinic.conflict',
  personal_only: 'doctor.care.clinic.personal_only',
};

function MemoryRow({ m, branchId }: { m: DoctorMemoryEntry; branchId: number }) {
  const { font } = useTheme();
  const { t, locale } = useI18n();
  const styles = useStyles();
  const forget = useForgetMemory(branchId);
  // «2 раза», «5 раз», «22 раза»: в казахском число не меняет слово.
  const chosen = m.count > 1 ? t(pluralForm(m.count) === 'few' ? 'doctor.care.chosenFew' : 'doctor.care.chosenMany', { n: m.count }) : t('doctor.care.chosenOnce');
  return (
    <View style={styles.card}>
      <Text style={font.small}>{t('doctor.care.recommendation', { quote: m.quote })}</Text>
      <Text style={font.body}>{m.serviceName}</Text>
      <Text style={[font.small, m.clinic === 'conflict' && styles.warnText]}>
        {t('doctor.care.memoryLine', { chosen, day: dayMonthL(m.lastAt.slice(0, 10), locale), clinic: t(CLINIC[m.clinic]) })}
      </Text>
      <Pressable onPress={() => forget.mutate(m.key)} disabled={forget.isPending} accessibilityRole="button" hitSlop={6}>
        <Text style={styles.link}>{forget.isPending ? t('doctor.care.forgetting') : t('doctor.care.forget')}</Text>
      </Pressable>
      {forget.isError ? <Text style={styles.warnText}>{t('doctor.care.failed')}</Text> : null}
    </View>
  );
}

function Metric({ m }: { m: ClinicMetric }) {
  const { font } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  // Денег врачу не показываем (решение 13.12): шлюз их не отдаёт, экран их не форматирует.
  const value = m.unit === '%' ? `${Math.round(m.value)}%` : m.unit === 'ч' ? t('doctor.care.hours', { n: m.value.toFixed(1).replace('.', ',') }) : String(m.value);
  return (
    <Pressable style={styles.metric} onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityHint={t('doctor.care.howCounted')}>
      <Text style={styles.metricValue}>{value}</Text>
      <Text style={font.small}>{m.label}</Text>
      <Text style={[styles.basis, m.basis === 'estimate' && styles.basisEstimate]}>{m.basis === 'measured' ? t('doctor.care.measured') : t('doctor.care.estimate')}</Text>
      {open ? <Text style={styles.formula}>{m.formula}</Text> : null}
    </Pressable>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  flex: { flex: 1 },
  page: { padding: space.lg, gap: space.md, paddingBottom: space.xxl },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  top: { marginTop: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: 4, borderWidth: 1, borderColor: colors.border },
  cardAlert: { borderColor: colors.warning },
  name: { fontSize: 16, fontWeight: '600', color: colors.text },
  gapLine: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingTop: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, marginTop: space.xs },
  times: { color: colors.textMuted, fontWeight: '600' },
  filters: { gap: space.sm, paddingVertical: 2 },
  lostLine: { fontSize: 13, fontWeight: '600', color: colors.danger, marginTop: 2 },
  filter: { paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.surface },
  filterOn: { backgroundColor: colors.primary },
  filterText: { fontSize: 13, fontWeight: '600', color: colors.text },
  filterTextOn: { color: colors.primaryText },
  pill: { fontSize: 12, fontWeight: '600', paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: radius.pill, overflow: 'hidden' },
  pillAlert: { color: colors.primaryText, backgroundColor: colors.warning },
  pillSoon: { color: colors.warning, backgroundColor: colors.warningSurface },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  metric: { flexBasis: '47%', flexGrow: 1, backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.md, gap: 4, borderWidth: 1, borderColor: colors.border },
  metricValue: { fontSize: 22, fontWeight: '700', color: colors.text },
  basis: { alignSelf: 'flex-start', fontSize: 11, fontWeight: '700', color: colors.success, textTransform: 'uppercase' },
  basisEstimate: { color: colors.warning },
  formula: { fontSize: 12, color: colors.textMuted },
  link: { color: colors.primary, fontWeight: '600', fontSize: 14, marginTop: 4 },
  warnText: { color: colors.warning, fontSize: 13 },
  condBox: { marginTop: space.xs, padding: space.sm, borderRadius: radius.md, backgroundColor: colors.warningSurface, gap: 4 },
  condText: { fontSize: 13, color: colors.text },
  condActions: { flexDirection: 'row', gap: space.lg, flexWrap: 'wrap' },
  linkMuted: { color: colors.textMuted, fontWeight: '600', fontSize: 14, marginTop: 4 },
}));
