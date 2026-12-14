/**
 * Приём у врача: карточка пациента (ТЗ 5.3), статус приёма (5.6), протокол (5.7), история обращений (5.4).
 * Карточку и историю шлюз отдаёт только при связи «врач — пациент».
 */
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Protocol } from '../../../../../contracts/api';
import { useDoctorPatient, usePatientHistory, useSchedule, useSetVisitState, useVisitProtocol, type VisitState } from '../../../api/doctor';
import { ApiError } from '../../../api/client';
import { ProtocolView } from '../../../ui/ProtocolView';
import { SourceBadge, SyntheticBadge } from '../../../ui/SourceBadge';
import { ErrorState, Loading } from '../../../ui/States';
import { STATUS_LABEL, dateTimeAlmaty, dayMonth, money, statusColors } from '../../../ui/format';
import { RoleGate } from '../../../auth/RoleGate';
import { makeStyles, radius, space, useTheme } from '../../../ui/theme';

export default function VisitScreenScreen() {
  // Ключ по записи: при переходе к другой записи экран создаётся заново.
  // Без ключа роутер может переиспользовать экран, и шаблон с данными прошлого пациента остаётся в форме.
  const { id, branchId } = useLocalSearchParams<{ id: string; branchId: string }>();
  return (
    <RoleGate role="doctor">
      <VisitScreen key={`${id}:${branchId}`} />
    </RoleGate>
  );
}

