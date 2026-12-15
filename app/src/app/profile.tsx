import { PasswordPanel } from '../ui/PasswordPanel';
import { AppearanceLink } from '../ui/AppearanceLink';
/**
 * Профиль: кто вошёл, в какой роли, откуда данные. Переключение роли и выход.
 * Вход — функция шлюза приложения, профиль — данные MyDoc (видно в блоке «Источник»).
 */
import { Redirect, Stack, router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Role } from '../../../contracts/api';
import { logout, switchRole, useHealth, useMe } from '../api/auth';
import { useClinics } from '../api/public';
import { useSession } from '../auth/session';
import { SourceBadge, TestCardBadge } from '../ui/SourceBadge';
import { ListRow } from '../ui/Controls';
import { ErrorState, Loading } from '../ui/States';
import { radius, space, makeStyles, useTheme } from '../ui/theme';
import { useI18n } from '../i18n';
import type { Key } from '../i18n/ru';

const ROLE: Record<Role, Key> = { patient: 'profile.role.patient', doctor: 'profile.role.doctor', manager: 'mgr.title' };
const METHOD = { password: 'profile.method.password', otp: 'profile.method.otp', demo: 'profile.method.demo' } as const satisfies Record<string, Key>;

export default function ProfileScreen() {
  const { colors, font } = useTheme();
  const { t, errorText } = useI18n();
  const styles = useStyles();
  const session = useSession((s) => s.session);
  const ready = useSession((s) => s.ready);
  const me = useMe();
  const health = useHealth();
  const testStand = !!(health.data?.data.testStand ?? health.data?.data.demoMode);
  const clinics = useClinics();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!ready) return <Loading />;
  if (!session) return <Redirect href="/login" />;
  if (me.isPending) return <Loading />;
  if (me.isError) return <ErrorState error={me.error} onRetry={() => me.refetch()} />;

  const data = me.data.data;
  const branchName = (id: number) => clinics.data?.data.find((c) => c.branchId === id)?.name ?? t('profile.branchFallback', { id });
  const name = data.activeRole === 'doctor' ? data.doctor?.fullName : data.patient?.fullName;

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e, t('profile.failed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
      <Stack.Screen options={{ title: t('profile.title') }} />
      <View style={styles.head}>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{initials(name)}</Text>
        </View>
        <View style={styles.flex}>
          <Text accessibilityRole="header" style={{ ...font.title, fontSize: 28, lineHeight: 34, fontWeight: '700', color: colors.text }}>{name ?? t('profile.title')}</Text>
          <Text style={{ ...font.small, marginTop: 4 }}>{t(ROLE[data.activeRole])}</Text>
        </View>
      </View>

      {data.roles.length > 1 ? (
        <View style={styles.segment} accessibilityRole="tablist">
          {data.roles.map((r) => (
            <Pressable
              key={r}
              disabled={busy || r === data.activeRole}
              onPress={() => act(() => switchRole(r))}
              style={[styles.segmentItem, r === data.activeRole && styles.segmentActive]}
              accessibilityRole="tab"
              accessibilityState={{ selected: r === data.activeRole }}
            >
              <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={[styles.segmentText, r === data.activeRole && styles.segmentTextActive]}>{t(ROLE[r])}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {data.activeRole === 'patient' && data.patient ? (
        <Card title={t('profile.patientCard')}>
          <Row label={t('profile.phone')} value={data.patient.phoneMasked} />
          <Row label={t('profile.iin')} value={data.patient.iinMasked ?? '—'} />
          <Row label={t('profile.birth')} value={data.patient.birthDate ? formatDate(data.patient.birthDate) : '—'} />
          <Row label={t('profile.clinics')} value={[...new Set(data.patient.records.map((r) => branchName(r.branchId)))].join(', ')} />
        </Card>
      ) : null}

      {data.activeRole === 'doctor' && data.doctor ? (
        <Card title={t('profile.role.doctor')}>
          <Row label={t('profile.position')} value={data.doctor.positions.join(', ') || '—'} />
          <Row label={t('profile.access')} value={data.doctor.branches.map((b) => branchName(b.branchId)).join(', ') || '—'} />
          {data.doctor.scheduleBranches?.length ? (
            <Row label={t('profile.schedule')} value={data.doctor.scheduleBranches.map((b) => branchName(b.branchId)).join(', ')} />
          ) : null}
          <Text style={font.small}>{t('profile.doctorNote')}</Text>
        </Card>
      ) : null}

      <AppearanceLink />

      {data.activeRole === 'patient' && <ListRow title={t('home.toVisits')} onPress={() => router.push('/patient')} />}

      {data.auth && !data.auth.demo && !data.auth.sharedAccount && data.auth.method !== 'demo' && !busy &&
        <PasswordPanel key={data.activeRole} otp={data.auth.method === 'otp'} hasPassword={data.auth.hasPassword} />}

      <View accessible style={styles.card}
        accessibilityLabel={[t('profile.source'), t('profile.loginVia', { method: data.auth ? t(METHOD[data.auth.method]) : t('profile.session') }), t('profile.dataFrom'),
          testStand ? t('profile.testCard') + (data.auth?.sharedAccount ? ` ${t('profile.sharedAccount')}` : '') : ''].filter(Boolean).join('. ')}>
        <View style={[styles.sourceRow, { flexWrap: 'wrap' }]}>
          <Text accessibilityRole="header" style={[font.h2, { flexShrink: 0 }]}>{t('profile.source')}</Text>
          <SourceBadge source="live" hideLive={false} />
          {testStand ? <TestCardBadge /> : null}
        </View>
        {data.activeRole !== 'patient' && testStand ? <Text style={styles.demo}>{t('profile.testCard')}{data.auth?.sharedAccount ? ` ${t('profile.sharedAccount')}` : ''}</Text> : null}
      </View>

      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}

      <Pressable
        onPress={() => act(async () => {
          // Сначала уходим с экрана профиля, иначе он успеет перенаправить на вход.
          router.replace('/');
          await logout();
        })}
        disabled={busy}
        style={({ pressed }) => [styles.logout, pressed && styles.pressed]}
        accessibilityRole="button"
      >
        {busy ? <ActivityIndicator color={colors.danger} /> : <Text style={styles.logoutText}>{t('profile.logout')}</Text>}
      </Pressable>
    </ScrollView>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  const { font } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.card}>
      <Text style={font.h2}>{title}</Text>
      {children}
    </View>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

function initials(name?: string): string {
  if (!name) return '•';
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

const useStyles = makeStyles(({ colors, elevation }) => StyleSheet.create({
  flex: { flex: 1 },
  page: { padding: space.xl, gap: space.lg, maxWidth: 560, width: '100%', alignSelf: 'center', paddingBottom: space.huge },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  avatar: { width: 64, height: 64, borderRadius: 22, backgroundColor: colors.journey, boxShadow: elevation.raised, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.journeyAccent, fontSize: 22, fontWeight: '700', letterSpacing: -0.3 },
  segment: { flexDirection: 'row', backgroundColor: colors.sunken, borderRadius: radius.md, padding: 3 },
  segmentItem: { flex: 1, paddingVertical: space.sm + 2, borderRadius: radius.sm + 2, alignItems: 'center' },
  segmentActive: { backgroundColor: colors.surface, boxShadow: elevation.raised },
  segmentText: { fontSize: 15, fontWeight: '600', color: colors.textMuted },
  segmentTextActive: { color: colors.text },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, boxShadow: elevation.raised, padding: space.lg, gap: space.md },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.lg },
  rowLabel: { fontSize: 15, color: colors.textMuted, flexShrink: 0 },
  rowValue: { fontSize: 15, color: colors.text, fontWeight: '500', flex: 1, textAlign: 'right' },
  sourceRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  demo: { fontSize: 14, lineHeight: 20, color: colors.textMuted, fontWeight: '400' },
  error: { color: colors.danger, fontSize: 15, textAlign: 'center' },
  logout: { borderWidth: 1, borderColor: colors.danger, borderRadius: radius.md, paddingVertical: space.md, alignItems: 'center', minHeight: 48, justifyContent: 'center' },
  logoutText: { color: colors.danger, fontSize: 16, fontWeight: '600' },
  pressed: { opacity: 0.8 },
}));
