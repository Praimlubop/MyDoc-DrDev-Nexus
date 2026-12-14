/**
 * «Шаги пациентов»: кому из пациентов врача нужен звонок, и что дала функция клинике.
 * Список — подсказка для звонка администратора, а не автоматическая рассылка.
 * У каждого числа метрик видно, факт это или оценка, и как оно посчитано.
 */
import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { CareGapRow, ClinicMetric, DoctorMemoryEntry } from '../../../../contracts/api';
import { useCareGaps, useClinicMetrics, useDoctorMemory, useForgetMemory } from '../../api/doctor';
import { dayMonth } from '../../ui/format';
import { RoleGate } from '../../auth/RoleGate';
import { dueText } from '../../features/doctor/CareStepsReview';
import { ErrorState, Loading } from '../../ui/States';
import { SourceBadge } from '../../ui/SourceBadge';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

export default function CareScreenScreen() {
  const { branchId } = useLocalSearchParams<{ branchId: string }>();
  return (
    <RoleGate role="doctor">
      <CareScreen key={branchId} branchId={Number(branchId)} />
    </RoleGate>
  );
}

function CareScreen({ branchId }: { branchId: number }) {
  const { font } = useTheme();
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
      <Stack.Screen options={{ title: 'Шаги пациентов' }} />
      <View style={styles.header}>
        <Text style={[font.h2, styles.flex]}>Требуют внимания</Text>
        <SourceBadge source="local" />
      </View>
      <Text style={font.small}>Срок прошёл или истекает за 7 дней, записи в MyDoc нет.</Text>
      {gaps.isPending ? (
        <Loading />
      ) : gaps.isError ? (
        <ErrorState error={gaps.error} onRetry={() => gaps.refetch()} />
      ) : gaps.data.data.length === 0 ? (
        <View style={styles.card}>
          <Text style={font.body}>Пропущенных шагов нет.</Text>
        </View>
      ) : (
        byPatient(gaps.data.data).map((p) => <PatientGaps key={p.key} name={p.name} rows={p.rows} />)
      )}

      <Text style={[font.h2, styles.top]}>Как выполняются рекомендации</Text>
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
      <Text style={[font.small, styles.top]}>
        «Факт» — из журнала записей MyDoc: запись или визит после подписи протокола. Связь с шагом — по времени: пациент мог записаться и сам. Насколько шаги повышают выполнение рекомендаций, покажет пилот с контрольной группой.
      </Text>

      <View style={[styles.header, styles.top]}>
        <Text style={[font.h2, styles.flex]}>Память выбора услуг</Text>
        <SourceBadge source="local" />
      </View>
      <Text style={font.small}>
        Когда вы выбираете для рекомендации другую услугу, приложение запоминает это и в следующий раз предлагает её первой — с пометкой и
        причиной. Это не обучение нейросети: память хранит только ваши решения в этом филиале. Решение одного врача не становится правилом
        для всех: общим выбором филиала считается совпадение у двух врачей и больше.
      </Text>
      {memory.isPending ? (
        <Loading />
      ) : memory.isError ? (
        <ErrorState error={memory.error} onRetry={() => memory.refetch()} />
      ) : memory.data.data.length === 0 ? (
        <View style={styles.card}>
          <Text style={font.body}>Пока пусто. Память появится, когда вы замените предложенную услугу в шагах пациента.</Text>
        </View>
      ) : (
        memory.data.data.map((m) => <MemoryRow key={m.key} m={m} branchId={branchId} />)
      )}
    </ScrollView>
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
    const sig = (r: CareGapRow) => JSON.stringify([r.step.title, r.step.match?.serviceId ?? null, r.step.dueFrom, r.step.dueTo, r.step.status, r.step.condition ?? null, r.step.quote]);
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
  const styles = useStyles();
  const anyOverdue = rows.some((x) => x.row.step.status === 'overdue');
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
                {dueText(row.step.dueFrom, row.step.dueTo)}
                {row.step.match ? ` · ${row.step.match.serviceName}` : ' · через администратора'}
              </Text>
            </View>
            <Text style={[styles.pill, overdue ? styles.pillAlert : styles.pillSoon]}>{overdue ? `+${row.daysOverdue} дн.` : 'скоро'}</Text>
          </View>
        );
      })}
    </View>
  );
}

const CLINIC: Record<DoctorMemoryEntry['clinic'], string> = {
  agrees: 'так же выбирают другие врачи филиала',
  conflict: 'другие врачи филиала выбирают иначе — при разборе покажем оба варианта',
  personal_only: 'только ваш выбор',
};

function MemoryRow({ m, branchId }: { m: DoctorMemoryEntry; branchId: number }) {
  const { font } = useTheme();
  const styles = useStyles();
  const forget = useForgetMemory(branchId);
  return (
    <View style={styles.card}>
      <Text style={font.small}>Рекомендация: «{m.quote}»</Text>
      <Text style={font.body}>{m.serviceName}</Text>
      <Text style={[font.small, m.clinic === 'conflict' && styles.warnText]}>
        {m.count > 1 ? `выбрано ${m.count} ${times(m.count)} подряд` : 'выбрано 1 раз'}, последний — {dayMonth(m.lastAt.slice(0, 10))} · {CLINIC[m.clinic]}
      </Text>
      <Pressable onPress={() => forget.mutate(m.key)} disabled={forget.isPending} accessibilityRole="button" hitSlop={6}>
        <Text style={styles.link}>{forget.isPending ? 'Забываем…' : 'Забыть этот выбор'}</Text>
      </Pressable>
      {forget.isError ? <Text style={styles.warnText}>Не получилось. Проверьте связь и попробуйте ещё раз.</Text> : null}
    </View>
  );
}

/** «2 раза», «5 раз», «22 раза». */
function times(n: number) {
  const m10 = n % 10;
  const m100 = n % 100;
  return m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? 'раза' : 'раз';
}

function Metric({ m }: { m: ClinicMetric }) {
  const { font } = useTheme();
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  // Денег врачу не показываем (решение 13.12): шлюз их не отдаёт, экран их не форматирует.
  const value = m.unit === '%' ? `${Math.round(m.value)}%` : m.unit === 'ч' ? `${m.value.toFixed(1).replace('.', ',')} ч` : String(m.value);
  return (
    <Pressable style={styles.metric} onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityHint="Показать, как посчитано">
      <Text style={styles.metricValue}>{value}</Text>
      <Text style={font.small}>{m.label}</Text>
      <Text style={[styles.basis, m.basis === 'estimate' && styles.basisEstimate]}>{m.basis === 'measured' ? 'факт' : 'оценка'}</Text>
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
}));
