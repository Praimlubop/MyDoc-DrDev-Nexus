/**
 * «Шаги пациентов»: кому из пациентов врача нужен звонок, и что дала функция клинике.
 * Список — подсказка для звонка администратора, а не автоматическая рассылка.
 * У каждого числа метрик видно, факт это или оценка, и как оно посчитано.
 */
import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { CareGapRow, ClinicMetric } from '../../../../contracts/api';
import { useCareGaps, useClinicMetrics } from '../../api/doctor';
import { RoleGate } from '../../auth/RoleGate';
import { dueText } from '../../features/doctor/CareStepsReview';
import { ErrorState, Loading } from '../../ui/States';
import { SourceBadge } from '../../ui/SourceBadge';
import { colors, font, radius, space } from '../../ui/theme';

export default function CareScreenScreen() {
  const { branchId } = useLocalSearchParams<{ branchId: string }>();
  return (
    <RoleGate role="doctor">
      <CareScreen key={branchId} branchId={Number(branchId)} />
    </RoleGate>
  );
}

function CareScreen({ branchId }: { branchId: number }) {
  const gaps = useCareGaps(branchId);
  const metrics = useClinicMetrics(branchId);
  const refreshing = gaps.isRefetching || metrics.isRefetching;

  return (
    <ScrollView
      contentContainerStyle={styles.page}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void Promise.all([gaps.refetch(), metrics.refetch()])} />}
    >
      <Stack.Screen options={{ title: 'Шаги пациентов' }} />
      <View style={styles.header}>
        <Text style={[font.h2, styles.flex]}>Требуют внимания</Text>
        <SourceBadge source="local" />
      </View>
      <Text style={font.small}>
        Шаги, которые вы отправили пациентам: срок прошёл или истекает в ближайшие 7 дней, а записи в MyDoc нет. Запись по телефону через
        администратора тоже закрывает шаг.
      </Text>
      {gaps.isPending ? (
        <Loading />
      ) : gaps.isError ? (
        <ErrorState error={gaps.error} onRetry={() => gaps.refetch()} />
      ) : gaps.data.data.length === 0 ? (
        <View style={styles.card}>
          <Text style={font.body}>Пропущенных шагов нет.</Text>
        </View>
      ) : (
        gaps.data.data.map((g) => <GapRow key={g.step.id} row={g} />)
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
    </ScrollView>
  );
}

function GapRow({ row }: { row: CareGapRow }) {
  const overdue = row.step.status === 'overdue';
  return (
    <View style={[styles.card, overdue && styles.cardAlert]}>
      <View style={styles.header}>
        <Text style={[styles.name, styles.flex]}>{row.patientName}</Text>
        <Text style={[styles.pill, overdue ? styles.pillAlert : styles.pillSoon]}>
          {overdue ? `просрочено ${row.daysOverdue} дн.` : 'срок подходит'}
        </Text>
      </View>
      <Text style={font.body}>{row.step.title}</Text>
      <Text style={font.small}>
        {dueText(row.step.dueFrom, row.step.dueTo)}
        {row.step.match ? ` · ${row.step.match.serviceName}` : ' · запись через администратора'}
      </Text>
    </View>
  );
}

function Metric({ m }: { m: ClinicMetric }) {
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

const styles = StyleSheet.create({
  flex: { flex: 1 },
  page: { padding: space.lg, gap: space.md, paddingBottom: space.xxl },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  top: { marginTop: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: 4, borderWidth: 1, borderColor: colors.border },
  cardAlert: { borderColor: colors.warning },
  name: { fontSize: 16, fontWeight: '600', color: colors.text },
  pill: { fontSize: 12, fontWeight: '600', paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: radius.pill, overflow: 'hidden' },
  pillAlert: { color: colors.primaryText, backgroundColor: colors.warning },
  pillSoon: { color: colors.warning, backgroundColor: colors.bg },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  metric: { flexBasis: '47%', flexGrow: 1, backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.md, gap: 4, borderWidth: 1, borderColor: colors.border },
  metricValue: { fontSize: 22, fontWeight: '700', color: colors.text },
  basis: { alignSelf: 'flex-start', fontSize: 11, fontWeight: '700', color: colors.success, textTransform: 'uppercase' },
  basisEstimate: { color: colors.warning },
  formula: { fontSize: 12, color: colors.textMuted },
});
