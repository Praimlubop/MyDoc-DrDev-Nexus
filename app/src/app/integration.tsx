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

const WHAT: Record<string, string> = {
  'GET /branches': 'Филиалы',
  'GET /bookingservices': 'Услуги онлайн-записи',
  'GET /bookingstaff': 'Врачи на услугу',
  'GET /bookingavailability': 'Даты со свободными окнами',
};

const ERR: Record<string, string> = {
  auth: 'нет доступа',
  rate_limit: 'лимит запросов',
  not_found: 'не найдено',
  validation: 'отклонён запрос',
  upstream: 'нет ответа',
};

export default function IntegrationScreen() {
  const { font } = useTheme();
  const styles = useStyles();
  const q = useQuery({
    queryKey: ['integration-status'],
    queryFn: () => api.get<IntegrationStatus>('/integration/status'),
    staleTime: 30_000,
  });
  const d = q.data?.data;
  const all = d ? d.tenants.flatMap((t) => [...t.probes, ...t.branches.flatMap((b) => b.probes)]) : [];
  const okCount = all.filter((p) => p.ok).length;

  return (
    <ScrollView
      contentContainerStyle={styles.page}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}
    >
      <Stack.Screen options={{ title: 'Интеграция MyDoc' }} />
      {q.isPending ? (
        <>
          <Text style={font.small}>Обращаемся к API MyDoc по каждому филиалу…</Text>
          <Loading />
        </>
      ) : q.isError || !d ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <View style={[styles.hero, okCount === all.length ? styles.heroOk : styles.heroWarn]}>
            <Text style={styles.heroNum}>
              {okCount} из {all.length}
            </Text>
            <Text style={styles.heroText}>запросов к API MyDoc выполнено успешно</Text>
            <Text style={styles.heroMeta}>
              Проверено {timeOf(d.checkedAt)}
              {d.cachedForSec > 0 ? ` · ${d.cachedForSec} с назад` : ''} · всего {(d.durationMs / 1000).toFixed(1)} с
            </Text>
          </View>

          {d.tenants.map((t) => (
            <View key={t.tenantId} style={styles.card}>
              <View style={styles.row}>
                <Text style={[styles.title, styles.flex]}>{t.name}</Text>
                {t.testStand ? <Text style={styles.tag}>тестовый стенд</Text> : null}
              </View>
              {t.probes.map((p, i) => (
                <ProbeRow key={`t${i}`} p={p} />
              ))}
              {t.branches.map((b) => (
                <View key={b.branchId} style={styles.branch}>
                  <Text style={styles.branchName}>
                    {b.name} <Text style={styles.muted}>· филиал {b.branchId}</Text>
                  </Text>
                  {b.probes.map((p, i) => (
                    <ProbeRow key={i} p={p} />
                  ))}
                  {b.sampleService ? <Text style={styles.muted}>Окна проверены по услуге «{b.sampleService}».</Text> : null}
                </View>
              ))}
              <Text style={styles.muted}>
                Последний успешный ответ: {t.lastOkAt ? timeOf(t.lastOkAt) : '—'} · запросов с запуска шлюза: {t.requests}, ошибок: {t.errors}
              </Text>
            </View>
          ))}

          <View style={styles.card}>
            <Text style={styles.title}>Шлюз</Text>
            <Meta k="Версия" v={d.gateway.commit} />
            <Meta k="Движок Nexus" v={d.gateway.engineVersion} />
            <Meta k="Контракт API" v={`v${d.gateway.contractVersion}`} />
            <Meta k="Поиск по смыслу" v={d.gateway.semantic === 'off' ? 'выключен' : d.gateway.semantic} />
          </View>
          <Text style={styles.muted}>
            Числа — из ответов MyDoc в момент проверки. Токены, пациенты и ФИО сюда не попадают. Результат хранится 60 секунд, чтобы не
            нагружать API клиники.
          </Text>
        </>
      )}
    </ScrollView>
  );
}

function ProbeRow({ p }: { p: IntegrationProbe }) {
  const styles = useStyles();
  return (
    <View style={styles.probe} accessible accessibilityLabel={`${WHAT[p.method] ?? p.method}: ${p.ok ? `${p.count}, ${p.latencyMs} мс` : 'ошибка'}`}>
      <Text style={[styles.dot, p.ok ? styles.ok : styles.bad]}>●</Text>
      <View style={styles.flex}>
        <Text style={styles.what}>{WHAT[p.method] ?? p.method}</Text>
        <Text style={styles.method}>{p.method}</Text>
      </View>
      {p.ok ? (
        <View style={styles.right}>
          <Text style={styles.count}>{p.count}</Text>
          <Text style={styles.method}>{p.latencyMs} мс</Text>
        </View>
      ) : (
        <Text style={styles.badText}>{ERR[p.error ?? ''] ?? 'ошибка'}</Text>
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
