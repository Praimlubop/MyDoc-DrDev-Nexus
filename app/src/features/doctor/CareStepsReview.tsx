/**
 * «Шаги для пациента» после подписи протокола (инновация «Ни одного потерянного визита»).
 * Шлюз разбирает рекомендации и предлагает шаги с цитатой, услугой из прайса и сроком.
 * Пациент увидит только то, что врач отметил и отправил: без решения врача шаг не публикуется.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n, type Locale } from '../../i18n';
import { dayMonthL, pluralForm } from '../../i18n/dates';
import type { Key } from '../../i18n/ru';
import { AccessibilityInfo, ActivityIndicator, Alert, Animated, Easing, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { CareStep, CareStepKind, ISODate, NexusStepFlag, Protocol, SkippedFragment } from '../../../../contracts/api';
import { type StepDecision, useAddStep, useBranchServices, useConfirmSteps, useNexusTrace, useProtocolSteps, useServiceSearch, useSkippedFragments, useSuggestSteps } from '../../api/doctor';
import { Glyph, NexusStepNote, NexusTracePanel } from './NexusTrace';
import { addDays } from '../../ui/format';
import { SourceBadge } from '../../ui/SourceBadge';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

type TFn = (key: Key, vars?: Record<string, string | number>) => string;

const KIND: Record<CareStepKind, Key> = {
  follow_up: 'review.kind.follow_up',
  diagnostic: 'review.kind.diagnostic',
  lab: 'review.kind.lab',
  specialist: 'review.kind.specialist',
};

const METHOD: Record<string, Key> = {
  exact: 'review.method.exact',
  rules: 'review.method.rules',
  fuzzy: 'review.method.fuzzy',
  ai: 'review.method.ai',
  learned: 'review.method.learned',
};

/**
 * Nexus Explain: какие проверки совместимости прошла услуга. Свёрнуто в одну строку «Почему эта услуга»,
 * чтобы не загромождать карточку. Только факты проверок — без процентов уверенности.
 */
function Explain({ checks }: { checks: Array<{ label: string; ok: boolean; note?: string }> }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const styles = useStyles();
  const failed = checks.filter((c) => !c.ok).length;
  return (
    <View style={styles.explain}>
      <Pressable onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={6}>
        <Text style={[styles.explainToggle, failed > 0 && styles.warnSmall]}>
          {failed > 0 ? t('review.explainFail', { n: failed }) : t('review.explainOk', { n: checks.length })} {open ? '⌃' : '⌄'}
        </Text>
      </Pressable>
      {open
        ? checks.map((c) => (
            <View key={c.label} style={styles.explainRow}>
              <View style={styles.explainMark}><Glyph kind={c.ok ? 'check' : 'warn'} color={c.ok ? styles.explainOk.color : styles.warnSmall.color} size={12} /></View>
              <Text style={[styles.explainText, !c.ok && styles.warnSmall]}>
                {c.label}
                {c.note ? ` — ${c.note}` : ''}
              </Text>
            </View>
          ))
        : null}
    </View>
  );
}

/** Быстрые сроки от даты протокола: на телефоне удобнее, чем календарь. */
const QUICK_DUE: { label: Key; days: number | null }[] = [
  { label: 'review.due.2w', days: 14 },
  { label: 'review.due.1m', days: 30 },
  { label: 'review.due.3m', days: 91 },
  { label: 'review.due.6m', days: 182 },
  { label: 'review.due.1y', days: 365 },
  { label: 'review.due.none', days: null },
];

interface Draft {
  include: boolean;
  title: string;
  serviceId: number | null;
  serviceName: string | null;
  dueFrom: ISODate | null;
  dueTo: ISODate | null;
  dueEdited: boolean;
  /** Шаг остаётся условным. Снять условие — только явное решение врача. */
  conditional: boolean;
  /** Врач явно подтвердил услугу, несовместимую с рекомендацией: текст предупреждения. */
  warning?: string;
}

/** Явное подтверждение несовместимой услуги: без него шлюз выбор не примет (409). */
function confirmIncompatible(t: TFn, service: string, why: string, yes: () => void) {
  const text = t('review.incompat.text', { service, why });
  if (Platform.OS === 'web') {
    if (globalThis.confirm?.(`${text}\n\n${t('review.incompat.confirm')}`)) yes();
    return;
  }
  Alert.alert(t('review.incompat.title'), text, [
    { text: t('common.cancel'), style: 'cancel' },
    { text: t('review.incompat.yes'), style: 'destructive', onPress: yes },
  ]);
}

/**
 * Группа шага считается по предложению Nexus, а не по черновику врача: карточка не прыгает между группами, пока врач её правит.
 * «Нужно решение» — нет услуги, несколько вариантов или подбор по смыслу/приблизительный. «При условии» — шаг с условием.
 */
