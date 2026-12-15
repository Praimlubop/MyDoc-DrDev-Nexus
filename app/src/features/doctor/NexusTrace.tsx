/**
 * Трасса Nexus Orchestrator для врача: какие агенты отработали при разборе протокола, что сделал каждый,
 * какие проверки прошли и где нужно решение врача. Только реальные данные трассы из шлюза — никаких
 * анимаций «думания». Появление панели — лёгкое проявление, и только без «Уменьшения движения».
 * Пациенту трасса не показывается (шлюз её пациенту не отдаёт).
 */
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import type { NexusAgentId, NexusAgentRun, NexusDecision, NexusStepFlag, NexusTrace } from '../../../../contracts/api';
import { useI18n } from '../../i18n';
import type { Key } from '../../i18n/ru';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

const MARK: Record<NexusDecision, string> = { passed: '✓', flagged_for_doctor: '!', blocked: '✕', skipped: '–' };

function useDecisionColor() {
  const { colors } = useTheme();
  return (d: NexusDecision) => (d === 'passed' ? colors.success : d === 'flagged_for_doctor' ? colors.warning : d === 'blocked' ? colors.danger : colors.textMuted);
}

/** Одна строка «что сделал»: локализованный шаблон по счётчикам; если агент пропущен или счётчиков нет — текст шлюза. */
function didLine(t: (k: Key, v?: Record<string, string | number>) => string, run: NexusAgentRun): string {
  if (run.decision === 'skipped') return run.reason;
  const line = t(`nexus.did.${run.id}` as Key, run.counts);
  return /\{\w+\}/.test(line) ? run.did : line;
}

export function NexusTracePanel({ trace }: { trace: NexusTrace }) {
  const { t } = useI18n();
  const { font } = useTheme();
  const styles = useStyles();
  const fade = useRef(new Animated.Value(0)).current;
  const [open, setOpen] = useState(true);
  // Появление: при «Уменьшении движения» — сразу, без анимации (как у панели «Маршрут отправлен»).
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => true)
      .then((reduce) => {
        if (!live) return;
        if (reduce) fade.setValue(1);
        else Animated.timing(fade, { toValue: 1, duration: 220, useNativeDriver: true }).start();
      });
    return () => {
      live = false;
      fade.setValue(1);
    };
  }, [fade]);

  const s = trace.summary;
  const summary = s.needsDoctor > 0 ? t('nexus.trace.summary', { agents: s.agents, n: s.needsDoctor }) : t('nexus.trace.summaryNone', { agents: s.agents });
  return (
    <Animated.View style={[styles.box, { opacity: fade }]} accessibilityLabel={`${t('nexus.trace.title')}. ${summary}`}>
      <Pressable onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.head} hitSlop={6}>
        <View style={styles.flex}>
          <Text style={styles.kicker}>NEXUS ORCHESTRATOR</Text>
          <Text style={font.h2}>{t('nexus.trace.title')}</Text>
          <Text style={[styles.summary, s.needsDoctor > 0 && styles.summaryWarn]}>
            {summary} · {t('nexus.trace.time', { ms: Math.round(trace.totalMs) })}
          </Text>
          {s.disagreements > 0 ? <Text style={styles.small}>{t('nexus.trace.disagreements', { n: s.disagreements })}</Text> : null}
        </View>
        <Text style={styles.chevron}>{open ? '⌃' : '⌄'}</Text>
      </Pressable>
      {open ? (
        <View>
          {trace.agents.map((run, i) => (
            <AgentRow key={run.id} run={run} last={i === trace.agents.length - 1} />
          ))}
          <Text style={styles.note}>{t('nexus.trace.note')}</Text>
        </View>
      ) : null}
    </Animated.View>
  );
}

