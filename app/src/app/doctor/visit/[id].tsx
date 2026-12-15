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
import { STATUS_KEY, money, statusColors } from '../../../ui/format';
import { RoleGate } from '../../../auth/RoleGate';
import { makeStyles, radius, space, useTheme } from '../../../ui/theme';
import { useI18n } from '../../../i18n';
import { dateTimeAlmatyL, dayMonthL, pluralForm } from '../../../i18n/dates';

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
  const { t, locale } = useI18n();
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
  const stateError = setState.error instanceof ApiError ? setState.error.message : setState.error ? t('doctor.visit.stateFailed') : '';

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Stack.Screen options={{ title: `${appt.timeFrom} · ${dayMonthL(appt.day, locale)}` }} />

      <View style={styles.card}>
        <Text style={font.title}>{profile.fullName}</Text>
        <Text style={font.small}>
          {[profile.birthDate ? `${t(`doctor.visit.age.${pluralForm(ageYears(profile.birthDate))}`, { n: ageYears(profile.birthDate) })} · ${profile.birthDate.split('-').reverse().join('.')}` : null, profile.sex === 'male' ? t('doctor.visit.male') : profile.sex === 'female' ? t('doctor.visit.female') : null]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        <View style={styles.rows}>
          <Row label={t('doctor.visit.phone')} value={profile.phoneMasked || '—'} />
          <Row label={t('doctor.visit.iin')} value={profile.iinMasked ?? t('doctor.visit.iinNone')} />
        </View>
      </View>

      <View style={styles.card}>
        <View style={styles.between}>
          <Text style={font.h2}>
            {appt.timeFrom}–{appt.timeTo}
          </Text>
          <Text style={[styles.status, { color: STATUS_COLOR[appt.status] }]}>{t(STATUS_KEY[appt.status])}</Text>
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
              <Primary label={t('doctor.visit.start')} onPress={() => change('in_progress')} busy={setState.isPending} />
            ) : visit === 'in_progress' ? (
              <>
                <Text style={[font.small, styles.live]}>● {t('doctor.inProgress')}</Text>
                <Secondary label={t('doctor.visit.finish')} onPress={() => change('completed')} disabled={setState.isPending} />
              </>
            ) : (
              <>
                <Text style={[font.small, { color: colors.success }]}>✓ {t('doctor.completed')}</Text>
                <Secondary label={t('doctor.visit.reopen')} onPress={() => change('in_progress')} disabled={setState.isPending} />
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
              {own?.final ? t('doctor.visit.protoSigned') : own ? t('doctor.visit.protoContinue') : t('doctor.visit.protoFill')}
            </Text>
            <Text style={[font.small, own?.final ? null : styles.ctaHint]}>
              {own?.final ? t('doctor.visit.protoSignedHint') : own ? t('doctor.visit.protoDraftHint') : t('doctor.visit.protoFillHint')}
            </Text>
          </View>
          <Text style={[styles.chevron, own?.final ? { color: colors.success } : { color: colors.primaryText }]}>›</Text>
        </Pressable>
      ) : null}

      <Text style={[font.h2, styles.sectionTitle]}>{t('doctor.visit.history')}</Text>
      {history.isPending ? (
        <ActivityIndicator color={colors.primary} />
      ) : history.isError ? (
        <ErrorState error={history.error} onRetry={() => history.refetch()} />
      ) : (
        <View style={styles.history}>
          {history.data.data.protocols.length > 0 ? <Text style={font.small}>{t('doctor.visit.historyProtocols')}</Text> : null}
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
                  {pr.doctorName} · {dateTimeAlmatyL(pr.createdAt, locale)}
                  {pr.final ? '' : ` · ${t('doctor.visit.draftSuffix')}`}
                </Text>
              </Pressable>
              {open === pr.id ? <ProtocolView protocol={pr} showHeader={false} /> : null}
            </View>
          ))}
          <Text style={font.small}>{t('doctor.visit.historyVisits')}</Text>
          {history.data.data.appointments.slice(0, 20).map((a) => (
            <View key={a.id} style={styles.historyRow}>
              <Text style={[font.small, styles.historyDate]}>{a.day.split('-').reverse().join('.')}</Text>
              <View style={styles.flex}>
                <Text style={font.body} numberOfLines={1}>
                  {a.services.map((s) => s.name).join(', ') || t('doctor.visit')}
                </Text>
                <Text style={font.small} numberOfLines={1}>
                  {a.doctorName} · <Text style={{ color: STATUS_COLOR[a.status] }}>{t(STATUS_KEY[a.status])}</Text>
                  {a.hasProtocol ? ` · ${t('doctor.visit.protocolSuffix')}` : ''}
                </Text>
              </View>
            </View>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

function ageYears(birth: string): number {
  const b = new Date(`${birth}T00:00:00Z`);
  const now = new Date();
  let y = now.getUTCFullYear() - b.getUTCFullYear();
  if (now.getUTCMonth() < b.getUTCMonth() || (now.getUTCMonth() === b.getUTCMonth() && now.getUTCDate() < b.getUTCDate())) y--;
  return y;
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
