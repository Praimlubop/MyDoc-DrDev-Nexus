/**
 * Трасса Nexus Orchestrator для врача: какие агенты отработали при разборе протокола, что сделал каждый,
 * какие проверки прошли и где нужно решение врача. Только реальные данные трассы из шлюза — никаких
 * анимаций «думания». Появление панели — лёгкое проявление, и только без «Уменьшения движения».
 * Пациенту трасса не показывается (шлюз её пациенту не отдаёт).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import type { NexusAgentId, NexusAgentRun, NexusDecision, NexusMethod, NexusOrchestratorDecision, NexusStepFlag, NexusTrace } from '../../../../contracts/api';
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
  if (run.decision === 'skipped') return run.id === 'semantic' && /не подключена/u.test(run.reason) ? t('nexus.sem.off') : run.reason;
  const line = t(`nexus.did.${run.id}` as Key, run.counts);
  return /\{\w+\}/.test(line) ? run.did : line;
}

type T = (k: Key, v?: Record<string, string | number>) => string;

/** Этапы графа: глубина агента = самый длинный путь от корня по зависимостям (after). */
function layers(agents: NexusAgentRun[]): NexusAgentRun[][] {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const depth = new Map<NexusAgentId, number>();
  const d = (a: NexusAgentRun): number => {
    const known = depth.get(a.id);
    if (known !== undefined) return known;
    const v = 1 + Math.max(-1, ...a.after.map((x) => (byId.has(x) ? d(byId.get(x)!) : -1)));
    depth.set(a.id, v);
    return v;
  };
  agents.forEach(d);
  const out: NexusAgentRun[][] = [];
  for (const a of agents) (out[depth.get(a.id)!] ??= []).push(a);
  return out.filter(Boolean);
}

/** Метки методов: что именно отработало. Нет поля (трасса старого шлюза) — метки не показываем. */
function MethodTags({ methods }: { methods?: NexusMethod[] }) {
  const { t } = useI18n();
  const styles = useStyles();
  const { colors } = useTheme();
  if (!methods) return null;
  if (!methods.length) return <Text style={styles.small}>{t('nexus.method.none')}</Text>;
  const tone: Record<NexusMethod, string> = { rules: colors.textMuted, memory: colors.primary, 'bge-m3': colors.ink, safety: colors.success };
  return (
    <View style={styles.tags}>
      {methods.map((m) => (
        <Text key={m} style={[styles.tag, { color: tone[m], borderColor: tone[m] }]}>
          {t(`nexus.method.${m}` as Key)}
        </Text>
      ))}
    </View>
  );
}

export function NexusTracePanel({ trace }: { trace: NexusTrace }) {
  const { t, locale } = useI18n();
  const { font } = useTheme();
  const styles = useStyles();
  const fade = useRef(new Animated.Value(0)).current;
  const [open, setOpen] = useState(true);
  const [picked, setPicked] = useState<NexusAgentId | null>(null);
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
  const rows = useMemo(() => layers(trace.agents), [trace.agents]);
  const decisions = trace.orchestrator?.decisions ?? [];
  const run = trace.agents.find((a) => a.id === picked) ?? null;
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
        <View style={styles.gap}>
          <Text style={styles.section}>{t('nexus.graph.title')}</Text>
          <Text style={styles.small}>{t('nexus.graph.hint')}</Text>
          <Text style={styles.small}>{t('nexus.graph.legend0')}</Text>
          {rows.map((layer, li) => (
            <View key={li}>
              {li > 0 ? <View style={styles.link} /> : null}
              <Text style={styles.layerLabel}>{t('nexus.graph.layer', { n: li + 1 })}</Text>
              <View style={styles.layer}>
                {layer.map((a) => (
                  <AgentNode key={a.id} run={a} selected={picked === a.id} onPress={() => setPicked(picked === a.id ? null : a.id)} />
                ))}
              </View>
            </View>
          ))}
          {run ? <AgentDetail run={run} trace={trace} onJump={setPicked} /> : null}
          <Text style={styles.section}>{t('nexus.orch.title')}</Text>
          {decisions.length ? (
            decisions.map((d, i) => <DecisionCard key={`${d.code}:${d.stepId ?? ''}:${i}`} d={d} t={t} locale={locale} flags={trace.flags} />)
          ) : (
            <Text style={styles.small}>{t('nexus.orch.none')}</Text>
          )}
          <Text style={styles.note}>{t('nexus.orch.note')}</Text>
          <Text style={styles.note}>{t('nexus.trace.note')}</Text>
        </View>
      ) : null}
    </Animated.View>
  );
}

