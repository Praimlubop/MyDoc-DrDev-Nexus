/** Разделы управленческого кабинета: Обзор, Маршруты и потери, Расписание и загрузка, Nexus и пилот. Синтетический сценарий: всё вымышлено. */
import { StyleSheet, Text, View } from 'react-native';
import type { ClinicIntelSynthetic, ClinicIntelligence } from '../../../../contracts/api';
import { useI18n } from '../../i18n';
import { dayMonthL, fullDateL, weekdayShortL } from '../../i18n/dates';
import type { Key } from '../../i18n/ru';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';
import { ColumnChart, Delta, TrendBars } from './charts';
import { BarRow, Section, Tile, useNum } from './parts';

type Syn = ClinicIntelSynthetic;
type Tone = 'primary' | 'warning' | 'success' | 'danger';

function useFmt() {
  const { t, locale } = useI18n();
  const { num, money } = useNum();
  const letter = (id: number) => ['А', 'Б', 'В', 'Г'][id - 101] ?? String(id);
  return {
    t,
    nf: (v: number) => num(v, 0),
    num,
    money,
    /** Вымышленные филиалы подписываем из словаря, чтобы название было и на казахском. */
    branch: (id: number, fallback: string) => (id >= 101 && id <= 104 ? t('mgr.branch.syn', { n: letter(id) }) : fallback),
    /** Даты через словари приложения: toLocaleDateString('kk-KZ') в браузере и Hermes даёт английские названия. */
    dayMonth: (iso: string) => dayMonthL(iso, locale),
    weekday: (iso: string) => weekdayShortL(iso, locale),
    fullDay: (iso: string) => fullDateL(iso, locale),
  };
}

function Kpi({ label, value, tone, children }: { label: string; value: number; tone?: 'warning' | 'success' | 'danger'; children?: React.ReactNode }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const { nf } = useFmt();
  return (
    <View style={styles.kpi} accessible accessibilityLabel={`${label}: ${nf(value)}`}>
      <Text style={{ ...font.small, fontSize: 12 }}>{label}</Text>
      <Text style={{ ...font.large, color: tone ? colors[tone] : colors.text, fontVariant: ['tabular-nums'] }}>{nf(value)}</Text>
      {children}
    </View>
  );
}