function VisitScreen() {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const STATUS_COLOR = statusColors(colors);
  const p = useLocalSearchParams<{ id: string; branchId: string; patientId: string; date: string }>();
  const id = Number(p.id);
  const branchId = Number(p.branchId);
  const patientId = Number(p.patientId);
  const schedule = useSchedule(branchId, p.date);
  const patient = useDoctorPatient(branchId, patientId);
  const history = usePatientHistory(branchId, patientId);
  const visitProtocol = useVisitProtocol(id);
  const setState = useSetVisitState(branchId, p.date);
  const [open, setOpen] = useState<string | null>(null);

  const appt = schedule.data?.data.find((a) => a.id === id);
  if (schedule.isPending || patient.isPending) return <Loading />;
  if (patient.isError) return <ErrorState error={patient.error} onRetry={() => patient.refetch()} />;
  if (!appt) return <ErrorState error={new Error()} onRetry={() => schedule.refetch()} />;

  const profile = patient.data.data;
  const visit: VisitState = appt.visitState ?? 'not_started';
  const cancelled = appt.status === 'cancelled';
  const own = visitProtocol.data?.data ?? null;
  const change = (state: VisitState) => setState.mutate({ id, state });
  const stateError = setState.error instanceof ApiError ? setState.error.message : setState.error ? 'Не удалось изменить статус.' : '';

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Stack.Screen options={{ title: `${appt.timeFrom} · ${dayMonth(appt.day)}` }} />

      <View style={styles.card}>
        <Text style={font.title}>{profile.fullName}</Text>
        <Text style={font.small}>
          {[profile.birthDate ? `${age(profile.birthDate)} · ${profile.birthDate.split('-').reverse().join('.')}` : null, profile.sex === 'male' ? 'мужской' : profile.sex === 'female' ? 'женский' : null]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        <View style={styles.rows}>
          <Row label="Телефон" value={profile.phoneMasked || '—'} />
          <Row label="ИИН" value={profile.iinMasked ?? 'не указан'} />
        </View>
      </View>

      <View style={styles.card}>
        <View style={styles.between}>
          <Text style={font.h2}>
            {appt.timeFrom}–{appt.timeTo}
          </Text>
          <Text style={[styles.status, { color: STATUS_COLOR[appt.status] }]}>{STATUS_LABEL[appt.status]}</Text>
        </View>
        {appt.services.map((s) => (
          <View key={s.id} style={styles.between}>
            <Text style={[font.body, styles.flex]}>{s.name}</Text>
            <Text style={font.small}>{money(s.price)}</Text>
          </View>
        ))}
        {!cancelled ? (
          <View style={styles.actions}>
            {visit === 'not_started' ? (
              <Primary label="Начать приём" onPress={() => change('in_progress')} busy={setState.isPending} />
            ) : visit === 'in_progress' ? (
              <>
                <Text style={[font.small, styles.live]}>● Идёт приём</Text>
                <Secondary label="Завершить приём" onPress={() => change('completed')} disabled={setState.isPending} />
              </>
            ) : (
              <>
                <Text style={[font.small, { color: colors.success }]}>✓ Приём завершён</Text>
                <Secondary label="Вернуть в работу" onPress={() => change('in_progress')} disabled={setState.isPending} />
              </>
            )}
            <SourceBadge source="local" />
          </View>
        ) : null}
        {stateError ? <Text style={styles.error}>{stateError}</Text> : null}
      </View>

      {!cancelled ? (
        <Pressable
          style={[styles.protocolCta, own?.final && styles.protocolDone]}
          onPress={() => router.push({ pathname: '/doctor/protocol/[id]', params: { id: String(id), branchId: String(branchId), patientId: String(patientId) } })}
          accessibilityRole="button"
        >
          <View style={styles.flex}>
            <Text style={[font.h2, own?.final ? { color: colors.success } : { color: colors.primaryText }]}>
              {own?.final ? 'Протокол подписан' : own ? 'Продолжить протокол' : 'Заполнить протокол'}
            </Text>
            <Text style={[font.small, own?.final ? null : styles.ctaHint]}>
              {own?.final ? 'Пациент видит его в приложении' : own ? 'Черновик сохранён, пациент его не видит' : 'По шаблону клиники'}
            </Text>
          </View>
          <Text style={[styles.chevron, own?.final ? { color: colors.success } : { color: colors.primaryText }]}>›</Text>
        </Pressable>
      ) : null}

      <Text style={[font.h2, styles.sectionTitle]}>История обращений</Text>
      {history.isPending ? (
        <ActivityIndicator color={colors.primary} />
      ) : history.isError ? (
        <ErrorState error={history.error} onRetry={() => history.refetch()} />
      ) : (
        <View style={styles.history}>
          {history.data.data.protocols.length > 0 ? <Text style={font.small}>Протоколы</Text> : null}
          {history.data.data.protocols.map((pr: Protocol) => (
            <View key={pr.id} style={styles.card}>
              <Pressable onPress={() => setOpen(open === pr.id ? null : pr.id)} accessibilityRole="button" accessibilityState={{ expanded: open === pr.id }}>
                <View style={styles.between}>
                  <Text style={[font.body, styles.flex, styles.bold]}>{pr.title}</Text>
                  {/* Протокол MyDoc — без метки; созданный в приложении — «В приложении»; синтетический случай Nexus — «Синтетический сценарий». */}
                  {pr.demo ? <SyntheticBadge /> : pr.source !== 'live' ? <SourceBadge source={pr.source} /> : null}
                  <Text style={styles.chevronSmall}>{open === pr.id ? '⌃' : '⌄'}</Text>
                </View>
                <Text style={font.small}>
                  {pr.doctorName} · {dateTimeAlmaty(pr.createdAt)}
                  {pr.final ? '' : ' · черновик'}
                </Text>
              </Pressable>
              {open === pr.id ? <ProtocolView protocol={pr} showHeader={false} /> : null}
            </View>
          ))}
          <Text style={font.small}>Приёмы</Text>
          {history.data.data.appointments.slice(0, 20).map((a) => (
            <View key={a.id} style={styles.historyRow}>
              <Text style={[font.small, styles.historyDate]}>{a.day.split('-').reverse().join('.')}</Text>
              <View style={styles.flex}>
                <Text style={font.body} numberOfLines={1}>
                  {a.services.map((s) => s.name).join(', ') || 'Приём'}
                </Text>
                <Text style={font.small} numberOfLines={1}>
                  {a.doctorName} · <Text style={{ color: STATUS_COLOR[a.status] }}>{STATUS_LABEL[a.status]}</Text>
                  {a.hasProtocol ? ' · протокол' : ''}
                </Text>
              </View>
            </View>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

function age(birth: string): string {
  const b = new Date(`${birth}T00:00:00Z`);
  const now = new Date();
  let y = now.getUTCFullYear() - b.getUTCFullYear();
  if (now.getUTCMonth() < b.getUTCMonth() || (now.getUTCMonth() === b.getUTCMonth() && now.getUTCDate() < b.getUTCDate())) y--;
  const m10 = y % 10;
  const m100 = y % 100;
  const w = m10 === 1 && m100 !== 11 ? 'год' : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? 'года' : 'лет';
  return `${y} ${w}`;
}

function Row({ label, value }: { label: string; value: string }) {
  const { font } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.between}>
      <Text style={font.small}>{label}</Text>
      <Text style={font.body}>{value}</Text>
    </View>
  );
}

function Primary({ label, onPress, busy }: { label: string; onPress: () => void; busy?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable style={[styles.primary, busy && { opacity: 0.6 }]} onPress={onPress} disabled={busy} accessibilityRole="button">
      {busy ? <ActivityIndicator color={colors.primaryText} /> : <Text style={styles.primaryText}>{label}</Text>}
    </Pressable>
  );
}

function Secondary({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  const styles = useStyles();
  return (
    <Pressable style={styles.secondary} onPress={onPress} disabled={disabled} accessibilityRole="button">
      <Text style={styles.secondaryText}>{label}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  page: { padding: space.lg, gap: space.md, paddingBottom: space.xxl },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.sm, borderWidth: 1, borderColor: colors.border },
  rows: { gap: space.xs, marginTop: space.xs },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md },
  flex: { flex: 1 },
  bold: { fontWeight: '600' },
  status: { fontSize: 13, fontWeight: '700' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.md, marginTop: space.sm },
  live: { color: colors.local, fontWeight: '700' },
  primary: { backgroundColor: colors.primary, borderRadius: radius.md, paddingHorizontal: space.xl, paddingVertical: space.md, minWidth: 160, alignItems: 'center' },
  primaryText: { color: colors.primaryText, fontWeight: '700', fontSize: 16 },
  secondary: { borderWidth: 1, borderColor: colors.primary, borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.sm },
  secondaryText: { color: colors.primary, fontWeight: '600', fontSize: 15 },
  error: { color: colors.danger, fontSize: 14 },
  protocolCta: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.primary, borderRadius: radius.lg, padding: space.lg, gap: space.md },
  protocolDone: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.success },
  ctaHint: { color: colors.primaryText, opacity: 0.85 },
  chevron: { fontSize: 32, fontWeight: '300' },
  chevronSmall: { fontSize: 18, color: colors.textMuted },
  sectionTitle: { marginTop: space.md },
  history: { gap: space.sm },
  historyRow: { flexDirection: 'row', gap: space.md, backgroundColor: colors.surface, borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: colors.border },
  historyDate: { width: 78, paddingTop: 2 },
}));
