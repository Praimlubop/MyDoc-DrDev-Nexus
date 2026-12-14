import { EditorialTitle } from '../ui/CareEditorial';
import { PasswordPanel } from '../ui/PasswordPanel';
import { AppearanceLink } from '../ui/AppearanceLink';
/**
 * Профиль: кто вошёл, в какой роли, откуда данные. Переключение роли и выход.
 * Вход — функция шлюза приложения, профиль — данные MyDoc (видно в блоке «Источник»).
 */
import { Redirect, router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Role } from '../../../contracts/api';
import { logout, switchRole, useHealth, useMe } from '../api/auth';
import { ApiError } from '../api/client';
import { useClinics } from '../api/public';
import { useSession } from '../auth/session';
import { SourceBadge, TestCardBadge } from '../ui/SourceBadge';
import { ErrorState, Loading } from '../ui/States';
import { radius, space, makeStyles, useTheme } from '../ui/theme';

const ROLE: Record<Role, string> = { patient: 'Пациент', doctor: 'Врач' };
const METHOD = { password: 'по паролю', otp: 'по коду', demo: 'демо-вход' } as const;

export default function ProfileScreen() {
  const { colors, font } = useTheme();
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
  const branchName = (id: number) => clinics.data?.data.find((c) => c.branchId === id)?.name ?? `Филиал ${id}`;
  const name = data.activeRole === 'doctor' ? data.doctor?.fullName : data.patient?.fullName;

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не получилось. Попробуйте ещё раз.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
      <AppearanceLink />
      <View style={styles.head}>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{initials(name)}</Text>
        </View>
        <View style={styles.flex}>
          <EditorialTitle>{name ?? 'Профиль'}</EditorialTitle>
          <Text style={font.small}>{ROLE[data.activeRole]}</Text>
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
              <Text style={[styles.segmentText, r === data.activeRole && styles.segmentTextActive]}>{ROLE[r]}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {data.activeRole === 'patient' && data.patient ? (
        <Card title="Карточка пациента">
          <Row label="Телефон" value={data.patient.phoneMasked} />
          <Row label="ИИН" value={data.patient.iinMasked ?? '—'} />
          <Row label="Дата рождения" value={data.patient.birthDate ? formatDate(data.patient.birthDate) : '—'} />
          <Row label="Клиники" value={[...new Set(data.patient.records.map((r) => branchName(r.branchId)))].join(', ')} />
        </Card>
      ) : null}

      {data.activeRole === 'doctor' && data.doctor ? (
        <Card title="Врач">
          <Row label="Должность" value={data.doctor.positions.join(', ') || '—'} />
          <Row label="Доступ" value={data.doctor.branches.map((b) => branchName(b.branchId)).join(', ') || '—'} />
          {data.doctor.scheduleBranches?.length ? (
            <Row label="График приёма" value={data.doctor.scheduleBranches.map((b) => branchName(b.branchId)).join(', ')} />
          ) : null}
          <Text style={font.small}>Карточки пациентов открываются только тем, кто записан к вам.</Text>
        </Card>
      ) : null}

      {data.activeRole === 'patient' && <Pressable accessibilityRole="button" onPress={() => router.push('/patient')}
        style={({ pressed }) => ({ backgroundColor: colors.primary, padding: 16, borderRadius: radius.lg, opacity: pressed ? 0.75 : 1 })}>
        <Text style={{ ...font.body, color:colors.primaryText, fontWeight:'600', textAlign:'center' }}>К визитам и маршруту</Text>
      </Pressable>}

      {data.auth && !data.auth.demo && !data.auth.sharedAccount && data.auth.method !== 'demo' && !busy &&
        <PasswordPanel key={data.activeRole} otp={data.auth.method === 'otp'} hasPassword={data.auth.hasPassword} />}

      <Card title="Источник">
        <View style={styles.sourceRow}>
          <Text style={[font.body, styles.flex]}>Вход: шлюз приложения, {data.auth ? METHOD[data.auth.method] : 'сессия'}</Text>
        </View>
        <View style={styles.sourceRow}>
          <Text style={[font.body, styles.flex]}>Данные профиля: МИС MyDoc</Text>
          <SourceBadge source="live" hideLive={false} />
        </View>
        {testStand ? <TestCardBadge /> : null}
        {testStand ? <Text style={styles.demo}>Тестовая карта стенда MyDoc: данные получены из MyDoc, это не пациент производственной системы.{data.auth?.sharedAccount ? ' Общий аккаунт заказчика: пароль не меняется.' : ''}</Text> : null}
      </Card>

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
        {busy ? <ActivityIndicator color={colors.danger} /> : <Text style={styles.logoutText}>Выйти</Text>}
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

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  flex: { flex: 1 },
  page: { padding: space.xl, gap: space.lg, maxWidth: 560, width: '100%', alignSelf: 'center' },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  avatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.primaryText, fontSize: 20, fontWeight: '700' },
  segment: { flexDirection: 'row', backgroundColor: colors.border, borderRadius: radius.md, padding: 3 },
  segmentItem: { flex: 1, paddingVertical: space.sm + 2, borderRadius: radius.sm + 2, alignItems: 'center' },
  segmentActive: { backgroundColor: colors.surface },
  segmentText: { fontSize: 15, fontWeight: '600', color: colors.textMuted },
  segmentTextActive: { color: colors.text },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.md },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.lg },
  rowLabel: { fontSize: 15, color: colors.textMuted, flexShrink: 0 },
  rowValue: { fontSize: 15, color: colors.text, fontWeight: '500', flex: 1, textAlign: 'right' },
  sourceRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  demo: { fontSize: 13, color: colors.local, fontWeight: '600' },
  error: { color: colors.danger, fontSize: 15, textAlign: 'center' },
  logout: { borderWidth: 1, borderColor: colors.danger, borderRadius: radius.md, paddingVertical: space.md, alignItems: 'center', minHeight: 48, justifyContent: 'center' },
  logoutText: { color: colors.danger, fontSize: 16, fontWeight: '600' },
  pressed: { opacity: 0.8 },
}));
