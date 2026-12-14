/**
 * «Проверка интеграции MyDoc». Шлюз при открытии экрана сам обращается к API MyDoc по каждому филиалу
 * и показывает, что пришло: метод, время ответа, количество записей. Только обезличенные числа —
 * ни токенов, ни пациентов, ни ФИО врачей. Заранее записанных результатов нет.
 */
import { useQuery } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { IntegrationProbe, IntegrationStatus } from '../../../contracts/api';
import { api } from '../api/client';
import { ErrorState, Loading } from '../ui/States';
import { makeStyles, radius, space, useTheme } from '../ui/theme';
import { useI18n } from '../i18n';
import type { Key } from '../i18n/ru';

const WHAT: Record<string, Key> = {
  'GET /branches': 'probe.branches',
  'GET /bookingservices': 'probe.services',
  'GET /bookingstaff': 'probe.staff',
  'GET /bookingavailability': 'probe.availability',
};

const ERR: Record<string, Key> = {
  auth: 'probe.err.auth',
  rate_limit: 'probe.err.rate_limit',
  not_found: 'probe.err.not_found',
  validation: 'probe.err.validation',
  upstream: 'probe.err.upstream',
};

export default function IntegrationScreen() {
  const { font } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  const q = useQuery({
    queryKey: ['integration-status'],
    queryFn: () => api.get<IntegrationStatus>('/integration/status'),
    staleTime: 30_000,
  });
  const d = q.data?.data;
  const all = d ? d.tenants.flatMap((tn) => [...tn.probes, ...tn.branches.flatMap((b) => b.probes)]) : [];
  const okCount = all.filter((p) => p.ok).length;

  return (
    <ScrollView
      contentContainerStyle={styles.page}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}
    >
      <Stack.Screen options={{ title: t('integration.title') }} />
      {q.isPending ? (
        <>
          <Text style={font.small}>{t('integration.loading')}</Text>
          <Loading />
        </>
      ) : q.isError || !d ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <View style={[styles.hero, okCount === all.length ? styles.heroOk : styles.heroWarn]}>
            <Text style={styles.heroNum}>{t('integration.okOf', { ok: okCount, all: all.length })}</Text>
            <Text style={styles.heroText}>{t('integration.okText')}</Text>
            <Text style={styles.heroMeta}>
              {t('integration.checkedAt', { time: timeOf(d.checkedAt) })}
              {d.cachedForSec > 0 ? ` · ${t('integration.ago', { sec: d.cachedForSec })}` : ''} · {t('integration.total', { sec: (d.durationMs / 1000).toFixed(1) })}
            </Text>
          </View>

          {d.tenants.map((tn) => (
            <View key={tn.tenantId} style={styles.card}>
              <View style={styles.row}>
                <Text style={[styles.title, styles.flex]}>{tn.name}</Text>
                {tn.testStand ? <Text style={styles.tag}>{t('integration.testStand')}</Text> : null}
              </View>
              {tn.probes.map((p, i) => (
                <ProbeRow key={`t${i}`} p={p} />
              ))}
              {tn.branches.map((b) => (
                <View key={b.branchId} style={styles.branch}>
                  <Text style={styles.branchName}>
                    {b.name} <Text style={styles.muted}>· {t('integration.branch', { id: b.branchId })}</Text>
                  </Text>
                  {b.probes.map((p, i) => (
                    <ProbeRow key={i} p={p} />
                  ))}
                  {b.sampleService ? <Text style={styles.muted}>{t('integration.sample', { name: b.sampleService })}</Text> : null}
                </View>
              ))}
              <Text style={styles.muted}>{t('integration.lastOk', { time: tn.lastOkAt ? timeOf(tn.lastOkAt) : '—', req: tn.requests, err: tn.errors })}</Text>
            </View>
          ))}

          <View style={styles.card}>
            <Text style={styles.title}>{t('integration.gateway')}</Text>
            <Meta k={t('integration.version')} v={d.gateway.commit} />
            <Meta k={t('integration.engine')} v={d.gateway.engineVersion} />
            <Meta k={t('integration.contract')} v={`v${d.gateway.contractVersion}`} />
            <Meta k={t('integration.semantic')} v={d.gateway.semantic === 'off' ? t('integration.off') : d.gateway.semantic} />
          </View>
          <Text style={styles.muted}>{t('integration.footer')}</Text>
        </>
      )}
    </ScrollView>
  );
}

function ProbeRow({ p }: { p: IntegrationProbe }) {
  const styles = useStyles();
  const { t } = useI18n();
  const what = WHAT[p.method] ? t(WHAT[p.method]) : p.method;
  return (
    <View style={styles.probe} accessible accessibilityLabel={`${what}: ${p.ok ? `${p.count}, ${p.latencyMs} мс` : t('probe.err.other')}`}>
      <Text style={[styles.dot, p.ok ? styles.ok : styles.bad]}>●</Text>
      <View style={styles.flex}>
        <Text style={styles.what}>{what}</Text>
        <Text style={styles.method}>{p.method}</Text>
      </View>
      {p.ok ? (
        <View style={styles.right}>
          <Text style={styles.count}>{p.count}</Text>
          <Text style={styles.method}>{p.latencyMs} мс</Text>
        </View>
      ) : (
        <Text style={styles.badText}>{t(ERR[p.error ?? ''] ?? 'probe.err.other')}</Text>
      )}
    </View>
  );
}

function Meta({ k, v }: { k: string; v: string }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={[styles.muted, styles.flex]}>{k}</Text>
      <Text style={styles.metaV}>{v}</Text>
    </View>
  );
}

function timeOf(iso: string) {
  return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

const useStyles = makeStyles(({ colors }) =>
  StyleSheet.create({
    flex: { flex: 1 },
    page: { padding: space.lg, gap: space.md, paddingBottom: space.xxl },
    hero: { borderRadius: radius.lg, padding: space.lg, gap: 2 },
    heroOk: { backgroundColor: colors.tint },
    heroWarn: { backgroundColor: colors.warningSurface },
    heroNum: { fontSize: 32, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
    heroText: { fontSize: 15, color: colors.text },
    heroMeta: { fontSize: 13, color: colors.textMuted, marginTop: space.xs },
    card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
    row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
    title: { fontSize: 17, fontWeight: '600', color: colors.text },
    tag: { fontSize: 12, color: colors.textMuted },
    branch: { gap: space.xs, paddingTop: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
    branchName: { fontSize: 15, fontWeight: '600', color: colors.text },
    probe: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 2 },
    dot: { fontSize: 10 },
    ok: { color: colors.success },
    bad: { color: colors.danger },
    badText: { fontSize: 13, color: colors.danger },
    what: { fontSize: 15, color: colors.text },
    method: { fontSize: 12, color: colors.textMuted, fontVariant: ['tabular-nums'] },
    right: { alignItems: 'flex-end' },
    count: { fontSize: 17, fontWeight: '600', color: colors.text, fontVariant: ['tabular-nums'] },
    muted: { fontSize: 13, color: colors.textMuted },
    metaV: { fontSize: 13, color: colors.text, fontVariant: ['tabular-nums'] },
  }),
);