function AgentRow({ run, last }: { run: NexusAgentRun; last: boolean }) {
  const { t } = useI18n();
  const styles = useStyles();
  const color = useDecisionColor()(run.decision);
  const [open, setOpen] = useState(false);
  const failed = run.checks.filter((c) => !c.ok).length;
  return (
    <View style={styles.row}>
      {/* Линия графа: агенты выполняются по порядку, каждый видит результаты предыдущих. */}
      <View style={styles.rail}>
        <View style={[styles.dot, { borderColor: color }]}>
          <Text style={[styles.mark, { color }]}>{MARK[run.decision]}</Text>
        </View>
        {!last ? <View style={styles.line} /> : null}
      </View>
      <Pressable
        style={styles.body}
        onPress={() => setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${run.title}, ${t(`nexus.agent.${run.id}` as Key)}: ${t(`nexus.decision.${run.decision}` as Key)}. ${didLine(t, run)}`}
      >
        <View style={styles.titleRow}>
          <Text style={styles.agent}>
            {run.title} <Text style={styles.role}>· {t(`nexus.agent.${run.id}` as Key)}</Text>
          </Text>
          <Text style={[styles.badge, { color }]}>{t(`nexus.decision.${run.decision}` as Key)}</Text>
        </View>
        <Text style={styles.did} numberOfLines={open ? undefined : 2}>
          {didLine(t, run)}
        </Text>
        {open ? (
          <View style={styles.detail}>
            <Text style={styles.small}>
              {t('nexus.trace.input')}: {run.input}
            </Text>
            {run.checks.map((c) => (
              <View key={c.label} style={styles.check}>
                <Text style={[styles.checkMark, { color: c.ok ? styles.ok.color : styles.warn.color }]}>{c.ok ? '✓' : '!'}</Text>
                <Text style={[styles.checkText, !c.ok && styles.warn]}>
                  {c.label}
                  {c.note ? ` — ${c.note}` : ''}
                </Text>
              </View>
            ))}
            <Text style={styles.small}>
              {t('nexus.trace.reason')}: {run.reason} · {run.ms} {t('nexus.trace.ms')}
            </Text>
          </View>
        ) : failed > 0 ? (
          <Text style={styles.warnSmall}>{t('nexus.trace.failedChecks', { n: failed })}</Text>
        ) : null}
      </Pressable>
    </View>
  );
}

const SOURCE_KEY: Record<NonNullable<NexusStepFlag['variants']>[number]['source'], Key> = {
  rules: 'nexus.src.rules',
  memory: 'nexus.src.memory',
  semantic: 'nexus.src.semantic',
  proposal: 'nexus.src.proposal',
};

/** «Почему нужно ваше решение» на карточке шага: агент, причина и мнения методов. Выбор не меняется. */
export function NexusStepNote({ flags, compact = false }: { flags: NexusStepFlag[]; compact?: boolean }) {
  const { t } = useI18n();
  const styles = useStyles();
  const color = useDecisionColor();
  if (!flags.length) return null;
  const blocked = flags.some((f) => f.decision === 'blocked');
  if (compact) {
    return (
      <Text style={[styles.warnSmall, blocked && styles.danger]} numberOfLines={1}>
        {t('nexus.why')}: {flags.map((f) => t(`nexus.agent.${f.agent}` as Key)).filter((x, i, a) => a.indexOf(x) === i).join(', ')}
      </Text>
    );
  }
  return (
    <View style={[styles.stepNote, { borderLeftColor: blocked ? styles.danger.color : styles.warn.color }]} accessibilityRole="alert">
      <Text style={styles.stepNoteTitle}>{t('nexus.why')}</Text>
      {flags.map((f, i) => (
        <View key={`${f.agent}:${i}`} style={styles.flag}>
          <Text style={[styles.small, { color: color(f.decision) }]}>
            {agentTitle(f.agent)} · {t(`nexus.agent.${f.agent}` as Key)}
          </Text>
          <Text style={styles.flagText}>{f.reason}</Text>
          {f.variants?.length ? (
            <View style={styles.variants}>
              {f.variants.map((v) => (
                <Text key={`${v.source}:${v.serviceId}`} style={styles.variant}>
                  {t(SOURCE_KEY[v.source])}: {v.serviceName}
                  {v.score !== undefined ? ` (${v.score.toFixed(2)})` : ''}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

const TITLES: Record<NexusAgentId, string> = {
  protocol: 'Protocol Agent',
  rules: 'Rules Agent',
  memory: 'Memory Agent',
  semantic: 'Semantic Agent',
  review: 'Review Agent',
  safety: 'Safety Agent',
  continuity: 'Continuity Agent',
  scheduling: 'Scheduling Agent',
  quality: 'Quality Agent',
};
const agentTitle = (id: NexusAgentId) => TITLES[id];

const useStyles = makeStyles(({ colors }) =>
  StyleSheet.create({
    flex: { flex: 1 },
    box: { borderRadius: radius.md, padding: space.md, gap: space.sm, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border },
    head: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
    kicker: { fontSize: 11, fontWeight: '700', letterSpacing: 1, color: colors.primary },
    summary: { fontSize: 14, fontWeight: '600', color: colors.text, marginTop: 2 },
    summaryWarn: { color: colors.warning },
    chevron: { fontSize: 18, color: colors.textMuted, paddingHorizontal: 4, lineHeight: 22 },
    row: { flexDirection: 'row', gap: space.sm },
    rail: { width: 22, alignItems: 'center' },
    dot: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
    mark: { fontSize: 12, fontWeight: '800', lineHeight: 14 },
    line: { flex: 1, width: 2, backgroundColor: colors.border, marginVertical: 2 },
    body: { flex: 1, paddingBottom: space.md, gap: 2 },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
    agent: { flex: 1, fontSize: 14, fontWeight: '700', color: colors.text },
    role: { fontWeight: '400', color: colors.textMuted },
    badge: { fontSize: 12, fontWeight: '700' },
    did: { fontSize: 13, color: colors.text },
    detail: { gap: 4, marginTop: 4 },
    check: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
    checkMark: { fontSize: 13, width: 12, fontWeight: '700' },
    checkText: { flex: 1, fontSize: 13, color: colors.textMuted },
    small: { fontSize: 12, color: colors.textMuted },
    note: { fontSize: 12, color: colors.textMuted, fontStyle: 'italic' },
    ok: { color: colors.success },
    warn: { color: colors.warning },
    danger: { color: colors.danger },
    warnSmall: { fontSize: 12, color: colors.warning },
    stepNote: { borderLeftWidth: 3, paddingLeft: space.sm, gap: space.xs, paddingVertical: 2 },
    stepNoteTitle: { fontSize: 13, fontWeight: '700', color: colors.text },
    flag: { gap: 2 },
    flagText: { fontSize: 13, color: colors.text },
    variants: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
    variant: { fontSize: 12, color: colors.text, backgroundColor: colors.surface, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 2, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  }),
);