type Group = 'decide' | 'ready' | 'cond';
const GROUPS: Array<{ key: Group; title: Key; hint: Key }> = [
  { key: 'decide', title: 'review.decide.title', hint: 'review.decide.hint' },
  { key: 'ready', title: 'review.ready.title', hint: 'review.ready.hint' },
  { key: 'cond', title: 'review.cond.title', hint: 'review.cond.hint' },
]
export function groupOf(s: CareStep): Group {
  if (!s.match || s.match.method === 'ai' || s.match.method === 'fuzzy') return 'decide';
  if (s.condition) return 'cond';
  return 'ready';
}

function draftOf(s: CareStep): Draft {
  return {
    include: true,
    title: s.title,
    serviceId: s.match?.serviceId ?? null,
    serviceName: s.match?.serviceName ?? null,
    dueFrom: s.dueFrom,
    dueTo: s.dueTo,
    dueEdited: false,
    conditional: !!s.condition,
  };
}

export function dueText(t: TFn, locale: Locale, from: ISODate | null, to: ISODate | null): string {
  const d = (iso: ISODate) => dayMonthL(iso, locale);
  if (from && to) return from === to ? t('review.dueUntil', { date: d(to) }) : t('review.dueRange', { from: d(from), to: d(to) });
  if (to) return t('review.dueUntil', { date: d(to) });
  if (from) return t('review.dueSince', { date: d(from) });
  return t('review.dueUnset');
}