function AgentNode({ run, selected, onPress }: { run: NexusAgentRun; selected: boolean; onPress: () => void }) {
  const { t } = useI18n();
  const styles = useStyles();
  const { colors } = useTheme();
  const color = useDecisionColor()(run.decision);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${run.title}, ${t(`nexus.agent.${run.id}` as Key)}: ${t(`nexus.decision.${run.decision}` as Key)}`}
      style={[styles.node, { borderColor: selected ? colors.primary : colors.border, backgroundColor: selected ? colors.tint : colors.surface }]}
    >
      <View style={[styles.dot, { borderColor: color }]}>
        <Text style={[styles.mark, { color }]}>{MARK[run.decision]}</Text>
      </View>
      <View style={styles.flex}>
        <Text style={styles.nodeTitle} numberOfLines={1}>{run.title.replace(' Agent', '')}</Text>
        <Text style={styles.small} numberOfLines={2}>{run.did || run.reason ? didLine(t, run) : t(`nexus.agent.${run.id}` as Key)}</Text>
      </View>
      {run.after.length ? <Text style={styles.small}>{'←'} {run.after.length}</Text> : null}
    </Pressable>
  );
}

function AgentDetail({ run, trace, onJump }: { run: NexusAgentRun; trace: NexusTrace; onJump: (id: NexusAgentId) => void }) {
  const { t, locale } = useI18n();
  const styles = useStyles();
  const color = useDecisionColor()(run.decision);
  const flags = trace.flags.filter((f) => f.agent === run.id);
  const decisions = (trace.orchestrator?.decisions ?? []).filter((d) => d.from.includes(run.id));
  return (
    <View style={[styles.detailBox, { borderColor: color }]}>
      <View style={styles.titleRow}>
        <Text style={styles.agent}>
          {run.title} <Text style={styles.role}>· {t(`nexus.agent.${run.id}` as Key)}</Text>
        </Text>
        <Text style={[styles.badge, { color }]}>{t(`nexus.decision.${run.decision}` as Key)}</Text>
      </View>
      <Text style={styles.small}>{t('nexus.method.label')}</Text>
      <MethodTags methods={run.methods} />
      {run.mode ? <Text style={styles.small}>{t(`nexus.mode.${run.mode}` as Key)}</Text> : null}
      {run.after.length ? (
        <View style={styles.tags}>
          <Text style={styles.small}>{t('nexus.graph.after')}:</Text>
          {run.after.map((id) => (
            <Pressable key={id} onPress={() => onJump(id)} accessibilityRole="button" hitSlop={4}>
              <Text style={[styles.tag, styles.tagLink]}>{'←'} {t(`nexus.agent.${id}` as Key)}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <Text style={styles.small}>
        {t('nexus.graph.input')}: {run.input}
      </Text>
      <Text style={styles.did}>
        {t('nexus.graph.output')}: {didLine(t, run)}
      </Text>
      <Text style={styles.small}>{t('nexus.graph.checks')}</Text>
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
      <Text style={styles.small}>{t('nexus.graph.flags')}</Text>
      {flags.length ? flags.map((f, i) => <FlagBlock key={`${f.stepId}:${i}`} f={f} showTitle />) : <Text style={styles.small}>{t('nexus.graph.noFlags')}</Text>}
      {decisions.length ? (
        <>
          <Text style={styles.small}>{t('nexus.graph.decisions')}</Text>
          {decisions.map((d, i) => <DecisionCard key={`${d.code}:${d.stepId ?? ''}:${i}`} d={d} t={t} locale={locale} flags={trace.flags} />)}
        </>
      ) : null}
    </View>
  );
}

/** Тексты решения: русский — как прислал шлюз (с названиями услуг); казахский — по коду решения. */
function decisionTexts(d: NexusOrchestratorDecision, t: T, locale: string, flags: NexusStepFlag[]) {
  if (locale !== 'kk') return { title: d.action, saw: d.saw, did: d.did, why: d.why };
  const p = `nexus.orch.${d.code}`;
  const step = { step: d.stepTitle ?? '' };
  let did = t(`${p}.did` as Key, step);
  if (d.code === 'review-safety') {
    const variants = flags.find((f) => f.agent === 'review' && f.stepId === d.stepId)?.variants?.filter((v) => v.safe !== undefined);
    if (variants?.length) did = t(variants.every((v) => v.safe) ? 'nexus.orch.review-safety.didAll' : 'nexus.orch.review-safety.didSome', step);
  }
  return { title: t(`${p}.title` as Key, step), saw: t(`${p}.saw` as Key, step), did, why: t(`${p}.why` as Key, step) };
}

function DecisionCard({ d, t, locale, flags }: { d: NexusOrchestratorDecision; t: T; locale: string; flags: NexusStepFlag[] }) {
  const styles = useStyles();
  const x = decisionTexts(d, t, locale, flags);
  return (
    <View style={styles.decision}>
      <Text style={styles.decisionTitle}>
        {x.title}
        {d.stepTitle ? ` · ${d.stepTitle}` : ''}
      </Text>
      <Text style={styles.flagText}>
        <Text style={styles.strong}>{t('nexus.orch.saw')}: </Text>
        {x.saw}
      </Text>
      <Text style={styles.flagText}>
        <Text style={styles.strong}>{t('nexus.orch.did')}: </Text>
        {x.did}
      </Text>
      <Text style={styles.flagText}>
        <Text style={styles.strong}>{t('nexus.orch.why')}: </Text>
        {x.why}
      </Text>
    </View>
  );
}

function FlagBlock({ f, showTitle = false }: { f: NexusStepFlag; showTitle?: boolean }) {
  const { t } = useI18n();
  const styles = useStyles();
  const color = useDecisionColor();
  return (
    <View style={styles.flag}>
      <Text style={[styles.small, { color: color(f.decision) }]}>
        {showTitle ? `${f.title} · ` : `${agentTitle(f.agent)} · ${t(`nexus.agent.${f.agent}` as Key)}`}
        {f.method ? ` · ${t(`nexus.method.${f.method}` as Key)}` : ''}
      </Text>
      <Text style={styles.flagText}>{f.reason}</Text>
      {f.route ? <Text style={styles.routed}>{t('nexus.route.doctor')}</Text> : null}
      {f.variants?.length ? (
        <View style={styles.variants}>
          {f.variants.map((v) => (
            <Text key={`${v.source}:${v.serviceId}`} style={[styles.variant, v.safe === false && styles.variantBad]}>
              {t(SOURCE_KEY[v.source])}: {v.serviceName}
              {v.score !== undefined ? ` (${v.score.toFixed(2)})` : ''}
              {v.safe === undefined ? '' : v.safe ? ` · ${t('nexus.safe')}` : ` · ${t('nexus.unsafe')}`}
            </Text>
          ))}
        </View>
      ) : null}
      {f.variants?.some((v) => v.safetyNote) ? (
        <Text style={styles.small}>{f.variants.filter((v) => v.safetyNote).map((v) => `${v.serviceName}: ${v.safetyNote}`).join(' ')}</Text>
      ) : null}
      {f.explain ? (
        <Text style={styles.small}>
          <Text style={styles.strong}>{t('nexus.explain')}: </Text>
          {f.explain}
        </Text>
      ) : null}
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
        <FlagBlock key={`${f.agent}:${i}`} f={f} />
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
    gap: { gap: space.sm },
    section: { fontSize: 13, fontWeight: '700', color: colors.text, marginTop: space.sm },
    layerLabel: { fontSize: 11, letterSpacing: 0.6, color: colors.textMuted, marginBottom: 4 },
    layer: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
    link: { width: 2, height: 10, backgroundColor: colors.border, marginLeft: 11, marginBottom: 4 },
    node: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1.5, borderRadius: radius.md, paddingVertical: space.sm, paddingHorizontal: space.md, minWidth: 150, flexGrow: 1, flexBasis: 150 },
    nodeTitle: { fontSize: 14, fontWeight: '700', color: colors.text },
    tags: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, alignItems: 'center' },
    tag: { fontSize: 11, fontWeight: '600', borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 1, overflow: 'hidden', borderColor: colors.border, color: colors.text },
    tagLink: { color: colors.primary, borderColor: colors.primary },
    detailBox: { borderWidth: 1.5, borderRadius: radius.md, padding: space.md, gap: space.xs, backgroundColor: colors.surface },
    decision: { borderLeftWidth: 3, borderLeftColor: colors.primary, paddingLeft: space.sm, gap: 2, paddingVertical: 2 },
    decisionTitle: { fontSize: 13, fontWeight: '700', color: colors.text },
    strong: { fontWeight: '700', color: colors.text },
    routed: { fontSize: 12, fontWeight: '700', color: colors.warning },
    variantBad: { borderColor: colors.danger, color: colors.danger },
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
