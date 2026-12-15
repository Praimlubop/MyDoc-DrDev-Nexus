/**
 * Дашборд руководителя (Nexus Clinic Intelligence). Только агрегаты: ни ФИО, ни телефонов, ни номеров пациентов.
 * У каждого числа — источник (MyDoc или шаги приложения) и период. Потенциальная стоимость — оценка по прайсу, не выручка.
 */
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { ClinicIntelPeriod, ClinicIntelligence } from '../../../../contracts/api';
import { useClinicIntelligence } from '../../api/manager';
import { useI18n } from '../../i18n';
import { clockHm } from '../../i18n/dates';
import type { Key } from '../../i18n/ru';
import { ErrorState, Loading } from '../../ui/States';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';
import { BarRow, QuietSource, Section, SourceCaption, Tile, useNum } from './parts';
import { NexusTab, OverviewTab, RoutesTab, ScheduleTab } from './tabs';

const PERIODS: ClinicIntelPeriod[] = ['7d', '30d'];
const TABS = ['overview', 'routes', 'schedule', 'nexus'] as const;
type TabKey = (typeof TABS)[number];
const synLetter = (id: number) => ['А', 'Б', 'В', 'Г'][id - 101] ?? String(id);

export function Dashboard({ onLogout }: { onLogout: () => void }) {
  const { colors, font } = useTheme();
  const { t, locale } = useI18n();
  const styles = useStyles();
  const [period, setPeriod] = useState<ClinicIntelPeriod>('7d');
  const [branchId, setBranchId] = useState<number | null>(null);
  const [tab, setTab] = useState<TabKey>('overview');
  const q = useClinicIntelligence(branchId, period);

  const data = q.data?.data;
  const synthetic = data?.contour.mode === 'synthetic' && data.synthetic ? data.synthetic : null;
  const branchName = (id: number, name: string) => (synthetic ? t('mgr.branch.syn', { n: synLetter(id) }) : name);
  return (
    <ScrollView
      contentContainerStyle={styles.page}
      stickyHeaderIndices={synthetic ? [1] : undefined}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}
    >
      {synthetic ? (
        <View style={styles.synBanner} accessibilityRole="alert" accessible accessibilityLabel={`${t('mgr.syn.title')}. ${t('mgr.syn.hint')} ${t('mgr.syn.more')}`}>
          <Text style={styles.synTitle}>{t('mgr.syn.title')}</Text>
          <Text style={styles.synHint}>{t('mgr.syn.hint')}</Text>
          <Text style={styles.synMore}>{t('mgr.syn.more')}</Text>
          <Text style={styles.synHint}>{t('mgr.syn.clinic')} · {t('mgr.contour')}</Text>
        </View>
      ) : (
        <View style={styles.contour} accessibilityRole="summary">
          <Text style={styles.contourTitle}>{t('mgr.contour')}</Text>
          <Text style={styles.contourHint}>{t('mgr.contourHint')}</Text>
          {data ? <Text style={styles.contourHint}>{data.clinic.name}</Text> : null}
        </View>
      )}

      {synthetic ? (
        <View style={styles.tabBar}>
          <Text style={styles.synChip} numberOfLines={1} accessibilityLabel={t('mgr.syn.title')}>{t('mgr.src.mock')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs} accessibilityRole="tablist">
            {TABS.map((k) => (
              <Pressable key={k} onPress={() => setTab(k)} style={[styles.tab, tab === k && styles.tabActive]} accessibilityRole="tab" accessibilityState={{ selected: tab === k }}>
                <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={[styles.tabText, tab === k && styles.tabTextActive]}>{t(`mgr.tab.${k}` as Key)}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      <View style={styles.segment} accessibilityRole="tablist">
        {PERIODS.map((p) => (
          <Pressable key={p} onPress={() => setPeriod(p)} style={[styles.segItem, period === p && styles.segActive]} accessibilityRole="tab" accessibilityState={{ selected: period === p }}>
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={[styles.segText, period === p && styles.segTextActive]}>{t(p === '7d' ? 'mgr.period7' : 'mgr.period30')}</Text>
          </Pressable>
        ))}
      </View>

      {data && data.branches.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {[{ id: null as number | null, name: t('mgr.branch.all') }, ...data.branches.map((b) => ({ id: b.branchId as number | null, name: branchName(b.branchId, b.name) }))].map((b) => (
            <Pressable key={String(b.id)} onPress={() => setBranchId(b.id)} style={[styles.chip, branchId === b.id && styles.chipActive]} accessibilityRole="button" accessibilityState={{ selected: branchId === b.id }}>
              <Text style={[styles.chipText, branchId === b.id && styles.chipTextActive]}>{b.name}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {q.isPending ? (
        <Loading />
      ) : q.isError && !data ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : data ? (
        synthetic ? (
          <QuietSource.Provider value>
            {tab === 'overview' ? <OverviewTab data={data} syn={synthetic} /> : null}
            {tab === 'routes' ? <RoutesTab data={data} syn={synthetic} /> : null}
            {tab === 'schedule' ? <ScheduleTab data={data} syn={synthetic} /> : null}
            {tab === 'nexus' ? <NexusTab syn={synthetic} /> : null}
          </QuietSource.Provider>
        ) : (
          <Body data={data} />
        )
      ) : null}

      {data ? <Text style={font.small}>{t('mgr.updated', { time: clockHm(new Date(data.generatedAt)) })}</Text> : null}
      <Pressable onPress={onLogout} accessibilityRole="button" style={styles.logout}>
        <Text style={{ color: colors.primary, fontSize: 15, fontWeight: '600' }}>{t('mgr.logout')}</Text>
      </Pressable>
    </ScrollView>
  );
}

function Body({ data }: { data: ClinicIntelligence }) {
  const { colors, font } = useTheme();
  const { t, locale } = useI18n();
  const styles = useStyles();
  const f = data.funnel;
  const o = data.openSteps;
  const openMax = Math.max(o.overdueOver14.value, o.overdue.value, o.dueSoon.value, o.later.value, o.conditional.value);
  const ratePct = data.returning.patients.value > 0 ? Math.round((100 * data.returning.returned.value) / data.returning.patients.value) : 0;
  const hours = (v: number) => t('mgr.hours', { n: num(v) });
  const { num, money: fmtMoney } = useNum();
  const money = fmtMoney(data.potential.value);
  return (
    <>
      {data.limits.filter((l) => l !== 'synthetic_only').map((l) => (
        <View key={l} style={styles.limit}><Text style={styles.limitText}>{t(`mgr.limit.${l}` as Key)}</Text></View>
      ))}

      <Section title={t('mgr.funnel')} hint={f.recommended.value === 0 ? t('mgr.empty') : t('mgr.funnelHint')}>
        <BarRow label={t('mgr.funnel.recommended')} m={f.recommended} max={f.recommended.value} />
        <BarRow label={t('mgr.funnel.confirmed')} m={f.confirmed} max={f.recommended.value} />
        <BarRow label={t('mgr.funnel.booked')} m={f.booked} max={f.recommended.value} />
        <BarRow label={t('mgr.funnel.attended')} m={f.attended} max={f.recommended.value} tone="success" />
      </Section>

      <Section title={t('mgr.lost')} hint={t('mgr.lostHint')}>
        <View style={styles.tiles}>
          <Tile label={t('mgr.lost.cancelled')} m={data.lostVisits.cancelled} tone="warning" />
          <Tile label={t('mgr.lost.noShow')} m={data.lostVisits.noShow} tone="danger" />
          <Tile label={t('mgr.lost.recovered')} m={data.lostVisits.recovered} tone="success" />
        </View>
      </Section>

      <Section title={t('mgr.open')} hint={t('mgr.openHint')}>
        <BarRow label={t('mgr.open.overdueOver14')} m={o.overdueOver14} max={openMax} tone="danger" />
        <BarRow label={t('mgr.open.overdue')} m={o.overdue} max={openMax} tone="warning" />
        <BarRow label={t('mgr.open.dueSoon')} m={o.dueSoon} max={openMax} />
        <BarRow label={t('mgr.open.later')} m={o.later} max={openMax} />
        <BarRow label={t('mgr.open.conditional')} m={o.conditional} max={openMax} />
      </Section>

      <Section title={t('mgr.returning')}>
        <View style={styles.tiles}>
          <Tile label={t('mgr.returning.patients')} m={data.returning.patients} />
          <Tile label={t('mgr.returning.returned')} m={data.returning.returned} tone="success" />
        </View>
        <Text style={font.small}>{t('mgr.returning.rate', { pct: ratePct })}</Text>
      </Section>

      <Section title={t('mgr.potential')}>
        <Text style={{ ...font.large, color: colors.text, fontVariant: ['tabular-nums'] }} accessibilityLabel={money}>
          {money}
        </Text>
        <Text style={font.small}>{t('mgr.potential.note', { n: data.potential.steps })}</Text>
        <SourceCaption m={data.potential} />
      </Section>

      <Section title={t('mgr.schedule')} hint={t('mgr.scheduleHint')}>
        {data.schedule.map((b) => (
          <View key={b.branchId} style={styles.branch}>
            <Text style={font.body}>{b.name}</Text>
            {b.loadPct ? <BarRow label={t('mgr.schedule.booked')} m={b.loadPct} max={100} suffix="%" tone={b.loadPct.value >= 85 ? 'warning' : 'primary'} /> : null}
            <View style={styles.tiles}>
              <Tile label={t('mgr.schedule.appointments')} m={b.appointments} />
              <Tile label={t('mgr.schedule.booked')} m={b.bookedHours} format={hours} />
              {b.capacityHours ? <Tile label={t('mgr.schedule.capacity')} m={b.capacityHours} format={hours} /> : null}
              {b.freeHours ? <Tile label={t('mgr.schedule.free')} m={b.freeHours} tone="success" format={hours} /> : null}
            </View>
          </View>
        ))}
      </Section>
    </>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  page: { padding: space.lg, gap: space.lg, maxWidth: 720, width: '100%', alignSelf: 'center' },
  contour: { backgroundColor: colors.journey, borderRadius: radius.lg, padding: space.lg, gap: 4 },
  contourTitle: { color: colors.onJourney, fontSize: 16, fontWeight: '700' },
  contourHint: { color: colors.journeyAccent, fontSize: 13 },
  synBanner: { backgroundColor: colors.warningSurface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.warning, padding: space.lg, gap: 6 },
  synTitle: { color: colors.warning, fontSize: 17, fontWeight: '600' },
  synMore: { color: colors.textMuted, fontSize: 12, lineHeight: 16 },
  synHint: { color: colors.text, fontSize: 14, lineHeight: 20 },
  tabBar: { backgroundColor: colors.bg, gap: space.xs, paddingVertical: space.xs, borderBottomWidth: 1, borderBottomColor: colors.border },
  tabs: { gap: space.sm, paddingRight: space.sm },
  tab: { minHeight: 44, paddingHorizontal: space.lg, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  tabActive: { backgroundColor: colors.ink, borderColor: colors.ink },
  tabText: { fontSize: 14, fontWeight: '600', color: colors.text },
  tabTextActive: { color: colors.onJourney },
  synChip: { alignSelf: 'flex-start', maxWidth: '100%', fontSize: 11, fontWeight: '700', color: colors.warning, backgroundColor: colors.warningSurface, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 4, overflow: 'hidden' },
  segment: { flexDirection: 'row', backgroundColor: colors.border, borderRadius: radius.md, padding: 3 },
  segItem: { flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: radius.sm + 2 },
  segActive: { backgroundColor: colors.surface },
  segText: { fontSize: 15, fontWeight: '600', color: colors.textMuted },
  segTextActive: { color: colors.text },
  chips: { gap: space.sm, paddingVertical: 2 },
  chip: { minHeight: 40, paddingHorizontal: space.lg, justifyContent: 'center', borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 14, fontWeight: '600', color: colors.text },
  chipTextActive: { color: colors.primaryText },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  branch: { gap: space.sm },
  limit: { backgroundColor: colors.warningSurface, borderRadius: radius.md, padding: space.md },
  limitText: { color: colors.warning, fontSize: 14 },
  logout: { alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.lg },
}));