export function CareStepsReview({ protocol }: { protocol: Protocol }) {
  const { t, errorText } = useI18n();
  const { colors, font } = useTheme();
  const styles = useStyles();
  const steps = useProtocolSteps(protocol.id);
  const suggest = useSuggestSteps(protocol.id);
  // Трасса агентов Nexus последнего разбора: только врачу, только пока есть неразобранные шаги.
  const trace = useNexusTrace(protocol.id).data ?? null;
  const confirm = useConfirmSteps(protocol.id, protocol.branchId);
  const asked = useRef(false);
  // Только правки врача; шаг без правок берёт черновик из предложения (draftOf).
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [sent, setSent] = useState<number | null>(null);

  const list = useMemo(() => steps.data?.data ?? [], [steps.data]);
  const pending = useMemo(() => list.filter((s) => s.status === 'suggested'), [list]);
  const decided = useMemo(() => list.filter((s) => s.status !== 'suggested'), [list]);

  // Первый вход после подписи: разбираем рекомендации один раз.
  useEffect(() => {
    if (asked.current || steps.isPending || steps.isError || list.length > 0) return;
    asked.current = true;
    suggest.mutate();
  }, [steps.isPending, steps.isError, list.length, suggest]);

  const update = (s: CareStep, patch: Partial<Draft>) =>
    setDrafts((old) => ({ ...old, [s.id]: { ...(old[s.id] ?? draftOf(s)), ...patch } }));

  const send = () => {
    const decisions: StepDecision[] = pending.map((s) => {
      const d = drafts[s.id] ?? draftOf(s);
      if (!d.include) return { id: s.id, status: 'dismissed' };
      const out: StepDecision = { id: s.id, status: 'confirmed' };
      const title = d.title.trim();
      if (title && title !== s.title) out.title = title;
      if (d.serviceId !== (s.match?.serviceId ?? null)) {
        out.serviceId = d.serviceId;
        if (d.warning) out.acknowledgeIncompatible = true;
      }
      if (d.dueEdited) {
        out.dueFrom = d.dueFrom;
        out.dueTo = d.dueTo;
      }
      if (s.condition && !d.conditional) out.condition = null;
      return out;
    });
    const n = decisions.filter((d) => d.status === 'confirmed').length;
    confirm.mutate(decisions, { onSuccess: () => setSent(n) });
  };

  if (steps.isPending || (suggest.isPending && list.length === 0)) {
    return (
      <View style={styles.box}>
        <Header />
        <View style={styles.row}>
          <ActivityIndicator color={colors.primary} />
          <Text style={font.small}>{t('review.loading')}</Text>
        </View>
      </View>
    );
  }
  const loadError = steps.error ?? suggest.error;
  if (loadError) {
    return (
      <View style={styles.box}>
        <Header />
        <Text style={styles.error}>{errorText(loadError, t('review.loadFail'))}</Text>
        <Pressable onPress={() => (steps.isError ? steps.refetch() : suggest.mutate())} accessibilityRole="button">
          <Text style={styles.link}>{t('common.retry')}</Text>
        </Pressable>
      </View>
    );
  }
  if (list.length === 0) {
    return (
      <View style={styles.box}>
        <Header />
        <Text style={font.body}>{t('review.emptyMain')}</Text>
        <Text style={font.small}>{t('review.emptyNote')}</Text>
        <Skipped protocolId={protocol.id} />
        <AddStep protocol={protocol} />
      </View>
    );
  }

  const included = pending.filter((s) => drafts[s.id]?.include ?? true).length;
  const sendError = confirm.error ? errorText(confirm.error, t('review.sendFail')) : '';

  return (
    <View style={styles.box}>
      <Header />
      {pending.length > 0 ? (
        <View style={styles.summary} accessibilityRole="summary">
          {GROUPS.map((g) => {
            const n = pending.filter((s) => groupOf(s) === g.key).length;
            return (
              <View key={g.key} style={[styles.stat, g.key === 'decide' && n > 0 && styles.statWarn]}>
                <Text style={[styles.statNum, g.key === 'decide' && n > 0 && styles.statNumWarn]}>{n}</Text>
                <Text style={styles.statLabel}>{t(g.title)}</Text>
              </View>
            );
          })}
        </View>
      ) : null}
      {trace && pending.length > 0 ? <NexusTracePanel trace={trace} /> : null}
      {sent !== null && pending.length === 0 ? <SentPanel count={sent} steps={decided.filter((s) => s.status !== 'dismissed')} /> : null}

      {GROUPS.map((g) => {
        const inGroup = pending.filter((s) => groupOf(s) === g.key);
        if (!inGroup.length) return null;
        return (
          <View key={g.key} style={styles.group}>
            <View style={styles.groupHead}>
              <View style={[styles.groupDot, g.key === 'decide' ? styles.dotWarn : g.key === 'cond' ? styles.dotCond : styles.dotOk]} />
              <Text style={styles.groupTitle} accessibilityRole="header">{t(g.title)}</Text>
              <Text style={styles.groupHint} numberOfLines={1}>{t(g.hint)}</Text>
            </View>
            {inGroup.map((s) => (
              <StepEditor key={s.id} step={s} group={g.key} flags={trace?.flags.filter((f) => f.stepId === s.id) ?? NO_FLAGS} draft={drafts[s.id] ?? draftOf(s)} protocolDate={new Date(Date.parse(protocol.createdAt) + 5 * 3600_000).toISOString().slice(0, 10)} onChange={(p) => update(s, p)} />
            ))}
          </View>
        );
      })}

      {decided.length > 0 && !(sent !== null && pending.length === 0) ? (
        <View style={styles.decided}>
          {pending.length > 0 ? <Text style={styles.subTitle}>{t('review.alreadyDecided')}</Text> : null}
          {decided.map((s) => (
            <View key={s.id} style={styles.decidedRow}>
              <Text style={[font.body, styles.flex, s.status === 'dismissed' && styles.struck]}>{s.title}</Text>
              <Text style={[styles.pill, s.status === 'dismissed' ? styles.pillMuted : styles.pillOk]}>
                {s.status === 'dismissed' ? t('review.dismissed') : t('review.atPatient')}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <Skipped protocolId={protocol.id} />

      <AddStep protocol={protocol} />

      {pending.length > 0 ? (
        <View style={styles.footer}>
          {sendError ? <Text style={styles.error}>{sendError}</Text> : null}
          <Text style={styles.footHint}>{t('review.footer')}</Text>
          <Pressable style={[styles.primary, confirm.isPending && styles.dim]} onPress={send} disabled={confirm.isPending} accessibilityRole="button">
            {confirm.isPending ? (
              <ActivityIndicator color={colors.primaryText} />
            ) : (
              <Text style={styles.primaryText}>{included > 0 ? t('review.send', { n: included, total: pending.length }) : t('review.dismissAll')}</Text>
            )}
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/** Экран успешной отправки: что именно ушло пациенту и что будет дальше. Анимация — только без «Уменьшения движения». */
function SentPanel({ count, steps }: { count: number; steps: CareStep[] }) {
  const { t, locale } = useI18n();
  const { font } = useTheme();
  const styles = useStyles();
  const scale = useRef(new Animated.Value(0.6)).current;
  const fade = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((reduce) => {
        if (!live) return;
        if (reduce) {
          scale.setValue(1);
          fade.setValue(1);
          return;
        }
        Animated.parallel([
          Animated.spring(scale, { toValue: 1, friction: 5, tension: 120, useNativeDriver: true }),
          Animated.timing(fade, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
        ]).start();
      });
    return () => {
      live = false;
    };
  }, [scale, fade]);
  if (count === 0) {
    return (
      <View style={styles.sent} accessibilityLiveRegion="polite">
        <Text style={styles.sentTitle}>{t('review.sentNoneTitle')}</Text>
        <Text style={font.small}>{t('review.sentNoneText')}</Text>
      </View>
    );
  }
  return (
    <Animated.View style={[styles.sent, { opacity: fade }]} accessibilityLiveRegion="polite" accessibilityLabel={t('review.sentA11y', { n: count })}>
      <View style={styles.sentHead}>
        <Animated.View style={[styles.sentMark, { transform: [{ scale }] }]}>
          <Text style={styles.sentMarkText}>✓</Text>
        </Animated.View>
        <View style={styles.flex}>
          <Text style={styles.sentTitle}>{t('review.sent')}</Text>
          <Text style={font.small}>{t(`review.sentCount.${pluralForm(count)}`, { n: count })}</Text>
        </View>
      </View>
      <View style={styles.sentList}>
        {steps.map((s) => (
          <View key={s.id} style={styles.sentRow}>
            <Text style={styles.sentDot}>•</Text>
            <View style={styles.flex}>
              <Text style={font.body}>{s.title}</Text>
              <Text style={styles.sentDue}>{s.condition ? t('review.ifCondition') : s.dueTo ? t('review.dueUntil', { date: dayMonthL(s.dueTo, locale) }) : t('review.dueClinic')}</Text>
            </View>
          </View>
        ))}
      </View>
      <Text style={styles.sentNext}>{t('review.sentNext')}</Text>
    </Animated.View>
  );
}

/** Врач добавляет шаг, который разбор не нашёл. Шаг попадает в список и уходит пациенту вместе с остальными. */
function AddStep({ protocol }: { protocol: Protocol }) {
  const { t, errorText } = useI18n();
  const { colors, font } = useTheme();
  const styles = useStyles();
  const add = useAddStep(protocol.id);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<CareStepKind>('diagnostic');
  const [service, setService] = useState<{ id: number; name: string } | null>(null);
  const [dueTo, setDueTo] = useState<ISODate | null>(null);
  const [q, setQ] = useState('');
  const services = useBranchServices(protocol.branchId, open);
  const base = new Date(Date.parse(protocol.createdAt) + 5 * 3600_000).toISOString().slice(0, 10);
  const options = (services.data?.data.services ?? [])
    .filter((x) => x.online !== false && q.trim().length > 0 && x.name.toLowerCase().includes(q.trim().toLowerCase()))
    .slice(0, 6);
  const reset = () => {
    setTitle('');
    setService(null);
    setDueTo(null);
    setQ('');
    setOpen(false);
  };
  if (!open) {
    return (
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" hitSlop={6}>
        <Text style={styles.link}>{t('review.addLink')}</Text>
      </Pressable>
    );
  }
  const error = add.error ? errorText(add.error, t('review.addFail')) : '';
  return (
    <View style={styles.step}>
      <Text style={styles.subTitle}>{t('review.newStep')}</Text>
      <TextInput value={title} onChangeText={setTitle} placeholder={t('review.titlePlaceholder')} placeholderTextColor={colors.textMuted} maxLength={120} style={styles.input} accessibilityLabel={t('review.titleA11y')} />
      <View style={styles.chips}>
        {(Object.keys(KIND) as CareStepKind[]).map((k) => (
          <Pressable key={k} onPress={() => setKind(k)} style={[styles.chip, kind === k && styles.chipOn]} accessibilityRole="radio" accessibilityState={{ checked: kind === k }}>
            <Text style={[styles.chipText, kind === k && styles.chipTextOn]}>{t(KIND[k])}</Text>
          </Pressable>
        ))}
      </View>
      {service ? (
        <View style={styles.line}>
          <Text style={styles.label}>{t('review.service')}</Text>
          <Text style={[font.body, styles.flex]}>{service.name}</Text>
          <Pressable onPress={() => setService(null)} accessibilityRole="button" hitSlop={6}>
            <Text style={styles.link}>{t('review.remove')}</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <TextInput value={q} onChangeText={setQ} placeholder={t('review.servicePlaceholder')} placeholderTextColor={colors.textMuted} style={styles.input} accessibilityLabel={t('review.searchServiceA11y')} />
          {options.map((x) => (
            <Pressable key={x.id} style={styles.option} onPress={() => { setService({ id: x.id, name: x.name }); if (!title.trim()) setTitle(x.name); }} accessibilityRole="button">
              <Text style={font.body}>{x.name}</Text>
            </Pressable>
          ))}
        </>
      )}
      <View style={styles.chips}>
        {QUICK_DUE.map((o) => {
          const v = o.days === null ? null : addDays(base, o.days);
          const on = dueTo === v;
          return (
            <Pressable key={o.label} onPress={() => setDueTo(v)} style={[styles.chip, on && styles.chipOn]} accessibilityRole="radio" accessibilityState={{ checked: on }}>
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{t(o.label)}</Text>
            </Pressable>
          );
        })}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.actions}>
        <Pressable
          onPress={() => add.mutate({ title: title.trim(), kind, serviceId: service?.id ?? null, dueTo }, { onSuccess: reset })}
          disabled={!title.trim() || add.isPending}
          accessibilityRole="button"
          hitSlop={6}
        >
          <Text style={[styles.link, (!title.trim() || add.isPending) && styles.dim]}>{add.isPending ? t('review.adding') : t('review.add')}</Text>
        </Pressable>
        <Pressable onPress={reset} accessibilityRole="button" hitSlop={6}>
          <Text style={styles.cancel}>{t('common.cancel')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const SKIP_LABEL: Record<SkippedFragment['status'], Key> = {
  cancelled: 'review.skip.cancelled',
  completed: 'review.skip.completed',
  historical: 'review.skip.historical',
  negated: 'review.skip.negated',
  refused: 'review.skip.refused',
  mention: 'review.skip.mention',
  optional: 'review.skip.optional',
  finding: 'review.skip.finding',
  elsewhere: 'review.skip.elsewhere',
  safety_net: 'review.skip.safety_net',
  self_care: 'review.skip.self_care',
};

/**
 * Что разбор прочитал, но не сделал шагом. Врач видит, что ничего не потерялось молча:
 * у каждой строки — цитата и причина. Не согласен — добавляет шаг вручную ниже.
 */
function Skipped({ protocolId }: { protocolId: string }) {
  const { t } = useI18n();
  const { colors, font } = useTheme();
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const q = useSkippedFragments(protocolId, open);
  const list = q.data?.data ?? [];
  return (
    <View style={styles.skipped}>
      <Pressable onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={6}>
        <Text style={styles.link}>{open ? t('review.skipHide') : t('review.skipShow')}</Text>
      </Pressable>
      {open && q.isPending ? <ActivityIndicator color={colors.primary} /> : null}
      {open && q.isError ? <Text style={styles.error}>{t('review.skipLoadFail')}</Text> : null}
      {open && q.isSuccess && list.length === 0 ? <Text style={font.small}>{t('review.skipNone')}</Text> : null}
      {open
        ? list.map((f, i) => (
            <View key={`${i}:${f.quote}`} style={styles.skipRow}>
              <Text style={[styles.pill, styles.pillMuted, styles.skipPill]}>{t(SKIP_LABEL[f.status])}</Text>
              <View style={styles.flex}>
                <Text style={styles.quote}>«{f.quote}»</Text>
                <Text style={font.small}>{f.reason}</Text>
              </View>
            </View>
          ))
        : null}
    </View>
  );
}

function Header() {
  const { t } = useI18n();
  const { font } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.header}>
      <Text style={[font.h2, styles.flex]}>{t('review.header')}</Text>
      <SourceBadge source="local" />
    </View>
  );
}

const NO_FLAGS: NexusStepFlag[] = [];

function StepEditor({ step, group, flags, draft, protocolDate, onChange }: { step: CareStep; group: Group; flags: NexusStepFlag[]; draft: Draft; protocolDate: ISODate; onChange: (p: Partial<Draft>) => void }) {
  const { t, locale } = useI18n();
  const { colors, font } = useTheme();
  const styles = useStyles();
  // Спорные шаги раскрыты сразу; готовые — одной строкой, подробности по нажатию.
  const [open, setOpen] = useState(group === 'decide');
  const [editTitle, setEditTitle] = useState(false);
  const [pickService, setPickService] = useState(false);
  const [editDue, setEditDue] = useState(false);
  const [q, setQ] = useState('');
  const services = useBranchServices(step.branchId, pickService);
  // От двух букв ищет шлюз: по смыслу и словам (на тестовом стенде) или только по словам; несовместимые с рекомендацией — в конце с причиной.
  // Запрос уходит через 300 мс после последней буквы, а не на каждую.
  const [typed, setTyped] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setTyped(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  const search = useServiceSearch(step.branchId, typed, step.quote === 'Добавлено врачом' ? null : step.id, pickService);
  const searching = typed.trim().length >= 2;
  const local = (services.data?.data.services ?? [])
    .filter((x) => x.online !== false)
    .filter((x) => !q.trim() || x.name.toLowerCase().includes(q.trim().toLowerCase()))
    .slice(0, 12)
    .map((x) => ({ serviceId: x.id, serviceName: x.name, incompatible: undefined as string | undefined }));
  const found = search.data?.data;
  const options = searching && found ? found.items : local;
  const changedService = draft.serviceId !== (step.match?.serviceId ?? null);
  const off = !draft.include;

  return (
    <View style={[styles.step, off && styles.stepOff]}>
      <View style={styles.stepTop}>
        <Pressable
          onPress={() => onChange({ include: !draft.include })}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: draft.include }}
          accessibilityLabel={t('review.sendA11y', { title: draft.title })}
          hitSlop={10}
        >
          <View style={[styles.check, draft.include && styles.checkOn]}>{draft.include ? <Glyph kind='check' color={styles.checkMark.color} size={14} /> : null}</View>
        </Pressable>
        <Pressable style={styles.flex} onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityHint={t('review.expandHint')}>
          <Text style={[styles.title, off && styles.struck]}>{draft.title}</Text>
          <Text style={[styles.meta, !draft.serviceId && styles.metaWarn]} numberOfLines={1}>
            {step.condition && draft.conditional ? t('review.ifCondition') : dueText(t, locale, draft.dueFrom, draft.dueTo)} · {draft.serviceId ? draft.serviceName : t('review.noService')}
          </Text>
          {draft.warning ? <Text style={styles.warnSmall} numberOfLines={1}>{t('review.againstWarning')}</Text> : null}
          {!open && flags.length ? <NexusStepNote flags={flags} compact /> : null}
        </Pressable>
        <Pressable onPress={() => setOpen((v) => !v)} hitSlop={10} accessibilityLabel={open ? t('review.collapse') : t('review.more')}>
          <Text style={styles.chevron}>{open ? '⌃' : '⌄'}</Text>
        </Pressable>
      </View>

      {open ? (<>
      <NexusStepNote flags={flags} />
      <Text style={styles.quote}>{step.quote === 'Добавлено врачом' ? t('review.addedManual') : t('review.fromProtocol', { quote: step.quote })}</Text>
      {step.condition ? (
        <View style={styles.condBox}>
          <Text style={styles.condition}>
            {draft.conditional
              ? t('review.condText', { cond: step.condition })
              : t('review.condLifted', { cond: step.condition })}
          </Text>
          {!off ? (
            <Pressable onPress={() => onChange({ conditional: !draft.conditional })} accessibilityRole="button" hitSlop={6}>
              <Text style={styles.link}>{draft.conditional ? t('review.condDone') : t('review.condBack')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {!off ? (
        <>
          {editTitle ? (
            <TextInput
              value={draft.title}
              onChangeText={(v) => onChange({ title: v })}
              onBlur={() => setEditTitle(false)}
              autoFocus
              maxLength={120}
              style={styles.input}
              accessibilityLabel={t('review.titleEditA11y')}
            />
          ) : null}

          <View style={styles.line}>
            <Text style={styles.label}>{t('review.service')}</Text>
            <View style={styles.flex}>
              {draft.serviceId ? (
                <>
                  <Text style={font.body}>{draft.serviceName}</Text>
                  {draft.warning ? <Text style={styles.warnSmall}>{t('review.pickedDespite', { why: draft.warning })}</Text> : null}
                </>
              ) : (
                <Text style={styles.warn}>{step.noMatchReason ?? t('review.noMatchDefault')}</Text>
              )}
              {draft.serviceId && step.match && !changedService ? (
                <Text style={[font.small, (step.match.method === 'ai' || step.match.method === 'fuzzy') && styles.warnSmall]}>
                  {METHOD[step.match.method] ? t(METHOD[step.match.method]) : ''}
                </Text>
              ) : null}
              {draft.serviceId && step.match?.reason && !changedService ? <Text style={font.small}>{step.match.reason}</Text> : null}
              {changedService ? <Text style={font.small}>{t('review.pickedService')}</Text> : null}
              {draft.serviceId && step.explain && !changedService ? <Explain checks={step.explain.checks} /> : null}
            </View>
          </View>

          {step.after ? (
            <View style={styles.line}>
              <Text style={styles.label}>{t('review.order')}</Text>
              <View style={styles.flex}>
                <Text style={font.body}>{t('review.orderAfter', { titles: step.after.titles.join(', ') })}</Text>
                <Text style={font.small}>{t('review.orderNote', { because: step.after.because })}</Text>
              </View>
            </View>
          ) : null}

          {step.alternatives?.length && (!changedService || step.alternatives.some((a) => a.serviceId === draft.serviceId)) ? (
            <View style={styles.chips}>
              <Text style={font.small}>{step.match ? t('review.otherOptions') : step.alternatives.every((a) => a.incompatible) ? t('review.onlySimilar') : t('review.pickSeveral')}</Text>
              {step.alternatives.map((a) => {
                const on = draft.serviceId === a.serviceId;
                return (
                  <Pressable
                    key={a.serviceId}
                    onPress={() => {
                      const pick = () => onChange({ serviceId: a.serviceId, serviceName: a.serviceName, warning: a.incompatible });
                      if (a.incompatible && !on) confirmIncompatible(t, a.serviceName, a.incompatible, pick);
                      else pick();
                    }}
                    style={[styles.chip, on && styles.chipOn, a.incompatible && !on && styles.chipWarn]}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                    accessibilityHint={a.incompatible ? t('review.incompatHint', { why: a.incompatible }) : undefined}
                  >
                    <View style={styles.chipInner}>
                      {a.incompatible ? <Glyph kind='warn' color={on ? styles.chipTextOn.color : styles.chipTextWarn.color} size={12} /> : null}
                      <Text style={[styles.chipText, on && styles.chipTextOn, a.incompatible && !on && styles.chipTextWarn]}>{a.serviceName}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          <View style={styles.line}>
            <Text style={styles.label}>{t('review.due')}</Text>
            <View style={styles.flex}>
              <Text style={font.body}>{dueText(t, locale, draft.dueFrom, draft.dueTo)}</Text>
              <Text style={font.small}>{draft.dueEdited ? t('review.pickedDue') : step.dueReason ?? ''}</Text>
            </View>
          </View>

          {editDue ? (
            <View style={styles.chips}>
              {QUICK_DUE.map((o) => (
                <Pressable
                  key={o.label}
                  style={styles.chip}
                  onPress={() => {
                    onChange({ dueFrom: null, dueTo: o.days === null ? null : addDays(protocolDate, o.days), dueEdited: true });
                    setEditDue(false);
                  }}
                  accessibilityRole="button"
                >
                  <Text style={styles.chipText}>{t(o.label)}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          {pickService ? (
            <View style={styles.picker}>
              <TextInput value={q} onChangeText={setQ} placeholder={t('review.searchPrice')} placeholderTextColor={colors.textMuted} style={styles.input} accessibilityLabel={t('review.searchServiceA11y')} />
              {services.isPending || (searching && search.isFetching && !found) ? <ActivityIndicator color={colors.primary} /> : null}
              {searching && found ? (
                <Text style={font.small}>{found.mode === 'semantic' ? t('review.searchSemantic') : found.fallbackReason ?? t('review.searchWords')}</Text>
              ) : null}
              {searching && found?.missing ? (
                <Text style={styles.warn} accessibilityRole="alert">
                  {t('review.missing', { name: found.missing })}
                </Text>
              ) : null}
              {searching && search.isError ? <Text style={styles.warn}>{t('review.searchDown')}</Text> : null}
              {(searching && search.isError ? local : options).map((x) => (
                <Pressable
                  key={x.serviceId}
                  style={styles.option}
                  onPress={() => {
                    const pick = () => {
                      onChange({ serviceId: x.serviceId, serviceName: x.serviceName, warning: x.incompatible });
                      setPickService(false);
                    };
                    if (x.incompatible) confirmIncompatible(t, x.serviceName, x.incompatible, pick);
                    else pick();
                  }}
                  accessibilityRole="button"
                >
                  <Text style={[font.body, x.incompatible && styles.muted]}>{x.serviceName}</Text>
                  {x.incompatible ? <Text style={styles.warnSmall}>{t('review.notMatching', { why: x.incompatible })}</Text> : null}
                </Pressable>
              ))}
              {searching && found && found.items.length === 0 ? <Text style={font.small}>{t('review.nothingFound')}</Text> : null}
              <Pressable
                style={styles.option}
                onPress={() => {
                  onChange({ serviceId: null, serviceName: null, warning: undefined });
                  setPickService(false);
                }}
                accessibilityRole="button"
              >
                <Text style={styles.warn}>{t('review.noServiceAdmin')}</Text>
              </Pressable>
            </View>
          ) : null}

          <View style={styles.actions}>
            <Pressable onPress={() => setEditTitle((v) => !v)} accessibilityRole="button" hitSlop={6}>
              <Text style={styles.link}>{t('review.editTitle')}</Text>
            </Pressable>
            <Pressable onPress={() => setPickService((v) => !v)} accessibilityRole="button" hitSlop={6}>
              <Text style={styles.link}>{t('review.otherService')}</Text>
            </Pressable>
            <Pressable onPress={() => setEditDue((v) => !v)} accessibilityRole="button" hitSlop={6}>
              <Text style={styles.link}>{t('review.due')}</Text>
            </Pressable>
          </View>
        </>
      ) : null}
      </>) : null}
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  flex: { flex: 1 },
  box: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.md, borderWidth: 1, borderColor: colors.border },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  step: { borderRadius: radius.md, padding: space.md, gap: space.sm, backgroundColor: colors.bg },
  stepOff: { opacity: 0.6 },
  stepTop: { flexDirection: 'row', gap: space.md, alignItems: 'center' },
  check: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  checkOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  checkMark: { color: colors.primaryText, fontWeight: '700', fontSize: 14 },
  kind: { fontSize: 12, fontWeight: '600', color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.4 },
  title: { fontSize: 16, fontWeight: '600', color: colors.text },
  struck: { textDecorationLine: 'line-through', color: colors.textMuted },
  quote: { fontSize: 13, color: colors.textMuted, fontStyle: 'italic' },
  condition: { fontSize: 13, color: colors.warning },
  condBox: { gap: 4 },
  warnSmall: { fontSize: 12, color: colors.warning },
  muted: { color: colors.textMuted },
  skipped: { gap: space.sm },
  skipRow: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  skipPill: { minWidth: 112, textAlign: 'center' },
  line: { flexDirection: 'row', gap: space.md },
  label: { width: 56, fontSize: 13, color: colors.textMuted, paddingTop: 2 },
  warn: { fontSize: 14, color: colors.warning },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, alignItems: 'center' },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6, backgroundColor: colors.surface },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipWarn: { borderColor: colors.warning, borderStyle: 'dashed' },
  explain: { marginTop: 4, gap: 2 },
  explainToggle: { fontSize: 13, fontWeight: '600', color: colors.primary },
  explainRow: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
  explainMark: { width: 14, paddingTop: 2 },
  chipInner: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  explainOk: { color: colors.success },
  explainText: { fontSize: 13, color: colors.textMuted, flex: 1 },
  chipTextWarn: { color: colors.warning },
  chipText: { fontSize: 14, color: colors.text },
  chipTextOn: { color: colors.primaryText, fontWeight: '600' },
  picker: { gap: 2 },
  option: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16, color: colors.text, backgroundColor: colors.surface },
  actions: { flexDirection: 'row', gap: space.lg, paddingTop: 2 },
  link: { color: colors.primary, fontWeight: '600', fontSize: 14 },
  decided: { gap: space.sm },
  subTitle: { fontSize: 13, fontWeight: '700', color: colors.textMuted },
  decidedRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  pill: { fontSize: 12, fontWeight: '600', paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: radius.pill, overflow: 'hidden' },
  pillOk: { color: colors.success, backgroundColor: colors.bg },
  pillMuted: { color: colors.textMuted, backgroundColor: colors.bg },
  footer: { gap: space.sm },
  footHint: { fontSize: 13, color: colors.textMuted, textAlign: 'center' },
  summary: { flexDirection: 'row', gap: space.sm },
  stat: { flex: 1, paddingVertical: space.sm, paddingHorizontal: space.sm, borderRadius: radius.md, backgroundColor: colors.bg },
  statWarn: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.warning },
  statNum: { fontSize: 22, fontWeight: '700', color: colors.text },
  statNumWarn: { color: colors.warning },
  statLabel: { fontSize: 12, color: colors.textMuted },
  group: { gap: space.sm },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingTop: space.xs },
  groupDot: { width: 8, height: 8, borderRadius: 4 },
  dotWarn: { backgroundColor: colors.warning },
  dotOk: { backgroundColor: colors.success },
  dotCond: { backgroundColor: colors.primary },
  groupTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  groupHint: { flex: 1, fontSize: 12, color: colors.textMuted },
  meta: { fontSize: 13, color: colors.textMuted, marginTop: 2 },
  metaWarn: { color: colors.warning },
  chevron: { fontSize: 18, color: colors.textMuted, paddingHorizontal: 4, lineHeight: 22 },
  sent: { gap: space.md, padding: space.lg, borderRadius: radius.lg, backgroundColor: colors.bg },
  sentHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  sentMark: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center' },
  sentMarkText: { color: '#FFFFFF', fontSize: 24, fontWeight: '700' },
  sentTitle: { fontSize: 20, fontWeight: '700', color: colors.text },
  sentList: { gap: space.sm },
  sentRow: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  sentDot: { fontSize: 16, lineHeight: 22, color: colors.success },
  sentDue: { fontSize: 13, color: colors.textMuted },
  sentNext: { fontSize: 13, color: colors.textMuted },
  primary: { backgroundColor: colors.primary, borderRadius: radius.md, paddingVertical: 14, alignItems: 'center' },
  primaryText: { color: colors.primaryText, fontWeight: '700', fontSize: 16, textAlign: 'center' },
  dim: { opacity: 0.6 },
  cancel: { color: colors.textMuted, fontWeight: '600', fontSize: 14 },
  error: { color: colors.danger, fontSize: 14 },
}));