export function OverviewTab({ data, syn }: { data: ClinicIntelligence; syn: Syn }) {
  const { t, nf, dayMonth, money, num } = useFmt();
  const { font } = useTheme();
  const styles = useStyles();
  const days = syn.trend.days.length;
  const f = data.funnel;
  const l = data.lostVisits;
  const lost = l.cancelled.value + l.noShow.value;
  const q = syn.quality;
  const loss = syn.lossEstimate;
  const lossMax = Math.max(1, loss.byReason.cancelled, loss.byReason.noShow, loss.byReason.overdue);
  const mk = (value: number) => ({ value, source: 'mock' as const, scope: 'period' as const });
  return (
    <>
      <Text style={font.small}>{t('mgr.delta.base', { days })}</Text>
      <View style={styles.kpis}>
        <Kpi label={t('mgr.kpi.booked')} value={f.booked.value}><Delta cur={f.booked.value} prev={syn.previous.booked} days={days} /></Kpi>
        <Kpi label={t('mgr.kpi.attended')} value={f.attended.value} tone="success"><Delta cur={f.attended.value} prev={syn.previous.attended} days={days} /></Kpi>
        <Kpi label={t('mgr.kpi.lost')} value={lost} tone="warning"><Delta cur={lost} prev={syn.previous.lost} days={days} goodWhenUp={false} /></Kpi>
        <Kpi label={t('mgr.kpi.recovered')} value={l.recovered.value} tone="success"><Delta cur={l.recovered.value} prev={syn.previous.recovered} days={days} /></Kpi>
      </View>

      <Section title={t('mgr.trend')} scope='period' hint={t('mgr.trendHint')}>
        <TrendBars
          labels={syn.trend.days.map((d) => dayMonth(d))}
          total={syn.trend.booked}
          part={syn.trend.attended}
          a11y={t('mgr.trend.a11y', { booked: nf(f.booked.value), attended: nf(f.attended.value), days })}
        />
      </Section>

      <Section title={t('mgr.funnel')} scope='period' hint={t('mgr.funnelHint')}>
        <BarRow label={t('mgr.funnel.recommended')} m={f.recommended} max={f.recommended.value} />
        <BarRow label={t('mgr.funnel.confirmed')} m={f.confirmed} max={f.recommended.value} />
        <BarRow label={t('mgr.funnel.booked')} m={f.booked} max={f.recommended.value} />
        <BarRow label={t('mgr.funnel.attended')} m={f.attended} max={f.recommended.value} tone="success" />
      </Section>

      <Section title={t('mgr.returning')} scope='period'>
        <View style={styles.tiles}>
          <Tile label={t('mgr.returning.patients')} m={data.returning.patients} />
          <Tile label={t('mgr.returning.returned')} m={data.returning.returned} tone="success" />
        </View>
        <Text style={font.small}>{t('mgr.returning.rate', { pct: data.returning.patients.value > 0 ? Math.round((100 * data.returning.returned.value) / data.returning.patients.value) : 0 })}</Text>
      </Section>

      <Section title={t('mgr.loss')} hint={t('mgr.loss.note')}>
        <Text style={{ ...font.large, fontVariant: ['tabular-nums'] }} accessibilityLabel={money(loss.value)}>{money(loss.value)}</Text>
        <BarRow label={t('mgr.loss.cancelled')} m={mk(loss.byReason.cancelled)} max={lossMax} format={money} tone="warning" />
        <BarRow label={t('mgr.loss.noShow')} m={mk(loss.byReason.noShow)} max={lossMax} format={money} tone="danger" />
        <BarRow label={t('mgr.loss.overdue')} m={mk(loss.byReason.overdue)} max={lossMax} format={money} tone="warning" />
      </Section>

      <Section title={t('mgr.quality')} scope='period'>
        <View style={styles.tiles}>
          <Tile label={t('mgr.quality.wait')} m={mk(q.avgWaitMin)} format={(v) => t('mgr.quality.waitUnit', { n: v })} />
          <Tile label={t('mgr.quality.onTime')} m={mk(q.onTimeStartPct)} tone="success" format={(v) => `${v}%`} />
          <Tile label={t('mgr.quality.rating')} m={mk(q.ratingAvg)} format={(v) => num(v, 1)} />
        </View>
        <Text style={font.small}>{t('mgr.quality.ratingCount', { n: nf(q.ratingCount) })}</Text>
      </Section>
    </>
  );
}

export function RoutesTab({ data, syn }: { data: ClinicIntelligence; syn: Syn }) {
  const { t, nf, money } = useFmt();
  const styles = useStyles();
  const l = data.lostVisits;
  const o = data.openSteps;
  const openMax = Math.max(1, o.overdueOver14.value, o.overdue.value, o.dueSoon.value, o.later.value, o.conditional.value);
  const svcMax = Math.max(1, ...syn.services.map((s) => s.bookings));
  return (
    <>
      <Section title={t('mgr.routes')} scope='period' hint={t('mgr.routesHint')}>
        {syn.routes.map((r) => (
          <View key={r.kind} style={styles.route}>
            <Text style={styles.routeTitle} accessibilityRole="header">{t(`mgr.route.${r.kind}` as Key)}</Text>
            {([['recommended', r.recommended, 'primary'], ['confirmed', r.confirmed, 'primary'], ['booked', r.booked, 'primary'], ['attended', r.attended, 'success']] as Array<[string, number, Tone]>).map(([k, v, tone]) => (
              <BarRow key={k} label={t(`mgr.funnel.${k}` as Key)} m={{ value: v, source: 'mock', scope: 'period' }} max={r.recommended} tone={tone} />
            ))}
          </View>
        ))}
      </Section>

      <Section title={t('mgr.lost')} scope='period' hint={t('mgr.lostHint')}>
        <View style={styles.tiles}>
          <Tile label={t('mgr.lost.cancelled')} m={l.cancelled} tone="warning" />
          <Tile label={t('mgr.lost.noShow')} m={l.noShow} tone="danger" />
          <Tile label={t('mgr.lost.recovered')} m={l.recovered} tone="success" />
        </View>
      </Section>

      <Section title={t('mgr.open')} scope='now' hint={t('mgr.openHint')}>
        <BarRow label={t('mgr.open.overdueOver14')} m={o.overdueOver14} max={openMax} tone="danger" />
        <BarRow label={t('mgr.open.overdue')} m={o.overdue} max={openMax} tone="warning" />
        <BarRow label={t('mgr.open.dueSoon')} m={o.dueSoon} max={openMax} />
        <BarRow label={t('mgr.open.later')} m={o.later} max={openMax} />
        <BarRow label={t('mgr.open.conditional')} m={o.conditional} max={openMax} />
      </Section>

      <Section title={t('mgr.potential')} badge={t('mgr.loss.badge')} scope='now'>
        <Text style={{ ...styles.big }} accessibilityLabel={money(data.potential.value)}>{money(data.potential.value)}</Text>
        <Text style={styles.small}>{t('mgr.potential.note', { n: data.potential.steps })}</Text>
      </Section>

      <Section title={t('mgr.svc')} scope='period' hint={t('mgr.svcHint')}>
        {syn.services.map((s) => (
          <View key={s.service} style={styles.svcRow} accessible accessibilityLabel={`${t(`mgr.svc.${s.service}` as Key)}: ${t('mgr.svc.bookings', { n: nf(s.bookings) })}, ${s.sharePct}%, ${s.trendPct > 0 ? '+' : ''}${s.trendPct}%`}>
            <BarRow label={`${t(`mgr.svc.${s.service}` as Key)} · ${s.sharePct}%`} m={{ value: s.bookings, source: 'mock', scope: 'period' }} max={svcMax} />
            <SvcTrend pct={s.trendPct} />
          </View>
        ))}
      </Section>
    </>
  );
}

function SvcTrend({ pct }: { pct: number }) {
  const { colors } = useTheme();
  if (pct === 0) return null;
  return <Text style={{ fontSize: 12, fontWeight: '600', color: pct > 0 ? colors.success : colors.warning }}>{pct > 0 ? '▲' : '▼'} {Math.abs(pct)}%</Text>;
}

export function ScheduleTab({ data, syn }: { data: ClinicIntelligence; syn: Syn }) {
  const { t, branch, weekday, fullDay, nf, num } = useFmt();
  const styles = useStyles();
  const hours = (v: number) => t('mgr.hours', { n: num(v) });
  const winTotal = syn.freeWindows.reduce((s, w) => s + w.windows, 0);
  return (
    <>
      <Section title={t('mgr.compare')} scope='period' hint={t('mgr.compareHint')}>
        {syn.branchCompare.map((b) => (
          <View key={b.branchId} style={styles.route}>
            <Text style={styles.routeTitle} accessibilityRole="header">{branch(b.branchId, b.name)}</Text>
            <View style={styles.tiles}>
              <Tile label={t('mgr.compare.booked')} m={{ value: b.booked, source: 'mock', scope: 'period' }} />
              <Tile label={t('mgr.compare.attendedPct')} m={{ value: b.attendedPct, source: 'mock', scope: 'period' }} tone="success" format={(v) => `${v}%`} />
              <Tile label={t('mgr.compare.lost')} m={{ value: b.lost, source: 'mock', scope: 'period' }} tone="warning" />
              <Tile label={t('mgr.compare.load')} m={{ value: b.loadPct, source: 'mock', scope: 'ahead' }} format={(v) => `${v}%`} />
              <Tile label={t('mgr.compare.free')} m={{ value: b.freeHours, source: 'mock', scope: 'ahead' }} tone="success" format={hours} />
            </View>
          </View>
        ))}
      </Section>

      <Section title={t('mgr.specialists')} scope='ahead' hint={t('mgr.specialistsHint')}>
        {syn.specialists.map((s) => (
          <View key={s.specialty} style={styles.svcRow}>
            <BarRow label={`${t(`mgr.spec.${s.specialty}` as Key)} · ${t('mgr.specialists.doctors', { n: s.doctors })}`} m={{ value: s.loadPct, source: 'mock', scope: 'ahead' }} max={100} suffix="%" tone={s.loadPct >= 85 ? 'warning' : 'primary'} />
          </View>
        ))}
      </Section>

      <Section title={t('mgr.free')} scope='ahead' hint={t('mgr.freeHint')}>
        <ColumnChart
          tone="success"
          items={syn.freeWindows.map((w) => ({ label: weekday(w.day), value: w.windows, a11y: t('mgr.free.a11y', { day: fullDay(w.day), n: w.windows }) }))}
        />
        <Text style={styles.small}>{t('mgr.free.total', { n: nf(winTotal) })}</Text>
      </Section>

      <Section title={t('mgr.schedule')} scope='ahead' hint={t('mgr.scheduleHint')}>
        {data.schedule.map((b) => (
          <View key={b.branchId} style={styles.route}>
            <Text style={styles.routeTitle} accessibilityRole="header">{branch(b.branchId, b.name)}</Text>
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

export function NexusTab({ syn }: { syn: Syn }) {
  const { t, nf } = useFmt();
  const { colors } = useTheme();
  const styles = useStyles();
  const n = syn.nexusEffect;
  const c = syn.care;
  const mk = (value: number) => ({ value, source: 'mock' as const, scope: 'period' as const });
  return (
    <>
      <Section title={t('mgr.nexus')} scope='period' hint={t('mgr.nexusHint')}>
        <View style={styles.tiles}>
          <View style={[styles.cohort, { borderColor: colors.primary }]} accessible accessibilityLabel={`${t('mgr.nexus.with')}: ${t('mgr.nexus.attended', { pct: n.withCare.attendedPct })}`}>
            <Text style={styles.small}>{t('mgr.nexus.with')}</Text>
            <Text style={[styles.big, { color: colors.primary }]}>{n.withCare.attendedPct}%</Text>
            <Text style={styles.small}>{t('mgr.nexus.patients', { n: nf(n.withCare.patients) })}</Text>
          </View>
          <View style={styles.cohort} accessible accessibilityLabel={`${t('mgr.nexus.without')}: ${t('mgr.nexus.attended', { pct: n.withoutCare.attendedPct })}`}>
            <Text style={styles.small}>{t('mgr.nexus.without')}</Text>
            <Text style={styles.big}>{n.withoutCare.attendedPct}%</Text>
            <Text style={styles.small}>{t('mgr.nexus.patients', { n: nf(n.withoutCare.patients) })}</Text>
          </View>
        </View>
        <Text style={[styles.h2, { color: colors.success }]}>{t('mgr.nexus.lift', { pp: n.liftPp })}</Text>
        <Text style={styles.small}>{t('mgr.nexus.recovered', { n: nf(n.recoveredVisits) })}</Text>
      </Section>

      <Section title={t('mgr.care')} scope='period'>
        <View style={styles.tiles}>
          <Tile label={t('mgr.care.reminders')} m={mk(c.remindersSent)} />
          <Tile label={t('mgr.care.toBooking')} m={mk(c.remindersToBooking)} tone="success" />
          <Tile label={t('mgr.care.days')} m={mk(c.avgDaysToBook)} />
          <Tile label={t('mgr.care.closed')} m={mk(c.closedStepsPct)} tone="success" format={(v) => `${v}%`} />
        </View>
      </Section>

      <PilotBlock />
    </>
  );
}

/** Что нужно от клиники для пилота. Показывается и в реальном режиме: полномочия подтверждает заказчик. */
export function PilotBlock() {
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <Section title={t('mgr.pilot')} hint={t('mgr.pilot.hint')}>
      {([1, 2, 3, 4, 5, 6] as const).map((i) => (
        <View key={i} style={styles.pilotRow}>
          <Text style={styles.pilotNum}>{i}</Text>
          <Text style={[styles.body, { flex: 1 }]}>{t(`mgr.pilot.${i}` as Key)}</Text>
        </View>
      ))}
    </Section>
  );
}

const useStyles = makeStyles(({ colors, font }) => StyleSheet.create({
  kpis: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  kpi: { flexGrow: 1, flexBasis: 150, gap: 2, backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.md, borderWidth: 1, borderColor: colors.border },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  route: { gap: space.sm, paddingTop: space.xs },
  routeTitle: { ...font.h2, color: colors.ink },
  svcRow: { gap: 2 },
  cohort: { flexGrow: 1, flexBasis: 140, gap: 2, backgroundColor: colors.bg, borderRadius: radius.md, padding: space.lg, borderWidth: 1, borderColor: colors.border },
  big: { ...font.large, fontVariant: ['tabular-nums'] },
  h2: font.h2,
  body: font.body,
  small: font.small,
  pilotRow: { flexDirection: 'row', gap: space.md, alignItems: 'flex-start' },
  pilotNum: { width: 28, height: 28, borderRadius: 14, textAlign: 'center', lineHeight: 28, backgroundColor: colors.tint, color: colors.ink, fontWeight: '700', overflow: 'hidden' },
}));
